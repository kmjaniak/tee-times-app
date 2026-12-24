// The 3D bluebird and bald eagle. Each is a sheet of pictures of a modeled bird, one for every 1/25 of a second, drawn
// onto a canvas that moves it across the screen.
import { h } from './core.js';

const BIRDS = {
  bluebird: { src: 'icons/birds/bluebird.webp', w: 320, h: 280, cols: 11, still: 26 },
  eagle: { src: 'icons/birds/eagle.webp', w: 440, h: 330, cols: 9, still: 34 }, // 35 pictures gliding in, then 40 of a slow wingbeat that repeats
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
// The bluebird comes in from the right, glides past close up and leaves on the left.
export const flyPast = (el) => film('bluebird', el, (put, t, W, H) => {
  const u = t / 2.6;
  if (u > 1) return false;
  const x = W / 2 + Math.min(W, 560) * (0.8 - 1.65 * (u - 0.05 * Math.sin(u * 2 * Math.PI))) * Math.max(1, W / 560);
  put(Math.round(u * 65), x, H * (0.2 + 0.07 * Math.sin(u * Math.PI) - 0.1 * ease(0.6, 1, u)), Math.min(W, 430) * (0.55 + 0.5 * Math.sin(Math.PI * Math.min(1, u * 1.05))));
});
// The eagle glides in to the middle of spot, an empty box in el, and stays there beating its wings. still just shows it.
export const soarIn = (el, spot, still) => film('eagle', el, (put, t, W, H) => {
  const at = spot.getBoundingClientRect(), box = el.getBoundingClientRect(), k = still ? 1 : ease(0, 1.4, t), i = still ? BIRDS.eagle.still : Math.floor(t * 25);
  const x = at.left - box.left + at.width / 2, y = at.top - box.top + at.height / 2;
  put(i < 35 ? i : 35 + (i - 35) % 40, x + W * 0.6 * (1 - k), y - H * 0.25 * (1 - k), at.height * 1.7 * (0.3 + 0.7 * k));
});
