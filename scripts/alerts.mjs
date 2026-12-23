// Phone alerts. Runs every 15 minutes on GitHub (see .github/workflows/alerts.yml), reads each group's rounds,
// compares them with what it saw last time, and sends alerts to golfers who turned them on:
//  - you moved off the waitlist
//  - the foursomes were set or changed (after the organizer has stopped editing for 10 minutes)
//  - a new round was posted
//  - the evening before you play (after 4 pm in the group's time zone)
// Each alert is titled with the group's name. It also posts the first group's new feedback from the app as GitHub issues (without the sender's name).
// It erases groups 30 days after an admin deleted them.
// What it saw last time is kept in groups/{id}/alertState/{roundId}, which the app can't read or write.
// On its very first run it only records the current state, so nobody gets a pile of old news.
import admin from 'firebase-admin';
import webpush from 'web-push';
import { firstGroup } from '../config.js';
import { splitSignups, computeGroups, partnerPairsFor } from '../logic.js';

const PROJECT = process.env.PROJECT || 'golf-group-d0f21';
const APP_URL = process.env.APP_URL || 'https://kmjaniak.github.io/tee-times-app/';
const DRY = process.env.DRY_RUN === '1';
admin.initializeApp({ projectId: PROJECT });
const db = admin.firestore();
const now = Date.now();

// Push needs a key pair. Made once here: the private half stays in serverOnly/vapid (no app access),
// the public half goes in each group's settings so phones can subscribe.
const vapidRef = db.doc('serverOnly/vapid');
let vapid = (await vapidRef.get()).data();
if (!vapid) {
  vapid = webpush.generateVAPIDKeys();
  await vapidRef.set(vapid);
  console.log('Made a new push key pair.');
}
webpush.setVapidDetails(APP_URL, vapid.publicKey, vapid.privateKey);

const fmtTime = (t) => { const [hh, mm] = t.split(':').map(Number); return ((hh + 11) % 12 + 1) + ':' + String(mm).padStart(2, '0') + ' ' + (hh >= 12 ? 'pm' : 'am'); };
const fmtDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }); };
const listNames = (xs) => xs.length <= 1 ? xs.join('') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1];

// Every phone with alerts on. A login can be in more than one group, so these aren't kept inside one.
const phones = (await db.collection('pushDevices').get()).docs.map((d) => ({ id: d.id, uid: d.data().uid, sub: d.data().sub })).filter((x) => x.uid && x.sub?.endpoint);
const GH_TOKEN = process.env.GITHUB_TOKEN, GH_REPO = process.env.GITHUB_REPOSITORY;
const MAX_ISSUES = 3; // per run, for all groups together
let filed = 0;

// One group at a time, looking only at that group's own golfers and rounds. A problem in one doesn't stop the others.
for (const group of (await db.collection('groups').get()).docs) {
  try { if (group.data().deletedAt) await eraseIfDue(group); else await runGroup(group); }
  catch (e) { console.error('A group failed:', e.code || e.name); process.exitCode = 1; }
}
process.exit();

// A deleted group gets no alerts. Its admins can bring it back for 30 days; then everything in it is erased.
async function eraseIfDue(group) {
  if (now - group.data().deletedAt.toMillis() < 30 * 864e5 || DRY) return;
  // Look again right before erasing, in case it was just brought back. The door stays shut: it's still marked.
  if (!(await group.ref.get()).data()?.deletedAt) return;
  const remove = admin.firestore.FieldValue.arrayRemove(group.id), b = db.batch();
  (await db.collection('joinCodes').where('group', '==', group.id).get()).forEach((d) => b.delete(d.ref));
  for (const list of ['groups', 'created']) (await db.collection('people').where(list, 'array-contains', group.id).get()).forEach((d) => b.update(d.ref, { [list]: remove }));
  await b.commit();
  // The group itself goes last, so if this is cut short the next run finishes it.
  for (const part of await group.ref.listCollections()) await db.recursiveDelete(part);
  await group.ref.delete();
  console.log('Erased a group deleted 30 days ago.');
}

async function runGroup(group) {
  const settings = group.data(), groupRef = group.ref;
  const tz = settings.timeZone || 'America/Chicago';
  const filedBefore = filed;
  if (settings.vapidPublicKey !== vapid.publicKey) await groupRef.update({ vapidPublicKey: vapid.publicKey });

  const dayIn = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
  const today = dayIn(now), tomorrow = dayIn(now + 864e5);
  const hourNow = Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(now));

  const members = {};
  (await groupRef.collection('members').get()).forEach((d) => { members[d.id] = d.data(); });
  const devices = {}; // uid -> [{ id, sub }]
  for (const x of phones) if (members[x.uid]) (devices[x.uid] ||= []).push(x);
  // Admins are listed by email (settings.organizers), organizers by uid or email (see js/core.js).
  const adminUids = Object.keys(members).filter((u) => members[u].email && (settings.organizers || []).includes(members[u].email));
  // Who runs a round: its own organizers, or every admin if none of those still has a role.
  const runners = (r) => {
    const own = (r.organizers || [r.createdBy]).filter((u) => adminUids.includes(u) || (members[u] && [u, members[u].email].some((x) => x && (settings.roundOrganizers || []).includes(x))));
    return own.length ? own : adminUids;
  };
  const metaRef = groupRef.collection('alertState').doc('_meta');
  const firstRun = !(await metaRef.get()).exists;

  const outbox = []; // { uid, title, body, roundId }
  // type is one of waitlist, foursomes, newRound, reminder, nudge (whoever runs the round); golfers can turn each one off in their profile.
  const send = (type, uid, body, roundId) => { if (devices[uid] && members[uid]?.alerts?.[type] !== false) outbox.push({ uid, body, roundId }); };

  const rounds = await groupRef.collection('rounds').where('date', '>=', today).get();
  const courses = {};
  for (const id of new Set(rounds.docs.map((d) => d.data().courseId).filter(Boolean))) courses[id] = (await db.doc('courseLibrary/' + id).get()).data();
  const batch = db.batch();
  for (const rd of rounds.docs) {
    const r = { id: rd.id, ...rd.data() };
    const guests = {};
    const signups = (await rd.ref.collection('signups').orderBy('createdAt').get()).docs.map((d) => {
      const x = d.data();
      if (d.id.startsWith('guest_')) guests[d.id] = x;
      return { uid: d.id, at: x.createdAt ? x.createdAt.toMillis() : now };
    });
    const spots = (r.teeTimes || []).length * 4;
    const { playing, waiting } = splitSignups(signups, spots);
    const hcpOf = (u) => { const v = parseFloat(guests[u] ? guests[u].handicap : members[u]?.handicap); return isNaN(v) ? 20 : v; };
    const nameOf = (u) => (members[u]?.name || guests[u]?.name || 'Someone').split(' ')[0];
    const pairs = partnerPairsFor(playing, (u) => guests[u]?.host, (u) => members[u]?.partners || members[u]?.partner);
    const groups = computeGroups(r, playing, hcpOf, pairs);
    const times = {}, mates = {};
    for (const g of groups) for (const u of g.players) { times[u] = g.time; mates[u] = g.players.filter((p) => p !== u).map(nameOf); }
    const where = fmtDay(r.date) + ' at ' + (courses[r.courseId]?.name || 'the course');
    const withWho = (u) => fmtTime(times[u]) + (mates[u]?.length ? ' with ' + listNames(mates[u]) : '');

    const stateRef = groupRef.collection('alertState').doc(r.id);
    const prev = (await stateRef.get()).data();
    // Only approved foursomes count. A draft is for organizers, so it sends no alerts and no tee time changes.
    const published = !!r.pairings?.published;
    const pairingsAt = published && r.pairings.updatedAt ? r.pairings.updatedAt.toMillis() : 0;
    const next = { playing, waiting, times, pairingsAt: prev ? prev.pairingsAt : pairingsAt, reminded: prev ? !!prev.reminded : false, at: now };

    if (!prev) {
      if (!firstRun) for (const u of Object.keys(members)) if (!u.startsWith('m_') && !playing.includes(u) && u !== r.createdBy) send('newRound', u, 'New round: ' + where + '. Open the app to sign up.', r.id);
    } else {
      const told = new Set();
      // Foursomes set or changed: wait until the organizer has stopped making changes for 10 minutes.
      if (pairingsAt && pairingsAt !== prev.pairingsAt && now - pairingsAt > 10 * 60e3) {
        for (const u of playing) { send('foursomes', u, 'Foursomes for ' + where + ': you tee off at ' + withWho(u) + '.', r.id); told.add(u); }
        next.pairingsAt = pairingsAt;
      }
      // Whoever runs the round: the waitlist just reached 3, so maybe book another tee time.
      if (waiting.length >= 3 && (prev.waiting || []).length < 3) {
        for (const u of runners(r)) send('nudge', u, waiting.length + ' people are on the waitlist for ' + where + '. Book another tee time? Add it with ••• › Edit round.', r.id);
      }
      const stillEditing = !published || pairingsAt !== next.pairingsAt; // the foursomes alert will cover tee time changes
      for (const u of playing) {
        if (told.has(u)) continue;
        if ((prev.waiting || []).includes(u)) { send('waitlist', u, "A spot opened up: you're in for " + where + '.' + (published ? ' Tee time ' + withWho(u) + '.' : ''), r.id); told.add(u); }
        else if (prev.times?.[u] && prev.times[u] !== times[u] && !stillEditing) { send('foursomes', u, 'Your tee time for ' + where + ' is now ' + withWho(u) + '.', r.id); told.add(u); }
      }
    }
    // The evening before.
    if (r.date === tomorrow && hourNow >= 16 && !next.reminded) {
      if (!firstRun) for (const u of playing) send('reminder', u, 'Golf tomorrow: ' + where + (published ? ', ' + withWho(u) : '') + '.', r.id);
      next.reminded = true;
    }
    batch.set(stateRef, next);
  }
  batch.set(metaRef, { lastRun: now, ...(firstRun ? { firstRun: now } : {}) }, { merge: true });

  // Feedback from the app's form becomes a GitHub issue, without the sender's name (the repo is public).
  // The issue number is saved back on the feedback so it's only posted once.
  // Only the first group's: the others' stays with their own admins, who can read it in the app.
  if (GH_TOKEN && GH_REPO && !DRY && group.id === firstGroup) {
    const KIND = { bug: ['Problem', 'bug'], idea: ['Idea', 'enhancement'], other: ['Feedback', 'question'] };
    // At most 3 issues per run (every 15 minutes) and one per person, so a flood of feedback can't spam the public repo.
    const senders = new Set();
    for (const d of (await groupRef.collection('feedback').orderBy('at').get()).docs) {
      const f = d.data();
      if (f.issue || !f.text) continue;
      if (filed >= MAX_ISSUES) break;
      if (senders.has(f.uid)) continue;
      senders.add(f.uid);
      const [word, label] = KIND[f.kind] || KIND.other;
      const text = String(f.text).slice(0, 2000);
      const first = text.split('\n')[0].replace(/@/g, '@\u200b').replace(/[\u0000-\u001f]/g, ' '); // no accidental @mentions
      // The text goes in a plain-text block, so links, pictures and mentions in it don't render on the public page.
      const block = '~~~text\n' + text.replace(/~~~/g, '~ ~ ~') + '\n~~~';
      const device = String(f.device || '').slice(0, 100).replace(/[^\w ,.()-]/g, '');
      const res = await fetch((process.env.GITHUB_API_URL || 'https://api.github.com') + '/repos/' + GH_REPO + '/issues', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + GH_TOKEN, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: word + ': ' + (first.length > 70 ? first.slice(0, 67) + '…' : first),
          body: block + '\n\n' + (device ? 'Device: ' + device + '\n\n' : '') + '_Sent from the feedback form in the app. The sender\'s name is kept private; admins can see it on the Group tab under Feedback._',
          labels: [label],
        }),
      });
      if (!res.ok) { console.error('Could not file issue', res.status, await res.text()); break; }
      const issue = await res.json();
      await d.ref.update({ issue: issue.number });
      filed++;
    }
  }

  let sent = 0, gone = 0, filedHere = filed - filedBefore;
  for (const m of outbox) {
    for (const d of devices[m.uid]) {
      if (DRY) { console.log('[dry run]', m.uid, m.body); continue; }
      try {
        await webpush.sendNotification(d.sub, JSON.stringify({ title: settings.groupName || 'Tee Times', body: m.body, tag: 'round-' + m.roundId, url: './?round=' + m.roundId + '&group=' + group.id }), { TTL: 12 * 3600 });
        sent++;
      } catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) { batch.delete(db.doc('pushDevices/' + d.id)); gone++; } // phone turned alerts off or the app was removed
        else console.error('Push failed', e.statusCode || '', e.body || e.message);
      }
    }
  }
  await batch.commit();
  console.log((firstRun ? 'First run: recorded the current rounds. ' : '') + 'Checked ' + rounds.size + ' rounds, sent ' + sent + ' alerts' + (filedHere ? ', filed ' + filedHere + ' feedback issues' : '') + (gone ? ', removed ' + gone + ' old phones' : '') + '.');
}
