// Celebrations: birdies and better as they're entered, the winner's moment when a round is over, and the
// picture of the results for the group text.
import { goodHole } from '../logic.js';
import { flyPast, loadBird, soarIn } from './birds.js';
import { avatar, courseName, fmtDay, firstOf, h, initialsOf, nowIs, S, sheet, toast, todayStr } from './core.js';
import { roundState } from './data.js';
import { go } from './render.js';
import { roundForScores } from './scores.js';
import { holesOf, lastScoreIn, pickedUp, toParText, winnerOf } from './live.js';

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const names = (uids) => { const n = uids.map(firstOf); return n.length > 1 ? n.slice(0, -1).join(', ') + ' and ' + n[n.length - 1] : n[0]; };

// ---------- Confetti ----------
const COLORS = ['#E0B65A', '#F6E3AE', '#FFFFFF', '#5FBF8A', '#FF7A59', '#7FB8F0'];
// Paper falling for a few seconds, drawn over el. n is how many pieces; burst shoots them up from the middle first.
function confetti(el, n, burst) {
  if (calm()) return;
  const c = h('canvas', { class: 'confetti', 'aria-hidden': 'true' }), g = c.getContext('2d');
  el.append(c);
  const W = c.clientWidth, H = c.clientHeight, dpr = Math.min(2, devicePixelRatio || 1), rnd = (a, b) => a + Math.random() * (b - a);
  c.width = W * dpr; c.height = H * dpr; g.scale(dpr, dpr);
  const bits = Array.from({ length: n }, () => ({ color: COLORS[Math.floor(rnd(0, COLORS.length))], w: rnd(6, 11), l: rnd(9, 16), turn: rnd(0, 6), spin: rnd(-7, 7), sway: rnd(0, 6),
    ...(burst ? { x: W / 2, y: H * 0.45, vx: rnd(-330, 330), vy: rnd(-620, -160) } : { x: rnd(0, W), y: rnd(-H * 0.9, -20), vx: rnd(-25, 25), vy: rnd(90, 200) }) }));
  let last = performance.now();
  const step = (now) => {
    if (!c.isConnected) return;
    const dt = Math.min(0.04, (now - last) / 1000); last = now;
    g.clearRect(0, 0, W, H);
    let left = false;
    for (const b of bits) {
      b.vy = Math.min(burst ? 330 : 240, b.vy + 620 * dt); b.vx *= 1 - dt; b.turn += b.spin * dt; b.sway += 3 * dt;
      b.x += (b.vx + Math.sin(b.sway) * 28) * dt; b.y += b.vy * dt;
      if (b.y > H + 20) continue;
      left = true;
      g.save(); g.translate(b.x, b.y); g.rotate(b.turn); g.scale(1, Math.cos(b.turn * 1.7)); g.fillStyle = b.color; g.fillRect(-b.w / 2, -b.l / 2, b.w, b.l); g.restore();
    }
    if (left) requestAnimationFrame(step); else c.remove();
  };
  requestAnimationFrame(step);
}

// ---------- Birdies and better ----------
// Scores are typed with + and −, so a birdie can be on its way to an eagle or just a slip. Wait until the number
// has stopped changing, and celebrate each one once.
const GOOD = { birdie: ['Birdie!'], eagle: ['Eagle!'], albatross: ['Albatross!'], ace: ['Hole-in-one!', '⛳'] };
const settling = {}, cheered = new Set(), line = [];
export function cheerHole(rid, uid, hole) {
  const key = [rid, uid, hole.n].join('|');
  clearTimeout(settling[key]);
  const soon = goodHole(holesOf(rid, uid)[hole.n], hole.par);
  if (soon && soon !== 'ace') loadBird(soon === 'birdie' ? 'bluebird' : 'eagle').catch(() => {});
  settling[key] = setTimeout(() => {
    delete settling[key];
    if (!S.user) return;
    const v = holesOf(rid, uid)[hole.n], kind = goodHole(v, hole.par);
    if (!kind || pickedUp(rid, uid)[hole.n] || cheered.has(key + '|' + v)) return;
    cheered.add(key + '|' + v);
    line.push([kind, uid, hole]);
    if (line.length === 1) nextCheer();
  }, 1100);
}
function nextCheer() {
  if (!line.length) return;
  const [kind, uid, hole] = line[0], big = kind !== 'birdie';
  (big ? bigCheer : smallCheer)(kind, uid, hole, () => { line.shift(); nextCheer(); });
}
// A birdie: a bird flies past and the next score can be entered meanwhile.
function smallCheer(kind, uid, hole, done) {
  const [title] = GOOD[kind];
  const el = h('div', { class: 'cheer small-cheer', role: 'status' });
  document.body.append(el);
  confetti(el, 60, true);
  el.append(h('div', { class: 'cheerpill' }, h('b', null, title), h('span', null, firstOf(uid) + ' on hole ' + hole.n)));
  if (!calm()) flyPast(el);
  setTimeout(() => { el.remove(); done(); }, 2600);
}
// An eagle or a hole-in-one takes over the screen until it's tapped, or for a few seconds.
function bigCheer(kind, uid, hole, done) {
  const [title, icon] = GOOD[kind], spot = icon ? null : h('div', { class: 'eaglespot' });
  const d = dialog(title, 'bigcheer', [spot || h('div', { class: 'cheericon drop', 'aria-hidden': 'true' }, icon),
    h('div', { class: 'cheertitle', tabindex: '-1' }, title), avatar(uid, 'lg'),
    h('div', { class: 'cheersub' }, firstOf(uid) + ' on hole ' + hole.n + (hole.par ? ', a par ' + hole.par : '')),
    h('button', { class: 'btn cheerbtn' }, 'Keep playing')], () => { clearTimeout(timer); done(); });
  d.el.addEventListener('click', d.close);
  const timer = setTimeout(d.close, kind === 'ace' ? 9000 : 6000);
  confetti(d.el, kind === 'ace' ? 260 : 160, true);
  if (kind === 'ace') confetti(d.el, 200);
  if (spot) soarIn(d.el, spot, calm());
}
// A full-screen message. It has the menus' class too, so the phone's Back closes it the same way.
function dialog(label, cls, kids, onClose) {
  const opener = document.activeElement;
  let open = true;
  const close = () => { if (!open) return; open = false; el.remove(); document.removeEventListener('keydown', onKey); if (opener?.isConnected) opener.focus({ preventScroll: true }); onClose?.(); };
  const onKey = (e) => { if (e.key === 'Escape' && el === [...document.querySelectorAll('.sheet-bg')].pop()) close(); };
  const el = h('div', { class: 'sheet-bg cheer ' + cls, role: 'dialog', 'aria-modal': 'true', 'aria-label': label }, h('div', { class: 'cheerbody' }, kids));
  document.body.append(el);
  document.addEventListener('keydown', onKey);
  el.querySelector('.cheertitle').focus({ preventScroll: true });
  return { el, close };
}

// ---------- The winner's moment ----------
const WAIT = 8000;
export const winTitle = (w) => (w.win.length > 1 ? "It's a tie!" : w.mine ? (w.teams ? 'Your foursome won!' : 'You won!') : names(w.win[0].uids) + (w.win[0].uids.length > 1 ? ' win!' : ' wins!'));
export const winScore = (w) => (w.win[0].toPar != null ? toParText(w.win[0].toPar) + '\u00a0(' + w.win[0].score + ')' : String(w.win[0].score));
const winMargin = (w) => (w.win.length > 1 ? 'Tied at ' + winScore(w) : winScore(w) + (w.by ? ', won by ' + w.by : ''));
// The other things worth a mention: [label, text].
export function winExtras(w) {
  return [w.low ? ['Low round', names(w.low.uids) + ',\u00a0' + w.low.gross] : null,
    ...w.special.map((x) => [GOOD[x.kind][0].replace('!', ''), firstOf(x.u) + ' on hole ' + x.n]),
    w.birdies.length ? ['Birdies', w.birdies.map((x) => firstOf(x.u) + ' ' + x.n).join(', ')] : null,
    w.net ? ['With handicaps', w.net.map((x) => names(x.uids)).join(' tied with ') + (w.net[0].toPar != null ? ',\u00a0' + toParText(w.net[0].toPar) : '')] : null].filter(Boolean);
}
const extrasList = (w) => winExtras(w).map(([k, v]) => h('div', { class: 'sumline' }, h('span', { class: 'muted' }, k), h('b', null, v)));
const shareBtn = (w, cls) => h('button', { class: cls, onClick: (e) => { e.stopPropagation(); shareResults(w); } }, 'Share the results');

// The top of the leaderboard once a round is over. own is how you did, in words.
export function winnerCard(w, own) {
  return h('div', { class: 'card wincard', role: 'status' },
    h('div', { class: 'winhead' }, h('span', { class: 'wincup', 'aria-hidden': 'true' }, '🏆'),
      h('div', { class: 'grow' }, h('div', { class: 'big' }, winTitle(w)), h('div', { class: 'muted' }, (w.mine || w.win.length > 1 ? w.win.map((x) => names(x.uids)).join(' · ') + '. ' : '') + winMargin(w)))),
    own ? h('div', null, own) : null,
    extrasList(w),
    shareBtn(w, 'btn'));
}
function showWinner(w) {
  makePicture(w).catch(() => {}); // so sharing it is instant
  const faces = w.win.length === 1 ? h('div', { class: 'winfaces' }, w.win[0].uids.map((u) => avatar(u, 'lg'))) : null;
  const d = dialog(winTitle(w), 'winner', [h('div', { class: 'cheericon drop', 'aria-hidden': 'true' }, '🏆'),
    h('div', { class: 'cheertitle', tabindex: '-1' }, winTitle(w)), faces,
    h('div', { class: 'cheersub' }, w.mine || w.win.length > 1 ? w.win.map((x) => names(x.uids)).join(' · ') : null, h('div', null, winMargin(w))),
    winExtras(w).length ? h('div', { class: 'card winextras' }, extrasList(w)) : null,
    shareBtn(w, 'btn cheerbtn'),
    S.screen === 'live' ? null : h('button', { class: 'btn cheerghost', onClick: () => { d.close(); go('live', { id: w.r.id }); } }, 'See the leaderboard'),
    h('button', { class: 'btn cheerghost', onClick: () => d.close() }, 'Close')]);
  confetti(d.el, 240);
}
// Every phone in the round shows the winner once, the first time it's on the home screen, the round or its leaderboard
// with the round over. Never over the score screens, where the last hole may still be changing. When the last score
// just came in from another phone, it waits a moment in case it's corrected.
let timer = null, waitingFor = null;
const winKey = (w) => 'cheered:' + w.r.id, winners = (w) => w.win.map((x) => x.uids.join()).join('|');
export function cheerWinner() {
  const w = toCheer();
  if (!w) { clearTimeout(timer); waitingFor = null; return; }
  const sig = w.r.id + JSON.stringify([w.win, w.low, w.birdies]);
  if (sig === waitingFor) return;
  clearTimeout(timer); waitingFor = sig;
  const { at, mine } = lastScoreIn(w.r.id);
  timer = setTimeout(() => {
    waitingFor = null;
    const now = toCheer();
    if (!now) return;
    localStorage.setItem(winKey(now), winners(now));
    showWinner(now);
  }, mine ? 900 : Math.max(900, Math.min(WAIT, WAIT - (Date.now() - at))));
}
function toCheer() {
  if (!S.user || !S.roundsLoaded || document.querySelector('.sheet-bg')) return null;
  const id = S.screen === 'rounds' ? S.rounds.find((r) => r.date === todayStr() && roundState(r).inRound)?.id : ['round', 'live'].includes(S.screen) ? S.params.id : null;
  const info = id && S.cards[id] ? roundForScores(id) : null;
  if (!info || Date.now() - new Date(info.r.date + 'T12:00') > 8 * 864e5) return null;
  const w = winnerOf(info.r, info.st);
  return w && localStorage.getItem(winKey(w)) !== winners(w) ? w : null;
}

// ---------- The results picture ----------
const FONT = '"Libre Franklin", -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif';
let made = { sig: null, file: null };
function makePicture(w) {
  const sig = JSON.stringify({ ...w, r: w.r.id });
  if (made.sig !== sig) { made = { sig, file: drawPicture(w) }; made.file.catch(() => { made = { sig: null, file: null }; }); }
  return made.file;
}
async function drawPicture(w) {
  const W = 1080, pad = 72, c = document.createElement('canvas'); c.width = W; c.height = 4000;
  const g = c.getContext('2d');
  const font = (px, weight = 400) => { g.font = weight + ' ' + px + 'px ' + FONT; };
  // Text that wraps between words, at most maxLines, ending in … if it's cut. Returns where the next line would go.
  const text = (s, x, y, max, lh, align = 'center', maxLines = 3) => {
    const lines = [''];
    for (const word of String(s).split(' ')) { const t = (lines[lines.length - 1] + ' ' + word).trim(); if (g.measureText(t).width <= max || !lines[lines.length - 1]) lines[lines.length - 1] = t; else lines.push(word); }
    const cut = lines.slice(0, maxLines);
    cut.forEach((l, i) => { if ((i === maxLines - 1 && lines.length > maxLines) || g.measureText(l).width > max) { while (l && g.measureText(l + '…').width > max) l = l.slice(0, -1); cut[i] = l.trim() + '…'; } });
    g.textAlign = align; cut.forEach((l, i) => g.fillText(l, x, y + i * lh));
    return y + cut.length * lh;
  };
  const circle = async (u, x, y, r) => {
    const src = S.members[nowIs(u)]?.photo;
    g.save(); g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = '#E4F0D8'; g.fill(); g.clip();
    const img = src ? await new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = src; }) : null;
    if (img) g.drawImage(img, x - r, y - r, r * 2, r * 2);
    else { g.fillStyle = '#1D6A3C'; font(r * 0.8, 700); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(initialsOf(u), x, y + r * 0.04); }
    g.restore();
    g.beginPath(); g.arc(x, y, r, 0, 7); g.lineWidth = 6; g.strokeStyle = '#E0B65A'; g.stroke();
  };
  g.textBaseline = 'alphabetic';
  g.fillStyle = '#C6E3B4'; font(38, 500);
  let y = text(fmtDay(w.r.date, { weekday: 'long', month: 'long', day: 'numeric' }), W / 2, 110, W - pad * 2, 50);
  g.fillStyle = '#fff'; font(54, 700); y = text(courseName(w.r.courseId), W / 2, y + 16, W - pad * 2, 64, 'center', 2);
  font(130); g.textAlign = 'center'; g.fillText('🏆', W / 2, y + 90); y += 130;
  const uids = w.win.length === 1 ? w.win[0].uids : [];
  if (uids.length) { const r = 82, gap = 188; for (let i = 0; i < uids.length; i++) await circle(uids[i], W / 2 + (i - (uids.length - 1) / 2) * gap, y + r, r); y += r * 2 + 88; } else y += 60;
  g.fillStyle = '#fff'; font(68, 700);
  y = text(w.win.length > 1 ? "It's a tie!" : names(uids) + (uids.length > 1 ? ' win' : ' wins'), W / 2, y, W - pad * 2, 78);
  g.fillStyle = '#F0CE85'; font(46, 600); y = text(winMargin(w), W / 2, y, W - pad * 2, 56) + 4;
  // Everyone's place, then the extras, on one white card.
  const rows = w.table.slice(0, 10), extras = winExtras(w), top = y, x0 = pad - 16, x1 = W - pad + 16, rowH = 86;
  const paint = (draw) => {
    let at = top + 34;
    if (draw) g.fillStyle = '#5F6A64';
    font(32, 600); if (draw) { g.textAlign = 'left'; g.fillText(w.teams ? 'Best ball' : 'Scores', x0 + 40, at + 34); } at += 56;
    for (const x of rows) {
      if (draw) {
        g.fillStyle = '#EEECE6'; g.fillRect(x0 + 40, at, x1 - x0 - 80, 2);
        g.fillStyle = '#101814'; font(40, 700); g.textAlign = 'left'; g.fillText(x.place, x0 + 40, at + 57);
        g.textAlign = 'right'; g.fillText(x.toPar != null ? toParText(x.toPar) : x.score, x1 - 40, at + 57);
        if (x.toPar != null) { g.fillStyle = '#5F6A64'; font(34); g.fillText(x.score, x1 - 150, at + 57); }
        g.fillStyle = '#101814'; font(40, x.pos === 1 ? 700 : 500); text(x.uids.map(firstOf).join(', '), x0 + 130, at + 57, x1 - x0 - 130 - 250, 44, 'left', 1);
      }
      at += rowH;
    }
    if (extras.length) at += 6;
    for (const [k, v] of extras) {
      if (draw) { g.fillStyle = '#EEECE6'; g.fillRect(x0 + 40, at, x1 - x0 - 80, 2); g.fillStyle = '#5F6A64'; }
      font(34, 500); if (draw) { g.textAlign = 'left'; g.fillText(k, x0 + 40, at + 52); g.fillStyle = '#1D6A3C'; }
      font(36, 700);
      const max = x1 - x0 - 80 - 300;
      if (!draw) g.fillStyle = 'transparent';
      at = text(v, x1 - 40, at + 52, max, 46, 'right', 2) - 46 + 26;
    }
    return at + 18;
  };
  const bottom = paint(false);
  g.fillStyle = '#fff'; g.beginPath(); g.roundRect(x0, top, x1 - x0, bottom - top, 40); g.fill();
  paint(true);
  g.fillStyle = '#C6E3B4'; font(34, 500); text(S.settings.groupName || 'Our golf group', W / 2, bottom + 74, W - pad * 2, 40, 'center', 1);
  // The finished picture: just as tall as what's on it, on green with a little confetti.
  const out = document.createElement('canvas'); out.width = W; out.height = Math.ceil(bottom + 120);
  const o = out.getContext('2d');
  o.fillStyle = '#12402C'; o.fillRect(0, 0, W, out.height);
  for (let i = 0; i < 70; i++) { // the same scatter every time, kept to the top
    const a = (i * 0.618) % 1, b = (i * 0.381 + 0.13) % 1;
    o.save(); o.globalAlpha = 0.75 - b * 0.55; o.translate(a * W, b * 620); o.rotate(i * 1.9); o.fillStyle = COLORS[i % COLORS.length]; if (Math.abs(a - 0.5) > 0.33 || b < 0.08) o.fillRect(-7, -11, 14, 22); o.restore();
  }
  o.drawImage(c, 0, 0);
  const blob = await new Promise((ok, no) => out.toBlob((b) => (b ? ok(b) : no(new Error('no picture'))), 'image/png'));
  return new File([blob], 'golf-results-' + w.r.date + '.png', { type: 'image/png' });
}
// Opens the phone's share menu with the picture, so it can go straight to the group text. Where that isn't
// possible (most computers), shows the picture with a way to save it.
async function shareResults(w) {
  let file;
  try { file = await makePicture(w); } catch (e) { console.error(e); toast("Couldn't make the picture. Please try again."); return; }
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e?.name === 'AbortError') return; console.error(e); }
  }
  const url = URL.createObjectURL(file);
  sheet('Results picture', [], [h('img', { class: 'resultpic', src: url, alt: winTitle(w) + ' ' + winMargin(w) }),
    h('a', { class: 'btn', style: 'text-align:center;text-decoration:none', href: url, download: file.name }, 'Save the picture')]);
}
