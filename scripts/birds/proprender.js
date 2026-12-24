// Draws the trophies and the winner's cup from props.js.
import { stage, T } from './bird.js';
import { PROPS } from './props.js';
const VIEW = { bag: [0.35, 0.5], hat: [0.3, 1.5], ace: [-0.15, 1.5], train: [0.55, 1.3], crown: [0.3, 1.2], tee: [0.2, 0.4], soap: [0.45, 1.7], chart: [0.45, 1.0], compass: [0.15, 0.6], map: [0.1, 1.0], spring: [0.3, 0.8], birds: [0, 0.4], cup: [0.35, 0.75] };
export function draw(names, size, turns = [0]) {
  const { r, sc, cam } = stage(size * 2, size * 2); sc.environmentIntensity = 0.75; cam.fov = 20; cam.updateProjectionMatrix();
  const out = {};
  for (const n of names) { const g = PROPS[n](), o = document.createElement('canvas'), c = o.getContext('2d'); const cols = Math.min(8, turns.length); o.width = size * cols; o.height = size * Math.ceil(turns.length / cols); c.imageSmoothingQuality = 'high';
    const w = new T.Group(); w.add(g); sc.add(w); r.toneMappingExposure = ['cup', 'crown', 'compass'].includes(n) ? 1.05 : 0.8; const [yaw, h] = VIEW[n] || [0.12, 0.3];
    // Fit it in the picture: center it and stand back as far as it's big.
    const b = new T.Box3().setFromObject(g), mid = b.getCenter(new T.Vector3()); g.position.sub(mid); const R = new T.Box3().setFromObject(g).getSize(new T.Vector3()), far = Math.max(R.x, R.y, R.z * 0.9) * 3.55;
    turns.forEach((t, i) => { w.rotation.y = yaw + t * Math.PI * 2; cam.position.set(0, h * far / 8, -far); cam.lookAt(0, 0, 0); r.render(sc, cam); c.drawImage(r.domElement, i % cols * size, Math.floor(i / cols) * size, size, size); });
    sc.remove(w); out[n] = o.toDataURL('image/png'); }
  return out;
}
// Every trophy picture, trimmed to the thing itself, and the sheet of the cup turning once around. {file name: webp}
export async function trophies() {
  const out = {}, all = draw(Object.keys(PROPS), 400);
  for (const [n, src] of Object.entries(all)) {
    const i = new Image(); i.src = src; await i.decode();
    const c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true }); c.width = c.height = 400; g.drawImage(i, 0, 0);
    const d = g.getImageData(0, 0, 400, 400).data; let a = 400, b = 400, x = 0, y = 0;
    for (let k = 0; k < 160000; k++) if (d[k * 4 + 3] > 8) { a = Math.min(a, k % 400); x = Math.max(x, k % 400); b = Math.min(b, k / 400 | 0); y = Math.max(y, k / 400 | 0); }
    const side = Math.max(x - a, y - b) * 1.04, z = ['cup', 'ace'].includes(n) ? 360 : 200, o = document.createElement('canvas'); o.width = o.height = z;
    const q = o.getContext('2d'); q.imageSmoothingQuality = 'high'; q.drawImage(c, (a + x) / 2 - side / 2, (b + y) / 2 - side / 2, side, side, 0, 0, z, z); out[n] = o.toDataURL('image/webp', 0.85);
  }
  const t = new Image(); t.src = draw(['cup'], 300, Array.from({ length: 40 }, (_, i) => i / 40)).cup; await t.decode();
  const c = document.createElement('canvas'); c.width = t.width; c.height = t.height; c.getContext('2d').drawImage(t, 0, 0); out['cup-turn'] = c.toDataURL('image/webp', 0.8);
  return out;
}
