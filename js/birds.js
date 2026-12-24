// The 3D pictures: the bluebird and bald eagle that fly past, the winner's cup that turns, and the things on the
// trophies. Each moving one is a sheet of pictures of a 3D model, one for each step of the movement, drawn onto a
// canvas.
import { h } from './core.js';

const FILMS = {
  bluebird: { src: 'icons/birds/bluebird.webp', w: 320, h: 280, cols: 11 },
  eagle: { src: 'icons/birds/eagle.webp', w: 440, h: 330, cols: 9 }, // 35 pictures gliding, then 40 of a slow wingbeat
  cup: { src: 'icons/trophies/cup-turn.webp', w: 300, h: 300, cols: 8 }, // 40 pictures, once around
};
const loaded = {};
// Gets one's pictures ready, so it's there the moment it's needed.
export function loadFilm(name) {
  if (!loaded[name]) {
    const img = new Image(); img.src = FILMS[name].src;
    loaded[name] = img.decode().then(() => img);
    loaded[name].catch(() => { delete loaded[name]; }); // no signal: try again next time
  }
  return loaded[name];
}
export const picture = (name) => h('img', { src: 'icons/trophies/' + name + '.webp', alt: '', width: 200, height: 200 });

const ease = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// Fills el with a canvas and calls paint(put, seconds, W, H) for every frame until it returns false or el is gone.
// put(picture, x, y, width) draws one of its pictures centered there. started() runs just before the first one.
async function film(name, el, paint, started) {
  let img;
  try { img = await loadFilm(name); } catch (e) { console.error(e); return; } // the message still shows without it
  if (!el.isConnected) return;
  const b = FILMS[name], c = h('canvas', { class: 'birdfilm', 'aria-hidden': 'true' }), g = c.getContext('2d');
  started?.();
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
// The winner's cup, turning slowly. still leaves it as a picture, which is also what shows until the rest has loaded.
export function turningCup(still) {
  const img = picture('cup'), el = h('div', { class: 'cheericon drop', 'aria-hidden': 'true' }, img);
  if (!still) setTimeout(() => film('cup', el, (put, t, W, H) => { put(Math.floor(t * 10) % 40, W / 2, H / 2, W); }, () => img.remove()), 0);
  return el;
}
