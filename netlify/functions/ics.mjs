// Add to calendar for the iPhone Home Screen app.
// A Home Screen app can't open a calendar file the app makes itself, but it can open a web address.
// So the app opens /ics?... here, and this returns the round as a calendar file, which iPhone shows
// as "Add to Calendar". It only builds a golf round from a few short fields: no names, nothing stored.
const clean = (s, max) => String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const esc = (s) => s.replace(/\\/g, '\\\\').replace(/[,;]/g, (c) => '\\' + c);
const fmt12 = (hh, mm) => ((+hh % 12) || 12) + ':' + mm + (+hh < 12 ? ' am' : ' pm');

export function buildIcs(params, now = new Date()) {
  const id = clean(params.get('id'), 40), date = clean(params.get('date'), 10), time = clean(params.get('time'), 5);
  if (!/^[A-Za-z0-9_-]+$/.test(id) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const course = clean(params.get('course'), 80) || 'golf', addr = clean(params.get('addr'), 200);
  const [y, m, d] = date.split('-'), [hh, mm] = time.split(':');
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const alarm = (trig, text) => ['BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:' + trig, 'DESCRIPTION:' + esc(text), 'END:VALARM'];
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Tee Times//EN', 'BEGIN:VEVENT',
    'UID:round-' + id + '@tee-times', 'DTSTAMP:' + stamp,
    'DTSTART:' + y + m + d + 'T' + hh + mm + '00', 'DURATION:PT4H30M',
    'SUMMARY:' + esc('Golf at ' + course),
    addr ? 'LOCATION:' + esc(addr) : null,
    'DESCRIPTION:' + esc('Your foursome is in the Tee Times app.'),
    ...alarm('-P1D', 'Golf tomorrow at ' + fmt12(hh, mm) + ', ' + course),
    ...alarm('-PT90M', 'Tee time at ' + fmt12(hh, mm)),
    'END:VEVENT', 'END:VCALENDAR'].filter(Boolean).join('\r\n') + '\r\n';
}

export default async (req) => {
  const ics = buildIcs(new URL(req.url).searchParams);
  if (!ics) return new Response('Missing or bad round details.', { status: 400, headers: { 'content-type': 'text/plain' } });
  return new Response(ics, { headers: { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'inline; filename="tee-time.ics"', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
};

export const config = { path: '/ics' };
