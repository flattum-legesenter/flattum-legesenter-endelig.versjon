/* ==========================================================================
   Flattum Legesenter – live content from the admin panel.

   Loads published announcements and calendar changes from Supabase (one
   read-only call, public data only) and plugs them into the existing page:
     * the "Informasjon" board shows the published announcements
     * the weekly hours table and "open now" status use calendar changes
       (via flattumCalendarEntry(), added to the page script)
   If Supabase can't be reached, the page keeps the content it already has.
   Everything from the database is inserted as text or via renderDoc(), never
   as HTML.
   ========================================================================== */
import { renderDoc } from './richtext.js';

const CONFIG = {
  supabaseUrl: 'https://YOUR-PROJECT-REF.supabase.co',
  supabaseAnonKey: 'YOUR-SUPABASE-PUBLISHABLE-OR-ANON-KEY',   // public by design; RLS decides what it can read
  refreshMinutes: 10,
  cacheKey: 'fl_site_content_v1',
  cacheMaxHours: 24,
};

const LABELS = {
  changes: { nb: 'Endringer i åpningstiden', en: 'Changes to opening hours', ar: 'تغييرات في ساعات العمل', pl: 'Zmiany godzin otwarcia',
             uk: 'Зміни в годинах роботи', so: 'Isbeddel saacadaha furitaanka', lt: 'Darbo laiko pakeitimai' },
  closed: { nb: 'Stengt', en: 'Closed', ar: 'مغلق', pl: 'Zamknięte', uk: 'Зачинено', so: 'Xidhan', lt: 'Uždaryta' },
};

let data = null;

const lang = () => { try { return currentLang; } catch { return 'nb'; } };          // global from the page script
const pick = (content, fallback) => (content && (content[lang()] || content[fallback] || content.nb)) || null;
const label = (key) => LABELS[key][lang()] || LABELS[key].nb;
const imageUrl = (src) => `${CONFIG.supabaseUrl}/storage/v1/object/public/${src.split('/').map(encodeURIComponent).join('/')}`;

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

/* ---------- announcements ---------- */
function renderAnnouncements() {
  const board = document.querySelector('.info-board');
  if (!board || !data) return;
  const now = Date.now();
  const visible = data.announcements.filter((a) =>
    (!a.show_from || Date.parse(a.show_from) <= now) && (!a.show_until || Date.parse(a.show_until) > now));
  board.replaceChildren(...visible.map((a) => {
    const c = pick(a.content);
    if (!c) return document.createTextNode('');
    const article = el('article', `info-entry${a.important ? ' info-entry--important' : ''}`);
    article.append(el('h3', 'info-entry__title', c.title));
    const body = el('div', 'info-entry__body');
    body.append(renderDoc(c.body, { document, imageUrl }));
    article.append(body);
    return article;
  }));
}

/* ---------- calendar notices under the hours table ---------- */
function isoToday() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
function renderCalendarNotices() {
  const host = document.getElementById('officeHoursTable')?.closest('.hours-block');
  if (!host || !data) return;
  document.getElementById('flattumCalendarNotices')?.remove();
  const today = isoToday();
  const limit = new Date(Date.parse(today) + 14 * 86400000).toISOString().slice(0, 10);
  const upcoming = data.calendar.filter((e) => e.end_date >= today && e.start_date <= limit)
    .map((e) => ({ e, c: pick(e.content, e.source_lang) })).filter(({ c }) => c && (c.description || c.extra_info));
  if (!upcoming.length) return;
  const box = el('div', 'hours-box');
  box.id = 'flattumCalendarNotices';
  box.append(el('div', 'hours-box__label', label('changes')));
  const fmt = new Intl.DateTimeFormat(lang() === 'nb' ? 'nb-NO' : lang(), { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
  for (const { e, c } of upcoming) {
    const p = el('p');
    const when = fmt.format(new Date(e.start_date + 'T00:00:00Z')) + (e.end_date !== e.start_date ? ' – ' + fmt.format(new Date(e.end_date + 'T00:00:00Z')) : '');
    p.append(el('strong', '', `${when}: ${c.title}`));
    for (const t of [c.description, c.extra_info]) if (t) { p.append(document.createElement('br'), document.createTextNode(t)); }
    box.append(p);
  }
  host.after(box);
}

/* ---------- glue ---------- */
function renderAll() {
  renderAnnouncements();
  renderCalendarNotices();
}

function apply(newData) {
  if (!newData || !Array.isArray(newData.announcements) || !Array.isArray(newData.calendar)) return;
  data = newData;
  window.__flattumCalendarEntries = data.calendar;
  // Rebuilds the hours table, today's status and (through the wrapper below) the announcements.
  if (typeof window.applyTranslations === 'function') window.applyTranslations(); else renderAll();
}

async function load() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${CONFIG.supabaseUrl}/rest/v1/rpc/site_content`, {
      method: 'POST', signal: controller.signal,
      headers: { apikey: CONFIG.supabaseAnonKey, authorization: `Bearer ${CONFIG.supabaseAnonKey}`, 'content-type': 'application/json' },
      body: '{}',
    });
    if (!res.ok) return;
    const fresh = await res.json();
    apply(fresh);
    try { localStorage.setItem(CONFIG.cacheKey, JSON.stringify({ at: Date.now(), data: fresh })); } catch { /* storage unavailable */ }
  } catch { /* offline or blocked: keep what the page shows */ }
  finally { clearTimeout(timer); }
}

// Re-render our parts whenever the page re-translates (language switch, minute timer).
if (!CONFIG.supabaseUrl.includes('YOUR-PROJECT-REF') && typeof window.applyTranslations === 'function') {
  const original = window.applyTranslations;
  window.applyTranslations = function (...args) { const r = original.apply(this, args); renderAll(); return r; };
}

// Until Supabase is configured (see docs/ADMIN.md) this script does nothing at all.
const configured = !CONFIG.supabaseUrl.includes('YOUR-PROJECT-REF');

// Show the last known content instantly, then refresh.
if (configured) try {
  const cached = JSON.parse(localStorage.getItem(CONFIG.cacheKey) || 'null');
  if (cached && Date.now() - cached.at < CONFIG.cacheMaxHours * 3600000) apply(cached.data);
} catch { /* ignore */ }
if (configured) {
  load();
  setInterval(load, CONFIG.refreshMinutes * 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
}
