import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isValidDoc, normalizeInline, docToText } from '../../supabase/functions/_shared/richtext.js';

const ok = (content) => ({ type: 'doc', content });

test('valid documents pass', () => {
  assert.ok(isValidDoc(ok([])));
  assert.ok(isValidDoc(ok([{ type: 'paragraph', content: [{ text: 'Hei', marks: ['bold'], href: 'https://helsenorge.no' }] }])));
  assert.ok(isValidDoc(ok([{ type: 'ordered_list', items: [[{ text: 'a' }]] }, { type: 'image', src: 'announcement-images/x/y.webp', alt: 'Bilde' }])));
  assert.ok(isValidDoc(ok([{ type: 'paragraph', content: [{ text: 'Ring', href: 'tel:+4732170790' }] }])));
});

test('dangerous or unknown content is rejected', () => {
  const bad = [
    null, {}, { type: 'doc' }, ok([{ type: 'html', html: '<script>' }]),
    ok([{ type: 'paragraph', content: [{ text: 'x', href: 'javascript:alert(1)' }] }]),
    ok([{ type: 'paragraph', content: [{ text: 'x', href: 'data:text/html,<script>' }] }]),
    ok([{ type: 'paragraph', content: [{ text: 'x', onclick: 'alert(1)' }] }]),
    ok([{ type: 'paragraph', content: [{ text: 'x', marks: ['script'] }] }]),
    ok([{ type: 'image', src: 'https://evil.example/x.png' }]),
    ok([{ type: 'image', src: 'announcement-images/../../secret.png' }]),
    ok([{ type: 'paragraph', content: [{ text: 'x'.repeat(5001) }] }]),
    ok(Array.from({ length: 201 }, () => ({ type: 'paragraph', content: [] }))),
  ];
  bad.forEach((d, i) => assert.equal(isValidDoc(d), false, `case ${i}`));
});

test('normalizeInline merges identical runs and drops empty ones', () => {
  assert.deepEqual(normalizeInline([{ text: 'a' }, { text: '' }, { text: 'b' }, { text: 'c', marks: ['italic', 'bold', 'bold'] }]),
    [{ text: 'ab' }, { text: 'c', marks: ['bold', 'italic'] }]);
});

test('docToText', () => {
  assert.equal(docToText(ok([{ type: 'paragraph', content: [{ text: 'A' }, { text: 'B' }] }, { type: 'bullet_list', items: [[{ text: 'x' }], [{ text: 'y' }]] }])), 'AB\nx\ny');
});

test('copies of richtext.js used by the admin panel and the public site are identical', () => {
  const canonical = readFileSync(new URL('../../supabase/functions/_shared/richtext.js', import.meta.url), 'utf8');
  for (const copy of ['../../admin/js/richtext.js', '../../assets/js/richtext.js']) {
    assert.equal(readFileSync(new URL(copy, import.meta.url), 'utf8'), canonical, copy);
  }
});

test('SQL and JS validation rules agree on the same limits', () => {
  const sql = readFileSync(new URL('../../supabase/migrations/20261203120000_admin_core.sql', import.meta.url), 'utf8');
  for (const needle of ['> 500', '> 5000', '> 2000', '> 200000', '> 100', '> 300', "('bold'", 'announcement-images/']) {
    assert.ok(sql.includes(needle.replace("('bold'", '\'"bold"\'')) || sql.includes(needle), needle);
  }
});
