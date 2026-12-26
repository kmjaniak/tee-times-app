// Export my scores, opened from My stats: a golfer's own rounds as a spreadsheet file (CSV) for other golf apps.
import { scoresCsv } from '../logic.js';
import { courseName, h, nameOf, nowIs, S, svgIcon, toast, todayStr } from './core.js';
import { go, header } from './render.js';
import { loadAllRounds } from './scores.js';
import { teeFor } from './courses.js';
import { cappedTotal, holesFor } from './live.js';

const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
export const exportRow = () => h('div', { class: 'list' }, h('button', { class: 'row hubrow', onClick: () => { S.allRounds = null; go('export'); } },
  h('div', { class: 'grow' }, h('div', { style: 'font-weight:600' }, 'Export my scores'), h('div', { class: 'muted small' }, 'A file for other golf apps or a spreadsheet')), svgIcon('M9 6l6 6-6 6')));

// The golfer's finished rounds, oldest first. A card with holes missing and no total is left out.
function myRounds() {
  const uid = S.user.uid, own = (all) => Object.entries(all || {}).find(([k]) => nowIs(k) === uid)?.[1];
  return S.allRounds.rounds.map(({ r, scores, cards, tees }) => {
    const score = own(scores), card = own(cards), list = holesFor(r.courseId), full = !!card && list.every((x) => card[x.n]);
    const gross = full ? list.reduce((t, x) => t + card[x.n], 0) : score?.gross;
    if (!gross) return null;
    const c = S.courses[r.courseId], played = score?.tee ?? own(tees), tee = teeFor(c, uid, played);
    return {
      date: r.date, course: courseName(r.courseId), tee: tee?.name || S.members[uid]?.tee || '', rating: tee?.rating, slope: tee?.slope,
      holes: full ? list.map((x) => card[x.n]) : null, gross, adjusted: full ? cappedTotal(r, uid, card, score?.hcp, played) : null
    };
  }).filter(Boolean).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// How each app takes scores, as of December 2026. Only the first two say they take a file.
const HOW = [
  ['Golf Pad', 'Email the file to support@golfpadgps.com and ask them to import your past rounds. They add up to 20 rounds, and need the score on every hole.'],
  ['Squabbit', "On Squabbit's league settings page, open Actions, tap Import tournaments, then From CSV, and pick the file. Your rounds come in as one tournament. It asks you to match the courses and tees."],
  ['GHIN', "We haven't found a way for golfers to load a file into GHIN, so type each score in. If you post totals, use the Adjusted Gross Score column when it has a number: it has very high holes already cut down, using the handicap you had in this app."],
  ['18Birdies, TheGrint, SwingU and others', "We haven't found a way to load a file into these. 18Birdies and SwingU let you type in past rounds, and TheGrint can read a photo of a paper scorecard."],
  ['Excel, Numbers or Google Sheets', 'Open the file there. Each round is one line, with the date, course, tees and scores.']
];

export function screenExport() {
  if (!S.allRounds) setTimeout(loadAllRounds, 0);
  const head = header('My stats', 'Export my scores', true);
  if (!S.allRounds || S.allRounds.loading) return [head, h('main', null, h('div', { class: 'center' }, 'Loading…'))];
  if (S.allRounds.error) return [head, h('main', null, h('div', { class: 'card' }, "Couldn't load your scores. Check your connection and try again."),
    h('button', { class: 'btn quiet', onClick: () => loadAllRounds() }, 'Try again'))];
  const rounds = myRounds(), byHole = rounds.filter((x) => x.holes).length;
  if (!rounds.length) return [head, h('main', null, h('div', { class: 'card' }, h('div', { class: 'title' }, 'No scores yet'), h('div', { class: 'muted' }, 'Once you have a score in, you can export it here.')))];

  const file = new File([scoresCsv(nameOf(S.user.uid), rounds)], 'golf-scores-' + todayStr() + '.csv', { type: 'text/csv' });
  const canShare = !!navigator.canShare?.({ files: [file] });
  const save = () => {
    const url = URL.createObjectURL(file), a = h('a', { href: url, download: file.name });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
  };
  const share = async () => {
    try { await navigator.share({ files: [file] }); }
    catch (e) { if (e?.name !== 'AbortError') { console.error(e); toast("Couldn't share the file. Try saving it instead."); } }
  };
  return [head, h('main', null,
    h('div', { class: 'card' },
      h('div', { class: 'title' }, plural(rounds.length, 'round')),
      h('div', { class: 'muted' }, (byHole === rounds.length ? 'All with the score on every hole.' : byHole ? byHole + ' with the score on every hole, and the rest with just the total.' : 'Just the totals, since none were scored hole by hole.')
        + ' Only your own scores are in the file.' + (S.person?.groups?.length > 1 ? ' It covers the group you have open.' : '')),
      canShare ? h('button', { class: 'btn', onClick: share }, 'Share the file') : null,
      h('button', { class: canShare ? 'btn ghost' : 'btn', onClick: save }, 'Save the file')),
    h('h2', null, 'Where to use it'),
    h('div', { class: 'list' }, HOW.map(([app, text]) => h('details', { class: 'faq' }, h('summary', null, app), h('div', { class: 'ans' }, text)))))];
}
