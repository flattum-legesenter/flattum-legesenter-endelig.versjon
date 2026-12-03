/* ==========================================================================
   Calendar: overrides of the normal opening hours shown on the public site.
   Normal weekdays, weekends and Norwegian public holidays are automatic;
   entries here are the exceptions (closed days, changed hours, extra
   opening, notices). Changes are live on the website at once.
   ========================================================================== */
import { api } from '../api.js';
import { h, append, icon, clear, toast, confirmDialog, busy, fmtDay } from '../ui.js';
import { dayInfo, todayOslo, addDays, fromIso, toIso, NORMAL, holidayName } from '../hours.js';

const MONTHS = ['januar', 'februar', 'mars', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'desember'];
const WEEKDAYS = ['Man', 'Tir', 'Ons', 'Tor', 'Fre', 'Lør', 'Søn'];
const DAY_NAMES = ['søndag', 'mandag', 'tirsdag', 'onsdag', 'torsdag', 'fredag', 'lørdag'];
const STATUS_TEXT = { open: 'Åpent', closed: 'Stengt', modified: 'Endrede tider' };

export async function render(view, ctx) {
  const today = todayOslo();
  const focus = /^\d{4}-\d{2}-\d{2}$/.test(ctx.params[0] || '') ? ctx.params[0] : null;
  let month = (focus || today).slice(0, 7);          // 'YYYY-MM'
  let entries = [];

  const gridHost = h('div', { class: 'cal' });
  const sideHost = h('aside', { class: 'panel cal-side', 'aria-live': 'polite' });
  const titleEl = h('h2', { class: 'cal-head__title' });

  async function loadEntries() {
    const [y, m] = month.split('-').map(Number);
    const from = toIso(new Date(Date.UTC(y, m - 2, 20)));
    const to = toIso(new Date(Date.UTC(y, m, 12)));
    entries = await api.get(`/calendar_overview?select=*&end_date=gte.${from}&start_date=lte.${to}&order=start_date`);
  }

  function drawGrid() {
    const [y, m] = month.split('-').map(Number);
    titleEl.textContent = `${MONTHS[m - 1][0].toUpperCase()}${MONTHS[m - 1].slice(1)} ${y}`;
    const first = new Date(Date.UTC(y, m - 1, 1));
    const offset = (first.getUTCDay() + 6) % 7;
    const start = addDays(toIso(first), -offset);
    const cells = Array.from({ length: 42 }, (_, i) => addDays(start, i));
    clear(gridHost).append(
      h('div', { class: 'cal__weekdays', 'aria-hidden': 'true' }, WEEKDAYS.map((d) => h('span', {}, d))),
      h('div', { class: 'cal__grid', role: 'grid', 'aria-label': titleEl.textContent }, cells.map((iso) => {
        const info = dayInfo(iso, entries);
        const inMonth = iso.slice(0, 7) === month;
        // Weekends are simply grey; only named closures, changed hours and manual entries get a label.
        const label = info.state === 'closed' ? (info.label || '') : info.state === 'modified' ? `${info.open}–${info.close}` : info.entry ? info.label : '';
        return h('button', {
          type: 'button', role: 'gridcell', dataset: { date: iso },
          class: ['cal__day', `cal__day--${info.state}`, inMonth ? '' : 'is-outside', iso === today ? 'is-today' : '', info.entry ? 'has-entry' : '', iso === focus ? 'is-selected' : ''].join(' '),
          'aria-label': `${fmtDay(iso)}: ${STATUS_TEXT[info.state]}${info.label ? ', ' + info.label : ''}`,
          onclick: () => select(iso),
        }, h('span', { class: 'cal__num' }, String(Number(iso.slice(8)))), label ? h('span', { class: 'cal__label' }, label) : null);
      })),
      h('div', { class: 'cal__legend' },
        legend('open', 'Åpent 08:30–15:00'), legend('modified', 'Endrede tider'), legend('closed', 'Stengt'),
        h('span', { class: 'legend' }, h('span', { class: 'legend__mark legend__mark--entry' }), 'Lagt inn manuelt')));
  }
  const legend = (state, text) => h('span', { class: 'legend' }, h('span', { class: `legend__mark legend__mark--${state}` }), text);

  /* ----- side panel: edit one entry ----- */
  function select(iso) {
    history.replaceState(null, '', `#/kalender/${iso}`);
    gridHost.querySelectorAll('.cal__day').forEach((b) => b.classList.toggle('is-selected', b.dataset.date === iso));
    const info = dayInfo(iso, entries);
    const entry = info.entry;
    const automatic = !entry && (holidayName(iso) || [0, 6].includes(fromIso(iso).getUTCDay()));

    const startIn = h('input', { class: 'input', type: 'date', id: 'cal-from', value: entry?.start_date || iso, required: true });
    const endIn = h('input', { class: 'input', type: 'date', id: 'cal-to', value: entry?.end_date || iso, required: true });
    let status = entry?.status || 'closed';
    const openIn = h('input', { class: 'input', type: 'time', id: 'cal-open', value: entry?.open_time?.slice(0, 5) || '08:30', step: '300' });
    const closeIn = h('input', { class: 'input', type: 'time', id: 'cal-close', value: entry?.close_time?.slice(0, 5) || '13:00', step: '300' });
    const titleIn = h('input', { class: 'input', id: 'cal-title', maxlength: '120', value: entry?.title || '', placeholder: 'For eksempel: Julaften', required: true });
    const descIn = h('textarea', { class: 'input', id: 'cal-desc', maxlength: '1000', rows: '2', placeholder: 'Vises sammen med dagen (valgfritt)' }, entry?.description || '');
    const extraIn = h('textarea', { class: 'input', id: 'cal-extra', maxlength: '1000', rows: '2', placeholder: 'For eksempel: Ring legevakt 116 117 (valgfritt)' }, entry?.extra_info || '');
    const timesRow = h('div', { class: 'field-row' },
      h('div', { class: 'field' }, h('label', { for: 'cal-open' }, 'Åpner'), openIn),
      h('div', { class: 'field' }, h('label', { for: 'cal-close' }, 'Stenger'), closeIn));
    const previewHost = h('div', { class: 'weekpreview' });

    const statusButtons = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Status' },
      [['closed', 'Stengt'], ['modified', 'Endrede tider'], ['open', 'Vanlig åpent']].map(([value, text]) =>
        h('button', { type: 'button', role: 'radio', class: 'segmented__btn', 'aria-checked': String(status === value), dataset: { value },
          onclick: () => { status = value; statusButtons.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.value === value))); sync(); } }, text)));

    function draft() {
      return { id: entry?.id || '__draft', start_date: startIn.value, end_date: endIn.value || startIn.value, status,
        open_time: status === 'modified' ? openIn.value : null, close_time: status === 'modified' ? closeIn.value : null, title: titleIn.value.trim() || STATUS_TEXT[status] };
    }
    function sync() {
      timesRow.hidden = status !== 'modified';
      // Preview: the week as the public site will show it, with this change applied
      const d = draft();
      const others = entries.filter((e) => e.id !== entry?.id);
      const weekStart = addDays(d.start_date || iso, -((fromIso(d.start_date || iso).getUTCDay() + 6) % 7));
      clear(previewHost).append(h('p', { class: 'preview__label' }, 'Slik vises uken på nettsiden'),
        h('table', { class: 'weektable' }, h('tbody', {}, Array.from({ length: 7 }, (_, i) => {
          const day = addDays(weekStart, i);
          const inf = dayInfo(day, d.start_date ? [...others, d] : others);
          const dayName = DAY_NAMES[fromIso(day).getUTCDay()];
          const text = inf.state === 'closed' ? `Stengt${inf.label && ![0, 6].includes(fromIso(day).getUTCDay()) ? ' – ' + inf.label : ''}`
            : inf.state === 'modified' ? `${inf.open} – ${inf.close}` : `${NORMAL.open} – ${NORMAL.close}`;
          return h('tr', { class: `${inf.state === 'closed' ? 'is-closed' : ''} ${day >= d.start_date && day <= d.end_date ? 'is-changed' : ''}` },
            h('th', {}, dayName[0].toUpperCase() + dayName.slice(1), h('span', { class: 'muted' }, ` ${Number(day.slice(8))}.${Number(day.slice(5, 7))}.`)),
            h('td', {}, text));
        }))));
    }
    [startIn, endIn, openIn, closeIn, titleIn].forEach((el) => el.addEventListener('input', sync));
    startIn.addEventListener('change', () => { if (!endIn.value || endIn.value < startIn.value) endIn.value = startIn.value; sync(); });

    const translations = entry?.translations ? h('div', { class: 'field' }, h('label', {}, 'Oversettelser'),
      h('span', { class: 'tdots' }, ctx.languages.map((l) => {
        const t = entry.translations[l.code] || {};
        const s = t.status === 'failed' ? 'failed' : t.stale ? 'stale' : (t.status === 'missing' || t.status === 'pending' || !t.status) ? 'missing' : t.status;
        return h('span', { class: `tdot tdot--${s}`, title: l.native_name }, l.code.toUpperCase());
      })),
      h('p', { class: 'hint' }, 'Språk som ikke er oversatt ennå, viser den norske teksten på nettsiden.')) : null;

    clear(sideHost).append(
      h('div', { class: 'panel__head' },
        h('h2', {}, entry ? 'Endre oppføring' : 'Ny oppføring'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Lukk', onclick: () => { clear(sideHost).append(sideIntro()); history.replaceState(null, '', '#/kalender'); } }, icon('x'))),
      h('p', { class: 'cal-side__day' }, fmtDay(iso), ' – ', h('strong', {}, STATUS_TEXT[info.state]),
        automatic ? h('span', { class: 'muted' }, holidayName(iso) ? ` (${holidayName(iso)}, automatisk)` : ' (helg, automatisk)') : null),
      h('form', { class: 'stack', onsubmit: (e) => e.preventDefault() },
        h('div', { class: 'field-row' },
          h('div', { class: 'field' }, h('label', { for: 'cal-from' }, 'Fra'), startIn),
          h('div', { class: 'field' }, h('label', { for: 'cal-to' }, 'Til og med'), endIn)),
        h('div', { class: 'field' }, h('label', {}, 'Status'), statusButtons),
        timesRow,
        h('div', { class: 'field' }, h('label', { for: 'cal-title' }, 'Tittel'), titleIn),
        h('div', { class: 'field' }, h('label', { for: 'cal-desc' }, 'Beskrivelse'), descIn),
        h('div', { class: 'field' }, h('label', { for: 'cal-extra' }, 'Tilleggsinformasjon'), extraIn),
        translations,
        previewHost,
        h('div', { class: 'stack-actions' },
          entry ? h('button', { class: 'btn btn--ghost btn--danger-text', type: 'button', onclick: (e) => busy(e.currentTarget, async () => {
            if (!(await confirmDialog({ title: 'Fjerne oppføringen?', message: 'Dagen får vanlige åpningstider igjen på nettsiden.', confirmLabel: 'Fjern', danger: true }))) return;
            await api.remove(`/calendar_entries?id=eq.${encodeURIComponent(entry.id)}`);
            toast('Oppføringen er fjernet.', 'success');
            await reload(); select(iso);
          }) }, 'Fjern') : null,
          h('button', { class: 'btn btn--primary', type: 'submit', onclick: (e) => busy(e.currentTarget, async () => {
            if (!titleIn.value.trim()) { titleIn.focus(); throw new Error('Tittel må fylles ut.'); }
            if (status === 'modified' && closeIn.value <= openIn.value) throw new Error('Stengetid må være etter åpningstid.');
            const newId = await api.rpc('calendar_save', {
              p_id: entry?.id || null, p_start: startIn.value, p_end: endIn.value || startIn.value, p_status: status,
              p_open: status === 'modified' ? openIn.value : null, p_close: status === 'modified' ? closeIn.value : null,
              p_source_lang: ctx.languages.find((l) => l.is_default)?.code || 'nb',
              p_title: titleIn.value.trim(), p_description: descIn.value.trim(), p_extra_info: extraIn.value.trim() });
            toast('Lagret. Endringen vises på nettsiden nå.', 'success');
            try {
              const res = await api.fn('translate', { kind: 'calendar', id: newId });
              if (res.failed?.length) toast('Teksten kunne ikke oversettes ennå; nettsiden viser den norske teksten til den er oversatt.', 'error', 8000);
            } catch { toast('Oversettelse feilet; nettsiden viser den norske teksten inntil videre.', 'error', 8000); }
            await reload(); select(startIn.value);
          }) }, entry ? 'Lagre endringer' : 'Legg til'))));
    sync();
  }

  const sideIntro = () => h('div', { class: 'cal-side__intro' },
    h('h2', {}, 'Velg en dag'),
    h('p', { class: 'muted' }, 'Klikk på en dag for å stenge, endre åpningstider eller legge inn en beskjed.'),
    h('ul', { class: 'bullets' },
      h('li', {}, 'Vanlige hverdager er åpne 08:30–15:00.'),
      h('li', {}, 'Helger og offentlige helligdager er stengt automatisk.'),
      h('li', {}, 'Velg «Vanlig åpent» for å holde åpent en dag som ellers ville vært stengt.')));

  async function reload() { await loadEntries(); drawGrid(); }
  async function go(delta) {
    const [y, m] = month.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + delta, 1));
    month = toIso(d).slice(0, 7);
    await reload();
  }

  await loadEntries();
  drawGrid();
  sideHost.append(sideIntro());
  if (focus) select(focus);

  append(view, 
    h('header', { class: 'page-head' },
      h('div', {}, h('h1', { class: 'page-title' }, 'Kalender'),
        h('p', { class: 'page-sub' }, 'Stengte dager, endrede åpningstider og beskjeder. Endringer vises på nettsiden med en gang.'))),
    h('div', { class: 'cal-layout' },
      h('section', { class: 'panel' },
        h('div', { class: 'cal-head' },
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Forrige måned', onclick: () => go(-1) }, icon('chevronLeft')),
          titleEl,
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Neste måned', onclick: () => go(1) }, icon('chevronRight')),
          h('button', { class: 'btn btn--small btn--ghost', type: 'button', onclick: async () => { month = today.slice(0, 7); await reload(); } }, 'I dag')),
        gridHost),
      sideHost));
}
