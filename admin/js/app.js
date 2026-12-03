/* ==========================================================================
   Admin panel shell: sign-in, layout, navigation.
   Showing or hiding menu items is only a convenience – every action is
   authorised again by the database.
   ========================================================================== */
import * as auth from './auth.js';
import { CONFIG } from './config.js';
import { api } from './api.js';
import { h, icon, clear, ROLE_LABEL, toast } from './ui.js';
import * as overview from './views/overview.js';
import * as announcements from './views/announcements.js';
import * as calendar from './views/calendar.js';
import * as staff from './views/staff.js';
import * as audit from './views/audit.js';
import * as settings from './views/settings.js';

const ROUTES = [
  { path: 'oversikt', label: 'Oversikt', icon: 'home', view: overview },
  { path: 'kunngjoringer', label: 'Kunngjøringer', icon: 'megaphone', view: announcements },
  { path: 'kalender', label: 'Kalender', icon: 'calendar', view: calendar },
  { path: 'ansatte', label: 'Ansatte', icon: 'users', view: staff, can: 'manage_staff' },
  { path: 'logg', label: 'Aktivitetslogg', icon: 'list', view: audit, can: 'view_audit_log' },
  { path: 'innstillinger', label: 'Innstillinger', icon: 'settings', view: settings },
];

const root = document.getElementById('app');
const ctx = { me: null, languages: [], navigate };

// Refuse to run inside a frame (clickjacking protection; GitHub Pages can't send frame-ancestors).
if (window.top !== window.self) {
  document.body.textContent = 'Adminpanelet kan ikke vises i en ramme.';
  throw new Error('framed');
}

function navigate(path) {
  if (location.hash !== '#/' + path) location.hash = '#/' + path; else route();
}

function signInScreen(message) {
  const reason = auth.takeSignOutReason();
  const notice = message || (reason === 'idle' ? 'Du ble logget ut etter en periode uten aktivitet.'
    : reason === 'expired' ? 'Økten er utløpt. Logg inn igjen.' : null);
  clear(root).append(h('main', { class: 'signin' },
    h('div', { class: 'signin__card' },
      h('p', { class: 'signin__brand' }, 'Flattum Legesenter'),
      h('h1', { class: 'signin__title' }, 'Adminpanel'),
      h('p', { class: 'signin__lead' }, 'Logg inn med Google-kontoen din. Bare ansatte som er lagt til av en administrator får tilgang.'),
      notice ? h('p', { class: 'signin__notice', role: 'alert' }, icon('alert', 16), notice) : null,
      h('button', { class: 'btn btn--primary btn--google', type: 'button', onclick: (e) => { e.currentTarget.disabled = true; auth.signIn(); } },
        googleMark(), 'Logg inn med Google'),
      h('p', { class: 'signin__privacy' }, 'Dette systemet er kun for innhold på nettsiden og åpningstider. Ikke legg inn pasientopplysninger.'))));
}

function googleMark() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 48 48'); svg.setAttribute('width', 18); svg.setAttribute('height', 18); svg.setAttribute('aria-hidden', 'true');
  [['#EA4335', 'M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.6 13.3l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z'],
   ['#4285F4', 'M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.7 6c4.5-4.2 6.9-10.3 6.9-17.7z'],
   ['#FBBC05', 'M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s.9 7.4 2.6 10.7l7.9-6.1z'],
   ['#34A853', 'M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.1 1.4-4.9 2.3-8.2 2.3-6.3 0-11.6-4.2-13.5-9.9l-7.9 6.1C6.6 42.6 14.6 48 24 48z']]
    .forEach(([fill, d]) => { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('fill', fill); p.setAttribute('d', d); svg.append(p); });
  return svg;
}

function layout() {
  const allowed = ROUTES.filter((r) => !r.can || ctx.me.can[r.can]);
  const nav = h('nav', { class: 'sidebar__nav', 'aria-label': 'Hovedmeny' },
    allowed.map((r) => h('a', { href: '#/' + r.path, class: 'navlink', dataset: { path: r.path } }, icon(r.icon), h('span', {}, r.label))));
  const sidebar = h('aside', { class: 'sidebar', id: 'sidebar' },
    h('div', { class: 'sidebar__brand' }, h('span', { class: 'sidebar__logo' }, 'F'), h('span', {}, 'Flattum ', h('span', { class: 'muted' }, 'Admin'))),
    nav,
    h('div', { class: 'sidebar__foot' },
      h('a', { class: 'navlink', href: '/', target: '_blank', rel: 'noopener' }, icon('globe'), h('span', {}, 'Se nettsiden')),
      h('div', { class: 'sidebar__me' },
        h('span', { class: 'avatar', 'aria-hidden': 'true' }, initials(ctx.me.display_name || ctx.me.email)),
        h('div', { class: 'sidebar__who' },
          h('strong', {}, ctx.me.display_name || ctx.me.email),
          h('span', {}, ROLE_LABEL[ctx.me.role])),
        h('button', { class: 'icon-btn', type: 'button', title: 'Logg ut', 'aria-label': 'Logg ut',
          onclick: async () => { await auth.signOut(); signInScreen('Du er logget ut.'); } }, icon('logout')))));
  const main = h('main', { class: 'main', id: 'main', tabindex: '-1' });
  const topbar = h('header', { class: 'topbar' },
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Meny', 'aria-controls': 'sidebar', 'aria-expanded': 'false',
      onclick: (e) => { const open = document.body.classList.toggle('nav-open'); e.currentTarget.setAttribute('aria-expanded', String(open)); } }, icon('menu')),
    h('span', { class: 'topbar__title' }, 'Flattum Admin'));
  clear(root).append(h('div', { class: 'shell' }, sidebar, h('div', { class: 'shell__body' }, topbar, main)));
}

const initials = (name) => name.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('');

let renderToken = 0;
async function route() {
  if (!ctx.me) return;
  const [path, ...rest] = location.hash.replace(/^#\/?/, '').split('/');
  const r = ROUTES.find((x) => x.path === path && (!x.can || ctx.me.can[x.can])) || ROUTES[0];
  if (r.path !== path) { history.replaceState(null, '', '#/' + r.path); }
  document.body.classList.remove('nav-open');
  document.querySelectorAll('.navlink[data-path]').forEach((a) => a.toggleAttribute('aria-current', a.dataset.path === r.path));
  const main = document.getElementById('main');
  const token = ++renderToken;
  clear(main).append(h('div', { class: 'loading', role: 'status' }, h('span', { class: 'spinner' }), 'Laster…'));
  try {
    const view = h('div', { class: 'view' });
    await r.view.render(view, { ...ctx, params: rest.map(decodeURIComponent) });
    if (token === renderToken) { clear(main).append(view); main.focus({ preventScroll: true }); }
    document.title = `${r.label} – Flattum Admin`;
  } catch (e) {
    if (token !== renderToken) return;
    if (e.status === 401) return start();
    clear(main).append(h('div', { class: 'view' }, h('div', { class: 'callout callout--error' }, icon('alert'),
      h('div', {}, h('strong', {}, 'Kunne ikke laste siden.'), h('p', {}, e.message || 'Prøv igjen.')))));
  }
}

async function start(message) {
  if (CONFIG.supabaseUrl.includes('YOUR-PROJECT-REF')) {
    clear(root).append(h('main', { class: 'signin' }, h('div', { class: 'signin__card' },
      h('p', { class: 'signin__brand' }, 'Flattum Legesenter'),
      h('h1', { class: 'signin__title' }, 'Adminpanel'),
      h('p', { class: 'signin__notice', role: 'status' }, icon('alert', 16), 'Adminpanelet er ikke satt opp ennå. Se docs/ADMIN.md.'))));
    return;
  }
  const { error } = await auth.init();
  if (error || !auth.getSession()) return signInScreen(error || message);
  try {
    ctx.me = await api.rpc('staff_session_start');
  } catch (e) {
    ctx.me = null;
    if (e.status !== 401) return signInScreen('Fikk ikke kontakt med serveren. Prøv igjen om litt.');
  }
  if (!ctx.me) {
    await auth.signOut();
    return signInScreen('Denne Google-kontoen har ikke tilgang til adminpanelet. Kontakt en administrator.');
  }
  ctx.languages = await api.get('/languages?enabled=eq.true&select=code,native_name,name,dir,is_default&order=sort_order');
  layout();
  route();
}

auth.onChange((s) => { if (!s && ctx.me) { ctx.me = null; signInScreen(); } });
addEventListener('hashchange', route);
addEventListener('unhandledrejection', (e) => { if (e.reason?.message) console.error(e.reason); });
start().catch(() => { toast('Noe gikk galt under oppstart.', 'error'); signInScreen(); });
