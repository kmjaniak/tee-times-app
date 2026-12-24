// Weather forecasts for rounds (Open-Meteo).
import { doc, updateDoc } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { db, fmtTime, h, ownsCourse, parseDay, S, STATES, svgIcon, todayStr } from './core.js';
import { render } from './render.js';

// ---------- Weather ----------
// The forecast for the tee time, from Open-Meteo (free, no key). Forecasts go about 16 days ahead.
// A course's map position comes from Google when it was picked in course search; otherwise the town in
// its address is looked up once (and an admin's phone saves the result on the course).
const CLOUD = 'M7 15a4 4 0 01-.4-8A5.5 5.5 0 0117 5.7a4.7 4.7 0 01.3 9.3z';
const ICONS = {
  sun: 'M12 7.8a4.2 4.2 0 100 8.4 4.2 4.2 0 000-8.4zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4',
  partly: 'M8 20a3.6 3.6 0 01-.3-7.2 4.9 4.9 0 019.2-.8A4 4 0 0117.2 20zM4.7 10.6a4 4 0 016.6-4.1M8.4 1.8v1.5M2.9 4.1L4 5.2M1.2 9.6h1.5M13.9 4.1l-1.1 1.1',
  cloud: 'M7 18.5a4 4 0 01-.4-8A5.5 5.5 0 0117 9.2a4.7 4.7 0 01.3 9.3z',
  fog: 'M4 7h16M6 11h14M4 15h12M8 19h10',
  rain: CLOUD + 'M8 18l-1 3M12.5 18l-1 3M17 18l-1 3',
  snow: CLOUD + 'M8 18.5h.01M12 18.5h.01M16 18.5h.01M10 21.5h.01M14 21.5h.01',
  storm: CLOUD + 'M12.8 11l-2.8 4.5h4L11.2 21',
};
const wxIcon = (name) => svgIcon(ICONS[name], 'wxi ' + name);
const WX = [[0, 'sun', 'Clear'], [2, 'partly', 'Partly cloudy'], [3, 'cloud', 'Cloudy'], [48, 'fog', 'Fog'], [57, 'rain', 'Drizzle'], [67, 'rain', 'Rain'], [77, 'snow', 'Snow'], [82, 'rain', 'Showers'], [86, 'snow', 'Snow showers'], [99, 'storm', 'Thunderstorms']];
const wxLabel = (code) => WX.find(([max]) => code <= max) || WX[WX.length - 1];
const weatherCache = {}, weatherInflight = new Set();
export async function coursePosition(c) {
  if (c.lat != null && c.lng != null) return { lat: c.lat, lng: c.lng };
  const parts = (c.address || '').split(',').map((x) => x.trim()).filter(Boolean);
  const st = parts.length >= 2 ? (parts[parts.length - 1].match(/\b([A-Z]{2})\b/) || [])[1] : null;
  const town = st ? parts[parts.length - 2] : parts[parts.length - 1];
  if (!town) return null;
  const res = await (await fetch('https://geocoding-api.open-meteo.com/v1/search?count=10&language=en&format=json&countryCode=US&name=' + encodeURIComponent(town))).json();
  const hit = (res.results || []).find((x) => !st || x.admin1 === STATES[st]) || (res.results || [])[0];
  if (!hit) return null;
  if (ownsCourse(c)) updateDoc(doc(db, 'courseLibrary', c.id), { lat: hit.latitude, lng: hit.longitude }).catch(() => {});
  return { lat: hit.latitude, lng: hit.longitude };
}
// Fetch the hourly forecast for a round's day once, then call done. Does nothing if it's cached or on its way.
const weatherWaiting = {};
function loadWeather(r, c, done) {
  const key = r.courseId + '|' + r.date;
  if (key in weatherCache) return;
  (weatherWaiting[key] = weatherWaiting[key] || []).push(done);
  if (weatherInflight.has(key)) return;
  weatherInflight.add(key);
  (async () => {
    try {
      const pos = await coursePosition(c);
      if (!pos) { weatherCache[key] = null; return; }
      const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + pos.lat + '&longitude=' + pos.lng
        + '&hourly=temperature_2m,precipitation_probability,weather_code,wind_speed_10m&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&start_date=' + r.date + '&end_date=' + r.date;
      const d = await (await fetch(url)).json();
      weatherCache[key] = d.hourly?.time ? { time: d.hourly.time, temp: d.hourly.temperature_2m, rain: d.hourly.precipitation_probability, code: d.hourly.weather_code, wind: d.hourly.wind_speed_10m } : null;
    } catch (e) { console.error(e); weatherCache[key] = null; } finally {
      weatherInflight.delete(key);
      const waiting = weatherWaiting[key] || []; delete weatherWaiting[key];
      waiting.forEach((f) => f());
    }
  })();
}
// A small sun or cloud and "72°" on the home screen's next-round card, for that tee time. Empty until the forecast is in.
export function wxChip(r, time) {
  const c = S.courses[r.courseId];
  const days = (parseDay(r.date) - parseDay(todayStr())) / 864e5;
  if (!c || days < 0 || days > 15) return null;
  const key = r.courseId + '|' + r.date;
  const box = h('span', { class: 'wxchip' });
  const show = () => {
    const d = weatherCache[key];
    const i = d ? d.time.indexOf(r.date + 'T' + (time || '08:00').slice(0, 2) + ':00') : -1;
    if (i < 0) { box.replaceChildren(); return; }
    const [, icon, label] = wxLabel(d.code[i]);
    box.setAttribute('aria-label', label + ', ' + Math.round(d.temp[i]) + ' degrees');
    box.replaceChildren(h('span', { 'aria-hidden': 'true' }, wxIcon(icon)), h('span', { 'aria-hidden': 'true' }, Math.round(d.temp[i]) + '°'));
  };
  if (key in weatherCache) show(); else loadWeather(r, c, () => { if (box.isConnected) show(); });
  return box;
}
// The weather card on a round: big icon and temperature at your tee time, rain and wind, and the
// next few hours of the round.
const hourLabel = (hh) => ((hh + 11) % 12 + 1) + (hh >= 12 ? 'pm' : 'am');
export function weatherCard(r, time) {
  const c = S.courses[r.courseId];
  const days = (parseDay(r.date) - parseDay(todayStr())) / 864e5;
  if (!c || days < 0 || days > 15) return null;
  const key = r.courseId + '|' + r.date;
  const box = h('div', { 'aria-live': 'polite' });
  const show = (d) => {
    if (!d) { box.replaceChildren(); return; }
    const start = Number(time.slice(0, 2));
    const at = (hh) => d.time.indexOf(r.date + 'T' + String(hh).padStart(2, '0') + ':00');
    const i = at(start);
    if (i < 0) { box.replaceChildren(); return; }
    const [, icon, label] = wxLabel(d.code[i]);
    const hours = [1, 2, 3, 4, 5].map((k) => start + k).filter((hh) => hh < 24 && at(hh) >= 0).map((hh) => {
      const j = at(hh);
      return h('div', { class: 'wx-hour' }, h('div', { class: 'muted small' }, hourLabel(hh)), h('div', { class: 'wx-hicon', 'aria-hidden': 'true' }, wxIcon(wxLabel(d.code[j])[1])),
        h('div', { style: 'font-weight:600' }, Math.round(d.temp[j]) + '°'), h('div', { class: 'muted small' }, (d.rain[j] ?? 0) + '%'));
    });
    box.replaceChildren(h('div', { class: 'card wx', role: 'group', 'aria-label': 'Weather at your tee time' },
      h('div', { class: 'wx-top' },
        h('div', { class: 'wx-icon', 'aria-hidden': 'true' }, wxIcon(icon)),
        h('div', { class: 'grow' }, h('div', { class: 'wx-temp' }, Math.round(d.temp[i]) + '°', h('span', { class: 'wx-label' }, label)),
          h('div', { class: 'muted' }, 'At ' + fmtTime(time) + ' · ' + (d.rain[i] ?? 0) + '% rain · wind ' + Math.round(d.wind[i]) + ' mph'))),
      hours.length > 1 ? h('div', { class: 'wx-hours' }, hours) : null));
  };
  loadWeather(r, c, () => { if (box.isConnected) show(weatherCache[key]); else if (S.screen === 'round') render(); });
  if (key in weatherCache) show(weatherCache[key]);
  return box;
}
