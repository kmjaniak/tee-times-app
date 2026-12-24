// Satellite hole view with GPS yardages (Mapbox tiles).
import { h, S, svgIcon, toast } from './core.js';
import { render } from './render.js';
import { holeLength, svgEl } from './holes.js';

// ---------- Satellite hole view ----------
// With a Mapbox key (pasted by an admin in the group's Settings, kept in the database), each hole is shown
// on satellite photos, turned so the tee is at the bottom and the green at the top, with pinch zoom and drag.
// Our OpenStreetMap hole data is drawn on top. With GPS on and you near the hole, it shows yards from where
// you stand to the front, middle and back of the green. Elevation (free, from Open-Meteo) says if it plays uphill.
const TILE_Z = 17;
const mercX = (lng, z) => (lng + 180) / 360 * 256 * 2 ** z;
const mercY = (lat, z) => { const s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 256 * 2 ** z; };
const metersBetween = ([a1, o1], [a2, o2]) => { const r = Math.PI / 180; return 6371000 * Math.hypot((a2 - a1) * r, (o2 - o1) * r * Math.cos(((a1 + a2) / 2) * r)); };
const YDS = 1.09361;
// The middle of the green: the green mapped nearest the end of the hole line, or the end of the line.
function greenOf(map, hole) {
  const end = hole.p[hole.p.length - 1];
  let best = null, bd = 60;
  for (const f of map.f) if (f.t === 'green') { const d = Math.min(...f.p.map((q) => metersBetween(q, end))); if (d < bd) { bd = d; best = f.p; } }
  const mid = best ? [best.reduce((t, q) => t + q[0], 0) / best.length, best.reduce((t, q) => t + q[1], 0) / best.length] : end;
  return { mid, poly: best };
}
// Front and back of the green, as seen from a spot: the green's nearest and farthest edge along the line of play.
function greenYards(from, g) {
  const mid = metersBetween(from, g.mid) * YDS;
  if (!g.poly) return { front: null, mid, back: null };
  const kx = Math.cos(from[0] * Math.PI / 180);
  const v = [(g.mid[1] - from[1]) * kx, g.mid[0] - from[0]], L = Math.hypot(v[0], v[1]) || 1;
  const along = g.poly.map((q) => (((q[1] - from[1]) * kx) * v[0] + (q[0] - from[0]) * v[1]) / L);
  const m = 111320 * YDS;
  return { front: Math.min(...along) * m, mid, back: Math.max(...along) * m };
}
// Uphill or downhill, tee to green, in yards. Looked up once per hole.
const elevCache = {};
function holeElevation(key, tee, green, done) {
  if (key in elevCache) return elevCache[key];
  elevCache[key] = undefined;
  fetch('https://api.open-meteo.com/v1/elevation?latitude=' + tee[0] + ',' + green[0] + '&longitude=' + tee[1] + ',' + green[1])
    .then((r) => r.json()).then((d) => { elevCache[key] = Array.isArray(d.elevation) ? (d.elevation[1] - d.elevation[0]) * YDS : null; done(); })
    .catch(() => { elevCache[key] = null; });
  return undefined;
}
const elevText = (dy) => dy == null ? '' : Math.abs(dy) < 2 ? 'Plays flat' : 'Plays ' + Math.round(Math.abs(dy)) + ' yds ' + (dy > 0 ? 'uphill' : 'downhill');
// GPS: one watch for the whole app. Once a golfer turns it on, this phone remembers: it starts by itself with the first
// scoring page or hole map, and stays on through every page until the app closes or they turn it off.
export function resumeGps() { if (localStorage.getItem('gps')) startGps(); }
function startGps() {
  if (S.gps.watch != null || !navigator.geolocation) return;
  S.gps.on = true; localStorage.setItem('gps', 'on');
  S.gps.watch = navigator.geolocation.watchPosition((p) => {
    S.gps.pos = [p.coords.latitude, p.coords.longitude]; S.gps.acc = p.coords.accuracy;
    S.gps.listeners.forEach((f) => f());
  }, (e) => {
    if (e.code !== 1) return; // no fix for a moment, like under trees: the watch keeps trying
    stopGps(); toast('Location is off for this app. Turn it on in Settings to see yards from where you are.'); render(true);
  },
  { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 });
}
function endWatch() { if (S.gps.watch != null) navigator.geolocation.clearWatch(S.gps.watch); S.gps.watch = null; }
function stopGps() { endWatch(); S.gps.on = false; S.gps.pos = null; localStorage.removeItem('gps'); }
// Back from the lock screen or another app, a phone can leave the old watch silent, and the last spot is out of date.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.gps.on) { endWatch(); S.gps.pos = null; S.gps.listeners.forEach((f) => f()); startGps(); } });

// card is the hole's length on the scorecard from your tees, { yards, tee }, or null.
export function satMap(map, hole, key, courseId, card) {
  const Z = TILE_Z;
  const g = greenOf(map, hole);
  const tee = hole.p[0];
  const ox = Math.floor(mercX(tee[1], Z) / 256) * 256 - 256 * 4, oy = Math.floor(mercY(tee[0], Z) / 256) * 256 - 256 * 4;
  const W = ([la, lo]) => [mercX(lo, Z) - ox, mercY(la, Z) - oy];
  const line = hole.p.map(W), gw = W(g.mid);
  const ang = -Math.atan2(gw[0] - line[0][0], -(gw[1] - line[0][1]));
  const cs = Math.cos(ang), sn = Math.sin(ang);
  const box = h('div', { class: 'satmap', role: 'img', 'aria-label': 'Satellite map of hole ' + hole.n });
  const world = h('div', { class: 'satworld' });
  const pins = h('div', { class: 'satpins' });
  box.append(world, pins);
  // Tiles around the hole (about 250 m beyond it on every side).
  const xs = line.map((q) => q[0]), ys = line.map((q) => q[1]);
  const pad = 256 * 1.2;
  const tx0 = Math.floor((Math.min(...xs) - pad) / 256), tx1 = Math.floor((Math.max(...xs) + pad) / 256);
  const ty0 = Math.floor((Math.min(...ys) - pad) / 256), ty1 = Math.floor((Math.max(...ys) + pad) / 256);
  // Mapbox's style tiles first (what a default public token is made for), then its older tile address.
  const tok = encodeURIComponent(key);
  const tileUrls = (x, y) => ['https://api.mapbox.com/styles/v1/mapbox/satellite-v9/tiles/256/' + Z + '/' + x + '/' + y + '@2x?access_token=' + tok,
    'https://api.mapbox.com/v4/mapbox.satellite/' + Z + '/' + x + '/' + y + '@2x.jpg90?access_token=' + tok];
  let loaded = 0, failed = 0, noted = false;
  const satNote = () => {
    if (noted || loaded) return; noted = true;
    const note = h('div', { class: 'satnote' }, "Satellite photos didn't load. Check the Mapbox token under Group, •••, Settings.");
    box.append(note);
    // Ask Mapbox why, so the message says what to fix.
    fetch(tileUrls(tx0 + ox / 256, ty0 + oy / 256)[0]).then(async (r) => {
      if (r.ok) return;
      let why = ''; try { why = (await r.json()).message || ''; } catch { /* not JSON */ }
      note.textContent = "Satellite photos didn't load" + (why ? ' (Mapbox says: ' + why + ')' : ' (error ' + r.status + ')') + '. Check the Mapbox token under Group, •••, Settings.';
    }).catch(() => { note.textContent = "Satellite photos didn't load. Check your connection, or the Mapbox token under Group, •••, Settings."; });
  };
  for (let tx = tx0; tx <= tx1; tx++) for (let ty = ty0; ty <= ty1; ty++) {
    const urls = tileUrls(tx + ox / 256, ty + oy / 256);
    let k = 0;
    const img = h('img', { class: 'sattile', alt: '', draggable: 'false', style: 'left:' + tx * 256 + 'px;top:' + ty * 256 + 'px', src: urls[0] });
    img.addEventListener('load', () => { img.style.visibility = ''; loaded++; const n = box.querySelector('.satnote'); if (n) n.remove(); });
    // Phones sometimes drop a few of the many photo requests at once, so retry each a few times, more slowly each time.
    let tries = 0;
    img.addEventListener('error', () => {
      if (++k < urls.length) { img.src = urls[k]; return; }
      if (tries < 3 && (loaded || tries < 1)) { tries++; k = 0; setTimeout(() => { if (img.isConnected) img.src = urls[0] + '&retry=' + tries; }, 800 * tries * tries); return; }
      img.style.visibility = 'hidden';
      if (++failed >= 3) satNote();
    });
    world.append(img);
  }
  // Outlines of greens, tees and bunkers, and the hole's line, drawn in the same coordinates.
  const svg = svgEl('svg', { class: 'satsvg', width: (tx1 + 1) * 256, height: (ty1 + 1) * 256 });
  for (const f of map.f) {
    if (!['green', 'tee', 'bunker'].includes(f.t)) continue;
    const pts = f.p.map(W);
    if (!pts.some(([x, y]) => x > tx0 * 256 && x < (tx1 + 1) * 256 && y > ty0 * 256 && y < (ty1 + 1) * 256)) continue;
    svg.append(svgEl('path', { d: 'M' + pts.map(([x, y]) => x.toFixed(1) + ' ' + y.toFixed(1)).join('L') + 'Z', class: 'so-' + f.t }));
  }
  const holeLine = svgEl('polyline', { class: 'so-line', points: line.map(([x, y]) => x.toFixed(1) + ',' + y.toFixed(1)).join(' ') });
  const shot = svgEl('line', { class: 'so-shot' }), walked = svgEl('line', { class: 'so-walked' });
  svg.append(holeLine, walked, shot);
  world.append(svg);
  // View: screen = translate + rotate(ang) * scale * world.
  const st = { s: 1, tx: 0, ty: 0 };
  const toScreen = ([x, y]) => [st.tx + st.s * (x * cs - y * sn), st.ty + st.s * (x * sn + y * cs)];
  const pin = (cls, html) => { const e = h('div', { class: 'satpin ' + cls }); if (html != null) e.textContent = html; pins.append(e); return e; };
  const teePin = pin('tee'), flagPin = pin('flag'), youPin = pin('you'), shotPill = pin('pill');
  const markers = [100, 150, 200, 250].map((yd) => ({ yd, el: pin('mark', String(yd)), at: null }));
  const bendPill = pin('pill dark');
  // Points along the line at a given distance back from the green.
  const backAlong = (m) => {
    const pts = hole.p.slice().reverse(); let acc = metersBetween(g.mid, pts[0]);
    if (acc > m) return null;
    for (let k = 1; k < pts.length; k++) {
      const d = metersBetween(pts[k - 1], pts[k]);
      if (acc + d >= m) { const t = (m - acc) / d; return [pts[k - 1][0] + (pts[k][0] - pts[k - 1][0]) * t, pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * t]; }
      acc += d;
    }
    return null;
  };
  markers.forEach((mk) => { const q = backAlong(mk.yd / YDS); mk.at = q && metersBetween(q, tee) > 40 ? W(q) : null; });
  const bend = hole.p.length > 2 ? hole.p[Math.floor(hole.p.length / 2)] : null;
  if (bend) { let m = 0; for (let k = 1; k <= Math.floor(hole.p.length / 2); k++) m += metersBetween(hole.p[k - 1], hole.p[k]); bendPill.textContent = Math.round(m * YDS); }
  // "On this hole": within about 70 m of its tee-to-green line, or near its green.
  const offLine = (q) => {
    const kx = Math.cos(q[0] * Math.PI / 180) * 111320, ky = 110540;
    let best = Infinity;
    for (let k = 1; k < hole.p.length; k++) {
      const ax = (hole.p[k - 1][1] - q[1]) * kx, ay = (hole.p[k - 1][0] - q[0]) * ky, bx = (hole.p[k][1] - q[1]) * kx, by = (hole.p[k][0] - q[0]) * ky;
      const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / ((dx * dx + dy * dy) || 1)));
      best = Math.min(best, Math.hypot(ax + dx * t, ay + dy * t));
    }
    return best;
  };
  const near = () => !!S.gps.pos && (offLine(S.gps.pos) < 70 || metersBetween(S.gps.pos, g.mid) < 60);
  const place = (el, p, show = true) => { if (!p || !show) { el.style.display = 'none'; return; } const [x, y] = toScreen(p); el.style.display = ''; el.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px)'; };
  const draw = () => {
    world.style.transform = 'translate(' + st.tx + 'px,' + st.ty + 'px) rotate(' + ang + 'rad) scale(' + st.s + ')';
    const gpsHere = near();
    const you = gpsHere ? W(S.gps.pos) : null;
    place(teePin, line[0]); place(flagPin, gw);
    place(youPin, you);
    holeLine.style.display = gpsHere ? 'none' : '';
    markers.forEach((mk) => place(mk.el, mk.at, !gpsHere));
    place(bendPill, bend ? W(bend) : null, !gpsHere && !!bend);
    if (you) {
      shot.setAttribute('x1', you[0]); shot.setAttribute('y1', you[1]); shot.setAttribute('x2', gw[0]); shot.setAttribute('y2', gw[1]);
      walked.setAttribute('x1', line[0][0]); walked.setAttribute('y1', line[0][1]); walked.setAttribute('x2', you[0]); walked.setAttribute('y2', you[1]);
      shotPill.textContent = Math.round(metersBetween(S.gps.pos, g.mid) * YDS);
      place(shotPill, [(you[0] + gw[0]) / 2, (you[1] + gw[1]) / 2]);
    } else { shot.removeAttribute('x1'); walked.removeAttribute('x1'); place(shotPill, null); }
    shot.style.display = walked.style.display = you ? '' : 'none';
  };
  // Fit the hole (tee to green) in the box, with room for the markers.
  const fit = () => {
    const bw = box.clientWidth || 360, bh = box.clientHeight || 480;
    const rot = line.concat([gw]).map(([x, y]) => [x * cs - y * sn, x * sn + y * cs]);
    const rx = rot.map((q) => q[0]), ry = rot.map((q) => q[1]);
    const w = Math.max(...rx) - Math.min(...rx), hh = Math.max(...ry) - Math.min(...ry);
    st.s = Math.min((bw - 110) / Math.max(w, 1), (bh - 110) / Math.max(hh, 1), 4);
    st.tx = bw / 2 - st.s * (Math.min(...rx) + Math.max(...rx)) / 2;
    st.ty = bh / 2 - st.s * (Math.min(...ry) + Math.max(...ry)) / 2 + 8;
    draw();
  };
  const zoomAt = (k, cx, cy) => {
    const ns = Math.max(0.25, Math.min(8, st.s * k)); k = ns / st.s;
    st.tx = cx - (cx - st.tx) * k; st.ty = cy - (cy - st.ty) * k; st.s = ns; draw();
  };
  // Drag with one finger, pinch with two; mouse wheel on a computer.
  const ptrs = new Map(); let last = null;
  box.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; box.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, [e.clientX, e.clientY]); last = null; });
  box.addEventListener('pointermove', (e) => {
    if (!ptrs.has(e.pointerId)) return;
    const prev = ptrs.get(e.pointerId); ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    if (ptrs.size === 1) { st.tx += e.clientX - prev[0]; st.ty += e.clientY - prev[1]; draw(); return; }
    const [a, b] = [...ptrs.values()]; const r = box.getBoundingClientRect();
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]), c = [(a[0] + b[0]) / 2 - r.left, (a[1] + b[1]) / 2 - r.top];
    if (last) { st.tx += c[0] - last.c[0]; st.ty += c[1] - last.c[1]; zoomAt(d / last.d, c[0], c[1]); }
    last = { d, c };
  });
  const up = (e) => { ptrs.delete(e.pointerId); last = null; };
  box.addEventListener('pointerup', up); box.addEventListener('pointercancel', up);
  box.addEventListener('wheel', (e) => { e.preventDefault(); const r = box.getBoundingClientRect(); zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  box.append(h('div', { class: 'satctl' },
    h('button', { 'aria-label': 'Zoom in', onClick: () => zoomAt(1.4, box.clientWidth / 2, box.clientHeight / 2) }, '+'),
    h('button', { 'aria-label': 'Zoom out', onClick: () => zoomAt(1 / 1.4, box.clientWidth / 2, box.clientHeight / 2) }, '−'),
    h('button', { 'aria-label': 'Show the whole hole', onClick: fit }, svgIcon('M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'))));
  resumeGps();
  const gpsBtn = h('button', { class: 'satgps' + (S.gps.on ? ' on' : ''), onClick: () => { if (S.gps.on) { stopGps(); } else startGps(); gpsBtn.classList.toggle('on', S.gps.on); gpsBtn.lastChild.textContent = S.gps.on ? 'GPS on' : 'Use my location'; draw(); info.update(); } },
    h('span', { class: 'gdot' }), S.gps.on ? 'GPS on' : 'Use my location');
  box.append(gpsBtn, h('div', { class: 'satcredit' }, '© Mapbox © OpenStreetMap'));
  // The card above the map: yards to the green from where you are (with GPS), or from the tee.
  const info = h('div', { class: 'card satinfo' });
  const ekey = courseId + '|' + hole.n;
  info.update = () => {
    const dy = holeElevation(ekey, tee, g.mid, () => { if (info.isConnected) info.update(); });
    const chips = h('div', { class: 'satchips' }, dy != null && dy !== undefined ? h('span', { class: dy > 2 ? 'up' : '' }, (dy > 2 ? '↗ ' : dy < -2 ? '↘ ' : '') + elevText(dy)) : null);
    if (near()) {
      const gy = greenYards(S.gps.pos, g);
      info.replaceChildren(
        h('div', { class: 'satbig' }, h('div', { class: 'you' }, h('div', { class: 'muted small' }, 'From you to the middle'), h('b', null, Math.round(gy.mid)), h('span', null, ' yds')),
          gy.front != null ? h('div', { class: 'fb' }, h('div', null, h('small', null, 'FRONT'), h('b', null, Math.round(gy.front))), h('div', null, h('small', null, 'BACK'), h('b', null, Math.round(gy.back)))) : null),
        chips);
    } else {
      const gy = greenYards(tee, g);
      info.replaceChildren(
        h('div', { class: 'satbig' }, h('div', null, h('div', { class: 'muted small' }, card ? 'From the ' + card.tee + ' tees' : 'From the tee, measured on the map'), h('b', null, card ? card.yards : holeLength(hole)), h('span', null, ' yds')),
          gy.front != null ? h('div', { class: 'fb' }, h('div', null, h('small', null, 'GREEN DEPTH'), h('b', null, Math.max(0, Math.round(gy.back - gy.front))))) : null),
        chips,
        S.gps.on ? h('div', { class: 'muted small' }, S.gps.pos ? "You're not on this hole, so yards are from the tee." : 'Finding where you are…') : ''); // replaceChildren would print null
    }
  };
  info.update();
  const onPos = () => { if (!box.isConnected) { S.gps.listeners.delete(onPos); return; } draw(); info.update(); };
  S.gps.listeners.add(onPos);
  requestAnimationFrame(fit);
  return [box, info];
}
