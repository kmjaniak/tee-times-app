// Signs in as people from two groups and tries to get at everything, against firestore.rules.
import { after, before, beforeEach, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { assertFails as no, assertSucceeds as yes, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { arrayUnion, collection, collectionGroup, deleteDoc, doc, getDoc, getDocs, orderBy, query, serverTimestamp, setDoc, Timestamp, updateDoc, where, writeBatch, arrayRemove, deleteField } from 'firebase/firestore';

let env;
const later = Timestamp.fromMillis(Date.now() + 864e5);
// Each group has an admin, an organizer, two members, a round run by the organizer, and one of everything else.
const PEOPLE = ['admin', 'org', 'ann', 'bob'];
const uid = (g, who) => g + '-' + who, mail = (g, who) => who + '@' + g + '.com';
const CODE = { red: 'REDREDAA', blue: 'BHUEBHUE' };
const parts = (g) => ({
  '': { groupName: g, organizers: [mail(g, 'admin')], roundOrganizers: [uid(g, 'org')] },
  ...Object.fromEntries(PEOPLE.flatMap((w) => [['members/' + uid(g, w), { name: w, phone: '555', email: mail(g, w) }], ['access/' + uid(g, w), { via: 'invite' }]])),
  ['invites/new@' + g + '.com']: { name: 'New' }, ['linkInvites/code-' + g + '-0123456789']: { name: 'Tex', phone: '555' },
  'joinCode/current': { code: CODE[g] }, ['feedback/f1']: { uid: uid(g, 'ann'), text: 'hi' },
  ['courses/' + g + '-course']: { notes: 'secret gate code' }, ['alertState/r1']: { playing: [] },
  ['rounds/r1']: { date: '2030-01-01', courseId: g + '-course', teeTimes: ['08:00'], deadline: later, createdBy: uid(g, 'org'), organizers: [uid(g, 'org')] },
  ...Object.fromEntries(['ann', 'bob'].flatMap((w) => [['rounds/r1/signups/' + uid(g, w), { createdAt: Timestamp.now() }], ['rounds/r1/cards/' + uid(g, w), { holes: { 1: 4 }, hcp: 9, by: uid(g, w), at: Timestamp.now() }], ['rounds/r1/scores/' + uid(g, w), { gross: 90, hcp: 9, by: uid(g, w), at: Timestamp.now() }]])),
  ['rounds/r1/maybes/' + uid(g, 'org')]: { createdAt: Timestamp.now() }, ['rounds/r1/outs/' + uid(g, 'admin')]: { createdAt: Timestamp.now() },
});
const at = (g, p) => 'groups/' + g + (p ? '/' + p : '');
before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-rules', firestore: { host: '127.0.0.1', port: 8080, rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') } });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore(), b = writeBatch(db);
    for (const g of ['red', 'blue']) {
      for (const [p, data] of Object.entries(parts(g))) b.set(doc(db, at(g, p)), data);
      for (const w of PEOPLE) b.set(doc(db, 'people/' + uid(g, w)), { group: g, groups: [g] });
      b.set(doc(db, 'joinCodes/' + CODE[g]), { group: g });
      b.set(doc(db, 'courseLibrary/' + g + '-course'), { name: g + ' links', group: g });
      b.set(doc(db, 'courseMaps/' + g + '-course'), { data: '{}', osm: 'way/1', at: Timestamp.now() });
      b.set(doc(db, 'myHoles/' + uid(g, 'ann') + '_c'), { uid: uid(g, 'ann'), courseId: 'c', notes: {}, scores: {}, dates: {} });
      b.set(doc(db, 'pushDevices/' + g + '-phone'), { uid: uid(g, 'ann'), sub: { endpoint: 'https://push.example.com/123456' }, at: Timestamp.now() });
    }
    b.set(doc(db, 'serverOnly/vapid'), { privateKey: 'x' });
    b.set(doc(db, 'settings/app'), { organizers: [mail('red', 'admin')] }); b.set(doc(db, 'members/old'), { phone: '555' }); b.set(doc(db, 'rounds/old'), { date: '2020-01-01' });
    await b.commit();
  });
});
const as = (g, who, more = {}) => env.authenticatedContext(uid(g, who), { email: mail(g, who), email_verified: true, ...more }).firestore();

for (const who of [...PEOPLE, 'nobody']) test('red ' + who + ' cannot read, list, change or delete anything in blue', async () => {
  const db = as('red', who);
  // Saying you're in the other group, or having it open, gives nothing.
  await yes(setDoc(doc(db, 'people/' + uid('red', who)), { group: 'blue', groups: ['red', 'blue'] }));
  const cols = new Set();
  await Promise.all(Object.keys(parts('blue')).map(async (p) => {
    const ref = doc(db, at('blue', p));
    if (p) cols.add(at('blue', p.split('/').slice(0, -1).join('/')));
    await no(getDoc(ref)); await no(updateDoc(ref, { name: 'x' })); await no(setDoc(ref, { name: 'x' })); await no(deleteDoc(ref));
  }));
  await Promise.all([...cols].map((c) => no(getDocs(collection(db, c)))));
  const me = uid('red', who);
  for (const [p, d] of [['members/' + me, { name: 'x' }], ['access/' + me, { via: 'invite', at: serverTimestamp() }], ['access/' + me, { via: 'link', code: 'made-up-code-1234', at: serverTimestamp() }],
    ['rounds/new', { date: '2030-01-01', createdBy: me, organizers: [me] }], ['rounds/r1/signups/' + me, { createdAt: serverTimestamp() }], ['rounds/r1/scores/' + me, { gross: 80, hcp: 1, by: me, at: serverTimestamp() }],
    ['rounds/r1/cards/' + me, { holes: { 1: 3 }, hcp: 1, by: me, at: serverTimestamp() }], ['rounds/r1/maybes/' + me, { createdAt: serverTimestamp() }], ['rounds/r1/outs/' + me, { createdAt: serverTimestamp() }],
    ['feedback/new', { uid: me, name: '', kind: 'bug', text: 'x', at: serverTimestamp(), device: '' }], ['courses/new', { notes: '' }], ['invites/a@b.com', { name: 'x' }]]) await no(setDoc(doc(db, at('blue', p)), d));
  // Shared courses and phones only work with a group you're really in.
  await no(getDoc(doc(db, 'courseLibrary/blue-course')));
  await no(setDoc(doc(db, 'pushDevices/new'), { uid: me, sub: { endpoint: 'https://push.example.com/123456' }, at: serverTimestamp() }));
});

test('nobody can search across groups, list or delete groups, or read the old or server-only data', async () => {
  const db = as('red', 'admin');
  for (const c of ['members', 'rounds', 'signups', 'scores', 'cards', 'invites', 'linkInvites', 'joinCode', 'courses']) await no(getDocs(collectionGroup(db, c)));
  await no(getDocs(collection(db, 'groups'))); await no(getDocs(collection(db, 'people'))); await no(getDocs(collection(db, 'joinCodes')));
  await no(setDoc(doc(db, 'groups/mine'), { organizers: [mail('red', 'admin')] })); await no(deleteDoc(doc(db, 'groups/red')));
  for (const p of ['settings/app', 'members/old', 'rounds/old', 'serverOnly/vapid', 'groups/red/alertState/r1', 'people/red-ann']) { await no(getDoc(doc(db, p))); await no(setDoc(doc(db, p), { group: 'red', groups: [] })); }
  const out = env.unauthenticatedContext().firestore();
  for (const p of ['groups/red', 'groups/red/members/red-ann', 'groups/red/rounds/r1', 'courseLibrary/red-course', 'people/red-ann']) await no(getDoc(doc(out, p)));
});

test('someone in both groups has their own role in each', async () => {
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'groups/blue/members/red-admin'), { name: 'Both' }));
  const db = as('red', 'admin');
  await yes(getDocs(collection(db, 'groups/blue/members'))); await yes(getDoc(doc(db, 'groups/blue')));
  await yes(updateDoc(doc(db, 'groups/red'), { groupName: 'New' })); await no(updateDoc(doc(db, 'groups/blue'), { groupName: 'New' }));
  await no(getDocs(collection(db, 'groups/blue/invites'))); await no(updateDoc(doc(db, 'groups/blue/rounds/r1'), { notes: 'x' }));
  await no(updateDoc(doc(db, 'groups/blue/members/blue-ann'), { name: 'x' }));
});

test('shared courses: any group reads them, only the group that added one changes it, nobody deletes one', async () => {
  const red = as('red', 'admin'), shared = doc(red, 'courseLibrary/red-course');
  await yes(getDoc(doc(red, 'courseLibrary/blue-course'))); await yes(getDoc(doc(as('red', 'ann'), 'courseMaps/blue-course')));
  await yes(updateDoc(shared, { phone: '1' })); await no(updateDoc(shared, { group: 'blue' })); await no(updateDoc(shared, { notes: 'private' })); await no(deleteDoc(shared));
  await no(updateDoc(doc(red, 'courseLibrary/blue-course'), { phone: '1' })); await no(setDoc(doc(red, 'courseLibrary/n'), { name: 'x', group: 'blue' }));
  await no(setDoc(doc(red, 'courseLibrary/n'), { name: 'x', group: 'red/rounds/r1' })); await no(updateDoc(doc(as('red', 'org'), 'courseLibrary/red-course'), { phone: '1' }));
  const map = { data: '{}', osm: 'way/2', at: serverTimestamp() };
  await yes(setDoc(doc(red, 'courseMaps/red-course'), map)); await no(setDoc(doc(red, 'courseMaps/blue-course'), map)); await no(deleteDoc(doc(red, 'courseMaps/blue-course')));
  // Adding one, with the group's own notes, the way the app does.
  const b = writeBatch(red), ref = doc(collection(red, 'courseLibrary'));
  b.set(ref, { name: 'New', group: 'red' }); b.set(doc(red, 'groups/red/courses/' + ref.id), { notes: 'n' }); await yes(b.commit());
});

test('organizers add courses and change only the ones they added', async () => {
  const add = (who, id, own = { notes: 'n', by: uid('red', who) }, facts = { name: 'New', group: 'red' }) => {
    const db = as('red', who), b = writeBatch(db);
    b.set(doc(db, 'courseLibrary/' + id), facts); if (own) b.set(doc(db, 'groups/red/courses/' + id), own);
    return b.commit();
  };
  const map = { data: '{}', osm: 'way/2', at: serverTimestamp() };
  await yes(add('org', 'n1')); await no(add('ann', 'n2')); await no(add('org', 'n3', null)); await no(add('org', 'n4', { notes: '', by: uid('red', 'admin') })); await no(add('org', 'n5', undefined, { name: 'New', group: 'blue' }));
  const org = as('red', 'org');
  // Theirs: facts, map and notes. Not deleting it, handing it over, or hiding it.
  await yes(updateDoc(doc(org, 'courseLibrary/n1'), { phone: '1' })); await yes(setDoc(doc(org, 'courseMaps/n1'), map)); await yes(updateDoc(doc(org, 'groups/red/courses/n1'), { notes: 'x' }));
  await no(updateDoc(doc(org, 'groups/red/courses/n1'), { by: uid('red', 'ann') })); await no(updateDoc(doc(org, 'groups/red/courses/n1'), { hidden: true }));
  await no(deleteDoc(doc(org, 'groups/red/courses/n1'))); await no(deleteDoc(doc(org, 'courseLibrary/n1'))); await no(updateDoc(doc(org, 'courseLibrary/n1'), { group: 'blue' }));
  // Anyone else's: nothing, and signing one that's already there doesn't make it theirs.
  await no(updateDoc(doc(org, 'courseLibrary/red-course'), { phone: '1' })); await no(setDoc(doc(org, 'courseMaps/red-course'), map)); await no(updateDoc(doc(org, 'groups/red/courses/red-course'), { notes: 'x' }));
  await no(updateDoc(doc(org, 'groups/red/courses/red-course'), { by: uid('red', 'org') })); await no(setDoc(doc(org, 'groups/red/courses/blue-course'), { notes: '', by: uid('red', 'org') }));
  await no(updateDoc(doc(as('red', 'ann'), 'courseLibrary/n1'), { phone: '1' })); await no(updateDoc(doc(as('blue', 'org'), 'courseLibrary/n1'), { phone: '1' }));
  await yes(updateDoc(doc(as('red', 'admin'), 'courseLibrary/n1'), { phone: '2' }));
  // Losing the role ends it.
  await yes(updateDoc(doc(as('red', 'admin'), 'groups/red'), { roundOrganizers: [] }));
  await no(updateDoc(doc(org, 'courseLibrary/n1'), { phone: '3' })); await no(add('org', 'n6'));
});

test('a member can do what the app does in their own group, and no more', async () => {
  const db = as('red', 'ann'), g = (...p) => ['groups', 'red', ...p].join('/'), now = serverTimestamp;
  for (const c of ['members', 'courses', 'rounds/r1/signups', 'rounds/r1/cards', 'rounds/r1/scores', 'rounds/r1/maybes', 'rounds/r1/outs']) await yes(getDocs(collection(db, g(c))));
  await yes(getDocs(query(collection(db, g('rounds')), where('date', '>=', '2029-01-01'), orderBy('date'))));
  for (const c of ['invites', 'linkInvites', 'joinCode', 'feedback', 'access']) await no(getDocs(collection(db, g(c))));
  await yes(updateDoc(doc(db, g('members/red-ann')), { handicap: 12, seen: now() })); await no(updateDoc(doc(db, g('members/red-bob')), { handicap: 1 })); await no(updateDoc(doc(db, g('members/red-ann')), { email: 'admin@red.com' }));
  await yes(deleteDoc(doc(db, g('rounds/r1/signups/red-ann')))); await yes(setDoc(doc(db, g('rounds/r1/signups/red-ann')), { createdAt: now() })); await no(deleteDoc(doc(db, g('rounds/r1/signups/red-bob'))));
  await yes(setDoc(doc(db, g('rounds/r1/signups/guest_1')), { createdAt: now(), guest: true, name: 'Pal', handicap: null, tee: 'White', phone: '', host: 'red-ann' }));
  const full = Object.fromEntries(Array.from({ length: 18 }, (_, i) => [i + 1, 5]));
  const b = writeBatch(db), stamp = { hcp: 9, tee: 'white|male', by: 'red-ann', at: now() };
  b.set(doc(db, g('rounds/r1/cards/red-bob')), { ...stamp, holes: full, up: { 3: true } }, { merge: true }); b.set(doc(db, g('rounds/r1/scores/red-bob')), { ...stamp, gross: 90 }); await yes(b.commit());
  await no(setDoc(doc(db, g('rounds/r1/scores/red-org')), { ...stamp, gross: 90 }));
  await yes(setDoc(doc(db, g('feedback/n')), { uid: 'red-ann', name: 'ann', kind: 'idea', text: 'x', at: now(), device: 'iPhone' }));
  await no(updateDoc(doc(db, g()), { groupName: 'x' })); await no(updateDoc(doc(db, g('rounds/r1')), { notes: 'x' })); await no(setDoc(doc(db, g('courses/n')), { notes: 'x' }));
  // Their own things that aren't kept in a group.
  await yes(getDoc(doc(db, 'myHoles/red-ann_c'))); await yes(getDoc(doc(db, 'myHoles/red-ann_new'))); await no(getDoc(doc(db, 'myHoles/blue-ann_c')));
  await yes(setDoc(doc(db, 'myHoles/red-ann_d'), { uid: 'red-ann', courseId: 'd', notes: {}, scores: {}, dates: {} }));
  await yes(setDoc(doc(db, 'pushDevices/red-phone'), { uid: 'red-ann', sub: { endpoint: 'https://push.example.com/123456' }, at: now() })); await no(getDoc(doc(db, 'pushDevices/blue-phone')));
  await no(setDoc(doc(db, 'people/red-ann'), { group: 'a/b', groups: [] })); await no(setDoc(doc(db, 'people/red-ann'), { group: 'red', groups: [], admin: true }));
});

test('with approved foursomes in 10 groups, a member still keeps score for their own foursome only', async () => {
  const groups = Array.from({ length: 10 }, (_, i) => ({ time: '08:00', players: ['x' + i, 'y' + i, 'z' + i, 'w' + i] }));
  groups[9].players = ['red-ann', 'red-bob']; groups[0].players = ['red-org'];
  await env.withSecurityRulesDisabled(async (ctx) => { await updateDoc(doc(ctx.firestore(), 'groups/red/rounds/r1'), { pairings: { published: true, groups } }); await setDoc(doc(ctx.firestore(), 'groups/red/rounds/r1/signups/red-org'), { createdAt: Timestamp.now() }); });
  const db = as('red', 'ann'), full = Object.fromEntries(Array.from({ length: 18 }, (_, i) => [i + 1, 5]));
  const save = (u) => { const b = writeBatch(db), s = { hcp: 9, tee: 'white|male', by: 'red-ann', at: serverTimestamp() }; b.set(doc(db, 'groups/red/rounds/r1/cards/' + u), { ...s, holes: full }, { merge: true }); b.set(doc(db, 'groups/red/rounds/r1/scores/' + u), { ...s, gross: 90 }); return b.commit(); };
  await yes(save('red-bob')); await no(save('red-org'));
});

test('organizers run their own rounds, admins run the group', async () => {
  const org = as('red', 'org'), admin = as('red', 'admin');
  const round = { date: '2030-02-01', courseId: 'red-course', teeTimes: ['08:00'], deadline: later, notes: '', createdBy: 'red-org', organizers: ['red-org'], createdAt: serverTimestamp() };
  await yes(setDoc(doc(org, 'groups/red/rounds/r2'), round)); await yes(updateDoc(doc(org, 'groups/red/rounds/r1'), { notes: 'x' }));
  await yes(setDoc(doc(admin, 'groups/red/rounds/r3'), { ...round, createdBy: 'red-admin', organizers: ['red-admin'] })); await no(updateDoc(doc(org, 'groups/red/rounds/r3'), { notes: 'x' }));
  await no(updateDoc(doc(org, 'groups/red'), { roundOrganizers: [] }));
  for (const c of ['maybes', 'outs']) {
    const mark = (db, r) => setDoc(doc(db, 'groups/red/rounds/' + r + '/' + c + '/red-ann'), { createdAt: serverTimestamp() });
    await yes(mark(org, 'r1')); await no(mark(org, 'r3')); await yes(mark(admin, 'r3')); await no(mark(as('red', 'bob'), 'r1')); await no(mark(as('blue', 'admin'), 'r1'));
  }
  for (const c of ['invites', 'linkInvites', 'joinCode', 'feedback', 'access']) await yes(getDocs(collection(admin, 'groups/red/' + c)));
  await yes(updateDoc(doc(admin, 'groups/red'), { 'former.x': { name: 'X' }, roundOrganizers: arrayUnion('red-bob') }));
  const b = writeBatch(admin); for (const p of ['members/red-bob', 'access/red-bob', 'invites/bob@red.com', 'rounds/r1/signups/red-bob']) b.delete(doc(admin, 'groups/red/' + p)); await yes(b.commit());
  await no(getDocs(collection(as('red', 'bob'), 'groups/red/members'))); await no(getDoc(doc(as('red', 'bob'), 'courseLibrary/red-course')));
  // An admin's powers need a confirmed email.
  await no(updateDoc(doc(env.authenticatedContext('imp', { email: mail('red', 'admin'), email_verified: false }).firestore(), 'groups/red'), { groupName: 'x' }));
});

test('joining: by invited email or by one-time link, and only that group', async () => {
  const person = (id, email, ok = true) => env.authenticatedContext(id, { email, email_verified: ok }).firestore();
  const invited = person('n1', 'new@red.com');
  await yes(getDoc(doc(invited, 'groups/red/invites/new@red.com'))); await no(setDoc(doc(invited, 'groups/blue/access/n1'), { via: 'invite', at: serverTimestamp() }));
  await no(setDoc(doc(person('n1', 'new@red.com', false), 'groups/red/access/n1'), { via: 'invite', at: serverTimestamp() }));
  await yes(setDoc(doc(invited, 'groups/red/access/n1'), { via: 'invite', at: serverTimestamp() }));
  await yes(setDoc(doc(invited, 'people/n1'), { group: 'red', groups: arrayUnion('red') }, { merge: true }));
  await yes(setDoc(doc(invited, 'groups/red/members/n1'), { name: 'New', email: 'new@red.com' })); await yes(getDoc(doc(invited, 'courseLibrary/red-course')));
  const claim = (db, id, g, code) => { const b = writeBatch(db); b.update(doc(db, 'groups/' + g + '/linkInvites/' + code), { usedBy: id, usedAt: serverTimestamp() }); b.set(doc(db, 'groups/' + g + '/access/' + id), { via: 'link', code, at: serverTimestamp() }); return b.commit(); };
  const n2 = person('n2', 'tex@x.com', false);
  await no(claim(n2, 'n2', 'blue', 'code-red-0123456789')); await yes(claim(n2, 'n2', 'red', 'code-red-0123456789')); await no(claim(person('n3', 'c@x.com'), 'n3', 'red', 'code-red-0123456789'));
});

const now = serverTimestamp;
const join = (db, id, g, code) => setDoc(doc(db, 'groups/' + g + '/access/' + id), { via: 'code', code, at: now() });
test('the invite code lets anyone with it in, until an admin changes it, turns it off or removes them', async () => {
  const cy = env.authenticatedContext('cy', { email: 'cy@x.com', email_verified: false }).firestore(), admin = as('red', 'admin');
  await yes(getDoc(doc(cy, 'joinCodes/' + CODE.red))); await no(getDoc(doc(cy, 'groups/red/joinCode/current')));
  await no(getDoc(doc(as('red', 'ann'), 'groups/red/joinCode/current'))); await no(getDoc(doc(as('red', 'org'), 'groups/red/joinCode/current')));
  await no(join(cy, 'cy', 'blue', CODE.red)); await no(join(cy, 'cy', 'red', 'WRQNGCDE')); await no(join(cy, 'else', 'red', CODE.red));
  await no(setDoc(doc(cy, 'groups/red/access/cy'), { via: 'code', at: now() })); await no(getDocs(collection(cy, 'groups/red/members')));
  await yes(join(cy, 'cy', 'red', CODE.red)); await yes(getDocs(collection(cy, 'groups/red/members'))); await no(getDocs(collection(cy, 'groups/blue/members')));
  await yes(setDoc(doc(cy, 'groups/red/members/cy'), { name: 'Cy' })); await no(updateDoc(doc(cy, 'groups/red'), { groupName: 'x' }));
  // A new code: the old one stops working at once.
  const swap = (db, g, old, code) => { const b = writeBatch(db); b.delete(doc(db, 'joinCodes/' + old)); b.set(doc(db, 'joinCodes/' + code), { group: g, at: now() }); b.set(doc(db, 'groups/' + g + '/joinCode/current'), { code, at: now() }); return b.commit(); };
  const di = env.authenticatedContext('di', { email: 'di@x.com', email_verified: true }).firestore();
  for (const who of ['ann', 'org']) await no(swap(as('red', who), 'red', CODE.red, 'NEWCQDE2'));
  await no(swap(admin, 'blue', CODE.blue, 'NEWCQDE2')); await no(deleteDoc(doc(admin, 'joinCodes/' + CODE.blue)));
  await no(setDoc(doc(admin, 'joinCodes/SPARECDE'), { group: 'red', at: now() })); await no(setDoc(doc(admin, 'joinCodes/' + CODE.blue), { group: 'red', at: now() }));
  await yes(swap(admin, 'red', CODE.red, 'NEWCQDE2')); await no(join(di, 'di', 'red', CODE.red)); await yes(join(di, 'di', 'red', 'NEWCQDE2'));
  // Removed by an admin: the code doesn't bring them back, but a new invite does.
  const b = writeBatch(admin); b.delete(doc(admin, 'groups/red/members/cy')); b.delete(doc(admin, 'groups/red/access/cy')); b.update(doc(admin, 'groups/red'), { 'former.cy': { name: 'Cy' } }); await yes(b.commit());
  await no(join(cy, 'cy', 'red', 'NEWCQDE2')); await no(getDocs(collection(cy, 'groups/red/members')));
  // Turned off.
  const off = writeBatch(admin); off.delete(doc(admin, 'joinCodes/NEWCQDE2')); off.delete(doc(admin, 'groups/red/joinCode/current')); await yes(off.commit());
  await no(join(env.authenticatedContext('ed', { email: 'ed@x.com' }).firestore(), 'ed', 'red', 'NEWCQDE2'));
});

test('anyone with a confirmed email can start up to 3 groups, and is the only admin of each', async () => {
  const who = (id, ok = true) => env.authenticatedContext(id, { email: 'Cy@x.com', email_verified: ok }).firestore();
  const cy = who('cy'), id = (n) => 'new-group-number-' + n;
  const start = (db, n, { group = {}, person = {}, uid = 'cy' } = {}) => {
    const b = writeBatch(db);
    b.set(doc(db, 'groups/' + id(n)), { groupName: 'Mine', organizers: ['cy@x.com'], createdBy: uid, createdAt: now(), timeZone: 'America/Chicago', ...group });
    b.set(doc(db, 'people/' + uid), { group: id(n), groups: arrayUnion(id(n)), created: arrayUnion(id(n)), ...person }, { merge: true });
    return b.commit();
  };
  await no(start(who('cy', false), 1)); await no(start(cy, 1, { group: { organizers: ['cy@x.com', 'ann@red.com'] } })); await no(start(cy, 1, { group: { organizers: ['ann@red.com'] } }));
  await no(start(cy, 1, { group: { createdBy: 'red-ann' } })); await no(start(cy, 1, { group: { groupName: '' } })); await no(start(cy, 1, { group: { groupName: 'x'.repeat(61) } })); await no(start(cy, 1, { group: { junk: 1 } }));
  await no(start(cy, 1, { person: { created: [] } })); await no(start(cy, 1, { person: { created: [id(2)] } }));
  await no(setDoc(doc(cy, 'groups/' + id(1)), { groupName: 'Mine', organizers: ['cy@x.com'], createdBy: 'cy', createdAt: now() }));
  await no(setDoc(doc(cy, 'people/cy'), { group: 'red', groups: ['red'], created: ['red'] }));
  await yes(start(cy, 1));
  // It works like any other group, for its admin and nobody else.
  await yes(setDoc(doc(cy, 'groups/' + id(1) + '/members/cy'), { name: 'Cy' })); await yes(updateDoc(doc(cy, 'groups/' + id(1)), { groupName: 'Renamed' }));
  const b = writeBatch(cy); b.set(doc(cy, 'joinCodes/CYCYCYCY'), { group: id(1), at: now() }); b.set(doc(cy, 'groups/' + id(1) + '/joinCode/current'), { code: 'CYCYCYCY', at: now() }); await yes(b.commit());
  await no(getDoc(doc(as('red', 'admin'), 'groups/' + id(1)))); await no(getDocs(collection(cy, 'groups/red/members')));
  // Switching keeps the list of groups they started, and nobody can shorten it to start more.
  await yes(setDoc(doc(cy, 'people/cy'), { group: id(1), groups: arrayUnion(id(1)) }, { merge: true })); await no(updateDoc(doc(cy, 'people/cy'), { created: [] })); await no(setDoc(doc(cy, 'people/cy'), { group: 'red', groups: ['red'] })); await no(deleteDoc(doc(cy, 'people/cy')));
  await yes(start(cy, 2)); await yes(start(cy, 3)); await no(start(cy, 4));
  // Someone else can't put a group on another person's list.
  await no(start(as('red', 'ann'), 5));
});

const leave = (db, g, id, { name = 'Me', left = true, extra = {}, keep = false } = {}) => {
  const b = writeBatch(db); b.update(doc(db, 'groups/' + g), { ['former.' + id]: { name, left }, ...extra });
  if (!keep) b.delete(doc(db, 'groups/' + g + '/members/' + id)); b.delete(doc(db, 'groups/' + g + '/access/' + id)); return b.commit();
};
test('leaving: only for yourself, and only for good', async () => {
  const ann = as('red', 'ann'), org = as('red', 'org'), admin = as('red', 'admin');
  await no(leave(ann, 'red', 'red-bob')); await no(leave(as('blue', 'ann'), 'red', 'blue-ann')); await no(leave(ann, 'red', 'red-ann', { keep: true })); await no(leave(ann, 'red', 'red-ann', { left: false }));
  await no(leave(ann, 'red', 'red-ann', { extra: { groupName: 'x' } })); await no(leave(ann, 'red', 'red-ann', { extra: { roundOrganizers: ['red-ann'] } })); await no(leave(ann, 'red', 'red-ann', { extra: { roundOrganizers: [] } }));
  await no(leave(ann, 'red', 'red-ann', { extra: { 'former.red-bob': { name: 'x', left: true } } })); await no(leave(ann, 'red', 'red-ann', { extra: { organizers: ['ann@red.com'] } }));
  await yes(leave(ann, 'red', 'red-ann')); await no(getDocs(collection(ann, 'groups/red/members'))); await no(getDoc(doc(ann, 'groups/red')));
  await yes(leave(org, 'red', 'red-org', { extra: { roundOrganizers: arrayRemove('red-org', 'org@red.com') } }));
  // They can come back with the code, as a plain member.
  await yes(join(org, 'red-org', 'red', CODE.red)); await yes(getDocs(collection(org, 'groups/red/members'))); await no(updateDoc(doc(org, 'groups/red/rounds/r1'), { notes: 'x' }));
  // Their own emailed invite goes with them, and nobody else's.
  const n = env.authenticatedContext('n', { email: 'new@red.com', email_verified: true }).firestore();
  await no(deleteDoc(doc(n, 'groups/blue/invites/new@blue.com'))); await yes(deleteDoc(doc(n, 'groups/red/invites/new@red.com')));
  // The last admin can't step down. With another one, they can.
  await no(leave(admin, 'red', 'red-admin', { extra: { organizers: arrayRemove('admin@red.com') } }));
  await yes(updateDoc(doc(admin, 'groups/red'), { organizers: arrayUnion('bob@red.com') })); await yes(leave(admin, 'red', 'red-admin', { extra: { organizers: arrayRemove('admin@red.com') } }));
  await no(getDocs(collection(admin, 'groups/red/members')));
});
test('deleting: admins only, it closes the group to everyone, and an admin can bring it back', async () => {
  const mark = (db, id, more = {}) => updateDoc(doc(db, 'groups/red'), { deletedAt: serverTimestamp(), deletedBy: id, ...more }), admin = as('red', 'admin');
  for (const w of ['ann', 'org', 'bob']) await no(mark(as('red', w), 'red-' + w)); await no(mark(as('blue', 'admin'), 'blue-admin'));
  await no(mark(admin, 'red-ann')); await no(mark(admin, 'red-admin', { groupName: 'x' })); await no(updateDoc(doc(admin, 'groups/red'), { deletedAt: later, deletedBy: 'red-admin' })); await no(deleteDoc(doc(admin, 'groups/red')));
  await yes(mark(admin, 'red-admin'));
  for (const w of PEOPLE) { const db = as('red', w); for (const c of ['members', 'rounds', 'rounds/r1/signups', 'courses']) await no(getDocs(collection(db, 'groups/red/' + c))); await no(setDoc(doc(db, 'groups/red/rounds/r1/maybes/red-' + w), { createdAt: serverTimestamp() })); }
  await no(getDoc(doc(as('red', 'ann'), 'groups/red'))); await yes(getDoc(doc(admin, 'groups/red'))); await no(updateDoc(doc(admin, 'groups/red'), { groupName: 'x' })); await no(updateDoc(doc(admin, 'courseLibrary/red-course'), { phone: '1' }));
  const n = env.authenticatedContext('n', { email: 'new@red.com', email_verified: true }).firestore();
  await no(join(n, 'n', 'red', CODE.red)); await no(setDoc(doc(n, 'groups/red/access/n'), { via: 'invite', at: serverTimestamp() }));
  const back = (db) => updateDoc(doc(db, 'groups/red'), { deletedAt: deleteField(), deletedBy: deleteField() });
  await no(back(as('red', 'ann'))); await no(back(as('blue', 'admin'))); await yes(back(admin)); await yes(getDocs(collection(as('red', 'ann'), 'groups/red/rounds'))); await yes(join(n, 'n', 'red', CODE.red));
});
test('a deleted group no longer counts toward the 3', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'people/red-admin'), { group: 'red', groups: ['red'], created: ['red', 'blue'] }); });
  const db = as('red', 'admin'), me = doc(db, 'people/red-admin');
  await no(updateDoc(me, { created: arrayRemove('red') })); await no(updateDoc(me, { created: arrayRemove('blue') }));
  const b = writeBatch(db); b.update(doc(db, 'groups/red'), { deletedAt: serverTimestamp(), deletedBy: 'red-admin' }); b.update(me, { created: arrayRemove('red') }); await yes(b.commit());
  await no(updateDoc(me, { created: arrayRemove('blue') }));
});
