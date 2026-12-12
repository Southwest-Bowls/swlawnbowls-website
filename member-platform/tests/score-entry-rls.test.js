// Row-level security for skip score entry (member-platform/supabase/0020_score_entry.sql), tested on a local
// in-memory Postgres (PGlite) with made-up people. Nothing here touches Supabase or any real database.
// Supabase's own pieces (the auth schema, auth.uid(), the anon/authenticated roles) are stood in for below.
// Run: npm test   (inside member-platform, after npm install)
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');

const SQL_DIR = path.join(__dirname, '..', 'supabase');
const ID = { dir: '00000000-0000-4000-8000-000000000001', a: '00000000-0000-4000-8000-0000000000a1', b: '00000000-0000-4000-8000-0000000000b2', c: '00000000-0000-4000-8000-0000000000c3' };
const EMAIL = { dir: 'director@example.test', a: 'skip-a@example.test', b: 'skip-b@example.test', c: 'skip-c@example.test' };

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
    grant usage on schema public, auth to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;
  `);
  // Stand-ins for the member records the real project keeps in schema private (0000 to 0004): only what the name lookup reads
  await db.exec(`create schema private;
    create table private.members (id uuid primary key, display_name text not null, deleted_at timestamptz);
    create table private.account_member_links (auth_subject text, member_id uuid, claim_status text);`);
  await db.query(`insert into private.members (id, display_name) values ('00000000-0000-4000-8000-00000000f001', 'Test Person One')`);
  await db.query(`insert into private.account_member_links values ($1, '00000000-0000-4000-8000-00000000f001', 'verified')`, [ID.a]);
  for (const k of Object.keys(ID)) await db.query('insert into auth.users (id, email) values ($1, $2)', [ID[k], EMAIL[k]]);
  // Only the link_admins table and is_link_admin() from 0007 (the existing director check), with a made-up director.
  const s7 = fs.readFileSync(path.join(SQL_DIR, '0007_event_links.sql'), 'utf8');
  await db.exec(s7.slice(s7.indexOf('create table if not exists public.link_admins'), s7.indexOf('create table if not exists public.event_links')));
  await db.query('insert into public.link_admins (email) values ($1)', [EMAIL.dir]);
  await db.exec(fs.readFileSync(path.join(SQL_DIR, '0020_score_entry.sql'), 'utf8'));
  return db;
}
// Run one statement as a signed-in person (or signed out), the way the app's requests arrive.
async function as(db, who, sql, params) {
  await db.exec('reset role');
  if (who === 'anon') { await db.exec('set role anon'); }
  else {
    await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: ID[who], email: EMAIL[who], role: 'authenticated' })]);
    await db.exec('set role authenticated');
  }
  try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
}
const refused = (p) => assert.rejects(p, /row-level security|permission denied/i);
const report = (team, opp, f, a, extra) => Object.assign({ event_id: 'test-pairs-2026', reporter_id: null, game_no: 1, match_type: '', team_id: team, opp_id: opp, score_for: f, score_against: a }, extra);
async function insertReport(db, who, r) {
  const row = Object.assign({}, r, { reporter_id: r.reporter_id === undefined || r.reporter_id === null ? ID[who] : r.reporter_id });
  return as(db, who, `insert into public.score_reports (event_id, reporter_id, game_no, match_type, team_id, opp_id, score_for, score_against)
    values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (event_id, game_no, match_type, reporter_id) do update
      set team_id = excluded.team_id, opp_id = excluded.opp_id, score_for = excluded.score_for, score_against = excluded.score_against returning id`,
    [row.event_id, row.reporter_id, row.game_no, row.match_type, row.team_id, row.opp_id, row.score_for, row.score_against]);
}
async function openEvent(db, extra) {
  await as(db, 'dir', `insert into public.score_events (event_id, open, teams, games, match_types) values ('test-pairs-2026', true, 12, 4, $1)
    on conflict (event_id) do update set open = true, match_types = $1`, [(extra && extra.types) || []]);
}
async function claim(db, who, team) {
  return as(db, who, `insert into public.score_teams (event_id, reporter_id, team_id) values ('test-pairs-2026', $1, $2)
    on conflict (event_id, reporter_id) do update set team_id = excluded.team_id`, [ID[who], team]);
}

test('signed-out visitors can read and write nothing', async () => {
  const db = await setup();
  for (const t of ['score_events', 'score_teams', 'score_reports', 'score_resolutions']) {
    await refused(as(db, 'anon', `select * from public.${t}`));
  }
  await refused(as(db, 'anon', `select * from public.score_counterparts('test-pairs-2026')`));
});

test('only a director sets up a tournament', async () => {
  const db = await setup();
  await refused(as(db, 'a', `insert into public.score_events (event_id, open) values ('test-pairs-2026', true)`));
  await openEvent(db);
  const seen = await as(db, 'a', `select event_id, open from public.score_events`);
  assert.deepStrictEqual(seen.rows, [{ event_id: 'test-pairs-2026', open: true }], 'a member can read the setup');
  const upd = await as(db, 'a', `update public.score_events set open = false where event_id = 'test-pairs-2026'`);
  assert.strictEqual(upd.affectedRows, 0, 'a member cannot close it');
});

test('a skip cannot report without their own team number first', async () => {
  const db = await setup(); await openEvent(db);
  await refused(insertReport(db, 'a', report('4', '9', 21, 14)));
  await claim(db, 'a', '4');
  await insertReport(db, 'a', report('4', '9', 21, 14));
});

test('a skip can only report as their own team, and only under their own sign-in', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9');
  await refused(insertReport(db, 'a', report('9', '4', 14, 21)));                         // someone else's team
  await refused(insertReport(db, 'a', report('4', '9', 21, 14, { reporter_id: ID.b })));  // someone else's sign-in
  await refused(insertReport(db, 'c', report('4', '9', 21, 14)));                         // never gave a team number
});

test('reports are refused for a closed tournament, a game that does not exist, or a kind of match not on the list', async () => {
  const db = await setup(); await openEvent(db, { types: ['Triples', 'Singles'] });
  await claim(db, 'a', '4');
  await refused(insertReport(db, 'a', report('4', '9', 21, 14)));                          // no kind of match given
  await refused(insertReport(db, 'a', report('4', '9', 21, 14, { match_type: 'Fours' })));
  await insertReport(db, 'a', report('4', '9', 21, 14, { match_type: 'Triples' }));
  await refused(insertReport(db, 'a', report('4', '9', 21, 14, { match_type: 'Triples', game_no: 5 })));
  await as(db, 'dir', `update public.score_events set open = false where event_id = 'test-pairs-2026'`);
  await refused(insertReport(db, 'a', report('4', '9', 20, 14, { match_type: 'Triples' })));
});

test('the database refuses nonsense numbers', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4');
  await assert.rejects(insertReport(db, 'a', report('4', '9', 100, 14)), /check|violates/i);
  await assert.rejects(insertReport(db, 'a', report('4', '9', -1, 14)), /check|violates/i);
  await assert.rejects(insertReport(db, 'a', report('4', '4', 5, 5)), /check|violates|row-level/i);
  await assert.rejects(as(db, 'a', `insert into public.score_teams (event_id, reporter_id, team_id) values ('test-pairs-2026', $1, 'XYZ')`, [ID.a]), /check|violates/i);
});

test('a skip reads only their own reports; a director reads all', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9');
  await insertReport(db, 'a', report('4', '9', 21, 14));
  await insertReport(db, 'b', report('9', '4', 14, 21));
  assert.strictEqual((await as(db, 'a', 'select * from public.score_reports')).rows.length, 1);
  assert.strictEqual((await as(db, 'b', 'select * from public.score_reports')).rows.length, 1);
  assert.strictEqual((await as(db, 'c', 'select * from public.score_reports')).rows.length, 0);
  assert.strictEqual((await as(db, 'dir', 'select * from public.score_reports')).rows.length, 2);
  assert.strictEqual((await as(db, 'a', 'select * from public.score_teams')).rows.length, 1);
  assert.strictEqual((await as(db, 'dir', 'select * from public.score_teams')).rows.length, 2);
});

test('a skip can correct their own report but not someone else\'s', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9');
  await insertReport(db, 'a', report('4', '9', 21, 14));
  await insertReport(db, 'b', report('9', '4', 14, 20));    // the two disagree: still open
  await insertReport(db, 'a', report('4', '9', 21, 15));    // same game again: edits the earlier one
  assert.deepStrictEqual((await as(db, 'a', 'select score_against from public.score_reports')).rows, [{ score_against: 15 }]);
  assert.strictEqual((await as(db, 'a', `update public.score_reports set score_for = 0 where team_id = '9'`)).affectedRows, 0);
  assert.strictEqual((await as(db, 'a', `delete from public.score_reports where team_id = '9'`)).affectedRows, 0);
  assert.strictEqual((await as(db, 'dir', 'select * from public.score_reports')).rows.length, 2, 'one row per skip per game');
});

test('a settled match is locked: skips cannot edit, withdraw or add reports; a director can change it', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9'); await claim(db, 'c', '4');
  await insertReport(db, 'a', report('4', '9', 21, 14));
  await insertReport(db, 'b', report('9', '4', 14, 21));    // agreed: locked
  await refused(insertReport(db, 'a', report('4', '9', 21, 15)));                       // edit
  await refused(insertReport(db, 'b', report('9', '4', 15, 21)));
  assert.strictEqual((await as(db, 'a', `update public.score_reports set score_for = 0`)).affectedRows, 0);
  assert.strictEqual((await as(db, 'a', `delete from public.score_reports`)).affectedRows, 0, 'cannot withdraw');
  await refused(insertReport(db, 'c', report('4', '9', 1, 2)));                         // a third report for the same match
  assert.deepStrictEqual((await results(db)).map((r) => [r.score_a, r.score_b]), [[21, 14]]);
  // other matches stay open
  await insertReport(db, 'a', report('4', '9', 5, 6, { game_no: 2 }));
  // the director changes the score: still locked for skips, now decided by the director
  await as(db, 'dir', `insert into public.score_resolutions (event_id, game_no, match_type, team_a, team_b, score_a, score_b) values ('test-pairs-2026', 1, '', '4', '9', 21, 13)`);
  assert.deepStrictEqual((await results(db)).map((r) => [r.score_a, r.score_b, r.decided_by]), [[21, 13, 'director']]);
  await refused(insertReport(db, 'a', report('4', '9', 21, 15)));
  // or removes a report, which opens the match again
  await as(db, 'dir', `delete from public.score_reports where reporter_id = $1 and game_no = 1`, [ID.b]);
  assert.deepStrictEqual(await results(db), []);
  await insertReport(db, 'a', report('4', '9', 21, 15));
});

test('a skip cannot move their report to another person or event by editing it', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4');
  await insertReport(db, 'a', report('4', '9', 21, 14));
  await refused(as(db, 'a', `update public.score_reports set reporter_id = $1`, [ID.b]));
  await refused(as(db, 'a', `update public.score_reports set team_id = '7'`));
});

test('the other skip\'s numbers are shown only after you have reported that game, and carry no name', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9'); await claim(db, 'c', '2');
  await insertReport(db, 'b', report('9', '4', 14, 20));
  const before = await as(db, 'a', `select * from public.score_counterparts('test-pairs-2026')`);
  assert.strictEqual(before.rows.length, 0, 'A has not reported yet, so A cannot read B');
  await insertReport(db, 'a', report('4', '9', 21, 14));
  const after = await as(db, 'a', `select * from public.score_counterparts('test-pairs-2026')`);
  assert.strictEqual(after.rows.length, 1);
  assert.deepStrictEqual(Object.keys(after.rows[0]).sort(), ['game_no', 'match_type', 'opp_id', 'ref', 'score_against', 'score_for', 'team_id', 'updated_at']);
  assert.deepStrictEqual([after.rows[0].team_id, after.rows[0].score_for, after.rows[0].score_against], ['9', 14, 20]);
  // A third skip who reported a different game sees nothing of this one
  await insertReport(db, 'c', report('2', '7', 3, 3));
  assert.strictEqual((await as(db, 'c', `select * from public.score_counterparts('test-pairs-2026')`)).rows.length, 0);
});

test('a skip who named the wrong opponent does not see the other skip\'s report', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9');
  await insertReport(db, 'a', report('4', '6', 21, 14));    // wrong opponent number
  await insertReport(db, 'b', report('9', '4', 14, 21));
  assert.strictEqual((await as(db, 'a', `select * from public.score_counterparts('test-pairs-2026')`)).rows.length, 0);
});

test('only a director can settle a game; the pair is stored lower team first, and the skip sees it for their own game only', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9'); await claim(db, 'c', '2');
  await insertReport(db, 'a', report('4', '9', 21, 14));
  await insertReport(db, 'b', report('9', '4', 14, 20));
  await refused(as(db, 'a', `insert into public.score_resolutions (event_id, game_no, match_type, team_a, team_b, score_a, score_b) values ('test-pairs-2026', 1, '', '4', '9', 21, 14)`));
  // The director types it the other way round: team 9 first
  await as(db, 'dir', `insert into public.score_resolutions (event_id, game_no, match_type, team_a, team_b, score_a, score_b) values ('test-pairs-2026', 1, '', '9', '4', 14, 21)`);
  const stored = await as(db, 'dir', 'select team_a, team_b, score_a, score_b, resolved_by from public.score_resolutions');
  assert.deepStrictEqual(stored.rows, [{ team_a: '4', team_b: '9', score_a: 21, score_b: 14, resolved_by: ID.dir }]);
  assert.strictEqual((await as(db, 'a', `select * from public.score_my_resolutions('test-pairs-2026')`)).rows.length, 1);
  assert.strictEqual((await as(db, 'c', `select * from public.score_my_resolutions('test-pairs-2026')`)).rows.length, 0);
  assert.strictEqual((await as(db, 'a', 'select * from public.score_resolutions')).rows.length, 0, 'a skip cannot read the table directly');
});

test('letter team numbers sort 1, 1A, 1B, 2, 10 when a pair is put in order', async () => {
  const db = await setup();
  const r = await db.query(`select public.score_team_le('1B','2') a, public.score_team_le('10','2') b, public.score_team_le('1','1B') c, public.score_team_le('1B','1') d, public.score_team_le('3B','3B') e`);
  assert.deepStrictEqual(r.rows[0], { a: true, b: false, c: true, d: false, e: true });
});

test('a director can remove a bad report; a skip can withdraw their own while the tournament is open', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9');
  await insertReport(db, 'a', report('4', '9', 21, 14));
  await insertReport(db, 'b', report('9', '4', 14, 21));
  assert.strictEqual((await as(db, 'a', `delete from public.score_reports`)).affectedRows, 0, 'locked: the match is settled');
  assert.strictEqual((await as(db, 'dir', `delete from public.score_reports`)).affectedRows, 2);
  await insertReport(db, 'a', report('4', '9', 21, 14));
  assert.strictEqual((await as(db, 'a', `delete from public.score_reports`)).affectedRows, 1, 'an unsettled report can be withdrawn');
});

test('deleting an account removes the team number, keeps the scores, and clears who sent them', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9');
  await insertReport(db, 'a', report('4', '9', 21, 14));
  await db.query('delete from auth.users where id = $1', [ID.a]);
  assert.strictEqual((await db.query('select * from public.score_teams')).rows.length, 1);
  const left = (await db.query('select team_id, score_for, reporter_id from public.score_reports')).rows;
  assert.deepStrictEqual(left, [{ team_id: '4', score_for: 21, reporter_id: null }]);
});

// ============================================================================
// Settled matches and winners (score_results), the tournament code, and the no-account path
// ============================================================================
const KEY = { a: 'a'.repeat(40), b: 'b'.repeat(40), c: 'c'.repeat(40) };
const guest = (db, fn, args) => as(db, 'anon', `select public.${fn}(${args.map((_, i) => '$' + (i + 1)).join(', ')}) as r`, args);
// The guest calls answer with { error: 'word' } instead of raising (a raised error would undo the log the limits count)
const gerr = async (p, word) => assert.strictEqual((await p).rows[0].r.error, word);
const gok = async (p) => { const r = (await p).rows[0].r; assert.ok(!r.error, 'unexpected error: ' + (r && r.error)); return r; };
const results = async (db) => (await db.query('select game_no, match_type, team_a, team_b, score_a, score_b, outcome, winner_team, decided_by from public.score_results order by game_no, match_type, team_a')).rows;
async function codeFor(db, on) { return (await as(db, 'dir', `select public.score_set_code('test-pairs-2026', $1, false) as c`, [on !== false])).rows[0].c; }

test('a settled match is stored with its winner; a tie has none; nothing is stored for red or grey games', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9');
  await insertReport(db, 'a', report('4', '9', 21, 14));
  assert.deepStrictEqual(await results(db), [], 'one report only');
  await insertReport(db, 'b', report('9', '4', 14, 20));
  assert.deepStrictEqual(await results(db), [], 'the two disagree');
  await insertReport(db, 'b', report('9', '4', 14, 21));
  assert.deepStrictEqual(await results(db), [{ game_no: 1, match_type: '', team_a: '4', team_b: '9', score_a: 21, score_b: 14, outcome: 'win', winner_team: '4', decided_by: 'agreed' }]);
  await insertReport(db, 'a', report('4', '9', 12, 12, { game_no: 2 })); await insertReport(db, 'b', report('9', '4', 12, 12, { game_no: 2 }));
  const tie = (await results(db)).find((r) => r.game_no === 2);
  assert.deepStrictEqual([tie.outcome, tie.winner_team], ['tie', null]);
  await as(db, 'dir', `delete from public.score_reports where reporter_id = $1 and game_no = 2`, [ID.a]);   // a report removed: no longer settled
  assert.strictEqual((await results(db)).filter((r) => r.game_no === 2).length, 0);
});

test('the director\'s choice settles a red match, and goes stale if a report is replaced afterwards', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9');
  await insertReport(db, 'a', report('4', '9', 21, 14)); await insertReport(db, 'b', report('9', '4', 14, 20));
  await as(db, 'dir', `insert into public.score_resolutions (event_id, game_no, match_type, team_a, team_b, score_a, score_b) values ('test-pairs-2026', 1, '', '9', '4', 15, 21)`);
  assert.deepStrictEqual(await results(db), [{ game_no: 1, match_type: '', team_a: '4', team_b: '9', score_a: 21, score_b: 15, outcome: 'win', winner_team: '4', decided_by: 'director' }]);
  // the match is locked, so the skip cannot change it; if the director removes the report and the skip sends it again, the old choice no longer applies
  await refused(insertReport(db, 'b', report('9', '4', 14, 19)));
  await as(db, 'dir', `delete from public.score_reports where reporter_id = $1`, [ID.b]);
  await insertReport(db, 'b', report('9', '4', 14, 19));
  assert.deepStrictEqual(await results(db), []);
});

test('deleting an account (which clears who sent a report) does not unsettle a match or stale a director choice', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9');
  await insertReport(db, 'a', report('4', '9', 21, 14)); await insertReport(db, 'b', report('9', '4', 14, 20));
  await as(db, 'dir', `insert into public.score_resolutions (event_id, game_no, match_type, team_a, team_b, score_a, score_b) values ('test-pairs-2026', 1, '', '4', '9', 21, 14)`);
  await db.query('delete from auth.users where id = $1', [ID.a]);
  assert.strictEqual((await results(db)).length, 1);
});

test('one game number with several matches between the same teams gets a result for each', async () => {
  const db = await setup(); await openEvent(db, { types: ['Triples', 'Singles'] });
  await claim(db, 'a', '4'); await claim(db, 'b', '9');
  for (const mt of ['Triples', 'Singles']) { await insertReport(db, 'a', report('4', '9', 21, 14, { match_type: mt })); await insertReport(db, 'b', report('9', '4', 14, 21, { match_type: mt })); }
  assert.deepStrictEqual((await results(db)).map((r) => r.match_type), ['Singles', 'Triples']);
});

test('only a director reads results; a skip sees none', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9');
  await insertReport(db, 'a', report('4', '9', 21, 14)); await insertReport(db, 'b', report('9', '4', 14, 21));
  assert.strictEqual((await as(db, 'a', 'select * from public.score_results')).rows.length, 0);
  assert.strictEqual((await as(db, 'dir', 'select * from public.score_results')).rows.length, 1);
  await refused(as(db, 'dir', `insert into public.score_results (event_id, game_no, team_a, team_b, score_a, score_b, outcome, decided_by) values ('test-pairs-2026', 1, '1', '2', 1, 0, 'win', 'agreed')`));
});

test('the code: only directors make, rotate or switch it off; members and visitors cannot read it', async () => {
  const db = await setup(); await openEvent(db);
  await assert.rejects(as(db, 'a', `select public.score_set_code('test-pairs-2026', true, false)`), /directors only/);
  await refused(as(db, 'anon', `select public.score_set_code('test-pairs-2026', true, false)`));
  const code = await codeFor(db);
  assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.strictEqual(await codeFor(db), code, 'asking again does not change it');
  assert.strictEqual((await as(db, 'a', 'select * from public.score_codes')).rows.length, 0);
  await refused(as(db, 'anon', 'select * from public.score_codes'));
  const fresh = (await as(db, 'dir', `select public.score_set_code('test-pairs-2026', true, true) as c`)).rows[0].c;
  assert.notStrictEqual(fresh, code);
  await gerr(guest(db, 'score_guest_state', [code, KEY.a]), 'bad_code');
  await gok(guest(db, 'score_guest_state', [fresh, KEY.a]));
  await codeFor(db, false);
  await gerr(guest(db, 'score_guest_state', [fresh, KEY.a]), 'bad_code');
});

test('a skip without an account: code, team number and name, then reports that pair like anyone else\'s', async () => {
  const db = await setup(); await openEvent(db);
  const code = await codeFor(db);
  await gerr(guest(db, 'score_guest_report', [code, KEY.a, 1, '', '9', 21, 14]), 'join_first');
  await gok(guest(db, 'score_guest_join', [code.toLowerCase(), KEY.a, '4', 'Ann (visiting)']));
  await gok(guest(db, 'score_guest_join', [code, KEY.b, '9', 'B.K.']));
  await gerr(guest(db, 'score_guest_join', [code, KEY.c, '4', 'Someone']), 'team_taken');
  await gok(guest(db, 'score_guest_report', [code, KEY.a, 1, '', '9', 21, 14]));
  const before = (await guest(db, 'score_guest_state', [code, KEY.b])).rows[0].r;
  assert.deepStrictEqual([before.team, before.name, before.reports.length, before.others.length], ['9', 'B.K.', 0, 0], 'B has not reported, so B sees nothing of A');
  await gok(guest(db, 'score_guest_report', [code, KEY.b, 1, '', '4', 14, 21]));
  const after = (await guest(db, 'score_guest_state', [code, KEY.b])).rows[0].r;
  assert.deepStrictEqual([after.reports.length, after.others.length, after.others[0].score_for], [1, 1, 21]);
  assert.strictEqual(JSON.stringify(after).includes(KEY.a), false, 'no key or hash in what the other skip sees');
  assert.deepStrictEqual((await results(db)).map((r) => [r.team_a, r.team_b, r.winner_team]), [['4', '9', '4']]);
  // the director sees who sent it
  const who = await as(db, 'dir', 'select name, team_id from public.score_guests order by team_id');
  assert.deepStrictEqual(who.rows, [{ name: 'Ann (visiting)', team_id: '4' }, { name: 'B.K.', team_id: '9' }]);
  const sent = await as(db, 'dir', 'select guest_key from public.score_reports');
  assert.ok(sent.rows.every((r) => /^[0-9a-f]{64}$/.test(r.guest_key) && r.guest_key !== KEY.a), 'only a hash is stored');
});

test('a guest and a signed-in member can be the two sides of one game', async () => {
  const db = await setup(); await openEvent(db);
  const code = await codeFor(db);
  await claim(db, 'a', '2');
  await gok(guest(db, 'score_guest_join', [code, KEY.b, '7', 'Visitor']));
  await insertReport(db, 'a', report('2', '7', 10, 8));
  await gok(guest(db, 'score_guest_report', [code, KEY.b, 1, '', '2', 8, 10]));
  assert.strictEqual((await results(db)).length, 1);
  const mine = await as(db, 'a', `select * from public.score_counterparts('test-pairs-2026')`);
  assert.strictEqual(mine.rows.length, 1, 'the member sees the guest\'s numbers once they have reported');
  await gerr(guest(db, 'score_guest_join', [code, KEY.c, '2', 'Copycat']), 'team_taken');   // a signed-in skip\'s number is also protected
});

test('a guest cannot send bad numbers, report as another team, or report when the tournament is closed', async () => {
  const db = await setup(); await openEvent(db, { types: ['Triples'] });
  const code = await codeFor(db);
  await gok(guest(db, 'score_guest_join', [code, KEY.a, '4', 'Ann']));
  await gerr(guest(db, 'score_guest_report', [code, KEY.a, 1, 'Triples', '4', 5, 5]), 'bad_input');   // own team as opponent
  await gerr(guest(db, 'score_guest_report', [code, KEY.a, 1, 'Triples', '9', 100, 5]), 'bad_input');
  await gerr(guest(db, 'score_guest_report', [code, KEY.a, 9, 'Triples', '9', 5, 5]), 'bad_input');
  await gerr(guest(db, 'score_guest_report', [code, KEY.a, 1, '', '9', 5, 5]), 'bad_input');
  await gerr(guest(db, 'score_guest_report', [code, 'short', 1, 'Triples', '9', 5, 5]), 'bad_input');
  await gerr(guest(db, 'score_guest_join', [code, KEY.b, 'XYZ', 'Bob']), 'bad_input');
  await gerr(guest(db, 'score_guest_join', [code, KEY.b, '5', '   ']), 'bad_input');
  await as(db, 'dir', `update public.score_events set open = false where event_id = 'test-pairs-2026'`);
  await gerr(guest(db, 'score_guest_report', [code, KEY.a, 1, 'Triples', '9', 5, 5]), 'closed');
  const st = (await guest(db, 'score_guest_state', [code, KEY.a])).rows[0].r;
  assert.strictEqual(st.open, false, 'the screen can still say it is closed');
});

test('a signed-out visitor cannot touch the tables or the signed-in functions', async () => {
  const db = await setup(); await openEvent(db);
  await refused(as(db, 'anon', `insert into public.score_reports (event_id, game_no, team_id, opp_id, score_for, score_against, guest_key) values ('test-pairs-2026', 1, '4', '9', 1, 1, $1)`, ['0'.repeat(64)]));
  await refused(as(db, 'anon', `insert into public.score_guests (event_id, key_hash, team_id, name) values ('test-pairs-2026', $1, '4', 'x')`, ['0'.repeat(64)]));
  await refused(as(db, 'anon', `select * from public.score_counterparts('test-pairs-2026')`));
  await refused(as(db, 'anon', `select public.score_forget_guests('test-pairs-2026')`));
  // a signed-in member cannot pose as a guest by writing a guest key
  await claim(db, 'a', '4');
  await refused(as(db, 'a', `insert into public.score_reports (event_id, reporter_id, guest_key, game_no, team_id, opp_id, score_for, score_against) values ('test-pairs-2026', $1, $2, 1, '4', '9', 1, 1)`, [ID.a, '0'.repeat(64)]));
});

test('guessing codes is limited: one device after 8 wrong tries, everyone after 30', async () => {
  const db = await setup(); await openEvent(db);
  const code = await codeFor(db);
  for (let i = 0; i < 8; i++) await gerr(guest(db, 'score_guest_state', ['ZZZZZ' + i, KEY.a]), 'bad_code');
  await gerr(guest(db, 'score_guest_state', [code, KEY.a]), 'too_many_tries');
  await gok(guest(db, 'score_guest_state', [code, KEY.b]));   // another device is fine
  // many devices guessing together: everyone is paused for the window
  for (let i = 0; i < 22; i++) assert.match((await guest(db, 'score_guest_state', ['WRONG' + (i % 9), String(i).padStart(2, '0').repeat(20)])).rows[0].r.error, /^(bad_code|too_many_tries)$/);
  await gerr(guest(db, 'score_guest_state', [code, 'f'.repeat(40)]), 'too_many_tries');
  // signed-in members are not affected
  await claim(db, 'a', '4');
  await insertReport(db, 'a', report('4', '9', 1, 2));
});

test('sending too many reports from one device is slowed down', async () => {
  const db = await setup(); await openEvent(db);
  const code = await codeFor(db);
  await gok(guest(db, 'score_guest_join', [code, KEY.a, '4', 'Ann']));          // write 1
  for (let i = 0; i < 19; i++) await gok(guest(db, 'score_guest_report', [code, KEY.a, 1, '', String(5 + (i % 5)), 1, 2]));   // writes 2..20
  await gerr(guest(db, 'score_guest_report', [code, KEY.a, 1, '', '5', 1, 2]), 'slow_down');
});

test('after the tournament the director can forget the guests: names and keys go, scores and winners stay', async () => {
  const db = await setup(); await openEvent(db);
  const code = await codeFor(db);
  await gok(guest(db, 'score_guest_join', [code, KEY.a, '4', 'Ann'])); await gok(guest(db, 'score_guest_join', [code, KEY.b, '9', 'Bob']));
  await gok(guest(db, 'score_guest_report', [code, KEY.a, 1, '', '9', 21, 14])); await gok(guest(db, 'score_guest_report', [code, KEY.b, 1, '', '4', 14, 21]));
  await assert.rejects(as(db, 'a', `select public.score_forget_guests('test-pairs-2026')`), /directors only/);
  await as(db, 'dir', `select public.score_forget_guests('test-pairs-2026')`);
  assert.strictEqual((await db.query('select * from public.score_guests')).rows.length, 0);
  assert.strictEqual((await db.query('select * from public.score_guest_log')).rows.length, 0);
  assert.strictEqual((await db.query('select * from public.score_reports where guest_key is not null')).rows.length, 0);
  assert.strictEqual((await db.query('select * from public.score_reports')).rows.length, 2);
  assert.strictEqual((await results(db)).length, 1);
});

test('a director can remove a guest\'s team claim', async () => {
  const db = await setup(); await openEvent(db);
  const code = await codeFor(db);
  await gok(guest(db, 'score_guest_join', [code, KEY.a, '4', 'Ann']));
  assert.strictEqual((await as(db, 'a', 'delete from public.score_guests')).affectedRows, 0);
  assert.strictEqual((await as(db, 'dir', 'delete from public.score_guests')).affectedRows, 1);
});

// The stored results must agree with the rules the app shows (assets/app/score-logic.js). Random made-up sequences of
// reports, edits, withdrawals and director choices are applied to the database; then the rule file is run on the same rows.
test('the stored results match the app\'s rules on random sequences (parity)', async () => {
  const L = require('../../assets/app/score-logic.js');
  const db = await setup(); await openEvent(db);
  const users = [];
  for (let i = 0; i < 6; i++) { const id = `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`; await db.query('insert into auth.users (id, email) values ($1, $2)', [id, `p${i}@example.test`]); users.push(id); }
  let seed = 12345; const rnd = (n) => { seed = (seed + 0x6D2B79F5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return Math.floor((((x ^ (x >>> 14)) >>> 0) / 4294967296) * n); };   // seeded, so the run is repeatable
  const teams = ['1', '2', '3', '1B'];
  let sawAgreed = 0, sawDirector = 0, sawEmpty = 0;
  for (let step = 0; step < 220; step++) {
    // Each person is one team (two people share teams 1 and 2, so a team can have two skips who disagree)
    const op = rnd(10), ui = rnd(users.length), u = users[ui], game = 1 + rnd(2), mt = '';
    const team = ['1', '2', '3', '1B', '1', '2'][ui]; let opp = teams[rnd(teams.length)]; if (opp === team) opp = teams[(teams.indexOf(team) + 1) % teams.length];
    if (op < 6) {
      await db.query(`insert into public.score_reports (event_id, reporter_id, game_no, match_type, team_id, opp_id, score_for, score_against) values ('test-pairs-2026', $1, $2, $3, $4, $5, $6, $7)
        on conflict (event_id, game_no, match_type, reporter_id) do update set team_id = excluded.team_id, opp_id = excluded.opp_id, score_for = excluded.score_for, score_against = excluded.score_against`,
        [u, game, mt, team, opp, 10 + rnd(2), 10 + rnd(2)]);
    } else if (op < 7) {
      await db.query(`delete from public.score_reports where reporter_id = $1 and game_no = $2`, [u, game]);
    } else {
      await db.query(`insert into public.score_resolutions (event_id, game_no, match_type, team_a, team_b, score_a, score_b) values ('test-pairs-2026', $1, '', $2, $3, $4, $5)
        on conflict (event_id, game_no, match_type, team_a, team_b) do update set score_a = excluded.score_a, score_b = excluded.score_b`, [game, team, opp, 10 + rnd(2), 10 + rnd(2)]);
    }
    let passDone = false;
    if (step % 17 === 16) {
      passDone = true;   // a director pass: settle every red match the app currently shows
      const rows = (await db.query(`select reporter_id, game_no, match_type, team_id, opp_id, score_for, score_against, (extract(epoch from updated_at) * 1000000)::float8 as updated_at from public.score_reports`)).rows.map(L.fromRow);
      for (const g of L.pairGames(rows, []).filter((x) => x.bothIn && (x.status === 'conflict' || rnd(3) === 0))) {
        await db.query(`insert into public.score_resolutions (event_id, game_no, match_type, team_a, team_b, score_a, score_b) values ('test-pairs-2026', $1, '', $2, $3, $4, $5)
          on conflict (event_id, game_no, match_type, team_a, team_b) do update set score_a = excluded.score_a, score_b = excluded.score_b`, [g.game, g.a, g.b, 10 + rnd(2), 10 + rnd(2)]);
      }
    }
    if (step % 3 === 0 || passDone) {
      const reps = (await db.query(`select reporter_id, game_no, match_type, team_id, opp_id, score_for, score_against, (extract(epoch from updated_at) * 1000000)::float8 as updated_at from public.score_reports`)).rows.map(L.fromRow);
      const ress = (await db.query(`select game_no, match_type, team_a, team_b, score_a, score_b, (extract(epoch from resolved_at) * 1000000)::float8 as resolved_at from public.score_resolutions`)).rows.map(L.resolutionFromRow);
      const expected = L.winners(L.pairGames(reps, ress)).map((w) => [w.game, w.matchType, w.a, w.b, w.scoreA, w.scoreB, w.outcome, w.winnerTeam, w.by].join('|')).sort();
      const stored = (await results(db)).map((r) => [r.game_no, r.match_type, r.team_a, r.team_b, r.score_a, r.score_b, r.outcome, r.winner_team, r.decided_by].join('|')).sort();
      assert.deepStrictEqual(stored, expected, 'step ' + step);
      if (!stored.length) sawEmpty++;
      sawAgreed += stored.filter((x) => x.endsWith('agreed')).length; sawDirector += stored.filter((x) => x.endsWith('director')).length;
    }
  }
  assert.ok(sawAgreed > 5 && sawDirector > 0, `the random run should settle games both ways (agreed ${sawAgreed}, director ${sawDirector}, empty checks ${sawEmpty})`);
});

test('a visitor cannot change a settled match either', async () => {
  const db = await setup(); await openEvent(db);
  const code = await codeFor(db);
  await gok(guest(db, 'score_guest_join', [code, KEY.a, '4', 'Ann'])); await gok(guest(db, 'score_guest_join', [code, KEY.b, '9', 'Bob']));
  await gok(guest(db, 'score_guest_report', [code, KEY.a, 1, '', '9', 21, 14])); await gok(guest(db, 'score_guest_report', [code, KEY.b, 1, '', '4', 14, 21]));
  await gerr(guest(db, 'score_guest_report', [code, KEY.a, 1, '', '9', 21, 15]), 'locked');
  assert.deepStrictEqual((await results(db)).map((r) => [r.score_a, r.score_b]), [[21, 14]]);
});

// ---------- names: automatic for members, cleared the morning after, scores stay ----------
const names = async (db) => ({
  members: (await db.query(`select reporter_id, reporter_name from public.score_teams order by team_id`)).rows.map((r) => r.reporter_name),
  guests: (await db.query(`select name from public.score_guests order by team_id`)).rows.map((r) => r.name)
});

test('a member\'s name comes from their membership record, cannot be typed, and the director can read it', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9');
  assert.deepStrictEqual((await names(db)).members, ['Test Person One', 'Member'], 'a with a verified record; b without one');
  await as(db, 'a', `update public.score_teams set reporter_name = 'Someone Else' where reporter_id = $1`, [ID.a]);
  assert.strictEqual((await names(db)).members[0], 'Test Person One', 'a typed name is overwritten');
  await as(db, 'a', `insert into public.score_teams (event_id, reporter_id, team_id, reporter_name) values ('test-pairs-2026', $1, '6', 'Forged') on conflict (event_id, reporter_id) do update set team_id = excluded.team_id, reporter_name = excluded.reporter_name`, [ID.a]);
  assert.strictEqual((await names(db)).members[0], 'Test Person One');
  const seen = await as(db, 'dir', 'select reporter_name from public.score_teams order by team_id');
  assert.ok(seen.rows.some((r) => r.reporter_name === 'Test Person One'));
});

test('names are cleared the morning after; scores, team numbers, results and winners stay', async () => {
  const db = await setup(); await openEvent(db);
  const code = await codeFor(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9');
  await gok(guest(db, 'score_guest_join', [code, KEY.a, '7', 'Visiting Vic']));
  await insertReport(db, 'a', report('4', '9', 21, 14)); await insertReport(db, 'b', report('9', '4', 14, 21));
  assert.deepStrictEqual(await names(db), { members: ['Test Person One', 'Member'], guests: ['Visiting Vic'] });
  // used today: nothing is cleared
  await db.query('select public.score_clear_expired_names()');
  assert.deepStrictEqual(await names(db), { members: ['Test Person One', 'Member'], guests: ['Visiting Vic'] });
  // a day later
  await db.query(`update public.score_teams set last_seen = now() - interval '2 days'`);
  await db.query(`update public.score_guests set last_seen = now() - interval '2 days'`);
  await as(db, 'dir', 'select public.score_clear_expired_names()');   // what the board does when a director opens it
  assert.deepStrictEqual(await names(db), { members: ['', ''], guests: [''] });
  assert.deepStrictEqual((await db.query('select team_id from public.score_teams order by team_id')).rows.map((r) => r.team_id), ['4', '9']);
  assert.strictEqual((await db.query('select team_id from public.score_guests')).rows[0].team_id, '7');
  assert.strictEqual((await db.query('select * from public.score_reports')).rows.length, 2);
  assert.deepStrictEqual((await results(db)).map((r) => [r.score_a, r.score_b, r.winner_team]), [[21, 14, '4']]);
});

test('names are cleared at 6 am California time on the next morning, not before', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4');
  const cutoff = (await db.query(`select (case when (now() at time zone 'America/Los_Angeles') < date_trunc('day', now() at time zone 'America/Los_Angeles') + interval '6 hours'
      then date_trunc('day', now() at time zone 'America/Los_Angeles') - interval '18 hours' else date_trunc('day', now() at time zone 'America/Los_Angeles') + interval '6 hours' end) at time zone 'America/Los_Angeles' as c`)).rows[0].c;
  await db.query(`update public.score_teams set last_seen = $1::timestamptz + interval '1 minute'`, [cutoff.toISOString()]);
  await db.query('select public.score_clear_expired_names()');
  assert.strictEqual((await names(db)).members[0], 'Test Person One', 'used after the last 6 am: kept');
  await db.query(`update public.score_teams set last_seen = $1::timestamptz - interval '1 minute'`, [cutoff.toISOString()]);
  await db.query('select public.score_clear_expired_names()');
  assert.strictEqual((await names(db)).members[0], '', 'last used before the last 6 am: cleared');
});

test('names are also cleared whenever any report is written, with no director involved', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9');
  await db.query(`update public.score_teams set last_seen = now() - interval '3 days' where reporter_id = $1`, [ID.a]);
  await insertReport(db, 'b', report('9', '4', 14, 21));
  const rows = (await db.query('select reporter_id, reporter_name from public.score_teams')).rows;
  assert.strictEqual(rows.find((r) => r.reporter_id === ID.a).reporter_name, '');
  assert.strictEqual(rows.find((r) => r.reporter_id === ID.b).reporter_name, 'Member', 'the skip who just reported keeps theirs');
});

test('a skip who sends a score again later gets their name back on the board for that day', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4');
  await db.query(`update public.score_teams set last_seen = now() - interval '3 days'`);
  await db.query('select public.score_clear_expired_names()');
  assert.strictEqual((await names(db)).members[0], '');
  await insertReport(db, 'a', report('4', '9', 21, 14));
  assert.strictEqual((await names(db)).members[0], 'Test Person One');
});

test('a visitor whose name was cleared can still send scores; the director sees no name', async () => {
  const db = await setup(); await openEvent(db);
  const code = await codeFor(db);
  await gok(guest(db, 'score_guest_join', [code, KEY.a, '7', 'Visiting Vic']));
  await db.query(`update public.score_guests set last_seen = now() - interval '2 days'`);
  await db.query('select public.score_clear_expired_names()');
  assert.strictEqual((await names(db)).guests[0], '');
  await gok(guest(db, 'score_guest_report', [code, KEY.a, 1, '', '9', 3, 4]));
  const st = (await guest(db, 'score_guest_state', [code, KEY.a])).rows[0].r;
  assert.deepStrictEqual([st.team, st.name, st.reports.length], ['7', '', 1]);
});

// ---------- the skip's view agrees with the director's when two people claim one team ----------
test('two skips on team 9 who disagree: team 4 is shown both reports apart (opaque refs), so it sees red like the director', async () => {
  const L = require('../../assets/app/score-logic.js');
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9'); await claim(db, 'c', '9');
  await insertReport(db, 'a', report('4', '9', 21, 14));
  await insertReport(db, 'b', report('9', '4', 14, 20));
  await insertReport(db, 'c', report('9', '4', 14, 21));   // newest, and it matches team 4
  assert.deepStrictEqual(await results(db), [], 'the stored rule: two skips on team 9 disagree');
  const seen = (await as(db, 'a', `select * from public.score_counterparts('test-pairs-2026')`)).rows;
  assert.strictEqual(seen.length, 2);
  assert.strictEqual(new Set(seen.map((r) => r.ref)).size, 2, 'each report has its own opaque ref');
  assert.ok(seen.every((r) => /^r[0-9]+$/.test(r.ref)) && seen.every((r) => !('reporter_id' in r)), 'no identity, only a row label');
  const mine = (await as(db, 'a', 'select * from public.score_reports')).rows;
  const view = L.pairGames(mine.concat(seen).map(L.fromRow), []);
  assert.deepStrictEqual(view.map((g) => g.status), ['conflict'], 'what team 4 sees');
});

test('a visitor on the other side is shown by ref too', async () => {
  const L = require('../../assets/app/score-logic.js');
  const db = await setup(); await openEvent(db);
  const code = await codeFor(db);
  await claim(db, 'a', '4');
  await gok(guest(db, 'score_guest_join', [code, KEY.a, '9', 'Vic']));
  await claim(db, 'b', '9');   // a member also claims 9
  await gok(guest(db, 'score_guest_report', [code, KEY.a, 1, '', '4', 14, 20]));
  await insertReport(db, 'b', report('9', '4', 14, 21));
  await insertReport(db, 'a', report('4', '9', 21, 14));
  const st = (await guest(db, 'score_guest_state', [code, KEY.a])).rows[0].r;
  assert.ok(st.others.length === 2 && st.others.every((o) => /^r[0-9]+$/.test(o.ref)), 'the other team and the member on the visitor\'s own team');
  const rows = (await as(db, 'a', `select * from public.score_counterparts('test-pairs-2026')`)).rows;
  assert.strictEqual(new Set(rows.map((r) => r.ref)).size, 2);
});

// ---------- two skips saving their first reports at the same moment ----------
test('settling a match takes a lock for that match, so overlapping saves cannot both miss each other', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9');
  const held = async () => (await db.query(`select count(distinct (classid, objid)) as n from pg_locks where locktype = 'advisory' `)).rows[0].n;
  await db.exec('begin');
  await db.query(`insert into public.score_reports (event_id, reporter_id, game_no, match_type, team_id, opp_id, score_for, score_against) values ('test-pairs-2026', $1, 1, '', '4', '9', 21, 14)`, [ID.a]);
  assert.strictEqual(Number(await held()), 1, 'the first report takes the lock for match 4 and 9');
  await db.query(`insert into public.score_reports (event_id, reporter_id, game_no, match_type, team_id, opp_id, score_for, score_against) values ('test-pairs-2026', $1, 1, '', '9', '4', 14, 21)`, [ID.b]);
  assert.strictEqual(Number(await held()), 1, 'the other side of the same match asks for the SAME lock (team order does not matter)');
  await db.query(`insert into public.score_reports (event_id, reporter_id, game_no, match_type, team_id, opp_id, score_for, score_against) values ('test-pairs-2026', $1, 2, '', '4', '9', 1, 2)`, [ID.a]);
  assert.strictEqual(Number(await held()), 2, 'a different game is a different lock');
  await db.exec('commit');
  assert.strictEqual(Number(await held()), 0, 'the locks are released when the save finishes');
  assert.strictEqual((await results(db)).filter((r) => r.game_no === 1).length, 1);
});

// ---------- a settled match cannot lose a report by changing the opponent or the team number ----------
test('a visitor cannot pull a report out of a settled match by changing team number or opponent', async () => {
  const db = await setup(); await openEvent(db);
  const code = await codeFor(db);
  await claim(db, 'b', '9');
  await gok(guest(db, 'score_guest_join', [code, KEY.a, '4', 'Vic']));
  await gok(guest(db, 'score_guest_report', [code, KEY.a, 1, '', '9', 21, 14]));         // not settled yet
  await gok(guest(db, 'score_guest_join', [code, KEY.a, '5', 'Vic']));                   // changes team: allowed, nothing is settled
  await insertReport(db, 'b', report('9', '4', 14, 21));                                 // now 4 v 9 is settled, using the visitor's old report
  assert.deepStrictEqual((await results(db)).map((r) => [r.team_a, r.team_b, r.score_a]), [['4', '9', 21]]);
  await gerr(guest(db, 'score_guest_report', [code, KEY.a, 1, '', '9', 3, 3]), 'locked');      // same game, new team 5 v 9: refused
  await gerr(guest(db, 'score_guest_report', [code, KEY.a, 1, '', '7', 3, 3]), 'locked');      // or a different opponent: refused
  await gerr(guest(db, 'score_guest_join', [code, KEY.a, '6', 'Vic']), 'locked');              // and the team number is frozen
  assert.deepStrictEqual((await results(db)).map((r) => [r.team_a, r.team_b, r.score_a]), [['4', '9', 21]], 'the settled result is still there');
  assert.deepStrictEqual((await db.query(`select team_id, opp_id from public.score_reports where guest_key is not null`)).rows, [{ team_id: '4', opp_id: '9' }]);
});

test('a signed-in skip cannot do it either: not by changing the report, nor the team number', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9');
  await insertReport(db, 'a', report('4', '9', 21, 14));
  await claim(db, 'a', '5');                                                             // allowed: nothing settled yet
  await insertReport(db, 'b', report('9', '4', 14, 21));                                 // settled, with a's report (as team 4)
  assert.strictEqual((await results(db)).length, 1);
  await refused(insertReport(db, 'a', report('5', '9', 1, 1)));                          // same game as team 5: would replace the settled report
  await refused(insertReport(db, 'a', report('4', '7', 1, 1)));
  await assert.rejects(claim(db, 'a', '6'), /locked/, 'the team number is frozen while a settled match depends on it');
  assert.strictEqual((await results(db)).length, 1);
  await claim(db, 'a', '5');   // saving the same number again is fine
});

// ---------- two skips on one team: everyone sees the same colour as the director ----------
test('two members on team 4 who disagree: both see red once team 9 reports, as the director does', async () => {
  const L = require('../../assets/app/score-logic.js');
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'c', '4'); await claim(db, 'b', '9');
  await insertReport(db, 'a', report('4', '9', 21, 14));
  await insertReport(db, 'c', report('4', '9', 20, 14));
  await insertReport(db, 'b', report('9', '4', 14, 21));    // matches a, not c
  assert.deepStrictEqual(await results(db), [], 'the stored rule: team 4 is split');
  for (const who of ['a', 'c', 'b']) {
    const mine = (await as(db, who, 'select * from public.score_reports')).rows;
    const others = (await as(db, who, `select * from public.score_counterparts('test-pairs-2026')`)).rows;
    const g = L.pairGames(mine.concat(others).map(L.fromRow), []);
    assert.deepStrictEqual(g.map((x) => x.status), ['conflict'], who + ' sees red');
  }
  // when c fixes their score, the match settles for everyone
  await insertReport(db, 'c', report('4', '9', 21, 14));
  assert.strictEqual((await results(db)).length, 1);
});

test('a visitor and a member on the same team who disagree: the visitor sees red too', async () => {
  const L = require('../../assets/app/score-logic.js');
  const db = await setup(); await openEvent(db);
  const code = await codeFor(db);
  await gok(guest(db, 'score_guest_join', [code, KEY.a, '7', 'Vic']));
  await claim(db, 'c', '7'); await claim(db, 'b', '9');
  await gok(guest(db, 'score_guest_report', [code, KEY.a, 1, '', '9', 21, 14]));
  await insertReport(db, 'c', report('7', '9', 20, 14));
  await insertReport(db, 'b', report('9', '7', 14, 21));
  const st = (await guest(db, 'score_guest_state', [code, KEY.a])).rows[0].r;
  assert.strictEqual(st.others.length, 2, 'the other side and the teammate');
  const mine = st.reports.concat(st.others).map(L.fromRow);
  assert.deepStrictEqual(L.pairGames(mine, []).map((g) => g.status), ['conflict']);
  assert.deepStrictEqual(await results(db), []);
});

test('moving a report to another match refreshes both matches (in a fixed order)', async () => {
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'b', '9'); await claim(db, 'c', '2');
  await insertReport(db, 'a', report('4', '9', 21, 14)); await insertReport(db, 'b', report('9', '4', 14, 21));
  assert.strictEqual((await results(db)).length, 1);
  assert.strictEqual((await db.query(`select public.score_match_key('t', 1, '', '9', '4') = public.score_match_key('t', 1, '', '4', '9') as same`)).rows[0].same, true);
  await db.query(`update public.score_reports set opp_id = '2' where reporter_id = $1`, [ID.a]);   // as the database owner: an edit that changes the match
  assert.deepStrictEqual(await results(db), [], 'the old match is no longer settled');
});

test('two teammates who disagree stay two reports for the director after both delete their accounts', async () => {
  const L = require('../../assets/app/score-logic.js');
  const db = await setup(); await openEvent(db);
  await claim(db, 'a', '4'); await claim(db, 'c', '4'); await claim(db, 'b', '9');
  await insertReport(db, 'a', report('4', '9', 21, 14));
  await insertReport(db, 'c', report('4', '9', 20, 14));
  await insertReport(db, 'b', report('9', '4', 14, 20));    // matches the NEWER teammate
  await db.query('delete from auth.users where id in ($1, $2)', [ID.a, ID.c]);
  const rows = (await as(db, 'dir', 'select * from public.score_reports order by id')).rows;
  assert.deepStrictEqual(rows.filter((r) => r.team_id === '4').map((r) => r.reporter_id), [null, null], 'who sent them is gone');
  assert.ok(rows.every((r) => r.id != null));
  assert.deepStrictEqual(await results(db), [], 'the stored rule still sees team 4 split');
  assert.deepStrictEqual(L.pairGames(rows.map(L.fromRow), []).map((g) => g.status), ['conflict'], 'and so does the director\'s list');
});
