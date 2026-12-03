// node --test tests/unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  docToSegments, segmentToInline, inlineToSegment, googleTranslate, translateAnnouncement,
  translateCalendarTexts, textToSegment, segmentToText, decodeEntities, TranslationError,
} from '../../supabase/functions/_shared/translate-core.js';
import { handle, pickTargets } from '../../supabase/functions/translate/handler.js';

const doc = (...content) => ({ type: 'doc', content });
const p = (...content) => ({ type: 'paragraph', content });

// Fake Google: "translates" by upper-casing text outside tags and notranslate spans.
function fakeGoogle({ status = 200, mutate, calls = [] } = {}) {
  return async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (status !== 200) return new Response('{"error":{}}', { status });
    const { q } = JSON.parse(init.body);
    const translatedText = q.map((s) => s.replace(/(<span class="notranslate">.*?<\/span>)|(<[^>]+>)|([^<]+)/g,
      (m, keep, tag, text) => keep || tag || text.toUpperCase()));
    const data = { data: { translations: translatedText.map((t) => ({ translatedText: mutate ? mutate(t) : t })) } };
    return new Response(JSON.stringify(data), { status: 200 });
  };
}

test('formatting and links survive a round trip', () => {
  const d = doc(
    p({ text: 'Ring ' }, { text: 'legevakt', marks: ['bold'] }, { text: ' eller les ' },
      { text: 'Helsenorge', href: 'https://www.helsenorge.no/' }, { text: '.' }),
    { type: 'bullet_list', items: [[{ text: 'én', marks: ['italic'] }], [{ text: 'to' }]] },
    { type: 'image', src: 'announcement-images/a/b.png', alt: 'Inngang' });
  const { segments, rebuild } = docToSegments(d);
  assert.equal(segments.length, 4);
  assert.match(segments[0], /<a id="L0">/);
  assert.doesNotMatch(segments.join(''), /helsenorge\.no/, 'link target is never sent for translation');
  assert.deepEqual(rebuild(segments), d);
});

test('translation cannot change or add link targets', () => {
  const { links } = inlineToSegment([{ text: 'her', href: 'https://www.helsenorge.no/' }]);
  const evil = '<a id="L0">her</a> <a href="javascript:alert(1)">klikk</a> <a id="L9">x</a> <script>alert(1)</script>';
  const runs = segmentToInline(evil, links);
  assert.equal(runs[0].href, 'https://www.helsenorge.no/');
  assert.ok(runs.slice(1).every((r) => !r.href), 'unknown links become plain text');
  assert.ok(runs.map((r) => r.text).join('').includes('alert(1)'), 'script tags are reduced to harmless text');
});

test('entities are decoded and odd markup from the service is tolerated', () => {
  assert.equal(decodeEntities('&lt;b&gt; &amp; &quot;x&quot; &#39;y&#39; &#x41;'), '<b> & "x" \'y\' A');
  const runs = segmentToInline('<b>Fet<i> og kursiv</i></b><br/> tekst &amp; mer', []);
  assert.deepEqual(runs, [{ text: 'Fet', marks: ['bold'] }, { text: ' og kursiv', marks: ['bold', 'italic'] }, { text: ' tekst & mer' }]);
});

test('phone numbers, times, dates, e-mail, URLs and names are protected from translation', () => {
  const s = textToSegment('Ring 32 17 07 90 eller 116 117 kl. 09:00–11:00 den 24.12. Skriv til flattum.legesenter@legepost.no, se https://helsenorge.no – Flattum Legesenter DA, Hønefoss');
  for (const kept of ['32 17 07 90', '116 117', '09:00–11:00', '24.12.', 'flattum.legesenter@legepost.no', 'https://helsenorge.no', 'Flattum Legesenter DA', 'Hønefoss']) {
    assert.ok(s.includes(`<span class="notranslate">${kept}</span>`), kept);
  }
  assert.equal(segmentToText(s), 'Ring 32 17 07 90 eller 116 117 kl. 09:00–11:00 den 24.12. Skriv til flattum.legesenter@legepost.no, se https://helsenorge.no – Flattum Legesenter DA, Hønefoss');
});

test('HTML typed by an editor is escaped, never interpreted', () => {
  const { segments, rebuild } = docToSegments(doc(p({ text: '<img src=x onerror=alert(1)> & co' })));
  assert.equal(segments[0], '&lt;img src=x onerror=alert(1)&gt; &amp; co');
  assert.deepEqual(rebuild(segments), doc(p({ text: '<img src=x onerror=alert(1)> & co' })));
});

test('translateAnnouncement translates title and body and keeps structure', async () => {
  const calls = [];
  const out = await translateAnnouncement({
    fetch: fakeGoogle({ calls }), apiKey: 'k', source: 'no', target: 'en',
    title: 'Stengt romjul', body: doc(p({ text: 'Ring ' }, { text: '32 17 07 90', marks: ['bold'] })),
  });
  assert.equal(out.title, 'STENGT ROMJUL');
  assert.deepEqual(out.body, doc(p({ text: 'RING ' }, { text: '32 17 07 90', marks: ['bold'] })));
  assert.equal(calls[0].body.format, 'html');
  assert.equal(calls[0].body.source, 'no');
  assert.match(calls[0].url, /key=k$/);
});

test('large documents are sent in several requests', async () => {
  const calls = [];
  const big = doc(...Array.from({ length: 150 }, (_, i) => p({ text: `Avsnitt ${i}` })));
  const out = await translateAnnouncement({ fetch: fakeGoogle({ calls }), apiKey: 'k', source: 'no', target: 'pl', title: 'T', body: big });
  assert.equal(calls.length, 2);
  assert.equal(out.body.content.length, 150);
});

test('service failures throw and never return partial results', async () => {
  const cases = [
    [fakeGoogle({ status: 403 }), 'auth'], [fakeGoogle({ status: 429 }), 'quota'], [fakeGoogle({ status: 500 }), 'http_500'],
    [async () => new Response('not json', { status: 200 }), 'bad_response'],
    [async () => new Response('{"data":{"translations":[]}}', { status: 200 }), 'bad_response'],
    [async () => { throw new TypeError('offline'); }, 'network'],
  ];
  for (const [f, code] of cases) {
    await assert.rejects(googleTranslate({ fetch: f, apiKey: 'k', segments: ['a'], source: 'no', target: 'en' }),
      (e) => e instanceof TranslationError && e.code === code, code);
  }
  await assert.rejects(googleTranslate({ fetch: fakeGoogle(), apiKey: '', segments: ['a'], source: 'no', target: 'en' }),
    (e) => e.code === 'not_configured');
  await assert.rejects(translateAnnouncement({ fetch: fakeGoogle({ mutate: () => '' }), apiKey: 'k', source: 'no', target: 'en', title: 'x', body: doc() }),
    (e) => e.code === 'empty');
});

test('timeouts are reported as such', async () => {
  const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  await assert.rejects(googleTranslate({ fetch: hang, apiKey: 'k', segments: ['a'], source: 'no', target: 'en', timeoutMs: 20 }),
    (e) => e.code === 'timeout');
});

test('calendar texts translate field by field', async () => {
  const out = await translateCalendarTexts({ fetch: fakeGoogle(), apiKey: 'k', source: 'no', target: 'en',
    title: 'Stengt', description: 'Åpner igjen 08:30', extra_info: '' });
  assert.deepEqual(out, { title: 'STENGT', description: 'ÅPNER IGJEN 08:30', extra_info: '' });
});

test('pickTargets: missing, failed and outdated languages; manual translations are kept unless allowed', () => {
  const rows = [
    { lang: 'nb', status: 'source', source_hash: 'h2' },
    { lang: 'en', status: 'machine', source_hash: 'h2' },     // up to date
    { lang: 'ar', status: 'machine', source_hash: 'h1' },     // outdated
    { lang: 'pl', status: 'manual', source_hash: 'h1' },      // outdated, written by a person
    { lang: 'uk', status: 'failed', source_hash: null },
    { lang: 'so', status: 'manual', source_hash: 'h2' },      // up to date manual
  ];
  const base = { languages: ['nb', 'en', 'ar', 'pl', 'uk', 'so', 'lt'], sourceLang: 'nb', sourceHash: 'h2', rows, requested: null };
  assert.deepEqual(pickTargets({ ...base, overwriteManual: [] }), { targets: ['ar', 'uk', 'lt'], keptManual: ['pl'] });
  assert.deepEqual(pickTargets({ ...base, overwriteManual: ['pl'] }).targets, ['ar', 'pl', 'uk', 'lt']);
  assert.deepEqual(pickTargets({ ...base, requested: ['en'], overwriteManual: [] }).targets, ['en'], 'explicit retry of one language');
});

/* ---------- Edge function handler with fake PostgREST + Google ---------- */

const ENV = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'anon', GOOGLE_TRANSLATE_API_KEY: 'gkey', ALLOWED_ORIGINS: 'https://flattumlegesenter.com' };
const ID = '11111111-2222-3333-4444-555555555555';

function fakeBackend({ me = { role: 'editor' }, rate = true, googleStatus = 200, storeError } = {}) {
  const stored = []; const google = fakeGoogle({ status: googleStatus });
  const fetchImpl = async (url, init = {}) => {
    if (url.startsWith('https://translation.googleapis.com')) return google(url, init);
    const path = url.replace('https://x.supabase.co/rest/v1', '');
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
    assert.equal(init.headers.authorization, 'Bearer user-token', 'database calls use the employee token');
    if (path === '/rpc/me') return reply(me);
    if (path === '/rpc/consume_rate_limit') return reply(rate);
    if (path.startsWith('/languages')) return reply(['nb', 'en', 'ar', 'pl', 'uk', 'so', 'lt'].map((c) => ({ code: c, google_code: c === 'nb' ? 'no' : c })));
    if (path.startsWith('/announcements')) return reply([{ id: ID, source_lang: 'nb', source_hash: 'h', announcement_content: [
      { lang: 'nb', title: 'Hei', body: doc(p({ text: 'Tekst' })), status: 'source', source_hash: 'h' }] }]);
    if (path === '/rpc/announcement_store_machine_translations') {
      if (storeError) return reply(storeError, 400);
      stored.push(JSON.parse(init.body)); return reply({ stored: [] });
    }
    throw new Error('unexpected ' + path);
  };
  return { fetchImpl, stored };
}
const request = (body, { token = 'user-token', method = 'POST', origin = 'https://flattumlegesenter.com' } = {}) =>
  new Request('https://x.supabase.co/functions/v1/translate', {
    method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), origin, 'content-type': 'application/json' },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });

test('handler: translates every language and stores with the source hash', async () => {
  const b = fakeBackend();
  const res = await handle(request({ kind: 'announcement', id: ID }), ENV, b.fetchImpl);
  const out = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(out.translated.sort(), ['ar', 'en', 'lt', 'pl', 'so', 'uk']);
  assert.equal(b.stored[0].p_source_hash, 'h');
  assert.equal(b.stored[0].p_rows.find((r) => r.lang === 'en').title, 'HEI');
  assert.equal(res.headers.get('access-control-allow-origin'), 'https://flattumlegesenter.com');
});

test('handler: refuses missing token, non-staff, rate-limited and malformed requests', async () => {
  assert.equal((await handle(request({ kind: 'announcement', id: ID }, { token: '' }), ENV, fakeBackend().fetchImpl)).status, 401);
  assert.equal((await handle(request({ kind: 'announcement', id: ID }), ENV, fakeBackend({ me: null }).fetchImpl)).status, 403);
  assert.equal((await handle(request({ kind: 'announcement', id: ID }), ENV, fakeBackend({ rate: false }).fetchImpl)).status, 429);
  assert.equal((await handle(request({ kind: 'announcement', id: "x' or 1=1" }), ENV, fakeBackend().fetchImpl)).status, 400);
  assert.equal((await handle(request({ kind: 'users', id: ID }), ENV, fakeBackend().fetchImpl)).status, 400);
  assert.equal((await handle(request(null, { method: 'GET' }), ENV, fakeBackend().fetchImpl)).status, 405);
});

test('handler: unknown origins get no CORS permission', async () => {
  const res = await handle(request({ kind: 'announcement', id: ID }, { origin: 'https://evil.example' }), ENV, fakeBackend().fetchImpl);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});

test('handler: Google failure marks languages as failed (never as translated)', async () => {
  const b = fakeBackend({ googleStatus: 429 });
  const out = await (await handle(request({ kind: 'announcement', id: ID }), ENV, b.fetchImpl)).json();
  assert.deepEqual(out.translated, []);
  assert.equal(out.failed.length, 6);
  assert.match(out.failed[0].message, /Kvoten/);
  assert.ok(b.stored[0].p_rows.every((r) => r.status === 'failed' && !r.title));
});

test('handler: missing API key is reported clearly', async () => {
  const out = await (await handle(request({ kind: 'announcement', id: ID }), { ...ENV, GOOGLE_TRANSLATE_API_KEY: '' }, fakeBackend().fetchImpl)).json();
  assert.equal(out.not_configured, true);
});

test('handler: source edited during translation → 409, nothing claimed as done', async () => {
  const b = fakeBackend({ storeError: { code: '40001', message: 'source changed' } });
  const res = await handle(request({ kind: 'announcement', id: ID }), ENV, b.fetchImpl);
  assert.equal(res.status, 409);
});
