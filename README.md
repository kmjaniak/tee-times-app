# Tee Times

A golf group app: who's playing, where, and with whom. Plain JavaScript with no build step, hosted on Netlify, with Firebase (Auth + Firestore) for sign-in and data.

## Files

- `index.html`, `app.js`: the app's screens
- `logic.js`: sign-up/waitlist order and handicap-balanced foursomes, kept separate so it can be tested
- `config.js`: Firebase web settings (not secret; they ship to every phone)
- `firestore.rules`: database rules. Paste into Firebase console > Firestore > Rules and publish whenever they change
- `sw.js`, `manifest.webmanifest`, `icons/`: let phones add the app to the Home Screen

## Deploying

Connect this repo to the Netlify site (Site configuration > Build & deploy > Link repository), with no build command and `.` as the publish directory. Pushes to `main` go live; pull requests get a preview link.

When a change edits cached files, bump `CACHE` in `sw.js` so phones pick it up.
