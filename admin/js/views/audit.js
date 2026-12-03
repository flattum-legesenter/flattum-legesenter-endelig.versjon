/* Activity log (administrators and superusers; enforced by RLS). Values are shown as text only. */
import { api } from '../api.js';
import { h, append, clear, fmtDateTime, emptyState } from '../ui.js';

const ACTIONS = {
  'login.success': 'Logget inn', 'login.denied': 'Innlogging avvist',
  'staff.add': 'La til ansatt', 'staff.update': 'Endret ansatt', 'staff.remove': 'Fjernet tilgang', 'staff.seed_superusers': 'Superbrukere opprettet',
  'announcement.publish': 'Publiserte kunngjøring', 'announcement.unpublish': 'Avpubliserte kunngjøring', 'announcement.translate': 'Oversatte kunngjøring',
  'announcements.insert': 'Opprettet kunngjøring', 'announcements.update': 'Endret kunngjøring', 'announcements.delete': 'Slettet kunngjøring',
  'announcement_content.insert': 'Skrev tekst', 'announcement_content.update': 'Endret tekst', 'announcement_content.delete': 'Fjernet tekst',
  'calendar_entries.insert': 'La til kalenderdag', 'calendar_entries.update': 'Endret kalenderdag', 'calendar_entries.delete': 'Fjernet kalenderdag',
  'calendar_entry_content.insert': 'Skrev kalendertekst', 'calendar_entry_content.update': 'Endret kalendertekst', 'calendar.translate': 'Oversatte kalendertekst',
  'rate_limit.exceeded': 'For mange forespørsler',
};
const GROUPS = { '': 'Alle hendelser', 'login.': 'Innlogging', 'staff.': 'Ansatte', 'announcement': 'Kunngjøringer', 'calendar': 'Kalender' };
const PAGE = 50;

export async function render(view) {
  let group = ''; let offset = 0; let rows = [];
  const listHost = h('div');
  const more = h('button', { class: 'btn btn--ghost', type: 'button', onclick: () => load(true) }, 'Vis eldre');

  async function load(append = false) {
    offset = append ? offset + PAGE : 0;
    const filter = group ? `&action=like.${encodeURIComponent(group + '*')}` : '';
    const page = await api.get(`/audit_log?select=id,at,actor_email,action,object_type,object_id,old_value,new_value&order=id.desc&limit=${PAGE}&offset=${offset}${filter}`);
    rows = append ? rows.concat(page) : page;
    more.hidden = page.length < PAGE;
    draw();
  }

  function draw() {
    clear(listHost).append(rows.length ? h('ol', { class: 'log' }, rows.map((r) => h('li', { class: 'log__item' },
      h('div', { class: 'log__main' },
        h('span', { class: `log__dot log__dot--${r.action.split('.')[0].replace(/_.*/, '')}` }),
        h('strong', {}, ACTIONS[r.action] || r.action),
        h('span', { class: 'muted' }, r.actor_email || 'system'),
        h('time', { class: 'muted log__time', datetime: r.at }, fmtDateTime(r.at))),
      (r.old_value || r.new_value) ? h('details', { class: 'log__details' }, h('summary', {}, 'Detaljer'),
        h('div', { class: 'log__diff' },
          r.old_value ? h('div', {}, h('span', { class: 'hint' }, 'Før'), h('pre', {}, JSON.stringify(r.old_value, null, 2))) : null,
          r.new_value ? h('div', {}, h('span', { class: 'hint' }, 'Etter'), h('pre', {}, JSON.stringify(r.new_value, null, 2))) : null)) : null)))
      : emptyState('Ingen hendelser.'));
  }

  const select = h('select', { class: 'input input--auto', 'aria-label': 'Filtrer', onchange: (e) => { group = e.target.value; load(); } },
    Object.entries(GROUPS).map(([v, l]) => h('option', { value: v }, l)));
  await load();
  append(view, 
    h('header', { class: 'page-head' },
      h('div', {}, h('h1', { class: 'page-title' }, 'Aktivitetslogg'),
        h('p', { class: 'page-sub' }, 'Alle innlogginger og endringer. Loggen kan ikke endres eller slettes.')),
      select),
    listHost, h('div', { class: 'center' }, more));
}
