// The things on the trophies, modeled in 3D like the birds. Each builds a group about 2 units tall around the origin.
import { T, makeBird } from './bird.js';
import { RoundedBoxGeometry } from './node_modules/three/examples/jsm/geometries/RoundedBoxGeometry.js';

const M = (color, roughness = 0.5, metalness = 0, more = {}) => new T.MeshPhysicalMaterial({ color, roughness, metalness, ...more });
const GOLD = () => M('#E8B33F', 0.2, 1), RED = '#D23B2E', GREEN = '#1F6B45', CREAM = '#F7F3E8';
const mesh = (geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => { const m = new T.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.set(rx, ry, rz); m.castShadow = m.receiveShadow = true; return m; };
const group = (...kids) => { const g = new T.Group(); g.add(...kids); return g; };
const v2 = (pts) => pts.map(([x, y]) => new T.Vector2(x, y)), v3 = (pts) => pts.map((p) => new T.Vector3(...p));
const smooth = (pts, n = 80) => new T.SplineCurve(v2(pts)).getPoints(n);
const lathe = (pts, mat, soft = true) => mesh(new T.LatheGeometry(soft ? smooth(pts) : v2(pts), 72), mat);
const tube = (pts, r, mat, closed = false) => mesh(new T.TubeGeometry(new T.CatmullRomCurve3(v3(pts), closed), 90, r, 16, closed), mat);
const cyl = (r1, r2, h, mat, ...at) => mesh(new T.CylinderGeometry(r1, r2, h, 56), mat, ...at);
const box = (w, h, d, r, mat, ...at) => mesh(new RoundedBoxGeometry(w, h, d, 6, r), mat, ...at);
const words = (text, { w = 512, h = 512, bg, ink, size, y = 0.53 }) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
  g.fillStyle = bg; g.fillRect(0, 0, w, h); g.fillStyle = ink; g.font = '800 ' + size + 'px "Libre Franklin", Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, w / 2, h * y);
  const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.anisotropy = 8; return t;
};

// A golf ball with real dimples, and a number printed on it.
function ball(r, text) {
  const N = 330, geo = new T.SphereGeometry(1, 220, 160), p = geo.attributes.position, d = [], v = new T.Vector3();
  for (let i = 0; i < N; i++) { const y = 1 - 2 * (i + 0.5) / N, a = i * 2.399963, s = Math.sqrt(1 - y * y); d.push(new T.Vector3(Math.cos(a) * s, y, Math.sin(a) * s)); }
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize(); let best = -1;
    for (const q of d) { const k = q.dot(v); if (k > best) best = k; }
    const e = Math.acos(Math.min(1, best)) / 0.098, face = text && v.z > 0.2 && Math.hypot(v.x / 0.8, v.y / 0.55) < 1 ? 0.25 : 1;
    v.multiplyScalar(r * (1 - (e < 1 ? 0.024 * (1 - e * e) * face : 0))); p.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  const g = group(mesh(geo, M('#FFFFFF', 0.32, 0, { clearcoat: 0.6, clearcoatRoughness: 0.2 })));
  if (text) { // the ink, on a slightly bigger piece of sphere
    const c = document.createElement('canvas'); c.width = 768; c.height = 512; const x = c.getContext('2d');
    x.font = '800 ' + (text.length > 2 ? 330 : 420) + 'px "Libre Franklin", Arial, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#123F2B'; x.fillText(text, 384, 280);
    const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.anisotropy = 8;
    const ink = new T.Mesh(new T.SphereGeometry(r * 1.004, 60, 40, Math.PI / 2 - 0.95, 1.9, Math.PI / 2 - 0.65, 1.3), new T.MeshStandardMaterial({ map: t, transparent: true, roughness: 0.4 }));
    g.add(ink);
  }
  return g;
}
// A flag that ripples, on a pin. text is printed on it.
function flag(w, h, text, color = RED) {
  const geo = new T.PlaneGeometry(w, h, 60, 20), p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i) / w + 0.5; p.setZ(i, 0.09 * Math.sin(x * 6.5) * Math.min(1, x * 3)); p.setX(i, (x) * w); }
  geo.computeVertexNormals();
  const mat = text ? new T.MeshStandardMaterial({ map: words(text, { w: 768, h: 512, bg: color, ink: '#FFFFFF', size: text.length > 2 ? 360 : 440 }), roughness: 0.65, side: T.DoubleSide }) : new T.MeshStandardMaterial({ color, roughness: 0.65, side: T.DoubleSide });
  const m = mesh(geo, mat); return m;
}
const turf = (r) => { const geo = new T.CylinderGeometry(r, r * 0.93, 0.22, 90, 1), g = group(mesh(geo, M('#4C9A4A', 0.95)));
  g.add(mesh(new T.TorusGeometry(r * 0.985, 0.03, 12, 90), M('#3B8440', 0.95), 0, 0.1, 0, Math.PI / 2)); return g; };
const tee = () => lathe([[0, -1], [0.05, -0.85], [0.075, -0.5], [0.085, 0], [0.13, 0.16], [0.27, 0.26], [0.28, 0.3], [0.2, 0.27], [0, 0.22]], M('#D9A05B', 0.5));

export const PROPS = {
  cup() {
    const g = GOLD(), c = lathe([[0, -0.42], [0.1, -0.41], [0.3, -0.3], [0.5, 0], [0.6, 0.4], [0.64, 0.86], [0.69, 0.92], [0.66, 0.95], [0.6, 0.9], [0.55, 0.4], [0.44, 0.02], [0.2, -0.24], [0, -0.28]], g);
    const stem = lathe([[0, -0.36], [0.12, -0.4], [0.08, -0.5], [0.15, -0.57], [0.08, -0.64], [0.12, -0.74], [0.32, -0.82], [0.34, -0.87], [0, -0.87]], g);
    const ear = (s) => tube([[s * 0.6, 0.72, 0], [s * 0.86, 0.8, 0], [s * 1.02, 0.56, 0], [s * 0.92, 0.22, 0], [s * 0.7, 0.02, 0], [s * 0.47, -0.02, 0]], 0.052, g);
    const base = group(cyl(0.44, 0.48, 0.24, M('#17452F', 0.35, 0, { clearcoat: 0.8 }), 0, -0.99), cyl(0.5, 0.52, 0.07, g, 0, -1.13));
    const plate = box(0.42, 0.13, 0.03, 0.015, g, 0, -0.99, -0.46);
    return group(c, stem, ear(1), ear(-1), base, plate, mesh(new T.TorusGeometry(0.625, 0.022, 12, 80), g, 0, 0.58, 0, Math.PI / 2));
  },
  tee() { const b = ball(0.72); b.position.y = 0.4; const t = tee(); t.position.y = -0.52; t.scale.set(1.2, 0.95, 1.2); return group(b, t); },
  ace() {
    const t = turf(1); t.position.y = -0.85; const hole = cyl(0.27, 0.27, 0.02, M('#0C1C13', 1), 0.05, -0.733, -0.32), rim = mesh(new T.TorusGeometry(0.275, 0.028, 12, 60), M('#FFFFFF', 0.4), 0.05, -0.73, -0.32, Math.PI / 2);
    const b = ball(0.27); b.position.set(0.5, -0.47, -0.42); const f = flag(0.95, 0.66); f.position.set(0.05, 0.74, -0.32); f.rotation.y = Math.PI; f.scale.z = -1;
    return group(t, hole, rim, b, cyl(0.032, 0.032, 1.85, M('#F5F1E4', 0.3), 0.05, 0.18, -0.32), f, mesh(new T.SphereGeometry(0.06, 24, 16), GOLD(), 0.05, 1.12, -0.32));
  },
  crown() {
    const g = GOLD(), n = 5, sh = new T.CylinderGeometry(0.86, 0.72, 1, 240, 30, true), p = sh.attributes.position;
    for (let i = 0; i < p.count; i++) { const a = Math.atan2(p.getX(i), -p.getZ(i)), y = p.getY(i) + 0.5, peak = Math.abs(((a / (2 * Math.PI) * n) % 1 + 1) % 1 - 0.5) * 2; p.setY(i, -0.55 + y * (0.42 + 0.72 * Math.pow(peak, 1.15))); }
    sh.computeVertexNormals(); g.side = T.DoubleSide;
    const k = group(mesh(sh, g), mesh(new T.TorusGeometry(0.735, 0.07, 16, 90), GOLD(), 0, -0.53, 0, Math.PI / 2), mesh(new T.TorusGeometry(0.77, 0.035, 12, 90), GOLD(), 0, -0.26, 0, Math.PI / 2));
    for (let i = 0; i < n; i++) { const a = i / n * 2 * Math.PI, s = Math.sin(a), c = -Math.cos(a), jew = [RED, '#2F6FC4', '#2E9B62'][i % 3];
      k.add(mesh(new T.SphereGeometry(0.105, 28, 20), GOLD(), s * 0.87, 0.65, c * 0.87)); const b = (i + 0.5) / n * 2 * Math.PI; k.add(mesh(new T.SphereGeometry(0.085, 28, 20), M(jew, 0.06, 0, { clearcoat: 1 }), Math.sin(b) * 0.77, -0.395, -Math.cos(b) * 0.77));
      const j = mesh(new T.SphereGeometry(0.085, 28, 20), M(jew, 0.06, 0, { clearcoat: 1 }), s * 0.77, -0.395, c * 0.77); k.add(j); }
    return k;
  },
  bag() {
    const cloth = M('#B5322A', 0.65), trim = M('#F2E6C8', 0.6), g = group(cyl(0.44, 0.4, 1.35, cloth, 0, -0.42), cyl(0.47, 0.47, 0.13, trim, 0, 0.26), cyl(0.43, 0.43, 0.1, trim, 0, -1.08), cyl(0.4, 0.4, 0.02, M('#0F2A1D', 1), 0, 0.33), box(0.52, 0.55, 0.2, 0.08, M('#962820', 0.65), 0, -0.62, -0.42), box(0.4, 0.05, 0.03, 0.01, GOLD(), 0, -0.42, -0.525));
    for (const z of [-0.34, 0.2]) g.add(tube([[-0.3, 0.14, z * 0.5], [-0.62, -0.42, z * 0.8], [-0.98, -0.98, z]], 0.032, M('#23262A', 0.4)), mesh(new T.SphereGeometry(0.06, 20, 14), M('#23262A', 0.5), -0.98, -0.98, z));
    const steel = M('#D9DEE3', 0.22, 1);
    [[-0.24, 0.05, 0.9, 0.22], [0.04, -0.12, 1.14, 0], [0.26, 0.08, 0.86, -0.24]].forEach(([x, z, y, r], i) => {
      const c = group(cyl(0.025, 0.025, 0.95, steel, 0, -0.45)); c.add(i === 1 ? mesh(new T.SphereGeometry(0.27, 36, 24), M(RED, 0.2, 0, { clearcoat: 1 }), -0.09, 0.04, 0) : box(0.42, 0.27, 0.09, 0.04, steel, -0.13, 0.03, 0, 0, 0, -0.25));
      if (i === 1) c.children[1].scale.set(1.15, 0.75, 1); c.position.set(x, y, z); c.rotation.z = r; g.add(c); });
    g.rotation.z = -0.16; return group(g);
  },
  train() {
    const red = M(RED, 0.3, 0, { clearcoat: 0.8 }), dark = M('#22302A', 0.45, 0.3), g = GOLD(), green = M(GREEN, 0.35, 0, { clearcoat: 0.7 });
    const k = group(cyl(0.36, 0.36, 1.1, green, -0.3, 0.02, 0, 0, 0, Math.PI / 2), cyl(0.385, 0.385, 0.09, g, -0.85, 0.02, 0, 0, 0, Math.PI / 2), cyl(0.3, 0.3, 0.05, dark, -0.9, 0.02, 0, 0, 0, Math.PI / 2), cyl(0.372, 0.372, 0.06, g, -0.2, 0.02, 0, 0, 0, Math.PI / 2),
      box(0.66, 0.95, 0.82, 0.04, red, 0.55, 0.2), box(0.82, 0.1, 0.98, 0.04, dark, 0.55, 0.72), box(0.36, 0.34, 0.84, 0.03, M('#CFE6F2', 0.1), 0.55, 0.36), box(1.9, 0.14, 0.72, 0.04, dark, -0.02, -0.36),
      cyl(0.17, 0.1, 0.46, dark, -0.62, 0.55), cyl(0.2, 0.17, 0.09, g, -0.62, 0.8), mesh(new T.SphereGeometry(0.15, 30, 20), g, -0.12, 0.38), mesh(new T.SphereGeometry(0.1, 24, 16), M('#FFE9A8', 0.1), -0.92, 0.32));
    const wheel = (x, r, z) => { const w = group(cyl(r, r, 0.1, red, 0, 0, 0, Math.PI / 2), mesh(new T.TorusGeometry(r, 0.035, 12, 50), dark), cyl(r * 0.3, r * 0.3, 0.13, g, 0, 0, 0, Math.PI / 2)); w.position.set(x, -0.72 + r, z); return w; };
    for (const z of [0.4, -0.4]) k.add(wheel(0.56, 0.3, z), wheel(-0.08, 0.23, z), wheel(-0.6, 0.23, z));
    const cow = mesh(new T.ConeGeometry(0.42, 0.42, 4), red, -0.92, -0.5, 0, 0, Math.PI / 4); k.add(cow);
    return k;
  },
  spring() {
    const pts = []; for (let i = 0; i <= 160; i++) { const a = i / 160 * Math.PI * 2 * 4.5; pts.push([Math.cos(a) * 0.38, -0.92 + i / 160 * 0.92, Math.sin(a) * 0.38]); }
    const s = mesh(new T.TubeGeometry(new T.CatmullRomCurve3(v3(pts)), 500, 0.055, 14), M('#D9DEE3', 0.18, 1)), b = ball(0.56); b.position.y = 0.58;
    return group(s, b, cyl(0.56, 0.6, 0.14, M(RED, 0.3, 0, { clearcoat: 0.8 }), 0, -1), cyl(0.42, 0.42, 0.05, M(RED, 0.3, 0, { clearcoat: 0.8 }), 0, 0.03));
  },
  birds() {
    const one = (x, y, z, s, ph) => { const b = makeBird('bluebird'); b.pose(ph, { glide: 0.2, spread: 1.3 }); b.rotation.order = 'YZX'; b.rotation.set(-0.1, 0.5, 0.12); b.scale.setScalar(s); b.position.set(x, y, z); return b; };
    return group(one(-0.22, -0.55, -0.3, 1.6, 0.02), one(0.22, 0.5, 0.4, 1.6, 0.96));
  },
  hat() {
    const felt = M('#23262A', 0.55, 0, { sheen: 1, sheenColor: new T.Color('#8A94A6'), sheenRoughness: 0.4 });
    const brim = lathe([[0.5, -0.66], [0.8, -0.68], [1.02, -0.6], [1.07, -0.54], [1.02, -0.55], [0.8, -0.61], [0.56, -0.6]], felt);
    return group(lathe([[0.56, -0.64], [0.54, -0.2], [0.57, 0.3], [0.64, 0.66], [0.62, 0.72], [0.4, 0.735], [0, 0.735]], felt), brim, lathe([[0.572, -0.6], [0.568, -0.44], [0.562, -0.26], [0.553, -0.25]], M(GREEN, 0.4, 0, { sheen: 1 })), mesh(new T.TorusGeometry(0.1, 0.028, 10, 4), GOLD(), 0, -0.42, -0.6, 0, 0, Math.PI / 4));
  },
  soap() {
    const s = box(1.45, 0.52, 0.95, 0.2, M('#F2A9B8', 0.28, 0, { clearcoat: 0.7 }), 0, -0.45), top = box(0.95, 0.1, 0.55, 0.045, M('#EE97AA', 0.3, 0, { clearcoat: 0.7 }), 0, -0.2);
    const k = group(s, top); [[-0.6, 0.32, -0.25, 0.3], [0.15, 0.24, 0.1, 0.4], [0.7, 0.18, -0.2, 0.22], [-0.18, 0.78, 0, 0.2], [0.52, 0.8, 0.05, 0.15], [-0.75, -0.38, -0.5, 0.2], [0.66, -0.5, -0.52, 0.17]].forEach(([x, y, z, r]) => {
      const b = mesh(new T.SphereGeometry(r, 48, 32), new T.MeshPhysicalMaterial({ color: '#DDF3FF', roughness: 0.03, transparent: true, opacity: 0.5, iridescence: 1, iridescenceIOR: 1.4, clearcoat: 1 }), x, y, z); b.castShadow = false; k.add(b, mesh(new T.SphereGeometry(r * 0.13, 16, 12), new T.MeshBasicMaterial({ color: '#fff' }), x + r * 0.35, y + r * 0.5, z - r * 0.78)); });
    return k;
  },
  chart() {
    const bars = [[-0.72, 0.6, '#5FA8E8'], [-0.12, 1.0, '#F0B43C'], [0.48, 1.45, '#3BA268']].map(([x, h, c]) => box(0.46, h, 0.46, 0.06, M(c, 0.3, 0, { clearcoat: 0.7 }), x, -1 + h / 2, 0.1));
    const a = new T.CatmullRomCurve3(v3([[0.98, -0.28, -0.4], [0.35, -0.02, -0.4], [-0.1, 0.3, -0.4], [-0.62, 0.86, -0.4]].map(([x, y, z]) => [-x, y, z])));
    const k = group(...bars, mesh(new T.TubeGeometry(a, 60, 0.075, 16), M(RED, 0.3, 0, { clearcoat: 0.8 }))), tip = mesh(new T.ConeGeometry(0.2, 0.36, 40), M(RED, 0.3, 0, { clearcoat: 0.8 }), 0.72, 0.97, -0.4, 0, 0, -0.75); k.add(tip); k.scale.x = -1;
    return group(k);
  },
  compass() {
    const g = GOLD(), k = group(lathe([[0, -0.2], [0.8, -0.2], [0.95, -0.12], [1, 0], [0.97, 0.12], [0.88, 0.16], [0.84, 0.1], [0.82, 0.02], [0, 0.02]], g), cyl(0.83, 0.83, 0.02, M(CREAM, 0.6), 0, 0.03));
    for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2, big = i % 3 === 0, r = 0.7; k.add(box(big ? 0.07 : 0.035, 0.02, big ? 0.17 : 0.1, 0.008, M('#17452F', 0.5), Math.sin(a) * r, 0.05, Math.cos(a) * r, 0, a)); }
    const half = (c, s) => { const sh = new T.Shape([new T.Vector2(-0.13, 0), new T.Vector2(0.13, 0), new T.Vector2(0, 0.62)]); const m = mesh(new T.ExtrudeGeometry(sh, { depth: 0.05, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.012 }), M(c, 0.25, 0, { clearcoat: 0.8 }), 0, 0.13, 0, Math.PI / 2, 0, s ? Math.PI : 0); return m; };
    const n = group(half(RED, 1), half('#2C5F9E', 0)); n.rotation.y = -0.6; k.add(n, mesh(new T.SphereGeometry(0.09, 28, 18), g, 0, 0.14), mesh(new T.TorusGeometry(0.15, 0.045, 14, 40), g, 0, 0, 1.13, Math.PI / 2));
    k.rotation.x = -1.05; return group(k);
  },
  map() {
    const c = document.createElement('canvas'); c.width = 1024; c.height = 768; const g = c.getContext('2d');
    g.fillStyle = '#EFE3C2'; g.fillRect(0, 0, 1024, 768); g.fillStyle = '#8CC07A'; for (const [x, y, a, b] of [[230, 220, 210, 130], [700, 560, 270, 150], [820, 140, 150, 90]]) { g.beginPath(); g.ellipse(x, y, a, b, 0.3, 0, 7); g.fill(); }
    g.fillStyle = '#6FB1DC'; g.beginPath(); g.ellipse(330, 600, 200, 100, -0.3, 0, 7); g.fill();
    g.strokeStyle = '#C9372B'; g.lineWidth = 22; g.setLineDash([46, 34]); g.beginPath(); g.moveTo(110, 660); g.bezierCurveTo(330, 330, 520, 720, 620, 330); g.stroke();
    const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.anisotropy = 8;
    const geo = new T.PlaneGeometry(2.1, 1.5, 160, 1), p = geo.attributes.position; for (let i = 0; i < p.count; i++) { const x = (p.getX(i) / 2.1 + 0.5) * 4, f = x % 2; p.setZ(i, 0.26 * (f < 1 ? f : 2 - f)); }
    geo.computeVertexNormals(); const sheet = mesh(geo, new T.MeshStandardMaterial({ map: t, roughness: 0.8, side: T.DoubleSide })); sheet.rotation.set(-0.95, Math.PI, 0, 'YXZ'); sheet.position.y = -0.4;
    const pin = group(mesh(new T.SphereGeometry(0.27, 40, 28), M(RED, 0.2, 0, { clearcoat: 1 }), 0, 0.62), mesh(new T.ConeGeometry(0.2, 0.55, 40), M(RED, 0.2, 0, { clearcoat: 1 }), 0, 0.3, 0, Math.PI), mesh(new T.SphereGeometry(0.11, 24, 16), M('#fff', 0.3), 0, 0.64, -0.2)); pin.position.set(0.2, -0.22, -0.05); pin.scale.setScalar(1.25);
    return group(sheet, pin);
  },
};
for (const n of ['100', '90', '80', '70']) PROPS['flag' + n] = () => { const f = flag(1.75, 1.2, n), k = group(cyl(0.045, 0.045, 1.9, M('#F5F1E4', 0.3), -0.76, 0.13), mesh(new T.SphereGeometry(0.085, 24, 16), GOLD(), -0.76, 1.1), f, mesh(new T.CylinderGeometry(0.42, 0.46, 0.14, 60), M('#4C9A4A', 0.95), -0.76, -0.78)); f.position.set(-0.72, 0.42, 0); k.rotation.y = Math.PI; return k; };
for (const n of ['10', '25', '50']) PROPS['ball' + n] = () => { const k = ball(1, n); k.rotation.y = Math.PI; return k; };
