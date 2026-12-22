// The dad joke of the day on the home screen. The jokes themselves are in joke-list.js.
import { h, todayStr } from './core.js';
import { JOKES } from './joke-list.js';

// Everyone gets the same joke each day, so there's something to groan about on the first tee.
// "Another one" goes back through earlier days' jokes, so it doesn't give away tomorrow's.
const state = { day: '', back: 0, open: false };
function pick(day, back) {
  const [y, m, d] = day.split('-').map(Number);
  const n = Date.UTC(y, m - 1, d) / 864e5 - back;
  return JOKES[((n % JOKES.length) + JOKES.length) % JOKES.length];
}
export function jokeCard() {
  const today = todayStr();
  if (state.day !== today) Object.assign(state, { day: today, back: 0, open: false });
  const text = h('div', { class: 'joketext', 'aria-live': 'polite' });
  const btn = h('button', { class: 'smallbtn', onClick: () => {
    if (state.open) { state.back++; state.open = false; } else state.open = true;
    show();
  } });
  // Changes the card in place, so the button keeps focus and the page doesn't jump.
  const show = () => {
    const [q, a] = pick(state.day, state.back);
    text.replaceChildren(h('div', { class: 'title' }, q), state.open ? h('div', { class: 'punch' }, a) : '');
    btn.textContent = state.open ? 'Another one' : 'Tell me';
  };
  show();
  return [h('h2', null, 'Dad joke of the day'), h('div', { class: 'card joke' }, text, btn)];
}
