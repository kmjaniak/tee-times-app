# Tee Times

A golf group app: who's playing, where, and with whom. Plain JavaScript with no build step, hosted on GitHub Pages, with Firebase (Auth + Firestore) for sign-in and data. Golfers add it to their phone's Home Screen.

## What it does

- **Rounds**: organizers post rounds and run the ones they post; golfers sign up, with a waitlist when a round is full. Organizers follow three steps on each round: watch sign-ups (adding golfers who don't use the app, or marking them maybe or can't make it) and close them, check and approve the foursomes, then share them in a group text. Foursomes are balanced by handicap and mixed up so people don't keep playing with the same golfers, golfers can ask to play with partners, and golfers see their tee time once the foursomes are approved. The home card shows the next round with its weather forecast.
- **Courses**: the group's courses by state, nearest first (using the phone's location), or A to Z. Golfers can star their favorites, which are listed first. A course's page has a photo (from Google, or a satellite view), upcoming rounds there, your own scores there, the scorecard, tees and hole maps, and the admins' notes. Admins add one by typing its name or tapping "Find courses near me"; one search covers Google Places and OpenGolfAPI, nearest first, and fills in the address, phone, scorecard and tees. Admins can tap "Find hole maps" to pull each hole (tees, greens, bunkers, water) from OpenStreetMap.
- **Hole maps**: satellite photos of each hole from Mapbox, rotated so the tee is at the bottom, with yards to the front, middle and back of the green from where you stand, and how much the hole plays uphill or downhill. Without a Mapbox token the app draws the hole instead. The Map and Score buttons at the top switch between a hole's map and its scoring page; looking ahead on the map keeps your place in the scoring, and both show the hole's yards from your tees when the scorecard has them.
- **Scores**: enter a gross score, or score hole by hole for your whole foursome with plus and minus buttons that start at par. Entered scores are marked like on a paper scorecard (circles under par, squares over). Members enter scores for their own foursome, organizers for anyone in their round, and admins for anyone. "Picked up" puts down net double bogey so the round still counts. Golfers pick which of a course's tees they play, for handicap estimates. Scores are saved on the phone until there's signal.
- **Live leaderboard**: on round day everyone sees best ball (foursome against foursome) and individual standings, with or without handicaps (course handicaps from each golfer's tees, given on the hardest holes; best ball uses 75% of them or all, as an admin sets), update as holes are entered. Each golfer can keep private notes on any hole and see their past scores on it.
- **My stats**: on Profile, a golfer's own past year: average, best, handicap estimate, a chart of every score, and, from hole-by-hole cards, birdies, pars and bogeys and scoring on par 3s, 4s and 5s.
- **Export**: from My stats, a golfer can share or save all their own rounds as a CSV file, with columns that match Squabbit's import and handicap programs. Golf Pad's support team can load the rounds too. The page says what each app takes.
- **Celebrations**: a birdie flies a bluebird across the screen, an eagle or better flies a bald eagle, and a hole-in-one takes the screen over. When a round is over, everyone who played sees the winner once, with confetti, and can share a picture of the results in the group text. The birds, the winner's cup and the things on the trophies are 3D models, saved as pictures in `icons/birds/` and `icons/trophies/` and shown by `js/birds.js`. The models are in `scripts/birds`. Phones set to reduce motion get the message without the movement.
- **Trophy case**: 22 trophies worked out from the scores in the app, such as a first birdie, breaking 90 or 10 rounds. Golfers see their own from Profile and anyone's from the Group tab. The rules are `earnTrophies` in `logic.js`, and nothing extra is stored.
- **Roles**: admins set each person to member, organizer or admin (Group > ••• > Roles, or when adding someone, where it starts once they join). Organizers can post rounds and run their own, with co-organizers if they like. Admins run every round and the group itself.
- **Group**: a tab where everyone sees the roster. Admins can see who has opened the app, add golfers without inviting them, sign people up for rounds, and send invites by link, so phone numbers and emails never need to be shared. The ••• button there has the group name and photo, roles, feedback and settings. Standings are on this tab too.
- **More than one group**: tap the group's name on Home, Courses or Group to switch, join another or create one (up to 3 each; the creator is its admin). Groups can't see each other. People get in with an invite: the group's QR code or invite code, which admins make, replace or turn off under Group > Invites, an invited email, or a one-time link by text. Anyone can leave from the bottom of the Group tab, except the last admin. Admins can delete a group; it closes at once, can be brought back for 30 days, and is then erased by the alerts job. A golfer's name, photo, phone, handicap and usual tees are the same in every group they're in.
- **Alerts**: each says which group it's from. Optional phone alerts when you come off the waitlist, foursomes are set, a new round is posted, or the evening before you play.
- **Dad joke of the day**: on the home screen, the same joke for everyone each day. Tap for the punchline, or for another one. There are 365, so none repeats within a year. Add your own in `js/joke-list.js`.
- **On a computer**: the app works in any web browser at https://kmjaniak.github.io/tee-times-app/. Profile shows the address, with a button to copy it.
- **Help and feedback**: a help page in the app, and a feedback form for the group's admins. The first group's feedback is also filed as a GitHub issue, without the sender's name.

## Files

- `index.html`: the page and all of the app's styles
- `app.js`: the starting point; it loads the files in `js/`
- `js/`: the app's code, one file per area: `core.js` (Firebase, the DOM helper, shared state and helpers), `data.js` (live data), `render.js` (routing, header, tab bar), and `signin`, `groups` (switching, creating and joining groups, and the invite code), `qr` (draws the QR code), `invites`, `rounds`, `pairings`, `courses`, `find` (course search, distance and states), `photo` (the picture on a course's page), `weather`, `scores`, `profile`, `organizer`, `group`, `holes`, `satellite`, `live` (scorecards and the leaderboard), `celebrate` (birdies, the winner and the results picture), `trophies`, `stats` (My stats), `export` (scores as a file for other apps), `help`, `jokes` and `joke-list`
- `logic.js`: sign-up/waitlist order and handicap-balanced foursomes, kept separate so the app and the alerts job can share it
- `config.js`: Firebase web settings (not secret; they ship to every phone)
- `firestore.rules`: database rules
- `tests/`: checks the rules, including that one group can't get at another's data
- `calendar.html`: the Apple Calendar page for iPhone (hidden for now; rounds show an "Add to Google Calendar" button instead)
- `sw.js`, `manifest.webmanifest`, `icons/`: let phones add the app to the Home Screen
- `scripts/alerts.mjs`: the phone alerts and feedback job

## How the data is laid out

- `groups/{id}`: one group's name, roles and settings. Inside it: `members`, `access`, `invites`, `linkInvites`, `joinCode` (the invite code), `feedback`, `courses` (which courses are on the group's list, and its notes), `alertState`, and `rounds`, each with its `signups`, `maybes`, `outs`, `cards` and `scores`.
- `courseLibrary` and `courseMaps`: facts about each course and its hole maps, shared by every group. Only admins of the group that added a course can change it.
- `people/{uid}`: which groups a login is in, which one it has open, and which ones it created (that's what caps it at 3).
- `joinCodes/{code}`: which group an invite code is for. Nobody can list these, and the group checks the code itself.
- `myHoles` and `pushDevices`: a golfer's own hole notes, and their phones.

In the code, `gdoc()` and `gcol()` (in `js/core.js`) point inside the group that's open.

## Outside services

None of these need a paid account.

- **Firebase**: sign-in and data.
- **OpenGolfAPI**: course search, scorecards and tees. No key needed.
- **Google Places** (optional): more course search results, with street addresses, phones and websites, and the photo on each course's page (1,000 photo views a month are free). An admin pastes an API key under Group > ••• > Settings.
- **OpenStreetMap** (Nominatim and Overpass): course outlines and hole maps. Fetched once by an admin and saved to Firestore.
- **Open-Meteo**: weather forecasts and elevation for uphill/downhill.
- **Mapbox**: satellite photos. An admin pastes a public token (it starts with `pk.`) under Group > ••• > Settings. The token is stored in Firestore, not in this repo.

## Deploying

Pushes to `main` go live through the "Publish app to GitHub Pages" action (`.github/workflows/pages.yml`). It tests and publishes the database rules first, then the app, so if the rules fail their tests nothing goes out.

When a change edits cached files, bump `CACHE` in `sw.js` so phones pick it up.

## Database rules

`firestore.rules` is published with the app, through the Firebase Rules API. It uses the repo secret `FIREBASE_SERVICE_ACCOUNT`, a Google service account key with the Firebase Rules Admin role. Pull requests run the tests in `tests/` too. To run them yourself (needs Java 21): `npm install --prefix tests && npm test --prefix tests`.

## Alerts job

`.github/workflows/alerts.yml` runs `scripts/alerts.mjs` every 15 minutes. It uses the same `FIREBASE_SERVICE_ACCOUNT` secret, plus GitHub's built-in token to file feedback as issues.
