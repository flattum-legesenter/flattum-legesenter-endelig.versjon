/* ==========================================================================
   Browser tests for the admin panel against an in-memory fake of the
   Supabase endpoints it uses. (Security rules themselves are tested against
   real PostgreSQL in tests/db; these tests cover the UI flows.)
   Run: node --test tests/e2e/   (needs Chrome/Chromium; set CHROME_PATH if needed)
   ========================================================================== */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || join(execSync('npm root -g').toString().trim(), 'playwright'));

const ROOT = new URL('../../', import.meta.url).pathname;
const SUPA = 'https://test.supabase.co';
let server; let browser; let base;

before(async () => {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  server = http.createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    let file = normalize(join(ROOT, path.endsWith('/') ? path + 'index.html' : path));
    if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
    try {
      let body = await readFile(file);
      if (path === '/admin/js/config.js') {
        body = body.toString().replace('https://YOUR-PROJECT-REF.supabase.co', SUPA)
          .replace('https://flattumlegesenter.com', base);
      }
      res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' }).end(body);
    } catch { res.writeHead(404).end('not found'); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
});
after(async () => { await browser?.close(); server?.close(); });

const LANGS = [['nb', 'Bokmål', 'Bokmål', 'ltr'], ['en', 'English', 'English', 'ltr'], ['ar', 'العربية', 'Arabic', 'rtl'], ['pl', 'Polski', 'Polish', 'ltr'],
  ['uk', 'Українська', 'Ukrainian', 'ltr'], ['so', 'Soomaali', 'Somali', 'ltr'], ['lt', 'Lietuvių', 'Lithuanian', 'ltr']]
  .map(([code, native_name, name, dir], i) => ({ code, native_name, name, dir, is_default: i === 0 }));

const PEOPLE = {
  superuser: { id: 's1', email: 'super1@example.test', display_name: 'Kari Nordmann', role: 'superuser' },
  editor: { id: 'e1', email: 'editor@flattum.no', display_name: 'Erik Editor', role: 'editor' },
};
const can = (role) => ({ edit_content: true, delete_announcements: role !== 'editor', manage_staff: role !== 'editor', manage_admins: role === 'superuser', view_audit_log: role !== 'editor' });

/** In-memory stand-in for the Supabase endpoints the admin panel calls. */
function fakeSupabase(page, { who = 'superuser', translateFails = [] } = {}) {
  const me = who ? { ...PEOPLE[who], can: can(PEOPLE[who].role), last_login_at: null } : null;
  const db = {
    calls: [], authorizeUrl: null,
    announcements: [],
    calendar: [],
    staff: [{ ...PEOPLE.superuser, created_at: '2026-12-01T10:00:00Z', last_login_at: '2026-12-03T08:00:00Z' },
            { id: 's2', email: 'super2@example.test', display_name: 'Ola Nordmann', role: 'superuser', created_at: '2026-12-01T10:00:00Z' },
            { ...PEOPLE.editor, created_at: '2026-12-02T10:00:00Z' }],
  };
  const overview = (a) => {
    const translations = Object.fromEntries(LANGS.map((l) => {
      const c = a.content[l.code];
      return [l.code, { status: c ? c.status : 'missing', stale: c ? (c.status === 'machine' || c.status === 'manual') && c.hash !== a.hash : false, error: c?.error || null }];
    }));
    return { id: a.id, title: a.content[a.source_lang].title, source_lang: a.source_lang, important: a.important, is_published: !!a.published,
      has_unpublished_changes: !!a.published && a.published !== a.hash, translations, updated_at: new Date().toISOString(), updated_by_name: 'Kari Nordmann', published_at: a.published ? new Date().toISOString() : null };
  };
  const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

  return page.route(`${SUPA}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    db.calls.push({ method: req.method(), path, search: url.search, body, auth: req.headers().authorization });

    if (path === '/auth/v1/authorize') { db.authorizeUrl = url; return route.fulfill({ status: 302, headers: { location: `${base}/admin/?code=test-code` } }); }
    if (path === '/auth/v1/token') return json(route, { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600, user: { id: 'u1', email: me?.email || 'stranger@gmail.com' } });
    if (path === '/auth/v1/logout') return route.fulfill({ status: 204 });

    const rpc = path.startsWith('/rest/v1/rpc/') ? path.slice(13) : null;
    if (rpc === 'staff_session_start' || rpc === 'me') return json(route, me);
    if (!me) return json(route, { message: 'permission denied' }, 403);
    if (path === '/rest/v1/languages') return json(route, LANGS);

    // Announcements
    if (rpc === 'announcement_create') {
      const id = `a${db.announcements.length + 1}-0000-0000-0000-000000000000`;
      db.announcements.push({ id, source_lang: body.p_source_lang, important: body.p_important, show_from: body.p_show_from, show_until: body.p_show_until,
        hash: 'h1', content: { [body.p_source_lang]: { lang: body.p_source_lang, title: body.p_title, body: body.p_body, status: 'source', hash: 'h1' } } });
      return json(route, id);
    }
    const find = (id) => db.announcements.find((a) => a.id === id);
    if (rpc === 'announcement_save_source') {
      const a = find(body.p_id); a.hash = 'h' + (Number(a.hash.slice(1)) + 1);
      a.content[a.source_lang] = { ...a.content[a.source_lang], title: body.p_title, body: body.p_body, hash: a.hash };
      return json(route, null);
    }
    if (rpc === 'announcement_save_translation') {
      const a = find(body.p_id); a.content[body.p_lang] = { lang: body.p_lang, title: body.p_title, body: body.p_body, status: 'manual', hash: a.hash };
      return json(route, null);
    }
    if (rpc === 'announcement_publish') {
      const a = find(body.p_id); const o = overview(a);
      if (!Object.values(o.translations).every((t) => ['source', 'machine', 'manual'].includes(t.status) && !t.stale)) return json(route, { message: 'translations missing or out of date: x', code: 'P0001' }, 400);
      a.published = a.hash; return json(route, { published: true });
    }
    if (path === '/functions/v1/translate') {
      if (body.kind === 'calendar') return json(route, { translated: ['en'], failed: [], manual_kept: [] });
      const a = find(body.id); const done = []; const failed = [];
      for (const l of LANGS.filter((x) => x.code !== a.source_lang)) {
        if (translateFails.includes(l.code)) { a.content[l.code] = { lang: l.code, title: '', status: 'failed', error: 'Kvoten er brukt opp.' }; failed.push({ lang: l.code, message: 'Kvoten er brukt opp.' }); continue; }
        const src = a.content[a.source_lang];
        a.content[l.code] = { lang: l.code, title: `[${l.code}] ${src.title}`, body: src.body, status: 'machine', hash: a.hash }; done.push(l.code);
      }
      return json(route, { translated: done, failed, manual_kept: [], not_configured: false });
    }
    if (path === '/rest/v1/announcement_overview') {
      const id = url.searchParams.get('id')?.replace('eq.', '');
      return json(route, db.announcements.filter((a) => !id || a.id === id).map(overview));
    }
    if (path === '/rest/v1/announcements' && req.method() === 'GET') {
      const a = find(url.searchParams.get('id').replace('eq.', ''));
      return json(route, a ? [{ ...a, announcement_content: Object.values(a.content).map((c) => ({ ...c, source_hash: c.hash })) }] : []);
    }
    if (path === '/rest/v1/announcements' && req.method() === 'DELETE') {
      if (me.role === 'editor') return json(route, []);
      const id = url.searchParams.get('id').replace('eq.', '');
      db.announcements = db.announcements.filter((a) => a.id !== id); return json(route, [{ id }]);
    }

    // Calendar
    if (path === '/rest/v1/calendar_overview') return json(route, db.calendar);
    if (rpc === 'calendar_save') {
      const entry = { id: body.p_id || `c${db.calendar.length + 1}`, start_date: body.p_start, end_date: body.p_end, status: body.p_status,
        open_time: body.p_open ? body.p_open + ':00' : null, close_time: body.p_close ? body.p_close + ':00' : null, title: body.p_title,
        description: body.p_description, extra_info: body.p_extra_info, translations: { nb: { status: 'source' } } };
      db.calendar = db.calendar.filter((e) => e.id !== entry.id).concat(entry);
      return json(route, entry.id);
    }

    // Staff & audit
    if (path === '/rest/v1/staff') return json(route, me.role === 'editor' ? db.staff.filter((s) => s.id === me.id) : db.staff);
    if (rpc === 'staff_add') { db.staff.push({ id: 'n' + db.staff.length, email: body.p_email.toLowerCase(), display_name: body.p_display_name, role: body.p_role, created_at: new Date().toISOString() }); return json(route, 'new-id'); }
    if (path === '/rest/v1/audit_log') return json(route, [{ id: 1, at: new Date().toISOString(), actor_email: 'super1@example.test', action: 'login.success', old_value: null, new_value: { note: '<script>alert(1)</script>' } }]);
    return json(route, { message: `unhandled ${req.method()} ${path}` }, 500);
  }).then(() => db);
}

async function open({ who = 'superuser', viewport = { width: 1360, height: 900 }, translateFails } = {}) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(m.text()); });
  const db = await fakeSupabase(page, { who, translateFails });
  await page.goto(`${base}/admin/`);
  return { page, db, problems, context };
}
async function signIn(page) {
  await page.getByRole('button', { name: 'Logg inn med Google' }).click();
  await page.waitForSelector('.sidebar');
}

test('sign-in uses Google with PKCE and lands on the overview', async () => {
  const { page, db, problems, context } = await open();
  await signIn(page);
  const q = db.authorizeUrl.searchParams;
  assert.equal(q.get('provider'), 'google');
  assert.equal(q.get('code_challenge_method'), 's256');
  assert.match(q.get('code_challenge'), /^[A-Za-z0-9_-]{43}$/);
  assert.equal(q.get('redirect_to'), `${base}/admin/`);
  const tokenCall = db.calls.find((c) => c.path === '/auth/v1/token');
  assert.equal(tokenCall.search, '?grant_type=pkce');
  assert.equal(tokenCall.body.auth_code, 'test-code');
  assert.ok(tokenCall.body.code_verifier.length >= 43, 'verifier sent with the code');
  assert.equal(new URL(page.url()).search, '', 'code removed from the address bar');
  await page.getByRole('heading', { name: /Kari/ }).waitFor();
  for (const item of ['Oversikt', 'Kunngjøringer', 'Kalender', 'Ansatte', 'Aktivitetslogg', 'Innstillinger']) {
    assert.ok(await page.getByRole('link', { name: item, exact: true }).isVisible(), item);
  }
  assert.ok(db.calls.filter((c) => c.path.startsWith('/rest/')).every((c) => c.auth === 'Bearer access-1'), 'API calls carry the token');
  assert.deepEqual(problems, []);
  await context.close();
});

test('an account that is not on the staff list is turned away', async () => {
  const { page, db, context } = await open({ who: null });
  await page.getByRole('button', { name: 'Logg inn med Google' }).click();
  await page.getByText('Denne Google-kontoen har ikke tilgang').waitFor();
  assert.ok(db.calls.some((c) => c.path === '/auth/v1/logout'), 'the session is ended');
  assert.equal(await page.locator('.sidebar').count(), 0);
  await context.close();
});

test('a sign-in rejected by the auth hook shows a clear message', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await fakeSupabase(page, { who: null });
  await page.goto(`${base}/admin/?error=access_denied&error_description=Denne%20kontoen%20har%20ikke%20tilgang`);
  await page.getByText('Denne Google-kontoen har ikke tilgang til adminpanelet.').waitFor();
  assert.equal(new URL(page.url()).search, '');
  await context.close();
});

test('editors do not see staff management or the audit log', async () => {
  const { page, context } = await open({ who: 'editor' });
  await signIn(page);
  assert.equal(await page.getByRole('link', { name: 'Ansatte' }).count(), 0);
  assert.equal(await page.getByRole('link', { name: 'Aktivitetslogg' }).count(), 0);
  await page.goto(`${base}/admin/#/ansatte`);
  await page.getByRole('heading', { name: /Erik/ }).waitFor();          // sent back to the overview
  await context.close();
});

test('write → translate → publish an announcement', async () => {
  const { page, db, problems, context } = await open();
  await signIn(page);
  await page.getByRole('button', { name: /Ny kunngjøring/ }).click();
  await page.getByLabel('Tittel', { exact: true }).fill('Stengt i romjulen');
  const area = page.locator('.rte__area');
  await area.click();
  await page.keyboard.type('Vi holder stengt. Ring ');
  await page.keyboard.press('Control+B');
  await page.keyboard.type('116 117');
  await page.keyboard.press('Control+B');
  await page.keyboard.type(' ved behov.');
  assert.ok(await page.getByRole('button', { name: 'Publiser' }).isDisabled(), 'publish disabled before saving');

  await page.getByRole('button', { name: 'Lagre og oversett' }).click();
  await page.getByText('Oversatt til 6 språk').waitFor();
  const create = db.calls.find((c) => c.path === '/rest/v1/rpc/announcement_create');
  assert.equal(create.body.p_title, 'Stengt i romjulen');
  assert.deepEqual(create.body.p_body.content[0].content.map((r) => [r.text, r.marks]),
    [['Vi holder stengt. Ring ', undefined], ['116 117', ['bold']], [' ved behov.', undefined]], 'bold is saved as a mark, not HTML');
  assert.match(page.url(), /#\/kunngjoringer\/a1-/);
  assert.equal(await page.locator('.langlist .chip--t-machine').count(), 6);

  const publish = page.getByRole('button', { name: 'Publiser' });
  assert.ok(await publish.isEnabled());
  await publish.click();
  await page.getByText('Publisert på alle språk.').waitFor();
  assert.ok(db.calls.some((c) => c.path === '/rest/v1/rpc/announcement_publish'));
  assert.deepEqual(problems, []);
  await context.close();
});

test('a failed language is shown and blocks publishing', async () => {
  const { page, context } = await open({ translateFails: ['so'] });
  await signIn(page);
  await page.goto(`${base}/admin/#/kunngjoringer/ny`);
  await page.getByLabel('Tittel', { exact: true }).fill('Test');
  await page.locator('.rte__area').click();
  await page.keyboard.type('Tekst');
  await page.getByRole('button', { name: 'Lagre og oversett' }).click();
  await page.getByText(/Oversettelse feilet for Soomaali/).waitFor();
  await page.locator('.langlist').getByText('Kvoten er brukt opp.').waitFor();
  assert.ok(await page.getByRole('button', { name: 'Publiser' }).isDisabled());
  await context.close();
});

test('text from the database is never interpreted as HTML', async () => {
  const { page, db, context } = await open();
  await signIn(page);
  db.announcements.push({ id: 'x1-0000-0000-0000-000000000000', source_lang: 'nb', hash: 'h1',
    content: { nb: { lang: 'nb', title: '<img src=x onerror="window.__xss=1">', body: { type: 'doc', content: [] }, status: 'source', hash: 'h1' } } });
  await page.goto(`${base}/admin/#/kunngjoringer`);
  await page.getByText('<img src=x onerror="window.__xss=1">').waitFor();
  await page.goto(`${base}/admin/#/logg`);
  await page.getByText('Logget inn').waitFor();
  assert.equal(await page.evaluate(() => window.__xss), undefined);
  assert.equal(await page.locator('main img').count(), 0);
  await context.close();
});

test('calendar: close a day and preview the week', async () => {
  const { page, db, problems, context } = await open();
  await signIn(page);
  await page.goto(`${base}/admin/#/kalender/2026-12-24`);      // Thursday; 25th (Friday) is a holiday
  await page.getByRole('heading', { name: 'Ny oppføring' }).waitFor();
  await page.getByLabel('Tittel', { exact: true }).fill('Julaften');
  const preview = page.locator('.weektable');
  await preview.getByText('Stengt – Julaften').waitFor();
  await preview.getByText('Stengt – 1. juledag').waitFor();          // automatic holiday in the same week
  await page.getByRole('radio', { name: 'Endrede tider' }).click();
  await page.getByLabel('Åpner').fill('09:00');
  await page.getByLabel('Stenger').fill('12:00');
  await preview.getByText('09:00 – 12:00').waitFor();
  await page.getByRole('button', { name: 'Legg til' }).click();
  await page.getByText('Lagret. Endringen vises på nettsiden nå.').waitFor();
  const save = db.calls.find((c) => c.path === '/rest/v1/rpc/calendar_save');
  assert.deepEqual({ ...save.body, p_description: undefined, p_extra_info: undefined }, {
    p_id: null, p_start: '2026-12-24', p_end: '2026-12-24', p_status: 'modified', p_open: '09:00', p_close: '12:00',
    p_source_lang: 'nb', p_title: 'Julaften', p_description: undefined, p_extra_info: undefined });
  assert.ok(db.calls.some((c) => c.path === '/functions/v1/translate' && c.body.kind === 'calendar'), 'calendar text sent for translation');
  assert.deepEqual(problems, []);
  await context.close();
});

test('staff: superuser adds an editor; superusers are protected', async () => {
  const { page, db, context } = await open();
  await signIn(page);
  await page.goto(`${base}/admin/#/ansatte`);
  await page.getByText('Beskyttet').first().waitFor();
  await page.getByRole('button', { name: /Legg til ansatt/ }).click();
  await page.getByLabel('Google-konto (e-post)').fill('Ny.Ansatt@gmail.com');
  await page.getByLabel('Navn').fill('Ny Ansatt');
  await page.getByRole('button', { name: 'Gi tilgang' }).click();
  await page.getByText('Tilgang gitt.').waitFor();
  const add = db.calls.find((c) => c.path === '/rest/v1/rpc/staff_add');
  assert.deepEqual(add.body, { p_email: 'Ny.Ansatt@gmail.com', p_role: 'editor', p_display_name: 'Ny Ansatt' });
  await context.close();
});

test('mobile: navigation works from the menu button', async () => {
  const { page, problems, context } = await open({ viewport: { width: 390, height: 844 } });
  await signIn(page);
  const sidebar = page.locator('.sidebar');
  assert.ok((await sidebar.boundingBox()).x < 0, 'menu hidden off-screen');
  await page.getByRole('button', { name: 'Meny' }).click();
  await page.getByRole('link', { name: 'Kalender', exact: true }).click();
  await page.getByRole('heading', { name: 'Kalender' }).waitFor();
  await page.waitForTimeout(350);                                    // slide-out animation
  assert.ok((await sidebar.boundingBox()).x < 0, 'menu closes after choosing a page');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
  assert.equal(overflow, false, 'no sideways scrolling');
  assert.deepEqual(problems, []);
  await page.screenshot({ path: join(ROOT, 'tests/e2e/screenshot-mobile-calendar.png') });
  await context.close();
});

test('screenshots of the main screens (for review)', async () => {
  const { page, db, context } = await open();
  await page.screenshot({ path: join(ROOT, 'tests/e2e/screenshot-signin.png') });
  await signIn(page);
  db.announcements.push({ id: 'a9-0000-0000-0000-000000000000', source_lang: 'nb', hash: 'h2', published: 'h1', important: true,
    content: { nb: { lang: 'nb', title: 'Endrede timer hos dr. Ossum', body: { type: 'doc', content: [{ type: 'paragraph', content: [{ text: 'På grunn av sykdom …' }] }] }, status: 'source', hash: 'h2' },
               en: { lang: 'en', title: 'Appointment changes', status: 'machine', hash: 'h1' }, pl: { lang: 'pl', title: 'Zmiany', status: 'manual', hash: 'h2' }, so: { lang: 'so', title: '', status: 'failed', error: 'Kvote' } } });
  db.calendar.push({ id: 'c1', start_date: '2026-12-24', end_date: '2026-12-24', status: 'closed', title: 'Julaften', translations: {} },
    { id: 'c2', start_date: '2026-12-31', end_date: '2026-12-31', status: 'modified', open_time: '08:30:00', close_time: '12:00:00', title: 'Nyttårsaften', translations: {} });
  await page.goto(`${base}/admin/#/oversikt`); await page.waitForTimeout(300);
  await page.screenshot({ path: join(ROOT, 'tests/e2e/screenshot-overview.png') });
  await page.goto(`${base}/admin/#/kunngjoringer/a9-0000-0000-0000-000000000000`); await page.waitForTimeout(300);
  await page.screenshot({ path: join(ROOT, 'tests/e2e/screenshot-editor.png') });
  await page.goto(`${base}/admin/#/kalender/2026-12-24`); await page.waitForTimeout(300);
  await page.screenshot({ path: join(ROOT, 'tests/e2e/screenshot-calendar.png') });
  await page.goto(`${base}/admin/#/ansatte`); await page.waitForTimeout(300);
  await page.screenshot({ path: join(ROOT, 'tests/e2e/screenshot-staff.png') });
  await context.close();
});
