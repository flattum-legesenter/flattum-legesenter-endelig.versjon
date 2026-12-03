/* ==========================================================================
   Rich text document model, shared by the admin panel, the public site and
   the translate edge function. (Identical copies live in admin/js/ and
   public-integration/; tests/unit checks they stay identical.)

   A document is plain JSON, never HTML:
     { type: 'doc', content: [ block, … ] }
   block:
     { type: 'paragraph' | 'heading', content: [inline, …] }
     { type: 'bullet_list' | 'ordered_list', items: [[inline, …], …] }
     { type: 'image', src: 'announcement-images/…', alt?: '…' }
   inline:
     { text: '…', marks?: ['bold' | 'italic'], href?: 'https://… | mailto:… | tel:…' }

   Rendering only ever uses createElement/textContent, so content cannot
   inject markup or script. The database enforces the same rules
   (app.is_valid_doc), so an invalid document can't be stored either.
   ========================================================================== */

export const LIMITS = Object.freeze({ blocks: 200, inline: 500, text: 5000, href: 2000, items: 100, alt: 300, bytes: 200000 });
const MARKS = ['bold', 'italic'];
const HREF_RE = /^(https?:\/\/[^\s"<>]+|mailto:[^\s"<>]+|tel:\+?[0-9 ]+)$/;
const IMAGE_RE = /^announcement-images\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*\.(jpg|jpeg|png|webp)$/;

export const emptyDoc = () => ({ type: 'doc', content: [] });

const onlyKeys = (obj, allowed) => Object.keys(obj).every((k) => allowed.includes(k));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function isValidHref(href) {
  return typeof href === 'string' && href.length <= LIMITS.href && HREF_RE.test(href);
}

export function isValidInline(items) {
  if (!Array.isArray(items) || items.length > LIMITS.inline) return false;
  return items.every((it) => isObj(it) && onlyKeys(it, ['text', 'marks', 'href'])
    && typeof it.text === 'string' && it.text.length <= LIMITS.text
    && (it.marks === undefined || (Array.isArray(it.marks) && it.marks.every((m) => MARKS.includes(m))))
    && (it.href === undefined || isValidHref(it.href)));
}

export function isValidDoc(doc) {
  if (!isObj(doc) || doc.type !== 'doc' || !onlyKeys(doc, ['type', 'content'])
      || !Array.isArray(doc.content) || doc.content.length > LIMITS.blocks) return false;
  if (new TextEncoder().encode(JSON.stringify(doc)).length > LIMITS.bytes) return false;
  return doc.content.every((b) => {
    if (!isObj(b)) return false;
    switch (b.type) {
      case 'paragraph': case 'heading':
        return onlyKeys(b, ['type', 'content']) && isValidInline(b.content);
      case 'bullet_list': case 'ordered_list':
        return onlyKeys(b, ['type', 'items']) && Array.isArray(b.items) && b.items.length <= LIMITS.items
          && b.items.every(isValidInline);
      case 'image':
        return onlyKeys(b, ['type', 'src', 'alt']) && typeof b.src === 'string' && IMAGE_RE.test(b.src)
          && (b.alt === undefined || (typeof b.alt === 'string' && b.alt.length <= LIMITS.alt));
      default:
        return false;
    }
  });
}

/** Plain text, e.g. for previews and search. */
export function docToText(doc) {
  const inline = (items) => items.map((i) => i.text).join('');
  return (doc?.content || []).map((b) => {
    if (b.type === 'image') return b.alt || '';
    if (b.items) return b.items.map(inline).join('\n');
    return inline(b.content);
  }).join('\n').trim();
}

/** Remove empty runs and merge neighbours with identical formatting. */
export function normalizeInline(items) {
  const out = [];
  for (const it of items) {
    if (!it.text) continue;
    const marks = [...new Set(it.marks || [])].filter((m) => MARKS.includes(m)).sort();
    const run = { text: it.text };
    if (marks.length) run.marks = marks;
    if (it.href && isValidHref(it.href)) run.href = it.href;
    const prev = out[out.length - 1];
    if (prev && (prev.href || '') === (run.href || '') && (prev.marks || []).join() === (run.marks || []).join()) {
      prev.text += run.text;
    } else {
      out.push(run);
    }
  }
  return out;
}

/* ---------- Rendering (browser) ---------------------------------------- */

function renderInline(items, doc) {
  const frag = doc.createDocumentFragment();
  for (const it of items) {
    let node = doc.createTextNode(it.text);
    if (it.marks?.includes('italic')) { const e = doc.createElement('em'); e.append(node); node = e; }
    if (it.marks?.includes('bold')) { const e = doc.createElement('strong'); e.append(node); node = e; }
    if (it.href && isValidHref(it.href)) {
      const a = doc.createElement('a');
      a.href = it.href;
      if (/^https?:/.test(it.href)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      a.append(node);
      node = a;
    }
    frag.append(node);
  }
  return frag;
}

/**
 * @param {object} docJson   validated document
 * @param {object} options   { document, imageUrl(src) → string }
 * @returns DocumentFragment
 */
export function renderDoc(docJson, { document: doc = globalThis.document, imageUrl = (src) => src } = {}) {
  const frag = doc.createDocumentFragment();
  if (!isValidDoc(docJson)) return frag;
  for (const b of docJson.content) {
    let el;
    if (b.type === 'paragraph') { el = doc.createElement('p'); el.append(renderInline(b.content, doc)); }
    else if (b.type === 'heading') { el = doc.createElement('h4'); el.append(renderInline(b.content, doc)); }
    else if (b.type === 'bullet_list' || b.type === 'ordered_list') {
      el = doc.createElement(b.type === 'bullet_list' ? 'ul' : 'ol');
      for (const item of b.items) { const li = doc.createElement('li'); li.append(renderInline(item, doc)); el.append(li); }
    } else if (b.type === 'image') {
      el = doc.createElement('img');
      el.src = imageUrl(b.src);
      el.alt = b.alt || '';
      el.loading = 'lazy';
      el.decoding = 'async';
      el.dataset.src = b.src;
    }
    if (el) frag.append(el);
  }
  return frag;
}

/* ---------- Reading an editor's DOM back into a document (browser) ----- */

function inlineFromNode(node, marks, href, out) {
  if (node.nodeType === 3) { out.push({ text: node.nodeValue.replace(/\s+/g, ' '), marks: [...marks], href }); return; }
  if (node.nodeType !== 1) return;
  const tag = node.tagName.toLowerCase();
  if (tag === 'br') { out.push({ text: '\n', marks: [...marks], href }); return; }
  let m = marks; let h = href;
  if (tag === 'b' || tag === 'strong' || node.style?.fontWeight === 'bold' || Number(node.style?.fontWeight) >= 600) m = [...m, 'bold'];
  if (tag === 'i' || tag === 'em' || node.style?.fontStyle === 'italic') m = [...m, 'italic'];
  if (tag === 'a' && isValidHref(node.getAttribute('href') || '')) h = node.getAttribute('href');
  node.childNodes.forEach((c) => inlineFromNode(c, m, h, out));
}

function inlineOf(el) {
  const out = [];
  el.childNodes.forEach((c) => inlineFromNode(c, [], undefined, out));
  const runs = normalizeInline(out.map((r) => (r.href ? r : { text: r.text, marks: r.marks })));
  if (runs.length) {                                   // trim outer whitespace
    runs[0].text = runs[0].text.replace(/^\s+/, '');
    runs[runs.length - 1].text = runs[runs.length - 1].text.replace(/\s+$/, '');
  }
  return normalizeInline(runs);
}

/** Converts the editor's contenteditable DOM into a valid document. Unknown markup is reduced to text. */
export function domToDoc(root) {
  const content = [];
  let loose = [];
  const flush = () => {
    if (loose.length) {
      const wrap = root.ownerDocument.createElement('p');
      loose.forEach((n) => wrap.append(n.cloneNode(true)));
      const runs = inlineOf(wrap);
      if (runs.length) content.push({ type: 'paragraph', content: runs });
      loose = [];
    }
  };
  root.childNodes.forEach((node) => {
    const tag = node.nodeType === 1 ? node.tagName.toLowerCase() : '';
    if (['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote'].includes(tag)) {
      flush();
      const runs = inlineOf(node);
      if (runs.length) content.push({ type: /^h[1-6]$/.test(tag) ? 'heading' : 'paragraph', content: runs });
      // Browsers sometimes put an inserted image inside a paragraph: keep it as its own block.
      node.querySelectorAll('img').forEach((img) => {
        const src = img.dataset.src || '';
        if (IMAGE_RE.test(src)) content.push({ type: 'image', src, alt: (img.getAttribute('alt') || '').slice(0, LIMITS.alt) });
      });
    } else if (tag === 'ul' || tag === 'ol') {
      flush();
      const items = [...node.children].filter((li) => li.tagName.toLowerCase() === 'li').map(inlineOf).filter((r) => r.length);
      if (items.length) content.push({ type: tag === 'ul' ? 'bullet_list' : 'ordered_list', items: items.slice(0, LIMITS.items) });
    } else if (tag === 'img' || (tag === 'figure' && node.querySelector('img'))) {
      flush();
      const img = tag === 'img' ? node : node.querySelector('img');
      const src = img.dataset.src || '';
      if (IMAGE_RE.test(src)) content.push({ type: 'image', src, alt: (img.getAttribute('alt') || '').slice(0, LIMITS.alt) });
    } else {
      loose.push(node);
    }
  });
  flush();
  return { type: 'doc', content: content.slice(0, LIMITS.blocks) };
}
