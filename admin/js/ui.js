/* ==========================================================================
   Small UI toolkit. Everything is built with createElement/textContent:
   no data from the database is ever parsed as HTML.
   ========================================================================== */

/**
 * h('button', { class: 'btn', onclick: fn, disabled: true }, 'Lagre')
 * Attributes starting with "on" become event listeners; booleans toggle attributes.
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (key === 'value') el.value = value;
    else if (key === 'checked') el.checked = Boolean(value);
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  append(el, children);
  return el;
}

export function append(el, ...children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const clear = (el) => { el.replaceChildren(); return el; };

/* ---------- Icons (inline SVG paths; static, not user data) ---------- */
const ICONS = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  megaphone: 'M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1zm12-3a5 5 0 0 1 0 8m2.5-10.5a8.5 8.5 0 0 1 0 13',
  calendar: 'M4 6h16v14H4zM4 10h16M9 3v4m6-4v4',
  users: 'M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm13 9v-1a4 4 0 0 0-3-3.9M16 4.1a3 3 0 0 1 0 5.8',
  list: 'M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm7.4-3a7.4 7.4 0 0 0-.1-1.3l2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-2.2-1.3L14.3 3h-4l-.4 2.4a7.6 7.6 0 0 0-2.2 1.3l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.6l-2 1.6 2 3.4 2.4-1a7.6 7.6 0 0 0 2.2 1.3l.4 2.4h4l.4-2.4a7.6 7.6 0 0 0 2.2-1.3l2.4 1 2-3.4-2-1.6c.1-.4.1-.9.1-1.3z',
  plus: 'M12 5v14M5 12h14',
  chevronLeft: 'M15 18l-6-6 6-6',
  chevronRight: 'M9 18l6-6-6-6',
  x: 'M6 6l12 12M18 6L6 18',
  logout: 'M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 17l5-5-5-5M15 12H3',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18',
  bold: 'M7 5h6a3.5 3.5 0 0 1 0 7H7zm0 7h7a3.5 3.5 0 0 1 0 7H7z',
  italic: 'M10 5h8M6 19h8M14 5l-4 14',
  heading: 'M6 5v14M18 5v14M6 12h12',
  ul: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  ol: 'M10 6h10M10 12h10M10 18h10M4 5h1v4M4 9h2M4 15h2l-2 3h2',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  image: 'M4 5h16v14H4zM4 15l4-4 5 5 3-3 4 4M15 9h.01',
  menu: 'M4 7h16M4 12h16M4 17h16',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  refresh: 'M20 11a8 8 0 0 0-14.9-4M4 5v4h4M4 13a8 8 0 0 0 14.9 4M20 19v-4h-4',
  alert: 'M12 9v4m0 4h.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  check: 'M5 12l5 5L20 7',
};
export function icon(name, size = 18) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size); svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name] || '');
  svg.append(path);
  return svg;
}

/* ---------- Formatting (always Norwegian time) ---------- */
const TZ = 'Europe/Oslo';
export const fmtDate = (d) => new Intl.DateTimeFormat('nb-NO', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(d));
export const fmtDateTime = (d) => new Intl.DateTimeFormat('nb-NO', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(d));
export const fmtDay = (isoDate) => new Intl.DateTimeFormat('nb-NO', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(isoDate + 'T00:00:00Z'));
export function fmtRelative(d) {
  const diff = (new Date(d).getTime() - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat('nb-NO', { numeric: 'auto' });
  const abs = Math.abs(diff);
  if (abs < 60) return 'akkurat nå';
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), 'day');
  return fmtDate(d);
}

/** datetime-local value (Oslo time) ⇄ ISO timestamp */
export function isoToLocalInput(iso) {
  if (!iso) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
export function localInputToIso(value) {
  if (!value) return null;
  // Find the UTC instant whose Oslo wall-clock time equals `value` (handles DST).
  const guess = new Date(value + 'Z');
  for (const offset of [-60, -120, 0]) {
    const candidate = new Date(guess.getTime() + offset * 60000);
    if (isoToLocalInput(candidate.toISOString()) === value) return candidate.toISOString();
  }
  return new Date(value).toISOString();
}

/* ---------- Feedback ---------- */
let toastHost;
export function toast(message, kind = 'info', ms = 4500) {
  toastHost ||= document.body.appendChild(h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }));
  const t = h('div', { class: `toast toast--${kind}` }, icon(kind === 'error' ? 'alert' : 'check', 16), h('span', {}, message));
  toastHost.append(t);
  setTimeout(() => { t.classList.add('is-leaving'); setTimeout(() => t.remove(), 300); }, ms);
}

/** Modal dialog. Resolves with the value passed to close(), or null if dismissed. */
export function dialog({ title, body, actions = [], wide = false }) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: `modal${wide ? ' modal--wide' : ''}`, 'aria-labelledby': 'modal-title' });
    const close = (value = null) => { dlg.close(); dlg.remove(); resolve(value); };
    dlg.append(
      h('div', { class: 'modal__head' },
        h('h2', { class: 'modal__title', id: 'modal-title' }, title),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Lukk', onclick: () => close(null) }, icon('x'))),
      h('div', { class: 'modal__body' }, typeof body === 'function' ? body(close) : body),
      actions.length ? h('div', { class: 'modal__actions' }, actions.map((a) =>
        h('button', { class: `btn ${a.kind ? 'btn--' + a.kind : ''}`, type: 'button', onclick: () => (a.onclick ? a.onclick(close) : close(a.value)) }, a.label))) : null);
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(null); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) close(null); });
    document.body.append(dlg);
    dlg.showModal();
  });
}

export const confirmDialog = ({ title, message, confirmLabel = 'Bekreft', danger = false }) =>
  dialog({ title, body: h('p', {}, message), actions: [
    { label: 'Avbryt', value: false },
    { label: confirmLabel, value: true, kind: danger ? 'danger' : 'primary' },
  ] }).then(Boolean);

/** Disables a button while an async action runs and reports errors. */
export async function busy(button, fn) {
  const label = button?.textContent;
  if (button) { button.disabled = true; button.classList.add('is-busy'); }
  try { return await fn(); }
  catch (e) { toast(e.message || 'Noe gikk galt.', 'error', 7000); throw e; }
  finally { if (button) { button.disabled = false; button.classList.remove('is-busy'); if (label && !button.childElementCount) button.textContent = label; } }
}

export const ROLE_LABEL = { superuser: 'Superbruker', administrator: 'Administrator', editor: 'Redaktør' };
export const STATUS_LABEL = { source: 'Original', machine: 'Oversatt', manual: 'Manuelt rettet', failed: 'Feilet', pending: 'Venter', missing: 'Mangler' };

export function emptyState(text, action) {
  return h('div', { class: 'empty' }, h('p', {}, text), action || null);
}
