// One-time move: copies the one group's data into groups/main, so the app can hold more than one group.
//   node scripts/move-to-groups.mjs check   reads everything and checks that it can be moved; writes nothing
//   node scripts/move-to-groups.mjs         copies it, then compares every copy with its original
// It never changes or deletes the originals. After the move the rules lock them, so they stay as a backup.
// groups/main itself is written last: until it's there, the app and the alerts job don't see the group, and running
// this again starts over. Once it's there, running this does nothing.
// The logs are public, so it only ever prints counts and collection names.
import admin from 'firebase-admin';

const GROUP = 'main';
const TO_GROUP = ['members', 'access', 'invites', 'linkInvites', 'requests', 'feedback', 'alertState'];
const ROUND_PARTS = ['signups', 'maybes', 'outs', 'cards', 'scores'];
const STAYS = ['courseMaps', 'myHoles', 'pushDevices', 'serverOnly']; // already kept by course or by person
const NEW = ['groups', 'people', 'courseLibrary'];
// What every group shares about a course. Anything else on it (the notes, or that it's off the list) is the group's own.
const SHARED = ['name', 'address', 'phone', 'website', 'lat', 'lng', 'og', 'placeId'];
const RULES_WAIT = Number(process.env.RULES_WAIT ?? 90) * 1000;

class Stop extends Error {}
admin.initializeApp({ projectId: process.env.PROJECT || 'golf-group-d0f21' });
const db = admin.firestore();
const group = db.doc('groups/' + GROUP);

// What the new layout should hold, as path -> data, worked out from the old layout.
async function plan() {
  const names = (await db.listCollections()).map((c) => c.id);
  const strange = names.filter((n) => ![...TO_GROUP, ...STAYS, ...NEW, 'settings', 'courses', 'rounds'].includes(n));
  if (strange.length) throw new Stop('Found collections this move does not know about: ' + strange.join(', '));
  const out = new Map(), g = group.path + '/';
  const settings = await db.collection('settings').get();
  if (settings.size !== 1 || settings.docs[0].id !== 'app') throw new Stop('Expected exactly one settings record.');
  const root = settings.docs[0].data();
  if (!Array.isArray(root.organizers) || !root.organizers.length) throw new Stop('The settings list no admins.');
  const people = new Set();
  for (const name of TO_GROUP) for (const d of (await db.collection(name).get()).docs) {
    out.set(g + d.ref.path, d.data());
    if ((name === 'members' && !d.id.startsWith('m_')) || name === 'access') people.add(d.id); // m_ is a golfer without a login
  }
  for (const uid of people) out.set('people/' + uid, { group: GROUP, groups: [GROUP] });
  for (const d of (await db.collection('courses').get()).docs) {
    const shared = { group: GROUP }, own = {};
    for (const [k, v] of Object.entries(d.data())) (SHARED.includes(k) ? shared : own)[k] = v;
    out.set('courseLibrary/' + d.id, shared);
    out.set(g + d.ref.path, own);
  }
  // listDocuments also finds rounds that were deleted but still have sign-ups or scores under them.
  for (const ref of await db.collection('rounds').listDocuments()) {
    const d = await ref.get();
    if (d.exists) out.set(g + ref.path, d.data());
    for (const part of await ref.listCollections()) {
      if (!ROUND_PARTS.includes(part.id)) throw new Stop('Found something this move does not know about inside a round: ' + part.id);
      for (const x of (await part.get()).docs) out.set(g + x.ref.path, x.data());
    }
  }
  return { out, root };
}
// What the new layout holds now.
async function current() {
  const have = new Map();
  const add = async (col) => (await col.get()).forEach((d) => have.set(d.ref.path, d.data()));
  for (const col of await group.listCollections()) {
    if (col.id !== 'rounds') { await add(col); continue; }
    for (const ref of await col.listDocuments()) {
      const d = await ref.get(); if (d.exists) have.set(ref.path, d.data());
      for (const part of await ref.listCollections()) await add(part);
    }
  }
  await add(db.collection('people')); await add(db.collection('courseLibrary'));
  return have;
}
// The same data always gives the same text, with times kept to the nanosecond.
function text(v) {
  if (v instanceof admin.firestore.Timestamp) return 'time ' + v.seconds + '.' + v.nanoseconds;
  if (Array.isArray(v)) return '[' + v.map(text).join() + ']';
  if (v && typeof v === 'object') {
    if (Object.getPrototypeOf(v) !== Object.prototype) throw new Stop('Found a kind of value this move does not know about.');
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + text(v[k])).join() + '}';
  }
  return JSON.stringify(v);
}
function counts(paths) {
  const n = {};
  for (const p of paths) { const kind = p.split('/').filter((_, i) => i % 2 === 0).join('/'); n[kind] = (n[kind] || 0) + 1; }
  return Object.entries(n).sort().map(([k, v]) => '  ' + k + ': ' + v).join('\n');
}

async function main() {
  if ((await group.get()).exists) { console.log('Already moved. Nothing to do.'); return; }
  const first = await plan();
  for (const v of [first.root, ...first.out.values()]) text(v);
  if (process.argv[2] === 'check') { console.log('Ready to move. Nothing was written.\n' + counts(first.out.keys())); return; }

  // The new rules lock the old data, but Firebase can take a minute to use them everywhere.
  await new Promise((done) => setTimeout(done, RULES_WAIT));
  for (let attempt = 1; ; attempt++) {
    const { out, root } = await plan();
    const before = await current(), w = db.bulkWriter();
    const saves = [];
    for (const [path, data] of out) if (!before.has(path) || text(before.get(path)) !== text(data)) saves.push(w.set(db.doc(path), data));
    for (const path of before.keys()) if (!out.has(path)) saves.push(w.delete(db.doc(path)));
    const saved = Promise.all(saves);
    await Promise.all([w.close(), saved]);
    // Read both sides again: every record has to be there, the same, with nothing extra.
    const [again, have] = [await plan(), await current()];
    const wrong = [...again.out].filter(([p, d]) => !have.has(p) || text(have.get(p)) !== text(d)).length + [...have.keys()].filter((p) => !again.out.has(p)).length;
    if (!wrong && text(again.root) === text(root)) {
      await group.create(root);
      if (text((await group.get()).data()) !== text(root)) { await group.delete(); throw new Stop('The group settings did not copy correctly.'); }
      console.log('Moved, and every copy matches its original.\n' + counts(have.keys()));
      return;
    }
    if (attempt === 3) throw new Stop(wrong + ' records still did not match after 3 tries.');
    console.log(wrong + ' records changed while copying. Trying again.');
  }
}
main().then(() => process.exit(0), (e) => {
  // Firebase's own messages can have names or emails in them, so only their code is printed.
  console.error('Stopped: ' + (e instanceof Stop ? e.message : 'error ' + (e?.code ?? e?.name)));
  process.exit(1);
});
