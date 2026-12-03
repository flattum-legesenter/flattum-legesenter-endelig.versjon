/* ==========================================================================
   Translation core (pure functions, no Supabase or Deno APIs).
   Used by supabase/functions/translate and tested in tests/unit.

   How formatting survives translation:
     * Each text block becomes one HTML segment for Google Translate
       (format=html), with bold/italic as <b>/<i> and links as <a id="Ln">.
     * The link targets never leave this function: Google only sees an id,
       so a translation can never change where a link points.
     * Phone numbers, times, dates, e-mail addresses, URLs and protected
       names are wrapped in <span class="notranslate">, which Google leaves
       untouched.
     * The returned HTML is parsed by a strict tokenizer that only knows the
       tags we emitted. Anything else is treated as text, so the result is
       always a valid document (never HTML).
   ========================================================================== */
import { isValidDoc, normalizeInline } from './richtext.js';

export const GOOGLE_ENDPOINT = 'https://translation.googleapis.com/language/translate/v2';
const MAX_SEGMENTS_PER_REQUEST = 100;      // Google allows 128
const MAX_CHARS_PER_REQUEST = 25000;       // stay well below the 30k recommendation

// Never translated. Longest first so "Flattum Legesenter DA" wins over "Flattum Legesenter".
export const PROTECTED_TERMS = ['Flattum Legesenter DA', 'Flattum Legesenter', 'Helsenorge', 'Hønefoss', 'Hønengata'];
const PROTECT_RE = new RegExp([
  'https?:\\/\\/[^\\s<]+',                                   // URLs
  '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}',         // e-mail
  '\\+?\\d{2,3}(?: \\d{2,3}){1,4}',                           // phone numbers (32 17 07 90, 116 117)
  '\\b\\d{1,2}\\.\\d{1,2}\\.(?:\\d{2,4})?',                    // dates (before times) 24.12. / 24.12.2026
  '\\b\\d{1,2}[:.]\\d{2}(?:\\s?[–-]\\s?\\d{1,2}[:.]\\d{2})?\\b', // times and time ranges
  ...PROTECTED_TERMS.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
].join('|'), 'g');

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ESC[c]);

function protect(escapedText) {
  // Work on escaped text: the patterns don't match escape sequences.
  return escapedText.replace(PROTECT_RE, (m) => `<span class="notranslate">${m}</span>`);
}

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|#39);/gi, (_, e) => {
    const k = e.toLowerCase();
    if (k === 'amp') return '&'; if (k === 'lt') return '<'; if (k === 'gt') return '>';
    if (k === 'quot') return '"'; if (k === 'apos' || k === '#39') return "'"; if (k === 'nbsp') return ' ';
    const code = k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
  });
}

/** Inline runs → HTML segment. Returns the segment and the link table for this segment. */
export function inlineToSegment(items) {
  const links = [];
  const html = items.map((it) => {
    let s = protect(escapeHtml(it.text));
    if (it.marks?.includes('italic')) s = `<i>${s}</i>`;
    if (it.marks?.includes('bold')) s = `<b>${s}</b>`;
    if (it.href) { links.push(it.href); s = `<a id="L${links.length - 1}">${s}</a>`; }
    return s;
  }).join('');
  return { html, links };
}

/** Translated HTML segment → inline runs. Only our own tags are understood. */
export function segmentToInline(html, links) {
  const runs = [];
  let bold = 0; let italic = 0; let link = null;
  const TOKEN = /<(\/?)(b|i|a|span)\b([^>]*)>|<[^>]*>|[^<]+/gi;
  let m;
  while ((m = TOKEN.exec(html)) !== null) {
    if (m[2]) {
      const closing = m[1] === '/';
      const tag = m[2].toLowerCase();
      if (tag === 'b') bold = Math.max(0, bold + (closing ? -1 : 1));
      else if (tag === 'i') italic = Math.max(0, italic + (closing ? -1 : 1));
      else if (tag === 'a') {
        if (closing) link = null;
        else { const id = /id\s*=\s*"L(\d+)"/i.exec(m[3]); link = id ? links[Number(id[1])] ?? null : null; }
      }
      // span: transparent wrapper (notranslate)
    } else if (m[0][0] !== '<') {
      const marks = [];
      if (bold) marks.push('bold');
      if (italic) marks.push('italic');
      const run = { text: decodeEntities(m[0]) };
      if (marks.length) run.marks = marks;
      if (link) run.href = link;
      runs.push(run);
    }
    // any other tag is dropped; its text content is still kept
  }
  const out = normalizeInline(runs);
  if (out.length) {
    out[0].text = out[0].text.replace(/^\s+/, '');
    out[out.length - 1].text = out[out.length - 1].text.replace(/\s+$/, '');
  }
  return normalizeInline(out);
}

/**
 * Splits a document into translatable segments.
 * @returns {{ segments: string[], rebuild: (translated: string[]) => object }}
 */
export function docToSegments(doc) {
  if (!isValidDoc(doc)) throw new Error('invalid document');
  const segments = [];
  const plan = doc.content.map((b) => {
    if (b.type === 'image') {
      if (!b.alt) return { block: b };
      segments.push(protect(escapeHtml(b.alt)));
      return { block: b, alt: segments.length - 1 };
    }
    if (b.items) {
      return { block: b, items: b.items.map((item) => { const s = inlineToSegment(item); segments.push(s.html); return { index: segments.length - 1, links: s.links }; }) };
    }
    const s = inlineToSegment(b.content);
    segments.push(s.html);
    return { block: b, index: segments.length - 1, links: s.links };
  });

  const rebuild = (translated) => {
    if (!Array.isArray(translated) || translated.length !== segments.length) throw new Error('segment count mismatch');
    const content = plan.map((p) => {
      if (p.block.type === 'image') {
        const out = { type: 'image', src: p.block.src };
        if (p.alt !== undefined) out.alt = segmentToInline(translated[p.alt], []).map((r) => r.text).join('').slice(0, 300);
        return out;
      }
      if (p.items) return { type: p.block.type, items: p.items.map((it) => segmentToInline(translated[it.index], it.links)) };
      return { type: p.block.type, content: segmentToInline(translated[p.index], p.links) };
    });
    const result = { type: 'doc', content };
    if (!isValidDoc(result)) throw new Error('translation produced an invalid document');
    return result;
  };
  return { segments, rebuild };
}

/** Plain-text field (titles, calendar texts) → protected HTML segment and back. */
export const textToSegment = (text) => protect(escapeHtml(text));
export const segmentToText = (html) => segmentToInline(html, []).map((r) => r.text).join('');

export class TranslationError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/**
 * Calls Google Cloud Translation (Basic, v2). Batches large inputs.
 * Never returns partial results: any failure throws TranslationError.
 */
export async function googleTranslate({ fetch: fetchImpl, apiKey, segments, source, target, timeoutMs = 20000 }) {
  if (!apiKey) throw new TranslationError('not_configured', 'Translation API key is not configured');
  const results = [];
  let batch = []; let chars = 0;
  const batches = [];
  for (const s of segments) {
    if (batch.length && (batch.length >= MAX_SEGMENTS_PER_REQUEST || chars + s.length > MAX_CHARS_PER_REQUEST)) {
      batches.push(batch); batch = []; chars = 0;
    }
    batch.push(s); chars += s.length;
  }
  if (batch.length) batches.push(batch);

  for (const q of batches) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(`${GOOGLE_ENDPOINT}?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ q, source, target, format: 'html', model: 'nmt' }),
        signal: controller.signal,
      });
    } catch (e) {
      throw new TranslationError(e?.name === 'AbortError' ? 'timeout' : 'network', 'Could not reach the translation service');
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const code = res.status === 403 || res.status === 401 ? 'auth' : res.status === 429 ? 'quota' : `http_${res.status}`;
      throw new TranslationError(code, `Translation service answered ${res.status}`);
    }
    let data;
    try { data = await res.json(); } catch { throw new TranslationError('bad_response', 'Unreadable response from the translation service'); }
    const list = data?.data?.translations;
    if (!Array.isArray(list) || list.length !== q.length || list.some((t) => typeof t?.translatedText !== 'string')) {
      throw new TranslationError('bad_response', 'Incomplete response from the translation service');
    }
    results.push(...list.map((t) => t.translatedText));
  }
  return results;
}

/** Translate a title + document into one language. */
export async function translateAnnouncement({ title, body, source, target, ...api }) {
  const { segments, rebuild } = docToSegments(body);
  const out = await googleTranslate({ ...api, segments: [textToSegment(title), ...segments], source, target });
  const newTitle = segmentToText(out[0]).slice(0, 200).trim();
  if (!newTitle) throw new TranslationError('empty', 'The translated title was empty');
  return { title: newTitle, body: rebuild(out.slice(1)) };
}

/** Translate the three calendar text fields into one language. */
export async function translateCalendarTexts({ title, description, extra_info: extra, source, target, ...api }) {
  const fields = [title, description || '', extra || ''];
  const out = await googleTranslate({ ...api, segments: fields.map(textToSegment), source, target });
  const [t, d, e] = out.map(segmentToText);
  if (!t.trim()) throw new TranslationError('empty', 'The translated title was empty');
  return { title: t.trim().slice(0, 120), description: fields[1] ? d.trim().slice(0, 1000) : '', extra_info: fields[2] ? e.trim().slice(0, 1000) : '' };
}
