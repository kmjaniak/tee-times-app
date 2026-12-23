// Rehearses scripts/move-to-groups.mjs and the alerts job on made-up data. Delete together with the move.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import admin from 'firebase-admin';

const PROJECT = 'demo-move', HOST = '127.0.0.1:8080';
process.env.FIRESTORE_EMULATOR_HOST = HOST;
admin.initializeApp({ projectId: PROJECT });
const db = admin.firestore(), T = admin.firestore.Timestamp;
const run = (file, args = [], env = {}) => {
  try { return { ok: true, out: execFileSync('node', [new URL('../scripts/' + file, import.meta.url).pathname, ...args], { env: { ...process.env, PROJECT, RULES_WAIT: '0', ...env }, encoding: 'utf8', stdio: 'pipe' }) }; }
  catch (e) { return { ok: false, out: e.stdout + e.stderr }; }
};
const wipe = (project = PROJECT) => fetch('http://' + HOST + '/emulator/v1/projects/' + project + '/databases/(default)/documents', { method: 'DELETE' });
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
// The alert keys are made up for this test and used nowhere else.
const OLD = {
  'settings/app': { groupName: 'Saturday', organizers: ['pat@x.com'], roundOrganizers: ['u2'], former: { u9: { name: 'Gone' } }, bestBall: [{ from: '2026-01-01', pct: 75 }] },
  'members/u1': { name: 'Pat', email: 'pat@x.com', phone: '555-0100', handicap: 12.4, favorites: ['c1'], tees: { c1: 'white|male' }, seen: new T(1790000000, 123456000) },
  'members/u2': { name: 'Sam', email: 'sam@x.com' }, 'members/m_abc': { name: 'No Phone', partner: null },
  'access/u1': { via: 'invite' }, 'access/u3': { via: 'link', code: 'x' }, 'invites/new@x.com': { name: 'New' }, 'linkInvites/code123': { name: 'Tex', phone: '555' },
  'requests/u8': { name: 'Asker', email: 'a@x.com' }, 'feedback/f1': { uid: 'u1', text: 'hi', kind: 'bug', at: T.now(), issue: 4 },
  'courses/c1': { name: 'Raven', address: '1 Main', notes: 'Gate code 1234', og: { par: 72, tees: [{ name: 'White', rating: 70.1 }], scorecard: [] }, lat: 1.5, lng: 2, placeId: 'p', phone: '', website: '' },
  'courses/c2': { name: 'Old Oak', hidden: true, lat: null }, 'courseMaps/c1': { data: '{}' }, 'myHoles/u1_c1': { uid: 'u1', notes: { 7: 'left' } },
  'pushDevices/d1': { uid: 'u2', sub: { endpoint: 'https://push.example.com/1' } }, 'serverOnly/vapid': { publicKey: 'BAPHWDLOYuytfIm_dNcl85vy-5lbYd1dZBzxwqQ0wglpr-G144r_jV1aDYdYFR5EfeajcTlA5ghYTz8USU3e--s', privateKey: 'RMsLY5j_H3FW7kTUMUOFEuaDiH74yXvtZO_idF-PH9U' },
  'rounds/r1': { date: day(3), courseId: 'c1', teeTimes: ['08:00'], createdBy: 'u1', deadline: T.now(), pairings: { published: false, groups: [{ time: '08:00', players: ['u1', 'm_abc'] }] } },
  'rounds/r1/signups/u1': { createdAt: T.now() }, 'rounds/r1/signups/guest_1': { createdAt: T.now(), name: 'Pal', host: 'u1' }, 'rounds/r1/maybes/u2': { createdAt: T.now() },
  'rounds/r0': { date: '2026-06-01', courseId: 'c2', teeTimes: ['08:00'], createdBy: 'u1' }, 'rounds/r0/cards/u1': { holes: { 1: 4, 2: 5 }, up: { 2: true } }, 'rounds/r0/scores/u1': { gross: 88, hcp: 12.4 }, 'rounds/r0/outs/u2': { createdAt: T.now() },
  'rounds/deleted/scores/u2': { gross: 91 }, 'alertState/_meta': { lastRun: 1 }, 'alertState/r1': { playing: ['u1'], waiting: [], times: {}, pairingsAt: 0, reminded: false },
};
const all = async () => { const out = {}; const walk = async (cols) => { for (const c of cols) for (const ref of await c.listDocuments()) { const d = await ref.get(); if (d.exists) out[ref.path] = d.data(); await walk(await ref.listCollections()); } }; await walk(await db.listCollections()); return out; };
before(async () => { await wipe(); for (const [p, d] of Object.entries(OLD)) await db.doc(p).set(d); });

test('the move', async (t) => {
  const start = await all();
  assert.equal(Object.keys(start).length, Object.keys(OLD).length);
  await t.test('check writes nothing', async () => { const r = run('move-to-groups.mjs', ['check']); assert.ok(r.ok, r.out); assert.deepEqual(await all(), start); });
  await t.test('the rehearsal on a copy works, and leaves the real data alone', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'copy-')), 'copy.json'), there = { PROJECT: 'demo-copy' };
    await wipe('demo-copy');
    for (const [script, args, env] of [['../tests/rehearse.mjs', ['save', file]], ['../tests/rehearse.mjs', ['load', file], there], ['move-to-groups.mjs', [], there], ['../tests/rehearse.mjs', ['same', file], there]]) { const r = run(script, args, env); assert.ok(r.ok, r.out); assert.ok(!/Pat|x\.com|555/.test(r.out)); }
    assert.deepEqual(await all(), start);
  });
  await t.test('it stops, without the group appearing, when it finds something it does not know', async () => {
    await db.doc('surprise/x').set({}); assert.ok(!run('move-to-groups.mjs').ok); assert.ok(!(await db.doc('groups/main').get()).exists); await db.doc('surprise/x').delete();
  });
  await t.test('before the move the alerts job does nothing', async () => { const r = run('alerts.mjs', [], { DRY_RUN: '1' }); assert.ok(r.ok, r.out); assert.deepEqual(await all(), start); });
  await t.test('everything is copied, originals untouched, leftovers of a stopped try cleaned up', async () => {
    await db.doc('groups/main/members/leftover').set({ name: 'x' }); await db.doc('groups/main/members/u1').set({ name: 'half' });
    const r = run('move-to-groups.mjs'); assert.ok(r.ok, r.out);
    for (const secret of ['Pat', 'x.com', '555', 'u1']) assert.ok(!r.out.includes(secret), 'the log shows ' + secret);
    const now = await all();
    for (const [p, d] of Object.entries(start)) assert.deepEqual(now[p], d, p); // the originals
    const want = { ...start, 'groups/main': start['settings/app'], 'courseLibrary/c2': { name: 'Old Oak', lat: null, group: 'main' }, 'groups/main/courses/c1': { notes: 'Gate code 1234' }, 'groups/main/courses/c2': { hidden: true } };
    const { notes, ...facts } = start['courses/c1']; want['courseLibrary/c1'] = { ...facts, group: 'main' };
    for (const u of ['u1', 'u2', 'u3']) want['people/' + u] = { group: 'main', groups: ['main'] };
    for (const [p, d] of Object.entries(start)) if (!/^(settings|courses|courseMaps|myHoles|pushDevices|serverOnly)\//.test(p)) want['groups/main/' + p] = d;
    assert.deepEqual(now, want);
  });
  await t.test('running it again changes nothing, even after the app has been used', async () => {
    await db.doc('groups/main/members/u1').update({ handicap: 11 }); const now = await all();
    const r = run('move-to-groups.mjs'); assert.ok(r.ok && /Already moved/.test(r.out)); assert.deepEqual(await all(), now);
  });
  await t.test('the alerts job keeps two groups apart and does not repeat old news', async () => {
    await db.doc('groups/other').set({ groupName: 'Other', organizers: ['z@x.com'] }); await db.doc('groups/other/members/z1').set({ name: 'Zed' }); await db.doc('pushDevices/dz').set({ uid: 'z1', sub: { endpoint: 'https://push.example.com/2' } });
    let r = run('alerts.mjs', [], { DRY_RUN: '1' }); assert.ok(r.ok, r.out); assert.ok(!r.out.includes('[dry run]'), r.out); assert.match(r.out, /First run/);
    await db.doc('groups/main/rounds/r2').set({ date: day(5), courseId: 'c1', teeTimes: ['08:00'], createdBy: 'u1' });
    r = run('alerts.mjs', [], { DRY_RUN: '1' }); assert.ok(r.ok, r.out);
    assert.deepEqual(r.out.split('\n').filter((l) => l.startsWith('[dry run]')).map((l) => l.replace(/round: .* at/, 'round: DAY at')), ['[dry run] u2 New round: DAY at Raven. Open the app to sign up.']);
  });
});
