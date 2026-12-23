// The picture at the top of a course's page: a Google photo, or a satellite view when Google has none.
import { doc, updateDoc } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { db, h, ownsCourse, S } from './core.js';
import { placesFetch, related } from './find.js';
import { hasMap } from './holes.js';
import { render } from './render.js';

// Google gives 1,000 photos a month free, so each phone asks once per course until the app is reopened. Google's rules:
// only a place's id may be saved (as placeId on the course), never its photos, and the credit has to show with the photo.
const pics = {}; // course id -> 'loading', { src, by, link } or null when Google has none

// Google's id for a course saved before the app kept it: a golf course by that name within about 2 miles.
async function findPlace(c) {
  const at = (d) => ({ latitude: c.lat + d, longitude: c.lng + d });
  const hit = (await placesFetch('places:searchText', { method: 'POST', headers: { 'X-Goog-FieldMask': 'places.id' }, body: JSON.stringify({
    textQuery: c.name, includedType: 'golf_course', strictTypeFiltering: true, pageSize: 1, locationRestriction: { rectangle: { low: at(-0.03), high: at(0.03) } } }) })).places?.[0];
  if (!hit) return null;
  // The search can answer with the course next door, so check the name.
  const d = await placesFetch('places/' + encodeURIComponent(hit.id), { headers: { 'X-Goog-FieldMask': 'displayName,photos' } });
  if (!related(c.name, d.displayName?.text || '')) return null;
  if (ownsCourse(c)) updateDoc(doc(db, 'courseLibrary', c.id), { placeId: hit.id }).catch((e) => console.error(e));
  return d;
}
async function googlePhoto(c) {
  const place = c.placeId ? await placesFetch('places/' + encodeURIComponent(c.placeId), { headers: { 'X-Goog-FieldMask': 'photos' } }) : c.lat != null ? await findPlace(c) : null;
  const all = place?.photos || [], photo = all.find((p) => p.widthPx > p.heightPx) || all[0];
  if (!photo) return null;
  const { photoUri } = await placesFetch(photo.name + '/media?maxWidthPx=1000&skipHttpRedirect=true');
  const by = photo.authorAttributions?.[0];
  return photoUri ? { src: photoUri, by: by?.displayName || '', link: by?.uri ? by.uri.replace(/^\/\//, 'https://') : '' } : null;
}
// Fitted around the mapped holes when there are any, otherwise centered on the course's position.
function satelliteUrl(c) {
  const pts = (S.maps[c.id]?.holes || []).flatMap((x) => x.p), lat = pts.map((p) => p[0]), lng = pts.map((p) => p[1]), edge = 0.0015;
  const view = pts.length ? '[' + [Math.min(...lng) - edge, Math.min(...lat) - edge, Math.max(...lng) + edge, Math.max(...lat) + edge].map((x) => x.toFixed(5)).join(',') + ']' : c.lng + ',' + c.lat + ',15';
  return 'https://api.mapbox.com/styles/v1/mapbox/satellite-v9/static/' + view + '/640x360@2x?access_token=' + encodeURIComponent(S.settings.mapboxKey);
}
const noSatellite = new Set(); // courses whose satellite view didn't load
export function coursePhoto(c) {
  if (pics[c.id] === undefined) {
    pics[c.id] = S.settings.placesKey ? 'loading' : null;
    if (pics[c.id]) googlePhoto(c).catch((e) => { console.error(e); return null; }).then((p) => { pics[c.id] = p; if (S.screen === 'course') render(true); });
  }
  const p = pics[c.id], frame = (...kids) => h('div', { class: 'coursepic' }, ...kids);
  if (p === 'loading') return frame();
  if (p) return frame(h('img', { src: p.src, alt: 'Photo of ' + c.name, referrerpolicy: 'no-referrer', onError: () => { pics[c.id] = null; render(true); } }),
    h('div', { class: 'credit' }, p.by ? ['Photo: ', p.link ? h('a', { href: p.link, target: '_blank', rel: 'noopener' }, p.by) : p.by, ' · '] : null, h('span', { translate: 'no' }, 'Google Maps')));
  if (!S.settings.mapboxKey || c.lat == null || noSatellite.has(c.id)) return null;
  if (!hasMap(c.id) && S.maps[c.id] === undefined) return frame(); // wait for the hole maps, to know what to fit in
  return frame(h('img', { src: satelliteUrl(c), alt: 'Satellite view of ' + c.name, onError: () => { noSatellite.add(c.id); render(true); } }));
}
