/* ==========================================================================
   Opening-hours rules, identical to the public site:
     normal weekdays 08:30–15:00, weekends closed, Norwegian public holidays
     closed, and calendar entries override all of that.
   Dates are 'YYYY-MM-DD' strings (calendar dates, no time zone).
   ========================================================================== */
export const NORMAL = Object.freeze({ open: '08:30', close: '15:00' });

const FIXED = { '01-01': '1. nyttårsdag', '05-01': 'Arbeidernes dag', '05-17': 'Grunnlovsdag', '12-25': '1. juledag', '12-26': '2. juledag' };
const EASTER = { '-3': 'Skjærtorsdag', '-2': 'Langfredag', 0: '1. påskedag', 1: '2. påskedag', 39: 'Kristi himmelfartsdag', 49: '1. pinsedag', 50: '2. pinsedag' };

export const toIso = (d) => d.toISOString().slice(0, 10);
export const fromIso = (s) => new Date(s + 'T00:00:00Z');
export const addDays = (iso, n) => toIso(new Date(fromIso(iso).getTime() + n * 86400000));

function easterSunday(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return toIso(new Date(Date.UTC(year, month - 1, day)));
}

const cache = {};
export function holidayName(iso) {
  const year = Number(iso.slice(0, 4));
  if (!cache[year]) {
    const map = {};
    for (const [md, name] of Object.entries(FIXED)) map[`${year}-${md}`] = name;
    const easter = easterSunday(year);
    for (const [offset, name] of Object.entries(EASTER)) map[addDays(easter, Number(offset))] ??= name;
    cache[year] = map;
  }
  return cache[year][iso] || null;
}

/** Today's date in Norway. */
export function todayOslo() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

export const entryFor = (iso, entries) => entries.find((e) => e.start_date <= iso && iso <= e.end_date) || null;

/**
 * What the public site shows for a date.
 * @returns {{ state: 'open'|'closed'|'modified', open?, close?, label?, entry?, holiday? }}
 */
export function dayInfo(iso, entries = []) {
  const entry = entryFor(iso, entries);
  const dow = fromIso(iso).getUTCDay();
  const weekend = dow === 0 || dow === 6;
  const holiday = holidayName(iso);
  if (entry) {
    if (entry.status === 'closed') return { state: 'closed', label: entry.title, entry, holiday };
    if (entry.status === 'modified') return { state: 'modified', open: entry.open_time?.slice(0, 5), close: entry.close_time?.slice(0, 5), label: entry.title, entry, holiday };
    return { state: 'open', ...NORMAL, label: entry.title, entry, holiday };
  }
  if (weekend) return { state: 'closed', holiday };
  if (holiday) return { state: 'closed', label: holiday, holiday };
  return { state: 'open', ...NORMAL };
}
