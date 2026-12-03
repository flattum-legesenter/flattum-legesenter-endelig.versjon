/* ==========================================================================
   POST /functions/v1/translate
   Body: { kind: 'announcement' | 'calendar', id: uuid,
           languages?: string[],          // default: every language that needs it
           overwrite_manual?: string[] }  // languages where a manual translation may be replaced

   Runs with the signed-in employee's own token, so every database read and
   write is checked by the same RLS rules as the admin panel. The Google API
   key exists only here (server-side environment variable).
   ========================================================================== */
import { translateAnnouncement, translateCalendarTexts, TranslationError } from '../_shared/translate-core.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LANG_RE = /^[a-z]{2,3}$/;
const MAX_BODY_BYTES = 10_000;

// Shown to employees; never contains internal details.
const ERROR_TEXT = {
  not_configured: 'Oversettelse er ikke satt opp (mangler API-nøkkel).',
  auth: 'Oversettelsestjenesten avviste forespørselen (sjekk API-nøkkelen).',
  quota: 'Kvoten hos oversettelsestjenesten er brukt opp. Prøv igjen senere.',
  timeout: 'Oversettelsestjenesten svarte ikke i tide.',
  network: 'Fikk ikke kontakt med oversettelsestjenesten.',
  bad_response: 'Oversettelsestjenesten ga et ufullstendig svar.',
  empty: 'Oversettelsen ble tom.',
};
const errorText = (e) => ERROR_TEXT[e?.code] || (e?.code?.startsWith?.('http_') ? `Oversettelsestjenesten svarte med feil (${e.code.slice(5)}).` : 'Oversettelsen feilet.');

export function corsHeaders(origin, env) {
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const headers = {
    'vary': 'Origin',
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
    'access-control-max-age': '600',
  };
  if (origin && allowed.includes(origin)) headers['access-control-allow-origin'] = origin;
  return headers;
}

const json = (status, body, headers) => new Response(JSON.stringify(body), {
  status, headers: { ...headers, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

/** Minimal PostgREST client acting as the caller. */
function db(env, token, fetchImpl) {
  const base = env.SUPABASE_URL.replace(/\/$/, '') + '/rest/v1';
  const headers = { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const call = async (path, init = {}) => {
    const res = await fetchImpl(base + path, { ...init, headers: { ...headers, ...(init.headers || {}) } });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) { const err = new Error(data?.message || `database error ${res.status}`); err.status = res.status; err.db = data; throw err; }
    return data;
  };
  return {
    get: (path) => call(path),
    rpc: (fn, args = {}) => call(`/rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) }),
  };
}

/** Which languages to translate: explicit list, or every one that is missing/failed/out of date. */
export function pickTargets({ languages, sourceLang, sourceHash, rows, requested, overwriteManual }) {
  const byLang = Object.fromEntries(rows.map((r) => [r.lang, r]));
  const candidates = languages.filter((l) => l !== sourceLang && (!requested || requested.includes(l)));
  const targets = []; const keptManual = [];
  for (const lang of candidates) {
    const row = byLang[lang];
    if (row?.status === 'manual' && !overwriteManual.includes(lang)) {
      if (row.source_hash !== sourceHash) keptManual.push(lang);   // out of date, but a person wrote it
      continue;
    }
    const upToDate = row && (row.status === 'machine' || row.status === 'manual') && row.source_hash === sourceHash;
    if (requested || !upToDate) targets.push(lang);
  }
  return { targets, keptManual };
}

export async function handle(req, env, fetchImpl = fetch) {
  const cors = corsHeaders(req.headers.get('origin'), env);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' }, cors);

  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return json(401, { error: 'unauthorized', message: 'Du må være logget inn.' }, cors);

  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return json(413, { error: 'too_large' }, cors);
  let body;
  try { body = JSON.parse(raw); } catch { return json(400, { error: 'invalid_json' }, cors); }
  const { kind, id } = body || {};
  const requested = body?.languages ?? null;
  const overwriteManual = body?.overwrite_manual ?? [];
  if (!['announcement', 'calendar'].includes(kind) || !UUID_RE.test(String(id))
      || (requested !== null && (!Array.isArray(requested) || !requested.every((l) => LANG_RE.test(l))))
      || !Array.isArray(overwriteManual) || !overwriteManual.every((l) => LANG_RE.test(l))) {
    return json(400, { error: 'invalid_request' }, cors);
  }

  const api = db(env, token, fetchImpl);
  try {
    const me = await api.rpc('me');
    if (!me) return json(403, { error: 'forbidden', message: 'Du har ikke tilgang.' }, cors);
    if (!(await api.rpc('consume_rate_limit', { p_bucket: 'translate' }))) {
      return json(429, { error: 'rate_limited', message: 'For mange oversettelser på kort tid. Prøv igjen om en stund.' }, cors);
    }

    const langRows = await api.get('/languages?enabled=eq.true&select=code,google_code&order=sort_order');
    const googleCode = Object.fromEntries(langRows.map((l) => [l.code, l.google_code]));
    const languages = langRows.map((l) => l.code);

    const isAnn = kind === 'announcement';
    const item = isAnn
      ? (await api.get(`/announcements?id=eq.${id}&select=id,source_lang,source_hash,announcement_content(lang,title,body,status,source_hash)`))[0]
      : (await api.get(`/calendar_entries?id=eq.${id}&select=id,source_lang,source_hash,calendar_entry_content(lang,title,description,extra_info,status,source_hash)`))[0];
    if (!item) return json(404, { error: 'not_found', message: 'Fant ikke innholdet.' }, cors);
    const rows = isAnn ? item.announcement_content : item.calendar_entry_content;
    const source = rows.find((r) => r.lang === item.source_lang);
    if (!source || !item.source_hash) return json(409, { error: 'no_source', message: 'Lagre teksten før du oversetter.' }, cors);

    const { targets, keptManual } = pickTargets({
      languages, sourceLang: item.source_lang, sourceHash: item.source_hash, rows, requested, overwriteManual,
    });

    const results = await Promise.all(targets.map(async (lang) => {
      const common = { fetch: fetchImpl, apiKey: env.GOOGLE_TRANSLATE_API_KEY, source: googleCode[item.source_lang], target: googleCode[lang] };
      try {
        const out = isAnn
          ? await translateAnnouncement({ ...common, title: source.title, body: source.body })
          : await translateCalendarTexts({ ...common, title: source.title, description: source.description, extra_info: source.extra_info });
        return { lang, ...out };
      } catch (e) {
        if (!(e instanceof TranslationError)) console.error('translate', lang, e);
        return { lang, status: 'failed', error: errorText(e), code: e?.code || 'unknown' };
      }
    }));

    if (results.length) {
      await api.rpc(isAnn ? 'announcement_store_machine_translations' : 'calendar_store_machine_translations', {
        p_id: id, p_source_hash: item.source_hash,
        p_rows: results.map(({ code, ...r }) => r), p_overwrite_manual: overwriteManual,
      });
    }

    const failed = results.filter((r) => r.status === 'failed');
    return json(200, {
      translated: results.filter((r) => r.status !== 'failed').map((r) => r.lang),
      failed: failed.map((r) => ({ lang: r.lang, message: r.error })),
      manual_kept: keptManual,
      not_configured: failed.length > 0 && failed.every((r) => r.code === 'not_configured'),
    }, cors);
  } catch (e) {
    if (e?.db?.code === '40001') return json(409, { error: 'source_changed', message: 'Teksten ble endret under oversettelsen. Prøv igjen.' }, cors);
    if (e?.status === 401 || e?.status === 403) return json(403, { error: 'forbidden', message: 'Du har ikke tilgang.' }, cors);
    console.error('translate failed', e?.message);
    return json(500, { error: 'internal', message: 'Noe gikk galt. Prøv igjen.' }, cors);
  }
}
