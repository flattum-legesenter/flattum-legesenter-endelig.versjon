import { api } from '../api.js';
import { h, append, icon, fmtRelative, fmtDay, ROLE_LABEL, emptyState } from '../ui.js';
import { todayOslo, addDays } from '../hours.js';
import { announcementStatusChip } from './announcements.js';

function greeting() {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  return hour < 10 ? 'God morgen' : hour < 17 ? 'God dag' : 'God kveld';
}

export async function render(view, { me, navigate }) {
  const today = todayOslo();
  const [anns, cal] = await Promise.all([
    api.get('/announcement_overview?select=id,title,is_published,has_unpublished_changes,translations,updated_at&order=updated_at.desc&limit=6'),
    api.get(`/calendar_overview?select=id,start_date,end_date,status,open_time,close_time,title&end_date=gte.${today}&start_date=lte.${addDays(today, 90)}&order=start_date&limit=6`),
  ]);
  const needsAttention = anns.filter((a) => Object.values(a.translations || {}).some((t) => t.status === 'failed' || t.stale || t.status === 'missing' || t.status === 'pending'));
  const firstName = (me.display_name || '').split(' ')[0];

  append(view, 
    h('header', { class: 'page-head' },
      h('div', {},
        h('h1', { class: 'page-title' }, `${greeting()}${firstName ? ', ' + firstName : ''}`),
        h('p', { class: 'page-sub' }, `Innlogget som ${me.email} · ${ROLE_LABEL[me.role]}`))),

    h('section', { class: 'quick', 'aria-label': 'Hurtighandlinger' },
      quick('megaphone', 'Ny kunngjøring', 'Skriv en melding til pasientene', () => navigate('kunngjoringer/ny')),
      quick('calendar', 'Endre åpningstider', 'Stengte dager og endrede tider', () => navigate('kalender')),
      me.can.manage_staff ? quick('users', 'Legg til ansatt', 'Gi en kollega tilgang', () => navigate('ansatte')) : null),

    needsAttention.length ? h('div', { class: 'callout callout--warn' }, icon('alert'),
      h('div', {}, h('strong', {}, `${needsAttention.length} kunngjøring${needsAttention.length > 1 ? 'er' : ''} har oversettelser som må sjekkes.`),
        h('p', {}, 'Åpne kunngjøringen og velg «Oversett» før du publiserer.'))) : null,

    h('div', { class: 'grid-2' },
      h('section', { class: 'panel' },
        h('div', { class: 'panel__head' }, h('h2', {}, 'Siste kunngjøringer'), h('a', { href: '#/kunngjoringer', class: 'link' }, 'Se alle')),
        anns.length ? h('ul', { class: 'rows' }, anns.map((a) => h('li', {},
          h('a', { class: 'row-link', href: `#/kunngjoringer/${a.id}` },
            h('span', { class: 'row-link__main' }, h('strong', {}, a.title || 'Uten tittel'), h('span', { class: 'muted' }, `Endret ${fmtRelative(a.updated_at)}`)),
            announcementStatusChip(a)))))
          : emptyState('Ingen kunngjøringer ennå.')),
      h('section', { class: 'panel' },
        h('div', { class: 'panel__head' }, h('h2', {}, 'Kommende kalenderendringer'), h('a', { href: '#/kalender', class: 'link' }, 'Åpne kalender')),
        cal.length ? h('ul', { class: 'rows' }, cal.map((e) => h('li', {},
          h('a', { class: 'row-link', href: `#/kalender/${e.start_date}` },
            h('span', { class: 'row-link__main' },
              h('strong', {}, e.title),
              h('span', { class: 'muted' }, e.start_date === e.end_date ? fmtDay(e.start_date) : `${fmtDay(e.start_date)} – ${fmtDay(e.end_date)}`)),
            h('span', { class: `chip chip--${e.status}` },
              e.status === 'closed' ? 'Stengt' : e.status === 'modified' ? `${e.open_time.slice(0, 5)}–${e.close_time.slice(0, 5)}` : 'Åpent')))))
          : emptyState('Ingen endringer de neste 90 dagene. Helligdager håndteres automatisk.'))));
}

function quick(iconName, title, sub, onclick) {
  return h('button', { class: 'quick__item', type: 'button', onclick },
    h('span', { class: 'quick__icon' }, icon(iconName, 20)),
    h('span', {}, h('strong', {}, title), h('span', { class: 'muted' }, sub)));
}
