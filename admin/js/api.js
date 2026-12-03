/* ==========================================================================
   Talks to Supabase (PostgREST, RPC, Edge Functions, Storage) as the
   signed-in employee. The browser holds no extra privileges: every call is
   checked by the database.
   ========================================================================== */
import { CONFIG } from './config.js';
import { accessToken, refresh, signOut } from './auth.js';

export class ApiError extends Error {
  constructor(message, { status, code, details } = {}) { super(message); this.status = status; this.code = code; this.details = details; }
}

// Database messages → what an employee should read.
const MESSAGES = [
  [/translations missing or out of date: (.+)/, (m) => `Kan ikke publisere ennå. Disse språkene mangler eller er utdaterte: ${m[1]}.`],
  [/administrators can only/, () => 'Administratorer kan bare administrere redaktører.'],
  [/only superusers/, () => 'Bare superbrukere kan gi eller endre superbrukertilgang.'],
  [/own role/, () => 'Du kan ikke endre din egen rolle.'],
  [/remove yourself/, () => 'Du kan ikke fjerne deg selv.'],
  [/superuser must be changed/, () => 'En superbruker må først få en annen rolle før tilgangen kan fjernes.'],
  [/at least one superuser/, () => 'Det må alltid være minst én superbruker.'],
  [/already has access/, () => 'Denne e-postadressen har allerede tilgang.'],
  [/exclusion constraint|conflicting key/, () => 'Det finnes allerede en kalenderoppføring for en av disse datoene.'],
  [/calendar_entries_check1/, () => 'Endrede åpningstider trenger åpningstid og stengetid, og stengetid må være etter åpningstid.'],
  [/calendar_entries_check/, () => 'Til-dato må være samme dag eller etter fra-dato (maks ett år).'],
  [/staff_email_check/, () => 'Ugyldig e-postadresse.'],
  [/title is required/, () => 'Tittel må fylles ut.'],
  [/body_check|is_valid_doc/, () => 'Teksten inneholder noe som ikke er tillatt (for eksempel en ugyldig lenke).'],
  [/show_until|announcements_check/, () => '«Vis til» må være etter «Vis fra».'],
  [/source changed/, () => 'Teksten ble endret mens den ble oversatt. Prøv igjen.'],
  [/not allowed|permission denied|row-level security/i, () => 'Du har ikke tilgang til å gjøre dette.'],
];
export function friendlyMessage(raw, fallback = 'Noe gikk galt. Prøv igjen.') {
  for (const [re, fn] of MESSAGES) { const m = re.exec(raw || ''); if (m) return fn(m); }
  return fallback;
}

async function request(url, { method = 'GET', body, headers = {}, raw = false, retry = true } = {}) {
  const token = accessToken();
  if (!token) throw new ApiError('Du er ikke logget inn.', { status: 401 });
  const res = await fetch(url, {
    method,
    headers: {
      apikey: CONFIG.supabaseAnonKey, authorization: `Bearer ${token}`,
      ...(body !== undefined && !(body instanceof Blob) ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
  });
  if (res.status === 401 && retry) {
    try { await refresh(); } catch { await signOut({ reason: 'expired' }); throw new ApiError('Økten er utløpt. Logg inn igjen.', { status: 401 }); }
    return request(url, { method, body, headers, raw, retry: false });
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const rawMsg = data?.message || data?.error || '';
    throw new ApiError(data?.message && data?.error && !data?.code ? data.message : friendlyMessage(rawMsg),
      { status: res.status, code: data?.code || data?.error, details: data });
  }
  return raw ? res : data;
}

const rest = (path) => `${CONFIG.supabaseUrl}/rest/v1${path}`;

export const api = {
  get: (path) => request(rest(path)),
  insert: (table, row) => request(rest(`/${table}`), { method: 'POST', body: row, headers: { prefer: 'return=representation' } }),
  update: (path, patch) => request(rest(path), { method: 'PATCH', body: patch, headers: { prefer: 'return=representation' } }),
  remove: (path) => request(rest(path), { method: 'DELETE', headers: { prefer: 'return=representation' } }),
  rpc: (fn, args = {}) => request(rest(`/rpc/${fn}`), { method: 'POST', body: args }),

  /** Edge Function call. */
  fn: (name, body) => request(`${CONFIG.supabaseUrl}/functions/v1/${name}`, { method: 'POST', body }),

  /** Upload an image to the announcement bucket; returns the stored path (bucket/…). */
  async uploadImage(file) {
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[file.type];
    if (!ext) throw new ApiError('Bare JPG, PNG og WebP er tillatt.');
    if (file.size > CONFIG.maxImageBytes) throw new ApiError('Bildet er større enn 5 MB.');
    const now = new Date();
    const id = crypto.randomUUID().replace(/-/g, '');
    const objectPath = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}/${id}.${ext}`;
    await request(`${CONFIG.supabaseUrl}/storage/v1/object/${CONFIG.imageBucket}/${objectPath}`,
      { method: 'POST', body: file, headers: { 'content-type': file.type, 'x-upsert': 'false' } });
    return `${CONFIG.imageBucket}/${objectPath}`;
  },
};

/** Public URL of a stored image path ("announcement-images/2026/12/x.png"). */
export const imageUrl = (src) => `${CONFIG.supabaseUrl}/storage/v1/object/public/${src.split('/').map(encodeURIComponent).join('/')}`;
