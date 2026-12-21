// Weather forecasts for rounds (Open-Meteo).
import { doc, updateDoc } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { db, fmtTime, h, isOrganizer, parseDay, S, todayStr } from './core.js';
import { render } from './render.js';

// ---------- Weather ----------
// The forecast for the tee time, from Open-Meteo (free, no key). Forecasts go about 16 days ahead.
// A course's map position comes from Google when it was picked in course search; otherwise the town in
// its address is looked up once (and an organizer's phone saves the result on the course).
const STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', DC: 'District of Columbia' };
const WX = [[0, '☀️', 'Clear'], [2, '⛅', 'Partly cloudy'], [3, '☁️', 'Cloudy'], [48, '🌫️', 'Fog'], [57, '🌦️', 'Drizzle'], [67, '🌧️', 'Rain'], [77, '🌨️', 'Snow'], [82, '🌧️', 'Showers'], [86, '🌨️', 'Snow showers'], [99, '⛈️', 'Thunderstorms']];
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
  if (isOrganizer()) updateDoc(doc(db, 'courses', c.id), { lat: hit.latitude, lng: hit.longitude }).catch(() => {});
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
// A small "☀️ 72°" on the home screen's next-round card, for that tee time. Empty until the forecast is in.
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
    box.replaceChildren(h('span', { 'aria-hidden': 'true' }, icon), h('span', { 'aria-hidden': 'true' }, Math.round(d.temp[i]) + '°'));
  };
  if (key in weatherCache) show(); else loadWeather(r, c, () => { if (box.isConnected) show(); });
  return box;
}
// The weather card on a round: big icon and temperature at your tee time, rain and wind, and the
// next few hours of the round. Its colors follow the sky.
const wxSky = (code) => code <= 1 ? 'clear' : code <= 3 ? 'cloudy' : code <= 48 ? 'fog' : code >= 95 ? 'storm' : (code >= 71 && code <= 77) || code === 85 || code === 86 ? 'snow' : 'rain';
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
    const hours = [0, 1, 2, 3, 4].map((k) => start + k).filter((hh) => hh < 24 && at(hh) >= 0).map((hh) => {
      const j = at(hh);
      return h('div', { class: 'wx-hour' }, h('div', { class: 'small' }, hourLabel(hh)), h('div', { class: 'wx-hicon', 'aria-hidden': 'true' }, wxLabel(d.code[j])[1]),
        h('div', { style: 'font-weight:700' }, Math.round(d.temp[j]) + '°'), h('div', { class: 'small' }, (d.rain[j] ?? 0) + '%'));
    });
    box.replaceChildren(h('div', { class: 'wx sky-' + wxSky(d.code[i]), role: 'group', 'aria-label': 'Weather at your tee time' },
      h('div', { class: 'wx-top' },
        h('div', { class: 'wx-icon', 'aria-hidden': 'true' }, icon),
        h('div', null, h('div', { class: 'wx-temp' }, Math.round(d.temp[i]) + '°F'), h('div', null, label + ' at ' + fmtTime(time)))),
      h('div', { class: 'wx-chips' },
        h('span', null, '💧 ' + (d.rain[i] ?? 0) + '% chance of rain'),
        h('span', null, '💨 Wind ' + Math.round(d.wind[i]) + ' mph')),
      hours.length > 1 ? h('div', { class: 'wx-hours' }, hours) : null));
  };
  loadWeather(r, c, () => { if (box.isConnected) show(weatherCache[key]); else if (S.screen === 'round') render(); });
  if (key in weatherCache) show(weatherCache[key]);
  return box;
}
