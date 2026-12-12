// Row-level security and field checks for the director tournament editor (member-platform/supabase/0021_event_editor.sql),
// tested on a local in-memory Postgres (PGlite) with made-up people. Nothing here touches Supabase or any real database.
// Supabase's own pieces (the auth schema, auth.jwt(), the anon/authenticated roles) are stood in for below.
// Run: npm test   (inside member-platform, after npm install)
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');
const Logic = require('../../assets/app/event-editor-logic.js');
const { CASES, TIDY } = require('./event-editor-cases.js');

const SQL_DIR = path.join(__dirname, '..', 'supabase');
const EMAIL = { dir: 'Director@Example.test', member: 'member@example.test' };

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema auth;
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    grant usage on schema public, auth to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;   -- like Supabase: the table's own grants and RLS must do the work
  `);
  // Only the link_admins table and is_link_admin() from 0007 (the existing director check), with a made-up director.
  const s7 = fs.readFileSync(path.join(SQL_DIR, '0007_event_links.sql'), 'utf8');
  await db.exec(s7.slice(s7.indexOf('create table if not exists public.link_admins'), s7.indexOf('create table if not exists public.event_links')));
  await db.query('insert into public.link_admins (email) values ($1)', [EMAIL.dir.toLowerCase()]);
  await db.exec(fs.readFileSync(path.join(SQL_DIR, '0021_event_editor.sql'), 'utf8'));
  return db;
}
async function as(db, who, sql, params) {
  await db.exec('reset role');
  if (who === 'anon') { await db.exec('set role anon'); }
  else {
    await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ email: EMAIL[who], role: 'authenticated' })]);
    await db.exec('set role authenticated');
  }
  try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
}
const refused = (p) => assert.rejects(p, /row-level security|permission denied/i);
const checkFails = (p) => assert.rejects(p, /violates check constraint|new row for relation|A tournament cannot/i);
const put = (db, who, id, fields, extra) => as(db, who,
  `insert into public.event_overrides (event_id, is_new, hidden, copied_from, fields) values ($1, $2, $3, $4, $5::jsonb) returning event_id`,
  [id, !!(extra && extra.isNew), !!(extra && extra.hidden), (extra && extra.copiedFrom) || null, JSON.stringify(fields)]);

test('everyone can read tournaments, signed out too; drafts only for directors', async () => {
  const db = await setup();
  await put(db, 'dir', 'womens-ca-bears-2026', { fee: '$130/team' });
  await put(db, 'dir', 'womens-ca-bears-2027', { title: '2027 SWD Women\'s CA Bears' }, { isNew: true, hidden: true, copiedFrom: 'womens-ca-bears-2026' });
  await put(db, 'dir', 'new-open-pairs-2027', { title: '2027 New Open Pairs' }, { isNew: true });
  assert.deepStrictEqual((await as(db, 'anon', 'select event_id from public.event_overrides order by 1')).rows.map((r) => r.event_id), ['new-open-pairs-2027', 'womens-ca-bears-2026']);
  assert.strictEqual((await as(db, 'member', 'select event_id from public.event_overrides')).rows.length, 2);
  assert.strictEqual((await as(db, 'dir', 'select event_id from public.event_overrides')).rows.length, 3, 'a director sees the draft too');
});

test('only a director can add, change or remove', async () => {
  const db = await setup();
  await refused(put(db, 'anon', 'womens-ca-bears-2026', { fee: '$1' }));
  await refused(put(db, 'member', 'womens-ca-bears-2026', { fee: '$1' }));
  await put(db, 'dir', 'womens-ca-bears-2026', { fee: '$130/team' });
  const upd = await as(db, 'member', `update public.event_overrides set fields = '{"fee":"$1"}' where event_id = 'womens-ca-bears-2026' returning 1`);
  assert.strictEqual(upd.rows.length, 0, 'a member changes nothing');
  const del = await as(db, 'member', `delete from public.event_overrides where event_id = 'womens-ca-bears-2026' returning 1`);
  assert.strictEqual(del.rows.length, 0, 'a member removes nothing');
  assert.strictEqual((await as(db, 'anon', 'select * from public.event_overrides')).rows[0].fields.fee, '$130/team');
  await refused(as(db, 'anon', `update public.event_overrides set fields = '{}'`));
  await refused(as(db, 'anon', `delete from public.event_overrides`));
  // "Revert to the original" is a delete by a director
  const gone = await as(db, 'dir', `delete from public.event_overrides where event_id = 'womens-ca-bears-2026' returning 1`);
  assert.strictEqual(gone.rows.length, 1);
  assert.strictEqual((await as(db, 'dir', 'select * from public.event_overrides')).rows.length, 0);
});

test('the sign-in address of the director and the time come from the database, not the app', async () => {
  const db = await setup();
  await as(db, 'dir', `insert into public.event_overrides (event_id, fields, updated_by, updated_at) values ('womens-ca-bears-2026', '{"fee":"$1"}', 'someone-else@example.test', '2000-01-01')`);
  const r = (await as(db, 'dir', 'select updated_by, updated_at from public.event_overrides')).rows[0];
  assert.strictEqual(r.updated_by, 'director@example.test');
  assert.ok(new Date(r.updated_at).getFullYear() >= 2025);
});

test('a tournament id is unique and has the safe shape', async () => {
  const db = await setup();
  await put(db, 'dir', 'new-open-pairs-2027', { title: '2027 New Open Pairs' }, { isNew: true });
  await assert.rejects(put(db, 'dir', 'new-open-pairs-2027', { title: 'Again' }, { isNew: true }), /duplicate key|unique/i);
  for (const bad of ['Has Capitals', 'has_underscore', 'ab', '', 'x'.repeat(81), 'semi;colon', "quote'", '<script>']) {
    await checkFails(put(db, 'dir', bad, { fee: '$1' }));
  }
  await put(db, 'dir', 'a-b-2027', { fee: '$1' });   // letters, digits and hyphens are fine
});

test('a new tournament needs a title; only a new one can be a hidden draft or a copy', async () => {
  const db = await setup();
  await checkFails(put(db, 'dir', 'new-event-2027', { fee: '$1' }, { isNew: true }));
  await checkFails(put(db, 'dir', 'old-event-2026', { fee: '$1' }, { hidden: true }));
  await checkFails(put(db, 'dir', 'old-event-2026', { fee: '$1' }, { copiedFrom: 'x-2025' }));
  await checkFails(put(db, 'dir', 'new-event-2027', { title: 'A title' }, { isNew: true, copiedFrom: 'Bad Id' }));
  await put(db, 'dir', 'new-event-2027', { title: 'A title' }, { isNew: true, hidden: true, copiedFrom: 'old-event-2026' });
});

test('a row cannot turn into a new one, or be renamed, after it was saved', async () => {
  const db = await setup();
  await put(db, 'dir', 'old-event-2026', { fee: '$1' });
  await assert.rejects(as(db, 'dir', `update public.event_overrides set is_new = true, fields = '{"title":"Sneaky"}' where event_id = 'old-event-2026'`), /cannot change what kind/i);
  await assert.rejects(as(db, 'dir', `update public.event_overrides set event_id = 'other-event-2026' where event_id = 'old-event-2026'`), /cannot change what kind/i);
  await as(db, 'dir', `update public.event_overrides set fields = '{"fee":"$2"}' where event_id = 'old-event-2026'`);   // an ordinary change is fine
});

test('the database and the browser code agree on what is allowed', async () => {
  const db = await setup(), problems = [];
  const dbSays = async (f) => (await db.query('select public.event_override_ok($1::jsonb, false) as ok', [JSON.stringify(f)])).rows[0].ok;
  for (const [fields, expected] of CASES) {
    const js = Logic.validateFields(fields);
    if ((await dbSays(fields)) !== expected) problems.push('database: ' + JSON.stringify(fields).slice(0, 90));
    if (js.ok !== expected) problems.push('browser: ' + JSON.stringify(fields).slice(0, 90));
    if (js.ok && !(await dbSays(js.clean))) problems.push('database refuses what the browser tidied: ' + JSON.stringify(js.clean).slice(0, 90));
  }
  for (const fields of TIDY) {
    const js = Logic.validateFields(fields);
    if (!js.ok) problems.push('browser should accept after tidying: ' + JSON.stringify(fields));
    else if (!(await dbSays(js.clean))) problems.push('database refuses the tidied value: ' + JSON.stringify(js.clean));
    if (await dbSays(fields)) problems.push('database should refuse untidied values: ' + JSON.stringify(fields));
  }
  assert.deepStrictEqual(problems, []);
});

test('the whole row is checked when it is saved, not only the function', async () => {
  const db = await setup();
  await checkFails(put(db, 'dir', 'old-event-2026', { rules: ['<script>alert(1)</script>'] }));
  await checkFails(put(db, 'dir', 'old-event-2026', { flyerUrl: 'https://evil.example.com/a.pdf' }));
  await checkFails(put(db, 'dir', 'old-event-2026', { paypal: { system: 'embed' } }));
  await checkFails(as(db, 'dir', `insert into public.event_overrides (event_id, fields) values ('old-event-2026', '[]')`));
  await checkFails(as(db, 'dir', `insert into public.event_overrides (event_id, fields) values ('old-event-2026', '"text"')`));
  await checkFails(as(db, 'dir', `insert into public.event_overrides (event_id, fields) values ('old-event-2026', '{"fee":"${'x'.repeat(31000)}"}')`));
  assert.strictEqual((await as(db, 'dir', 'select * from public.event_overrides')).rows.length, 0, 'nothing bad was kept');
});

test('every box in the list of allowed boxes is checked by the database file', () => {
  const sql = fs.readFileSync(path.join(SQL_DIR, '0021_event_editor.sql'), 'utf8');
  for (const k of Logic.WHITELIST) assert.ok(sql.includes("k = '" + k + "'"), k + ' is missing from event_override_ok');
});
