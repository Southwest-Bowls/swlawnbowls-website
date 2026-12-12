// Row-level security for in-app entries (member-platform/supabase/0022_in_app_entries.sql), tested on a local
// in-memory Postgres (PGlite) with made-up people. Nothing here touches Supabase or any real database.
// Supabase's own pieces (the auth schema, auth.uid(), the anon/authenticated roles and their default table rights)
// are stood in for below, the same way as score-entry-rls.test.js.
// Run: npm test   (inside member-platform, after npm install)
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');

const SQL_DIR = path.join(__dirname, '..', 'supabase');
const ID = { dir: '00000000-0000-4000-8000-000000000001', a: '00000000-0000-4000-8000-0000000000a1', b: '00000000-0000-4000-8000-0000000000b2' };
const EMAIL = { dir: 'director@example.test', a: 'player-a@example.test', b: 'player-b@example.test' };
const PLAYERS = JSON.stringify([{ role: 'Skip', name: 'Test Person One' }, { role: 'Lead', name: 'Test Person Two' }]);

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  `);
  for (const k of Object.keys(ID)) await db.query('insert into auth.users (id, email) values ($1, $2)', [ID[k], EMAIL[k]]);
  // Only link_admins and is_link_admin() from 0007 (the existing director check), with a made-up director.
  const s7 = fs.readFileSync(path.join(SQL_DIR, '0007_event_links.sql'), 'utf8');
  await db.exec(s7.slice(s7.indexOf('create table if not exists public.link_admins'), s7.indexOf('create table if not exists public.event_links')));
  await db.query('insert into public.link_admins (email) values ($1)', [EMAIL.dir]);
  await db.exec(fs.readFileSync(path.join(SQL_DIR, '0022_in_app_entries.sql'), 'utf8'));
  return db;
}
// Run one statement as a signed-in person (or signed out, or as the server), the way requests arrive.
async function as(db, who, sql, params) {
  await db.exec('reset role');
  if (who === 'anon') await db.exec('set role anon');
  else if (who === 'server') await db.exec('set role service_role');
  else {
    await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: ID[who], email: EMAIL[who], role: 'authenticated' })]);
    await db.exec('set role authenticated');
  }
  try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
}
const refused = (p) => assert.rejects(p, /row-level security|permission denied|not_allowed/i);
// What the server does when someone enters: insert with the service role.
async function serverEntry(db, owner, extra) {
  const e = Object.assign({ ref: 'ABC' + Math.random().toString(36).slice(2, 6).toUpperCase(), event: 'test-pairs-2026', team: 'The Testers', method: 'check', status: 'pending', amount: 6000 }, extra || {});
  const r = await as(db, 'server', `insert into public.app_entries (ref, event_id, owner_id, team_name, players, method, status, amount_cents, contact_email)
    values ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,'x@example.test') returning id`, [e.ref, e.event, owner ? ID[owner] : null, e.team, PLAYERS, e.method, e.status, e.amount]);
  return r.rows[0].id;
}

test('signed-out visitors can read and write nothing', async () => {
  const db = await setup();
  const id = await serverEntry(db, 'a');
  for (const t of ['app_entries', 'app_entry_payments', 'app_entry_webhooks']) await refused(as(db, 'anon', `select * from public.${t}`));
  await refused(as(db, 'anon', `update public.app_entries set team_name = 'Hacked'`));
  await refused(as(db, 'anon', `select * from public.app_entry_mark_received($1)`, [id]));
});

test('a person reads only their own entries', async () => {
  const db = await setup();
  const mine = await serverEntry(db, 'a');
  await serverEntry(db, 'b', { team: 'Other Team' });
  const a = await as(db, 'a', 'select id from public.app_entries');
  assert.deepStrictEqual(a.rows.map((r) => r.id), [mine]);
  const b = await as(db, 'b', 'select team_name from public.app_entries');
  assert.deepStrictEqual(b.rows.map((r) => r.team_name), ['Other Team']);
  const none = await as(db, 'a', `select id from public.app_entries where owner_id = $1`, [ID.b]);
  assert.strictEqual(none.rows.length, 0);
});

test('a director reads every entry and every payment', async () => {
  const db = await setup();
  const id = await serverEntry(db, 'a');
  await serverEntry(db, 'b', { team: 'Other Team' });
  await as(db, 'server', `insert into public.app_entry_payments (entry_id, paypal_capture_id, status, amount_cents, currency) values ($1,'CAP1','captured',6000,'USD')`, [id]);
  assert.strictEqual((await as(db, 'dir', 'select id from public.app_entries')).rows.length, 2);
  assert.strictEqual((await as(db, 'dir', 'select id from public.app_entry_payments')).rows.length, 1);
});

test('a person cannot create an entry directly, for themselves or anyone', async () => {
  const db = await setup();
  for (const who of ['a', 'b']) {
    await refused(as(db, who, `insert into public.app_entries (ref, event_id, owner_id, team_name, players, method, amount_cents)
      values ('MINE123','test-pairs-2026',$1,'My Team',$2::jsonb,'cash',0)`, [ID[who], PLAYERS]));
  }
  await refused(as(db, 'a', `insert into public.app_entries (ref, event_id, owner_id, team_name, players, method, amount_cents)
    values ('THEIRS1','test-pairs-2026',$1,'Their Team',$2::jsonb,'cash',0)`, [ID.b, PLAYERS]));
});

test('a person can fix their own pending entry, only in the columns they may change', async () => {
  const db = await setup();
  const id = await serverEntry(db, 'a');
  const ok = await as(db, 'a', `update public.app_entries set team_name = 'Renamed Team', green = 'B', payer_name = 'Test Person One', contact_phone = '555-0100' where id = $1 returning team_name, green`, [id]);
  assert.deepStrictEqual(ok.rows[0], { team_name: 'Renamed Team', green: 'B' });
  for (const col of ["status = 'paid'", 'amount_cents = 0', "paypal_order_id = 'X'", "method = 'paypal'", "players = '[]'::jsonb", "owner_id = '" + ID.b + "'", "team_no = '7'", "needs_review = 'x'", "ref = 'ZZZZZZ'", "event_id = 'other-event-2026'"]) {
    await refused(as(db, 'a', `update public.app_entries set ${col} where id = $1`, [id]));
  }
});

test('nobody can change or delete someone else\'s entry', async () => {
  const db = await setup();
  const id = await serverEntry(db, 'a');
  const r = await as(db, 'b', `update public.app_entries set team_name = 'Stolen Name' where id = $1 returning id`, [id]);
  assert.strictEqual(r.rows.length, 0, 'the row is invisible to them, so nothing changes');
  const d = await as(db, 'b', `select 1 from public.app_entries where id = $1`, [id]);
  assert.strictEqual(d.rows.length, 0);
  await refused(as(db, 'a', `delete from public.app_entries where id = $1`, [id]));
  await refused(as(db, 'dir', `delete from public.app_entries where id = $1`, [id]));
  const still = await as(db, 'server', `select team_name from public.app_entries where id = $1`, [id]);
  assert.strictEqual(still.rows[0].team_name, 'The Testers');
});

test('once an entry is paid the person can no longer edit it', async () => {
  const db = await setup();
  const id = await serverEntry(db, 'a', { status: 'paid', method: 'paypal' });
  const r = await as(db, 'a', `update public.app_entries set team_name = 'Late Change' where id = $1 returning id`, [id]);
  assert.strictEqual(r.rows.length, 0);
});

test('payments are written only by the server', async () => {
  const db = await setup();
  const id = await serverEntry(db, 'a');
  for (const who of ['a', 'dir', 'anon']) {
    await refused(as(db, who, `insert into public.app_entry_payments (entry_id, paypal_capture_id, status, amount_cents, currency) values ($1,'CAPX','captured',6000,'USD')`, [id]));
  }
  await as(db, 'server', `insert into public.app_entry_payments (entry_id, paypal_capture_id, status, amount_cents, currency) values ($1,'CAP1','captured',6000,'USD')`, [id]);
  await refused(as(db, 'a', `update public.app_entry_payments set amount_cents = 1`));
  await refused(as(db, 'dir', `update public.app_entry_payments set status = 'flagged'`));
  await refused(as(db, 'a', `delete from public.app_entry_payments`));
  const own = await as(db, 'a', 'select paypal_capture_id from public.app_entry_payments');
  assert.deepStrictEqual(own.rows, [{ paypal_capture_id: 'CAP1' }], 'a person may read their own payment');
  assert.strictEqual((await as(db, 'b', 'select 1 from public.app_entry_payments')).rows.length, 0);
});

test('the same PayPal capture cannot be recorded twice', async () => {
  const db = await setup();
  const id = await serverEntry(db, 'a');
  const ins = () => as(db, 'server', `insert into public.app_entry_payments (entry_id, paypal_capture_id, status, amount_cents, currency) values ($1,'CAP1','captured',6000,'USD')`, [id]);
  await ins();
  await assert.rejects(ins(), /duplicate key|unique/i);
});

test('the webhook log is server only', async () => {
  const db = await setup();
  await as(db, 'server', `insert into public.app_entry_webhooks (event_id) values ('WH-1')`);
  for (const who of ['a', 'dir', 'anon']) await refused(as(db, who, 'select * from public.app_entry_webhooks'));
  await refused(as(db, 'dir', `insert into public.app_entry_webhooks (event_id) values ('WH-2')`));
});

test('only a director marks a check or cash entry received, and a second tap changes nothing', async () => {
  const db = await setup();
  const id = await serverEntry(db, 'a');
  await refused(as(db, 'a', `select * from public.app_entry_mark_received($1)`, [id]));
  const r = await as(db, 'dir', `select status, received_by from public.app_entry_mark_received($1)`, [id]);
  assert.strictEqual(r.rows[0].status, 'received');
  assert.strictEqual(r.rows[0].received_by, ID.dir);
  const again = await as(db, 'dir', `select status from public.app_entry_mark_received($1)`, [id]);
  assert.strictEqual(again.rows[0].status, 'received');
  const seen = await as(db, 'a', 'select status from public.app_entries');
  assert.strictEqual(seen.rows[0].status, 'received', 'the player sees the change');
});

test('a PayPal entry cannot be marked received by hand', async () => {
  const db = await setup();
  const id = await serverEntry(db, 'a', { method: 'paypal' });
  await assert.rejects(as(db, 'dir', `select * from public.app_entry_mark_received($1)`, [id]), /paypal_entry/);
});

test('a wrong "received" can be undone, but not once it is refunded', async () => {
  const db = await setup();
  const id = await serverEntry(db, 'a', { method: 'cash' });
  await as(db, 'dir', `select * from public.app_entry_mark_received($1)`, [id]);
  const u = await as(db, 'dir', `select status, received_at from public.app_entry_undo_received($1)`, [id]);
  assert.deepStrictEqual(u.rows[0], { status: 'pending', received_at: null });
  await refused(as(db, 'a', `select * from public.app_entry_undo_received($1)`, [id]));
  await as(db, 'dir', `select * from public.app_entry_mark_received($1)`, [id]);
  await as(db, 'dir', `select * from public.app_entry_mark_refunded($1)`, [id]);
  await assert.rejects(as(db, 'dir', `select * from public.app_entry_undo_received($1)`, [id]), /not_received/);
});

test('only a director marks an entry refunded, and only after money was taken', async () => {
  const db = await setup();
  const pending = await serverEntry(db, 'a');
  const paid = await serverEntry(db, 'b', { status: 'paid', method: 'paypal' });
  await refused(as(db, 'b', `select * from public.app_entry_mark_refunded($1)`, [paid]));
  await assert.rejects(as(db, 'dir', `select * from public.app_entry_mark_refunded($1)`, [pending]), /nothing_to_refund/);
  const r = await as(db, 'dir', `select status, refunded_by from public.app_entry_mark_refunded($1)`, [paid]);
  assert.strictEqual(r.rows[0].status, 'refunded');
  assert.strictEqual(r.rows[0].refunded_by, ID.dir);
  const again = await as(db, 'dir', `select status from public.app_entry_mark_refunded($1)`, [paid]);
  assert.strictEqual(again.rows[0].status, 'refunded');
});

test('marking refunded changes only the record: the amount and payment rows stay', async () => {
  const db = await setup();
  const id = await serverEntry(db, 'a', { status: 'paid', method: 'paypal', amount: 4500 });
  await as(db, 'server', `insert into public.app_entry_payments (entry_id, paypal_capture_id, status, amount_cents, currency) values ($1,'CAP9','captured',4500,'USD')`, [id]);
  await as(db, 'dir', `select * from public.app_entry_mark_refunded($1)`, [id]);
  const e = await as(db, 'server', 'select amount_cents, status from public.app_entries where id = $1', [id]);
  assert.deepStrictEqual(e.rows[0], { amount_cents: 4500, status: 'refunded' });
  assert.strictEqual((await as(db, 'server', 'select 1 from public.app_entry_payments')).rows.length, 1);
});

test('only a director sets a team number, and it must look like one', async () => {
  const db = await setup();
  const id = await serverEntry(db, 'a');
  await refused(as(db, 'a', `select * from public.app_entry_set_team_no($1, '4')`, [id]));
  const r = await as(db, 'dir', `select team_no from public.app_entry_set_team_no($1, ' 12b ')`, [id]);
  assert.strictEqual(r.rows[0].team_no, '12B');
  await assert.rejects(as(db, 'dir', `select * from public.app_entry_set_team_no($1, 'abc')`, [id]), /bad_team_no/);
  const cleared = await as(db, 'dir', `select team_no from public.app_entry_set_team_no($1, '')`, [id]);
  assert.strictEqual(cleared.rows[0].team_no, null);
});

test('one live entry per person per tournament; a refunded one does not block entering again', async () => {
  const db = await setup();
  const id = await serverEntry(db, 'a', { status: 'paid', method: 'paypal' });
  await assert.rejects(serverEntry(db, 'a'), /duplicate key|unique/i);
  await as(db, 'dir', `select * from public.app_entry_mark_refunded($1)`, [id]);
  await serverEntry(db, 'a');
  await serverEntry(db, 'a', { event: 'another-event-2026' });
});

test('a deleted account leaves the entry for the director, with no owner', async () => {
  const db = await setup();
  const id = await serverEntry(db, 'a');
  await db.query('delete from auth.users where id = $1', [ID.a]);
  const r = await as(db, 'dir', 'select owner_id from public.app_entries where id = $1', [id]);
  assert.strictEqual(r.rows[0].owner_id, null);
  assert.strictEqual((await as(db, 'b', 'select 1 from public.app_entries')).rows.length, 0);
});

test('the table refuses nonsense: a PayPal link that is not PayPal, a wrong status, a long team name', async () => {
  const db = await setup();
  const id = await serverEntry(db, 'a');
  await assert.rejects(as(db, 'server', `update public.app_entries set paypal_approve_url = 'https://evil.example/paypal.com/' where id = $1`, [id]), /check constraint/i);
  await as(db, 'server', `update public.app_entries set paypal_approve_url = 'https://www.sandbox.paypal.com/checkoutnow?token=X' where id = $1`, [id]);
  await assert.rejects(as(db, 'server', `update public.app_entries set status = 'maybe' where id = $1`, [id]), /check constraint/i);
  await assert.rejects(serverEntry(db, 'b', { team: 'x'.repeat(61) }), /check constraint/i);
});

test('email and phone are cleared the day after the tournament, and nothing else is touched', async () => {
  const db = await setup();
  const old = await serverEntry(db, 'a');
  const soon = await serverEntry(db, 'b', { event: 'later-event-2099' });
  const nodate = await serverEntry(db, null, { event: 'no-date-event' });
  await as(db, 'server', `update public.app_entries set contact_phone = '555 0100', event_end_date = (now() at time zone 'America/Los_Angeles')::date - 2 where id = $1`, [old]);
  await as(db, 'server', `update public.app_entries set contact_phone = '555 0101', event_end_date = date '2099-01-02' where id = $1`, [soon]);
  await as(db, 'server', `update public.app_entries set contact_phone = '555 0102' where id = $1`, [nodate]);
  const n = await as(db, 'dir', 'select public.app_entry_clear_contacts() as n');
  assert.strictEqual(n.rows[0].n, 1);
  const rows = (await as(db, 'dir', 'select id, contact_email, contact_phone, team_name, amount_cents, status from public.app_entries')).rows;
  const by = (id) => rows.find((r) => r.id === id);
  assert.strictEqual(by(old).contact_email, ''); assert.strictEqual(by(old).contact_phone, '');
  assert.strictEqual(by(old).team_name, 'The Testers'); assert.strictEqual(by(old).amount_cents, 6000);
  assert.strictEqual(by(soon).contact_email, 'x@example.test'); assert.strictEqual(by(soon).contact_phone, '555 0101');
  assert.strictEqual(by(nodate).contact_phone, '555 0102', 'an entry with no tournament date is never cleared by guessing');
});

test('a tournament that ended yesterday is cleared only from 6 am California time', async () => {
  const db = await setup();
  const id = await serverEntry(db, 'a');
  // the tournament ended on the date that is "yesterday" at 6 am California time, so it is cleared; one ending on that same "today" is not
  await as(db, 'server', `update public.app_entries set event_end_date = ((now() at time zone 'America/Los_Angeles') - interval '6 hours')::date where id = $1`, [id]);
  assert.strictEqual((await as(db, 'dir', 'select public.app_entry_clear_contacts() as n')).rows[0].n, 0);
  await as(db, 'server', `update public.app_entries set event_end_date = ((now() at time zone 'America/Los_Angeles') - interval '6 hours')::date - 1 where id = $1`, [id]);
  assert.strictEqual((await as(db, 'dir', 'select public.app_entry_clear_contacts() as n')).rows[0].n, 1);
});

test('a new entry triggers the clearing, and signed-out visitors cannot run it', async () => {
  const db = await setup();
  const old = await serverEntry(db, 'a');
  await as(db, 'server', `update public.app_entries set event_end_date = date '2020-01-01' where id = $1`, [old]);
  await serverEntry(db, 'b', { event: 'other-event-2026' });
  assert.strictEqual((await as(db, 'dir', 'select contact_email from public.app_entries where id = $1', [old])).rows[0].contact_email, '');
  await refused(as(db, 'anon', 'select public.app_entry_clear_contacts()'));
});

test('a flagged PayPal payment is resolved by a director only: accept it at the amount taken, or clear it so the person can pay again', async () => {
  const db = await setup();
  const mk = async (owner) => {
    const id = await serverEntry(db, owner, { method: 'paypal', amount: 4500 });
    await as(db, 'server', `update public.app_entries set needs_review = 'amount_mismatch (payment CAP1)', paypal_order_id = 'ORD' || $1::text, paypal_approve_url = 'https://www.sandbox.paypal.com/checkoutnow?token=X' where id = $1`, [id]);
    return id;
  };
  const a = await mk('a');
  await refused(as(db, 'a', `select * from public.app_entry_resolve_review($1, 'paid')`, [a]));
  await refused(as(db, 'anon', `select * from public.app_entry_resolve_review($1, 'paid')`, [a]));
  await assert.rejects(as(db, 'dir', `select * from public.app_entry_resolve_review($1, 'paid')`, [a]), /no_payment_on_record/, 'cannot accept a payment that is not on record');
  await as(db, 'server', `insert into public.app_entry_payments (entry_id, paypal_capture_id, status, amount_cents, currency) values ($1, 'CAP1', 'flagged', 4000, 'USD')`, [a]);
  await as(db, 'server', `update public.app_entry_payments set paypal_order_id = 'OLDORDER' where paypal_capture_id = 'CAP1'`);
  const paid = (await as(db, 'dir', `select * from public.app_entry_resolve_review($1, 'paid')`, [a])).rows[0];
  assert.strictEqual(paid.status, 'paid'); assert.strictEqual(paid.amount_cents, 4000); assert.strictEqual(paid.paypal_order_id, 'OLDORDER', 'the entry keeps the order that was really paid'); assert.strictEqual(paid.needs_review, null);
  assert.deepStrictEqual((await as(db, 'dir', `select status from public.app_entry_payments where entry_id = $1`, [a])).rows.map((x) => x.status), ['captured']);
  await assert.rejects(as(db, 'dir', `select * from public.app_entry_resolve_review($1, 'paid')`, [a]), /nothing_to_resolve/);
  const b = await mk('b');
  await as(db, 'server', `insert into public.app_entry_payments (entry_id, paypal_capture_id, status, amount_cents, currency) values ($1, 'CAP2', 'flagged', 4000, 'USD')`, [b]);
  const cleared = (await as(db, 'dir', `select * from public.app_entry_resolve_review($1, 'cleared')`, [b])).rows[0];
  assert.strictEqual(cleared.status, 'pending'); assert.strictEqual(cleared.needs_review, null); assert.strictEqual(cleared.paypal_order_id, null);
  assert.deepStrictEqual((await as(db, 'dir', `select status from public.app_entry_payments where entry_id = $1`, [b])).rows.map((x) => x.status), ['resolved'], 'the payment remembers it was cleared');
  await assert.rejects(as(db, 'dir', `select * from public.app_entry_resolve_review($1, 'nonsense')`, [b]), /bad_choice/);
});
