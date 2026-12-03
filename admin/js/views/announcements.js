/* ==========================================================================
   Announcements: list, editor, translations, preview, publishing.
   Workflow: write in one language → "Lagre og oversett" → check/correct
   translations → "Publiser". Publishing is refused by the database until
   every language is complete and up to date, and the public site keeps the
   last published version until then.
   ========================================================================== */
import { api, imageUrl } from '../api.js';
import { h, append, icon, clear, fmtRelative, fmtDateTime, toast, dialog, confirmDialog, busy, emptyState,
         isoToLocalInput, localInputToIso, STATUS_LABEL } from '../ui.js';
import { createEditor } from '../editor.js';
import { renderDoc, docToText, emptyDoc } from '../richtext.js';

/* ---------- shared bits ---------- */
export function announcementStatusChip(a) {
  if (a.is_published && a.has_unpublished_changes) return h('span', { class: 'chip chip--modified' }, 'Upubliserte endringer');
  if (a.is_published) return h('span', { class: 'chip chip--open' }, 'Publisert');
  return h('span', { class: 'chip chip--draft' }, 'Utkast');
}

function translationState(t) {
  if (!t || t.status === 'missing' || t.status === 'pending') return 'missing';
  if (t.status === 'failed') return 'failed';
  if (t.stale) return 'stale';
  return t.status;              // source | machine | manual
}
const STATE_TEXT = { missing: 'Mangler', failed: 'Feilet', stale: 'Utdatert', source: 'Original', machine: 'Oversatt', manual: 'Manuelt rettet' };

function translationDots(translations, languages) {
  return h('span', { class: 'tdots', 'aria-label': 'Oversettelser' }, languages.map((l) => {
    const s = translationState(translations?.[l.code]);
    return h('span', { class: `tdot tdot--${s}`, title: `${l.native_name}: ${STATE_TEXT[s]}` }, l.code.toUpperCase());
  }));
}

const isComplete = (translations) => Object.values(translations || {}).every((t) => ['source', 'machine', 'manual'].includes(translationState(t)));

/* ---------- list ---------- */
export async function render(view, ctx) {
  const [param] = ctx.params;
  if (param) return renderEditor(view, ctx, param === 'ny' ? null : param);

  const rows = await api.get('/announcement_overview?select=*&order=updated_at.desc');
  let filter = 'all';
  const tableHost = h('div');
  const filters = { all: 'Alle', published: 'Publisert', draft: 'Utkast', attention: 'Trenger oversettelse' };
  const matches = (key, a) => key === 'all' || (key === 'published' && a.is_published) || (key === 'draft' && !a.is_published)
    || (key === 'attention' && !isComplete(a.translations));
  const match = (a) => matches(filter, a);

  const tabs = h('div', { class: 'tabs', role: 'tablist' }, Object.entries(filters).map(([key, label]) =>
    h('button', { class: 'tab', role: 'tab', type: 'button', 'aria-selected': String(key === filter), onclick: (e) => {
      filter = key; tabs.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', 'false'));
      e.currentTarget.setAttribute('aria-selected', 'true'); draw();
    } }, label, h('span', { class: 'tab__count' }, String(rows.filter((a) => matches(key, a)).length)))));

  function draw() {
    const list = rows.filter(match);
    clear(tableHost).append(list.length
      ? h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Tittel'), h('th', {}, 'Status'), h('th', {}, 'Språk'), h('th', {}, 'Sist endret'))),
          h('tbody', {}, list.map((a) => h('tr', {},
            h('td', {}, h('a', { class: 'table__title', href: `#/kunngjoringer/${a.id}` }, a.title || 'Uten tittel'),
              a.important ? h('span', { class: 'chip chip--important' }, 'Viktig') : null),
            h('td', {}, announcementStatusChip(a)),
            h('td', {}, translationDots(a.translations, ctx.languages)),
            h('td', { class: 'muted nowrap' }, fmtRelative(a.updated_at), a.updated_by_name ? h('span', { class: 'block' }, a.updated_by_name) : null))))))
      : emptyState(filter === 'all' ? 'Ingen kunngjøringer ennå.' : 'Ingen kunngjøringer i denne visningen.'));
  }
  draw();

  append(view, 
    h('header', { class: 'page-head' },
      h('div', {}, h('h1', { class: 'page-title' }, 'Kunngjøringer'),
        h('p', { class: 'page-sub' }, 'Meldinger som vises under «Informasjon» på nettsiden, på alle språk.')),
      h('a', { class: 'btn btn--primary', href: '#/kunngjoringer/ny' }, icon('plus', 16), 'Ny kunngjøring')),
    tabs, tableHost);
}

/* ---------- editor ---------- */
async function renderEditor(view, ctx, id) {
  const { languages, me, navigate } = ctx;
  const langName = Object.fromEntries(languages.map((l) => [l.code, l.native_name]));
  const langDir = Object.fromEntries(languages.map((l) => [l.code, l.dir]));
  const defaultLang = languages.find((l) => l.is_default)?.code || 'nb';

  let meta = { source_lang: defaultLang, important: false, show_from: null, show_until: null, sort_order: 0 };
  let content = {}; let overview = null;

  async function load() {
    const [a] = await api.get(`/announcements?id=eq.${encodeURIComponent(id)}&select=id,source_lang,important,show_from,show_until,sort_order,published_at,announcement_content(lang,title,body,status,source_hash,error,updated_at)`);
    if (!a) throw Object.assign(new Error('Fant ikke kunngjøringen. Den kan være slettet.'), { status: 404 });
    meta = a;
    content = Object.fromEntries(a.announcement_content.map((c) => [c.lang, c]));
    [overview] = await api.get(`/announcement_overview?id=eq.${encodeURIComponent(id)}&select=*`);
  }
  if (id) await load();

  const src = () => content[meta.source_lang] || { title: '', body: emptyDoc() };
  const titleInput = h('input', { class: 'input input--title', id: 'ann-title', maxlength: '200', required: true, value: src().title, placeholder: 'For eksempel: Stengt i romjulen' });
  const editor = createEditor({ doc: src().body, dir: langDir[meta.source_lang], label: 'Tekst' });
  const langSelect = h('select', { class: 'input', id: 'ann-lang', disabled: Boolean(id) },
    languages.map((l) => h('option', { value: l.code, selected: l.code === meta.source_lang }, l.native_name)));
  const important = h('input', { type: 'checkbox', id: 'ann-important', checked: meta.important });
  const showFrom = h('input', { class: 'input', type: 'datetime-local', id: 'ann-from', value: isoToLocalInput(meta.show_from) });
  const showUntil = h('input', { class: 'input', type: 'datetime-local', id: 'ann-until', value: isoToLocalInput(meta.show_until) });

  let dirty = false;
  const markDirty = () => { dirty = true; drawActions(); };
  [titleInput, important, showFrom, showUntil].forEach((el) => el.addEventListener('input', markDirty));
  editor.onInput(markDirty);
  langSelect.addEventListener('change', () => { meta.source_lang = langSelect.value; editor.el.querySelector('.rte__area').dir = langDir[meta.source_lang]; markDirty(); });

  // Unsaved-changes guard
  const beforeUnload = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
  addEventListener('beforeunload', beforeUnload);
  const guardHash = (e) => {
    if (!dirty || !view.isConnected) { removeEventListener('hashchange', guardHash, true); removeEventListener('beforeunload', beforeUnload); return; }
    if (!confirm('Du har endringer som ikke er lagret. Vil du forlate siden?')) { e.stopImmediatePropagation(); history.back(); }
    else { dirty = false; }
  };
  addEventListener('hashchange', guardHash, true);

  async function saveSource() {
    const title = titleInput.value.trim();
    if (!title) { titleInput.focus(); throw new Error('Tittel må fylles ut.'); }
    const body = editor.getDoc();
    const args = { p_title: title, p_body: body, p_important: important.checked,
      p_show_from: localInputToIso(showFrom.value), p_show_until: localInputToIso(showUntil.value) };
    if (args.p_show_from && args.p_show_until && args.p_show_until <= args.p_show_from) throw new Error('«Vis til» må være etter «Vis fra».');
    if (!id) {
      id = await api.rpc('announcement_create', { p_source_lang: meta.source_lang, ...args });
      history.replaceState(null, '', `#/kunngjoringer/${id}`);
    } else {
      await api.rpc('announcement_save_source', { p_id: id, ...args, p_sort_order: meta.sort_order || 0 });
    }
    dirty = false;
    await load();
  }

  async function translate({ languages: only, overwrite = [] } = {}) {
    const res = await api.fn('translate', { kind: 'announcement', id, ...(only ? { languages: only } : {}), overwrite_manual: overwrite });
    await load();
    if (res.not_configured) toast('Automatisk oversettelse er ikke satt opp ennå. Du kan skrive oversettelsene manuelt.', 'error', 9000);
    else if (res.failed.length) toast(`Oversettelse feilet for ${res.failed.map((f) => langName[f.lang]).join(', ')}: ${res.failed[0].message}`, 'error', 9000);
    else if (res.translated.length) toast(`Oversatt til ${res.translated.length} språk. Se over før du publiserer.`, 'success');
    else toast('Alle oversettelser var allerede oppdatert.', 'info');
    if (res.manual_kept.length) {
      const replace = await dialog({
        title: 'Manuelt rettede oversettelser',
        body: h('div', {},
          h('p', {}, `Disse oversettelsene er rettet av en person, men originalteksten er endret etterpå: ${res.manual_kept.map((l) => langName[l]).join(', ')}.`),
          h('p', { class: 'muted' }, 'Du kan erstatte dem med en ny maskinoversettelse, eller åpne og rette dem selv.')),
        actions: [{ label: 'Behold – jeg retter selv', value: false }, { label: 'Erstatt med ny oversettelse', value: true, kind: 'primary' }],
      });
      if (replace) await translate({ languages: res.manual_kept, overwrite: res.manual_kept });
    }
    redraw();
  }

  /* ----- translations panel ----- */
  const transHost = h('div');
  function drawTranslations() {
    const t = overview?.translations || {};
    clear(transHost).append(
      h('div', { class: 'panel__head' }, h('h2', {}, 'Språk'),
        id ? h('button', { class: 'btn btn--small', type: 'button', onclick: (e) => busy(e.currentTarget, async () => { if (dirty) await saveSource(); await translate(); }) },
          icon('refresh', 15), 'Oversett manglende') : null),
      !id ? h('p', { class: 'muted' }, 'Lagre først. Deretter oversettes teksten automatisk til alle språkene.') :
      h('ul', { class: 'langlist' }, languages.map((l) => {
        const state = translationState(t[l.code]);
        const row = content[l.code];
        return h('li', { class: 'langlist__item' },
          h('span', { class: 'langlist__name' }, h('strong', {}, l.native_name), h('span', { class: 'muted' }, l.name)),
          h('span', { class: `chip chip--t-${state}` }, STATE_TEXT[state]),
          state === 'failed' && row?.error ? h('span', { class: 'langlist__error' }, row.error) : null,
          h('span', { class: 'langlist__actions' },
            row?.title ? h('button', { class: 'icon-btn', type: 'button', title: 'Forhåndsvis', 'aria-label': `Forhåndsvis ${l.native_name}`, onclick: () => preview(l.code) }, icon('eye', 16)) : null,
            l.code !== meta.source_lang ? h('button', { class: 'btn btn--small btn--ghost', type: 'button', onclick: () => editTranslation(l.code) }, 'Rediger') : null,
            l.code !== meta.source_lang ? h('button', { class: 'icon-btn', type: 'button', title: 'Oversett på nytt', 'aria-label': `Oversett ${l.native_name} på nytt`,
              onclick: (e) => busy(e.currentTarget, async () => {
                if (state === 'manual' && !(await confirmDialog({ title: 'Erstatte manuell oversettelse?', message: `${l.native_name} er rettet av en person. Vil du erstatte den med en ny maskinoversettelse?`, confirmLabel: 'Erstatt' }))) return;
                await translate({ languages: [l.code], overwrite: state === 'manual' || state === 'stale' ? [l.code] : [] });
              }) }, icon('refresh', 16)) : null));
      })));
  }

  function preview(lang) {
    const row = lang === meta.source_lang && dirty ? { title: titleInput.value, body: editor.getDoc() } : content[lang];
    dialog({ title: `Forhåndsvisning – ${langName[lang]}`, wide: true, body: h('article', { class: 'preview', dir: langDir[lang], lang },
      h('p', { class: 'preview__label' }, 'Slik vises den på nettsiden'),
      h('h3', { class: 'preview__title' }, row.title),
      h('div', { class: 'preview__body' }, renderDoc(row.body, { document, imageUrl }))) });
  }

  async function editTranslation(lang) {
    const row = content[lang] || { title: '', body: emptyDoc() };
    const tTitle = h('input', { class: 'input', maxlength: '200', value: row.title, dir: langDir[lang] });
    const tEditor = createEditor({ doc: row.body, dir: langDir[lang], label: `Tekst på ${langName[lang]}`, allowImages: false });
    const source = src();
    await dialog({ title: `Rediger ${langName[lang]}`, wide: true, body: (close) => h('div', { class: 'translate-edit' },
      h('div', { class: 'translate-edit__source' }, h('p', { class: 'preview__label' }, `Original (${langName[meta.source_lang]})`),
        h('strong', {}, source.title), h('div', { class: 'preview__body', dir: langDir[meta.source_lang] }, renderDoc(source.body, { document, imageUrl }))),
      h('div', { class: 'translate-edit__target' },
        h('div', { class: 'field' }, h('label', {}, 'Tittel'), tTitle),
        h('div', { class: 'field' }, h('label', {}, 'Tekst'), tEditor.el),
        h('p', { class: 'hint' }, 'Bilder hentes fra originalen. Lagres som «manuelt rettet» og overskrives ikke uten at du blir spurt.'),
        h('div', { class: 'modal__actions modal__actions--inline' },
          h('button', { class: 'btn', type: 'button', onclick: () => close(null) }, 'Avbryt'),
          h('button', { class: 'btn btn--primary', type: 'button', onclick: (e) => busy(e.currentTarget, async () => {
            if (!tTitle.value.trim()) throw new Error('Tittel må fylles ut.');
            // keep the source's images in the translated document
            const body = tEditor.getDoc();
            const images = source.body.content.filter((b) => b.type === 'image' && !body.content.some((x) => x.src === b.src));
            body.content.push(...images);
            await api.rpc('announcement_save_translation', { p_id: id, p_lang: lang, p_title: tTitle.value.trim(), p_body: body });
            await load(); redraw(); toast(`${langName[lang]} er lagret.`, 'success'); close(true);
          }) }, 'Lagre oversettelse')))) });
  }

  /* ----- action bar ----- */
  const actionHost = h('div', { class: 'actionbar' });
  function drawActions() {
    const complete = id && overview && isComplete(overview.translations) && !dirty;
    const publishLabel = overview?.is_published ? 'Publiser endringer' : 'Publiser';
    const reason = !id ? 'Lagre og oversett først.' : dirty ? 'Lagre endringene først.' : !complete ? 'Alle språk må være oversatt og oppdatert.' : '';
    clear(actionHost).append(
      h('div', { class: 'actionbar__status' },
        overview ? announcementStatusChip(overview) : h('span', { class: 'chip chip--draft' }, 'Ny'),
        dirty ? h('span', { class: 'muted' }, 'Endringer ikke lagret') : overview?.published_at ? h('span', { class: 'muted' }, `Publisert ${fmtDateTime(overview.published_at)}`) : null),
      h('div', { class: 'actionbar__buttons' },
        id && me.can.delete_announcements ? h('button', { class: 'btn btn--ghost btn--danger-text', type: 'button', onclick: (e) => busy(e.currentTarget, async () => {
          if (!(await confirmDialog({ title: 'Slette kunngjøringen?', message: 'Den fjernes fra nettsiden på alle språk. Dette kan ikke angres.', confirmLabel: 'Slett', danger: true }))) return;
          const deleted = await api.remove(`/announcements?id=eq.${encodeURIComponent(id)}`);
          if (!deleted?.length) throw new Error('Du har ikke tilgang til å slette.');
          dirty = false; toast('Kunngjøringen er slettet.', 'success'); navigate('kunngjoringer');
        }) }, 'Slett') : null,
        overview?.is_published ? h('button', { class: 'btn btn--ghost', type: 'button', onclick: (e) => busy(e.currentTarget, async () => {
          if (!(await confirmDialog({ title: 'Fjerne fra nettsiden?', message: 'Kunngjøringen skjules på nettsiden, men beholdes som utkast.', confirmLabel: 'Avpubliser' }))) return;
          await api.rpc('announcement_unpublish', { p_id: id }); await load(); redraw(); toast('Fjernet fra nettsiden.', 'success');
        }) }, 'Avpubliser') : null,
        h('button', { class: 'btn', type: 'button', onclick: (e) => busy(e.currentTarget, async () => { await saveSource(); redraw(); toast('Lagret.', 'success'); }) }, 'Lagre utkast'),
        h('button', { class: 'btn', type: 'button', onclick: (e) => busy(e.currentTarget, async () => { await saveSource(); await translate(); }) }, 'Lagre og oversett'),
        h('button', { class: 'btn btn--primary', type: 'button', disabled: !complete, title: reason || null, onclick: (e) => busy(e.currentTarget, async () => {
          await api.rpc('announcement_publish', { p_id: id }); await load(); redraw();
          toast('Publisert på alle språk.', 'success');
        }) }, publishLabel)));
  }

  function redraw() { drawTranslations(); drawActions(); }
  redraw();

  append(view, 
    h('header', { class: 'page-head' },
      h('div', {},
        h('a', { class: 'back', href: '#/kunngjoringer' }, icon('chevronLeft', 16), 'Kunngjøringer'),
        h('h1', { class: 'page-title' }, id ? 'Rediger kunngjøring' : 'Ny kunngjøring'))),
    h('div', { class: 'editor-layout' },
      h('section', { class: 'panel editor-main' },
        h('div', { class: 'field-row' },
          h('div', { class: 'field field--grow' }, h('label', { for: 'ann-title' }, 'Tittel'), titleInput),
          h('div', { class: 'field' }, h('label', { for: 'ann-lang' }, 'Skrevet på'), langSelect)),
        h('div', { class: 'field' }, h('label', {}, 'Tekst'), editor.el),
        h('details', { class: 'more', open: Boolean(meta.show_from || meta.show_until || meta.important) },
          h('summary', {}, 'Visning på nettsiden'),
          h('label', { class: 'check' }, important, h('span', {}, 'Viktig melding – vises øverst og markeres')),
          h('div', { class: 'field-row' },
            h('div', { class: 'field' }, h('label', { for: 'ann-from' }, 'Vis fra (valgfritt)'), showFrom),
            h('div', { class: 'field' }, h('label', { for: 'ann-until' }, 'Vis til (valgfritt)'), showUntil)),
          h('p', { class: 'hint' }, 'Tidene er norsk tid. Uten datoer vises meldingen fra den publiseres til den fjernes.'))),
      h('aside', { class: 'panel editor-side' }, transHost)),
    actionHost);
  if (!id) setTimeout(() => titleInput.focus(), 0);
}

export { docToText };
