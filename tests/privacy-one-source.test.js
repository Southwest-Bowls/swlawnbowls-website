// There is ONE privacy policy. Its words live in legal-data.json. The in-app page (/app/privacy) draws them from that file,
// and the public page privacy.html (linked from the app stores) is generated from it. These tests fail if the two ever differ.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { renderPrivacy, fillPage, START, END } from '../scripts/privacy-render.mjs';

const root = new URL('../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8');
const data = JSON.parse(read('legal-data.json'));
const page = read('privacy.html');
const decode = (s) => s.replace(/&rsquo;/g, '’').replace(/&middot;/g, '·').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const plain = (s) => decode(s.replace(/<[^>]+>/g, ''));

test('privacy.html is exactly what legal-data.json produces (run node scripts/build-privacy.mjs after editing the text)', () => {
  assert.equal(page, fillPage(page, data.privacy));
});

test('the words on the public page equal the words shown in the app, section by section', () => {
  const region = page.slice(page.indexOf(START), page.indexOf(END));
  const h1 = plain(/<h1>(.*?)<\/h1>/.exec(region)[1]);
  assert.equal(h1, data.privacy.title);
  assert.equal(plain(/<p class="mut">(.*?)<\/p>/.exec(region)[1]), 'Southwest Bowls app · ' + data.privacy.updated);
  const pageSections = [...region.matchAll(/<h2>(.*?)<\/h2>([\s\S]*?)(?=<h2>|$)/g)].map((m) => ({ h: plain(m[1]), p: [...m[2].matchAll(/<p>(.*?)<\/p>/g)].map((x) => plain(x[1])) }));
  assert.deepEqual(pageSections, data.privacy.sections);
});

test('the page and the file really are compared: a changed word is caught', () => {
  const changed = structuredClone(data.privacy);
  changed.sections[1].p[0] = changed.sections[1].p[0].replace('We do not ask', 'We ask');
  assert.notEqual(renderPrivacy(changed), renderPrivacy(data.privacy));
  assert.notEqual(page, fillPage(page, changed));
});

test('the app shows the policy only from legal-data.json, with no policy words of its own', () => {
  const src = read('assets/app/app.js');
  assert.match(src, /getJSON\('\/legal-data\.json'\)/);
  assert.match(src, /d\.sections\.map\(function \(sec\) \{\s*\n\s*return '<section class="legal__s"><h2>' \+ esc\(sec\.h\) \+ '<\/h2>' \+ sec\.p\.map\(function \(t\) \{ return '<p>' \+ esc\(t\) \+ '<\/p>'; \}\)/);
  assert.doesNotMatch(src, /Tournament alerts, described above/);
});

test('no second privacy policy: the old /privacy-policy address shows this one, and the Terms keep their Draft marking', () => {
  const vercel = JSON.parse(read('vercel.json'));
  const r = (vercel.rewrites || []).find((x) => x.source === '/privacy-policy');
  assert.equal(r && r.destination, '/privacy');
  assert.match(data.terms.updated, /^Draft/);
});

test('the policy covers what the app now does (alerts, test alert, Apple and Google, score entry)', () => {
  const all = data.privacy.sections.map((s) => s.h + ' ' + s.p.join(' ')).join('\n');
  for (const must of [/tournaments you saved/, /Send me a test alert/, /time of the last test/, /Continue with Apple/, /Hide My Email/, /Score entry/, /tournament code/, /6 am California time/, /delete-account/, /IP address as for any web request/]) assert.match(all, must);
});
