// The help page and info buttons.
import { h, S, SHOW_CALENDAR } from './core.js';
import { go, header } from './render.js';

// ---------- Help ----------
// Short answers to what people ask. The small ⓘ buttons around the app open this page at one answer.
const HELP = [
  ['signup', 'How do I sign up for a round?', "Open the round and tap \"I'm in.\" You can drop out yourself until sign-ups close. After that, text the organizer (the round shows a button for it)."],
  ['waitlist', 'How does the waitlist work?', 'Once every spot is taken, new sign-ups go on the waitlist in the order they signed up. If someone drops out, the first person on the waitlist moves into the spot automatically, and gets a phone alert if alerts are on.'],
  ['out', 'What does "Can\'t make it" do?', "It tells the organizer you're not coming this time, so they don't wait on you. Tap I'm in if your plans change."],
  ['maybe', 'What does "Maybe" do?', "It tells the organizer you might come. It doesn't hold a spot, so tap \"I'm in\" once you're sure."],
  ['guests', 'Can I bring a guest?', 'Yes. Open the round and tap "Bring a guest" before sign-ups close. Your guest takes a spot like anyone else, or goes on the waitlist if the round is full. You can edit or remove them.'],
  ['foursomes', 'How are the foursomes picked?', 'The app spreads players across the tee times so each group has a similar average handicap, and keeps guests with whoever brought them, and mixes people up so nobody keeps playing with the same golfers week after week. Organizers check the draft after sign-ups close, swap names or shuffle if they like, then approve it. Golfers see their foursome and tee time once it\'s approved.'],
  ['partner', 'Can I always play with the same person?', 'Yes. On Profile, pick up to 3 people under "Like to play with." When you are in the same round, the foursomes keep you together if they can.'],
  SHOW_CALENDAR ? ['calendar', 'How do I add a round to my calendar?', 'Tap "Add to calendar" on the round. On iPhone a page opens with Apple Calendar and Google Calendar buttons. The event has reminders the evening before and 90 minutes ahead.']
    : ['calendar', 'How do I add a round to my calendar?', 'Tap "Add to Google Calendar" on the round. It opens Google Calendar with the date, tee time, course and your foursome filled in. Tap Save there. If you use a different calendar, add the round there by hand for now.'],
  ['alerts', 'What phone alerts can I get?', 'Moving up from the waitlist, foursomes being set or changed, a new round, and a reminder the evening before. Turn each one on or off on Profile under Phone alerts. On iPhone, alerts only work once the app is on your Home Screen.'],
  ['holes', 'Where do the hole maps come from?', "From OpenStreetMap, a free map that volunteers draw. When an organizer adds a course, the app looks it up there. If its holes are mapped, you get a map of each hole with the tees, green, bunkers and water. Swipe the map to change holes. You can keep private notes on each hole, and if you enter your score hole by hole, the app shows your average and best on every hole."],
  ['scores', 'How do I enter my score?', 'On the day of the round, open it and tap "Enter scores." Enter each hole as you go, for yourself or your whole foursome, so one person can keep score. If someone picks up, tap "Picked up" under their name: it puts down net double bogey (par plus 2, plus any handicap strokes they get there), so their round still counts. If you only have an 18-hole total, there is a link for that at the bottom. For an earlier round, go to Past rounds.'],
  ['leaderboard', 'How does the leaderboard work?', "It updates by itself as people enter holes, and ranks everyone against par for the holes they've played. Foursomes play best ball: the lowest score in the group counts on each hole. It starts without handicaps. Tap \"With handicaps\" to take off strokes, using the course's hole handicaps and the handicap on your profile. Tap a foursome or a golfer to see their card; a dot marks a hole where they get a stroke. Everyone in the group can see the scores."],
  ['handicap', 'How is my handicap estimate worked out?', "The official way: each score is compared with the course rating and slope for the tees you play there (pick them on the round or the course page), and your best recent rounds are averaged. It only sees rounds entered here, so your handicap app may show a different number. If you like the estimate, tap \"Use it on my profile\" so the foursomes balance with it."],
  ['privacy', 'Who can see my phone number?', 'Only approved members of the group. New people see nothing until an organizer lets them in, and phone numbers on invites stay with the organizers.'],
  ['install', 'How do I put the app on my phone?', 'On Profile, tap "Add this app to your Home Screen" for two quick steps. Then it opens like any other app.'],
  ['feedback', 'Something is wrong, or I have an idea', 'On Profile, tap "Send feedback or report a problem." The organizers see it.'],
];
// A small round ⓘ button that opens Help at one answer.
export const infoBtn = (topic) => h('button', { class: 'info', type: 'button', 'aria-label': 'Help: ' + (HELP.find((x) => x && x[0] === topic)?.[1] || 'how this works'), onClick: (e) => { e.stopPropagation(); go('help', { topic }); } }, 'i');
export function screenHelp() {
  const topic = S.params.topic;
  if (topic) setTimeout(() => document.getElementById('help-' + topic)?.scrollIntoView({ block: 'center' }), 0);
  return [header('Help', 'How it works', true), h('main', null,
    h('div', { class: 'list' }, HELP.filter(Boolean).map(([id, q, a]) => h('details', { class: 'faq', id: 'help-' + id, open: id === topic },
      h('summary', null, q), h('div', { class: 'ans' }, a)))),
    h('button', { class: 'btn ghost', onClick: () => go('feedback') }, "Didn't find it? Ask the organizers"))];
}
