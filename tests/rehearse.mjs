// Rehearses the move on a copy of the real data, on a pretend database (see .github/workflows/pages.yml).
//   node rehearse.mjs save copy.json   reads the live database into a file; writes nothing to it
//   node rehearse.mjs load copy.json   puts that copy in the pretend database (the emulator)
//   node rehearse.mjs same copy.json   after the move there, checks the originals in it are untouched
// The logs are public, so it prints counts only. The file stays on the machine running this, which is wiped after.
import { readFileSync, writeFileSync } from 'node:fs';
import admin from 'firebase-admin';

const [, , mode, file] = process.argv;
const emulator = !!process.env.FIRESTORE_EMULATOR_HOST;
if (mode !== 'save' && !emulator) { console.error('Only save may use the live database.'); process.exit(1); }
admin.initializeApp({ projectId: process.env.PROJECT || 'golf-group-d0f21' });
const db = admin.firestore(), { Timestamp } = admin.firestore;
const pack = (v) => v instanceof Timestamp ? { $time: [v.seconds, v.nanoseconds] } : Array.isArray(v) ? v.map(pack) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, pack(v[k])])) : v;
const unpack = (v) => Array.isArray(v) ? v.map(unpack) : v && typeof v === 'object' ? (v.$time ? new Timestamp(...v.$time) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unpack(x)]))) : v;
async function readAll(skip = []) {
  const out = {};
  const walk = (cols) => Promise.all(cols.map(async (c) => {
    if (skip.includes(c.id)) return;
    for (const ref of await c.listDocuments()) { const d = await ref.get(); if (d.exists) out[ref.path] = pack(d.data()); if (c.id === 'rounds') await walk(await ref.listCollections()); }
  }));
  await walk(await db.listCollections());
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}
try {
  if (mode === 'save') { const all = await readAll(['serverOnly']); writeFileSync(file, JSON.stringify(all), { mode: 0o600 }); console.log('Copied ' + Object.keys(all).length + ' records to rehearse with.'); }
  else if (mode === 'load') { const w = db.bulkWriter(), all = Object.entries(JSON.parse(readFileSync(file, 'utf8'))); const saves = all.map(([p, d]) => w.set(db.doc(p), unpack(d))); await Promise.all([w.close(), ...saves]); console.log('Loaded ' + all.length + ' records.'); }
  else if (mode === 'same') {
    if (JSON.stringify(await readAll(['groups', 'people', 'courseLibrary'])) !== readFileSync(file, 'utf8')) { console.error('The rehearsal changed an original.'); process.exit(1); }
    console.log('The originals are untouched.');
  } else process.exit(1);
  process.exit(0);
} catch (e) { console.error('Stopped: error ' + (e?.code ?? e?.name)); process.exit(1); }
