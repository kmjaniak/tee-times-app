// The dad joke of the day on the home screen. The jokes themselves are in joke-list.js.
import { h, todayStr } from './core.js';
import { JOKES } from './joke-list.js';

// Everyone gets the same joke each day, so there's something to groan about on the first tee.
const state = { day: '', open: false };
function pick(day) {
  const [y, m, d] = day.split('-').map(Number);
  return JOKES[(Date.UTC(y, m - 1, d) / 864e5) % JOKES.length];
}
// A small card under the top of the page: easy to spot, but not louder than the golf.
export function jokeCard() {
  const today = todayStr();
  if (state.day !== today) Object.assign(state, { day: today, open: false });
  const [q, a] = pick(today), punch = h('div', { class: 'punch', 'aria-live': 'polite', tabindex: '-1' }, state.open ? a : null);
  // Shows the answer in place, so the page doesn't jump.
  const btn = state.open ? null : h('button', { class: 'smallbtn', onClick: () => { state.open = true; punch.textContent = a; btn.remove(); punch.focus({ preventScroll: true }); } }, 'Tell me');
  return h('section', { class: 'joke', 'aria-label': 'Dad joke of the day' },
    h('div', { class: 'grow' }, h('div', { class: 'jokelabel' }, 'Dad joke of the day'), h('div', { class: 'title' }, q), punch), btn);
}
