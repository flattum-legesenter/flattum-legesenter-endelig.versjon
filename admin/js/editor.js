/* ==========================================================================
   Rich-text editor. The editable area is ordinary contenteditable; what gets
   saved is always domToDoc(area) – a validated JSON document – so whatever is
   pasted or typed, only paragraphs, headings, lists, bold, italic, safe
   links and uploaded images survive.
   ========================================================================== */
import { h, icon, dialog, toast, busy } from './ui.js';
import { renderDoc, domToDoc, isValidHref, emptyDoc } from './richtext.js';
import { api, imageUrl } from './api.js';

export function createEditor({ doc = emptyDoc(), dir = 'ltr', label = 'Tekst', allowImages = true } = {}) {
  const area = h('div', {
    class: 'rte__area', contenteditable: 'true', role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, dir, spellcheck: 'true',
  });
  area.append(renderDoc(doc, { document, imageUrl }));
  let dirty = false;
  const onInput = new Set();
  area.addEventListener('input', () => { dirty = true; onInput.forEach((fn) => fn()); });

  // Paste as plain text: keeps out hidden formatting and markup from Word/web pages.
  area.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData).getData('text/plain');
    document.execCommand('insertText', false, text);
  });
  area.addEventListener('drop', (e) => e.preventDefault());

  const exec = (cmd, value) => { area.focus(); document.execCommand(cmd, false, value); dirty = true; onInput.forEach((fn) => fn()); };

  async function addLink() {
    const sel = window.getSelection();
    if (!sel.rangeCount || sel.isCollapsed || !area.contains(sel.anchorNode)) { toast('Marker teksten som skal bli en lenke først.', 'error'); return; }
    const range = sel.getRangeAt(0).cloneRange();
    const input = h('input', { class: 'input', type: 'url', placeholder: 'https://www.helsenorge.no/', 'aria-label': 'Lenkeadresse' });
    const href = await dialog({
      title: 'Legg til lenke',
      body: h('div', { class: 'field' }, h('label', {}, 'Adresse'), input,
        h('p', { class: 'hint' }, 'Må starte med https://, mailto: eller tel:')),
      actions: [
        { label: 'Fjern lenke', value: '' },
        { label: 'Legg til', kind: 'primary', onclick: (close) => {
          let v = input.value.trim();
          if (/^www\./i.test(v)) v = 'https://' + v;
          if (/^\+?[0-9 ]{8,}$/.test(v)) v = 'tel:' + v.replace(/\s/g, '');
          if (!isValidHref(v)) { input.setCustomValidity('Ugyldig adresse'); input.reportValidity(); return; }
          close(v);
        } },
      ],
    });
    if (href === null) return;
    sel.removeAllRanges(); sel.addRange(range);
    exec(href ? 'createLink' : 'unlink', href || undefined);
  }

  async function addImage() {
    const picker = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', hidden: true });
    document.body.append(picker);
    picker.addEventListener('change', async () => {
      const file = picker.files[0];
      picker.remove();
      if (!file) return;
      const alt = await dialog({
        title: 'Beskriv bildet',
        body: (close) => {
          const input = h('input', { class: 'input', maxlength: '300', placeholder: 'For eksempel: Inngangen til legesenteret' });
          setTimeout(() => input.focus(), 50);
          input.addEventListener('keydown', (e) => { if (e.key === 'Enter') close(input.value.trim()); });
          return h('div', { class: 'field' }, h('label', {}, 'Bildetekst for skjermlesere'), input,
            h('p', { class: 'hint' }, 'Kort beskrivelse for blinde og svaksynte. Ikke last opp bilder av pasienter.'),
            h('div', { class: 'modal__actions modal__actions--inline' },
              h('button', { class: 'btn btn--primary', type: 'button', onclick: () => close(input.value.trim()) }, 'Last opp')));
        },
      });
      if (alt === null) return;
      await busy(null, async () => {
        const src = await api.uploadImage(file);
        area.focus();
        const img = h('img', { src: imageUrl(src), alt, dataset: { src } });
        const sel = window.getSelection();
        if (sel.rangeCount && area.contains(sel.anchorNode)) {
          let block = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
          while (block.parentElement !== area && block !== area) block = block.parentElement;
          if (block === area) area.append(img); else block.after(img);
        } else area.append(img);
        dirty = true; onInput.forEach((fn) => fn());
        toast('Bildet er lastet opp.', 'success');
      });
    });
    picker.click();
  }

  const tool = (name, title, fn) => h('button', { class: 'rte__btn', type: 'button', title, 'aria-label': title,
    onmousedown: (e) => e.preventDefault(), onclick: fn }, icon(name, 17));
  const toolbar = h('div', { class: 'rte__toolbar', role: 'toolbar', 'aria-label': 'Formatering' },
    tool('bold', 'Fet (Ctrl+B)', () => exec('bold')),
    tool('italic', 'Kursiv (Ctrl+I)', () => exec('italic')),
    h('span', { class: 'rte__sep' }),
    tool('heading', 'Mellomtittel', () => exec('formatBlock', document.queryCommandValue('formatBlock') === 'h4' ? 'p' : 'h4')),
    tool('ul', 'Punktliste', () => exec('insertUnorderedList')),
    tool('ol', 'Nummerert liste', () => exec('insertOrderedList')),
    h('span', { class: 'rte__sep' }),
    tool('link', 'Lenke', addLink),
    allowImages ? tool('image', 'Bilde', addImage) : null);

  document.execCommand?.('defaultParagraphSeparator', false, 'p');
  const el = h('div', { class: 'rte' }, toolbar, area);
  return {
    el,
    getDoc: () => domToDoc(area),
    setDoc: (d) => { area.replaceChildren(renderDoc(d, { document, imageUrl })); dirty = false; },
    isDirty: () => dirty,
    markClean: () => { dirty = false; },
    onInput: (fn) => onInput.add(fn),
    focus: () => area.focus(),
  };
}
