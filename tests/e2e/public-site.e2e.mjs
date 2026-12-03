/* ==========================================================================
   The live public page (patched with public-integration/apply.py) against a
   fake site_content endpoint. Verifies announcements, calendar overrides,
   escaping, language switching, holidays from 2027 and the offline fallback.
   Run: SITE_DIR=/path/to/patched/site node --test tests/e2e/public-site.e2e.mjs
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
const SITE = process.env.SITE_DIR || new URL('../../', import.meta.url).pathname;
const SUPA = 'https://test.supabase.co';
let server; let browser; let base;

before(async () => {
  server = http.createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    const file = normalize(join(SITE, path === '/' ? 'index.html' : path));
    try {
      let body = await readFile(file);
      if (path.endsWith('site-content.js')) body = body.toString().replace('https://YOUR-PROJECT-REF.supabase.co', SUPA);
      res.writeHead(200, { 'content-type': { '.html': 'text/html', '.js': 'text/javascript' }[extname(file)] || 'application/octet-stream' }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
});
after(async () => { await browser?.close(); server?.close(); });

const doc = (t) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ text: t }, { text: ' Helsenorge', href: 'https://www.helsenorge.no/' }] }] });
const all = (fn) => Object.fromEntries(['nb', 'en', 'ar', 'pl', 'uk', 'so', 'lt'].map((l) => [l, fn(l)]));
const FEED = {
  announcements: [
    { id: 'a', important: true, content: all((l) => ({ title: `Stengt i romjulen [${l}]`, body: doc(`Tekst ${l}.`) })) },
    { id: 'b', show_until: '2000-01-01T00:00:00Z', content: all(() => ({ title: 'Utløpt', body: doc('x') })) },
  ],
  calendar: [
    { start_date: '2026-12-07', end_date: '2026-12-07', status: 'closed', source_lang: 'nb',
      content: { nb: { title: '<img src=x onerror="window.__xss=1">Kurs', description: 'Ring legevakt 116 117.', extra_info: '' }, en: { title: 'Staff training', description: 'Call 116 117.', extra_info: '' } } },
    { start_date: '2026-12-08', end_date: '2026-12-08', status: 'modified', open_time: '09:00', close_time: '12:00', source_lang: 'nb',
      content: { nb: { title: 'Kortere dag', description: '', extra_info: '' } } },
  ],
};

async function open({ feed = FEED, failing = false, now = '2026-12-07T10:00:00+01:00', lang } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'Europe/Oslo' });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.clock.install({ time: new Date(now) });
  if (lang) await page.addInitScript((l) => localStorage.setItem('fl_lang', l), lang);
  await page.route(`${SUPA}/**`, (route) => failing ? route.abort() : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(feed) }));
  await page.route(/maps\.google|fonts\.g/, (r) => r.abort());
  await page.goto(base + '/');
  await page.waitForTimeout(400);
  return { page, problems, context };
}

test('announcements come from the database; expired ones are hidden', async () => {
  const { page, problems, context } = await open();
  const titles = await page.locator('.info-board .info-entry__title').allTextContents();
  assert.deepEqual(titles, ['Stengt i romjulen [nb]']);
  assert.equal(await page.locator('.info-board .info-entry--important').count(), 1);
  assert.equal(await page.locator('.info-board a[href="https://www.helsenorge.no/"]').getAttribute('rel'), 'noopener noreferrer');
  assert.deepEqual(problems, []);
  await context.close();
});

test('language switch re-renders announcements and calendar text', async () => {
  const { page, context } = await open({ lang: 'en' });
  assert.equal(await page.locator('.info-board .info-entry__title').first().textContent(), 'Stengt i romjulen [en]');
  assert.match(await page.locator('#officeHoursTable').textContent(), /Closed – Staff training/);
  await page.evaluate(() => setLang('ar'));
  assert.equal(await page.locator('.info-board .info-entry__title').first().textContent(), 'Stengt i romjulen [ar]');
  assert.equal(await page.evaluate(() => document.documentElement.dir), 'rtl');
  await context.close();
});

test('calendar: closed day, changed hours and today\'s status', async () => {
  const { page, context } = await open();
  const rows = await page.locator('#officeHoursTable tr').allTextContents();
  assert.match(rows[0], /Stengt – <img src=x onerror="window.__xss=1">Kurs/, 'closed with title, shown as text');
  assert.match(rows[1], /09:00 – 12:00\s*Kortere dag/);
  assert.equal(await page.evaluate(() => window.__xss), undefined, 'title was not executed');
  assert.equal(await page.locator('#officeHoursTable img').count(), 0);
  assert.equal(await page.locator('#pcTodayLabel').textContent(), 'Stengt i dag', 'today closed by the calendar');
  assert.match(await page.locator('#flattumCalendarNotices').textContent(), /Ring legevakt 116 117\./);
  await context.close();
});

test('changed hours drive "open now" and "closing soon"', async () => {
  let r = await open({ now: '2026-12-08T10:30:00+01:00' });
  assert.equal(await r.page.locator('#pcTodayLabel').textContent(), 'Åpent');
  assert.equal(await r.page.locator('#todayHours').textContent(), '09:00–12:00');
  await r.context.close();
  r = await open({ now: '2026-12-08T11:30:00+01:00' });
  assert.equal(await r.page.locator('#pcTodayLabel').textContent(), 'Stenger snart');
  await r.context.close();
  r = await open({ now: '2026-12-08T12:30:00+01:00' });
  assert.equal(await r.page.locator('#pcTodayLabel').textContent(), 'Stengt');
  await r.context.close();
});

test('moveable holidays are known after 2026 (Easter 2027)', async () => {
  const { page, context } = await open({ now: '2027-03-25T10:00:00+01:00' });    // Thursday before Easter 2027
  const text = await page.locator('#officeHoursTable').textContent();
  assert.match(text, /Stengt – Langfredag/);
  assert.match(text, /Stengt – 2\. påskedag/);
  await context.close();
});

test('if Supabase is unreachable the page keeps its own content', async () => {
  const { page, problems, context } = await open({ failing: true });
  assert.ok((await page.locator('.info-board .info-entry').count()) >= 3, 'static notices stay');
  assert.match(await page.locator('#officeHoursTable tr').first().textContent(), /08:30 – 15:00/);
  assert.deepEqual(problems, []);
  await context.close();
});
