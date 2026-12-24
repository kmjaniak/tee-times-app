// The 3D bluebird and bald eagle. Each is a sheet of pictures of a modeled bird, one for every 1/25 of a second, drawn
// onto a canvas that moves it across the screen.
import { h } from './core.js';

const BIRDS = {
  bluebird: { src: 'icons/birds/bluebird.webp', w: 320, h: 280, cols: 11 },
  eagle: { src: 'icons/birds/eagle.webp', w: 440, h: 330, cols: 9 }, // 35 pictures gliding, then 40 of a slow wingbeat
};
const loaded = {};
// Gets a bird's pictures ready, so it's there the moment it's needed.
export function loadBird(name) {
  if (!loaded[name]) {
    const img = new Image(); img.src = BIRDS[name].src;
    loaded[name] = img.decode().then(() => img);
    loaded[name].catch(() => { delete loaded[name]; }); // no signal: try again next time
  }
  return loaded[name];
}
export const birdPicture = (name) => h('img', { src: 'icons/birds/' + name + '-medal.webp', alt: '', width: 200, height: 200 });

const ease = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// Fills el with a canvas and calls paint(put, seconds, W, H) for every frame until it returns false or el is gone.
// put(picture, x, y, width) draws one of the bird's pictures centered there.
async function film(name, el, paint) {
  let img;
  try { img = await loadBird(name); } catch (e) { console.error(e); return; } // the message still shows without the bird
  if (!el.isConnected) return;
  const b = BIRDS[name], c = h('canvas', { class: 'birdfilm', 'aria-hidden': 'true' }), g = c.getContext('2d');
  el.append(c);
  const W = c.clientWidth, H = c.clientHeight, dpr = Math.min(3, devicePixelRatio || 1);
  c.width = W * dpr; c.height = H * dpr; g.scale(dpr, dpr); g.imageSmoothingQuality = 'high';
  const put = (i, x, y, w) => { const t = w * b.h / b.w; g.drawImage(img, (i % b.cols) * b.w, Math.floor(i / b.cols) * b.h, b.w, b.h, x - w / 2, y - t / 2, w, t); };
  let start = null;
  const step = (now) => {
    if (!c.isConnected) return;
    start ??= now;
    g.clearRect(0, 0, W, H);
    if (paint(put, (now - start) / 1000, W, H) !== false) requestAnimationFrame(step); else c.remove();
  };
  requestAnimationFrame(step);
}
// Each comes in from the right, passes close up and leaves on the left. The eagle is bigger and takes its time.
const across = (W, u) => W / 2 + W * (0.8 - 1.65 * (u - 0.05 * Math.sin(u * 2 * Math.PI)));
export const FLIGHT = { bluebird: 2.6, eagle: 3.4 }; // seconds
export const flyPast = (name, el) => film(name, el, (put, t, W, H) => {
  const u = t / FLIGHT[name], near = Math.sin(Math.PI * Math.min(1, u * 1.05)), big = name === 'eagle';
  if (u > 1) return false;
  put(Math.round(u * (big ? 74 : 65)), across(W, u), H * (0.2 + 0.07 * Math.sin(u * Math.PI) - 0.1 * ease(0.6, 1, u)), Math.min(W, 430) * (big ? 0.75 + 0.6 * near : 0.55 + 0.5 * near));
});
