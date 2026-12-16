// The member-name search (member-platform/supabase/0023_member_search.sql), tested on a local in-memory Postgres
// (PGlite) with a MADE-UP members table. Nothing here touches Supabase, and no real names are used.
// Supabase's own pieces (auth.uid(), the anon/authenticated roles) are stood in for, as in in-app-entries-rls.test.js.
// Run: npm test   (inside member-platform, after npm install)
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');

const SQL_DIR = path.join(__dirname, '..', 'supabase');
const ID = { a: '00000000-0000-4000-8000-0000000000a1', b: '00000000-0000-4000-8000-0000000000b2' };

async function setup(extraMembers) {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    -- Same shape as the real private.members (names only matter here), same lock on the schema as 0000.
    create schema private;
    revoke all on schema private from public, anon, authenticated;
    create table private.members (
      id uuid primary key default gen_random_uuid(), first_name text, last_name text, display_name text,
      approved_by text, approved_at timestamptz, deleted_at timestamptz
    );
  `);
  const people = [
    ['Test', 'Person One', 'Test Person One'], ['Test', 'Person Two', 'Test Person Two'], ['Sample', 'Example', 'Sample Example'],
    ['Zoë', 'Testperson', 'Zoë Testperson'], ['Percent', 'Fifty', 'Test 50% Person'], ['Under', 'Score', 'Test_Under Person'],
    ['Back', 'Slash', 'Test\\Slash Person']
  ].concat(extraMembers || []);
  for (const [f, l, d] of people) await db.query('insert into private.members (first_name, last_name, display_name, approved_by) values ($1,$2,$3,$4)', [f, l, d, 'TEST']);
  await db.query(`insert into private.members (first_name, last_name, display_name, approved_by, deleted_at) values ('Gone','Deleted','Test Person Deleted','TEST', now())`);
  await db.exec(fs.readFileSync(path.join(SQL_DIR, '0023_member_search.sql'), 'utf8'));
  return db;
}
async function as(db, who, sql, params) {
  await db.exec('reset role');
  if (who === 'anon') await db.exec('set role anon');
  else {
    await db.query(`select set_config('request.jwt.claims', $1, false)`, [who === 'nobody' ? '{}' : JSON.stringify({ sub: ID[who], role: 'authenticated' })]);
    await db.exec('set role authenticated');
  }
  try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
}
const search = (db, who, q) => as(db, who, 'select * from public.app_member_search($1)', [q]);
const names = (r) => r.rows.map((x) => x.display_name);

test('a signed-in player can search and gets display names', async () => {
  const db = await setup();
  assert.deepStrictEqual(names(await search(db, 'a', 'person o')), ['Test Person One']);
});

test('signed-out visitors are refused', async () => {
  const db = await setup();
  await assert.rejects(search(db, 'anon', 'test'), /permission denied/i);          // no right to run it at all
  await assert.rejects(search(db, 'nobody', 'test'), /not_allowed/);               // the right role but no signed-in person
});

test('fewer than 2 characters returns nothing (also after trimming)', async () => {
  const db = await setup();
  for (const q of ['', 'T', '  T  ', '   ', null]) assert.deepStrictEqual(names(await search(db, 'a', q)), [], JSON.stringify(q));
  assert.ok(names(await search(db, 'a', ' Te ')).length > 0, 'two letters after trimming do search');
});

test('at most 8 rows, in alphabetical order', async () => {
  const extra = Array.from({ length: 12 }, (_, i) => ['Many', 'Match' + String.fromCharCode(65 + i), 'Many Match ' + String.fromCharCode(65 + i)]);
  const db = await setup(extra);
  const r = names(await search(db, 'a', 'many match'));
  assert.strictEqual(r.length, 8);
  assert.deepStrictEqual(r, [...r].sort(), 'ordered by display name');
  assert.strictEqual(r[0], 'Many Match A');
});

test('deleted members are never returned', async () => {
  const db = await setup();
  assert.ok(!names(await search(db, 'a', 'deleted')).length);
  assert.ok(!names(await search(db, 'a', 'test person')).includes('Test Person Deleted'));
});

test('only the display_name column comes back, never the id or anything else', async () => {
  const db = await setup();
  const r = await search(db, 'a', 'test');
  assert.ok(r.rows.length > 0);
  assert.deepStrictEqual(r.fields.map((f) => f.name), ['display_name']);
  for (const row of r.rows) assert.deepStrictEqual(Object.keys(row), ['display_name']);
});

test('wildcard characters in the search are plain text', async () => {
  const db = await setup();
  assert.deepStrictEqual(names(await search(db, 'a', '%%')), [], 'two percent signs match nothing');
  assert.deepStrictEqual(names(await search(db, 'a', '__')), [], 'two underscores match nothing');
  assert.deepStrictEqual(names(await search(db, 'a', 'T%n')), [], 'a percent sign is not "anything"');
  assert.deepStrictEqual(names(await search(db, 'a', 'Test_Person')), [], 'an underscore is not "any one letter"');
  assert.deepStrictEqual(names(await search(db, 'a', '50%')), ['Test 50% Person'], 'a real percent sign still matches itself');
  assert.deepStrictEqual(names(await search(db, 'a', 'Test_Under')), ['Test_Under Person']);
  assert.deepStrictEqual(names(await search(db, 'a', 'Test\\Slash')), ['Test\\Slash Person'], 'a backslash matches itself');
  assert.deepStrictEqual(names(await search(db, 'a', '\\')), [], 'a lone backslash is too short to search');
  assert.deepStrictEqual(names(await search(db, 'a', 'x\\')), [], 'a trailing backslash does not break the pattern');
});

test('case, accents and name order do not matter', async () => {
  const db = await setup();
  assert.deepStrictEqual(names(await search(db, 'a', 'TEST PERSON ONE')), ['Test Person One']);
  assert.deepStrictEqual(names(await search(db, 'a', 'zoe')), ['Zoë Testperson'], 'plain e finds the accented name');
  assert.deepStrictEqual(names(await search(db, 'a', 'zoë')), ['Zoë Testperson']);
  assert.deepStrictEqual(names(await search(db, 'a', 'example sam')), ['Sample Example'], '"last first" order');
  assert.deepStrictEqual(names(await search(db, 'a', 'sample ex')), ['Sample Example'], '"first last" order');
});

test('the app cannot read the member table directly', async () => {
  const db = await setup();
  await assert.rejects(as(db, 'a', 'select display_name from private.members'), /permission denied/i);
  await assert.rejects(as(db, 'a', 'select * from private.member_search_calls'), /permission denied/i);
});

test('more than 60 searches in a minute are refused, per person', async () => {
  const db = await setup();
  // The limit counts per clock minute, so do not start in the last seconds of one.
  if (new Date().getSeconds() > 50) await new Promise((ok) => setTimeout(ok, (61 - new Date().getSeconds()) * 1000));
  for (let i = 0; i < 60; i++) await search(db, 'a', 'test');
  await assert.rejects(search(db, 'a', 'test'), /rate_limited/);
  assert.ok(names(await search(db, 'b', 'test')).length > 0, 'another person is not affected');
  assert.deepStrictEqual(names(await search(db, 'a', 'T')), [], 'a too-short search never counts or errors');
});
