// Tests for skip score entry (assets/app/score-logic.js). Made-up team numbers and scores only.
// Run with: npm test
const test = require('node:test');
const assert = require('node:assert');
const L = require('../assets/app/score-logic.js');

let clock = 1000;
// One skip's report. Defaults: game 1, no kind of match, a new skip each time unless `by` is given.
function rep(team, opp, f, a, extra) {
  clock += 1000;
  return Object.assign({ reporter: 'skip-' + team, game: 1, matchType: '', team, opp, forScore: f, againstScore: a, updatedAt: clock }, extra);
}
function only(games) { assert.strictEqual(games.length, 1); return games[0]; }

// ---------- team numbers ----------
test('team numbers are tidied: spaces, case and leading zeros', () => {
  assert.strictEqual(L.normalizeTeamId(' 07 '), '7');
  assert.strictEqual(L.normalizeTeamId('1b'), '1B');
  assert.strictEqual(L.normalizeTeamId('12'), '12');
  assert.strictEqual(L.normalizeTeamId('1 B'), '1B');
});
test('bad team numbers are refused', () => {
  ['', '0', 'B', 'AB', '1BB', '1000', '-3', '3.5', null, undefined].forEach((x) => assert.strictEqual(L.normalizeTeamId(x), '', String(x)));
});
test('team numbers sort by number, then letter', () => {
  const ids = ['10', '2B', '1B', '2', '1', '1A'];
  assert.deepStrictEqual(ids.sort(L.compareTeamIds), ['1', '1A', '1B', '2', '2B', '10']);
});
test('scores are whole numbers from 0 to 99', () => {
  assert.strictEqual(L.parseScore('21'), 21);
  assert.strictEqual(L.parseScore(' 0 '), 0);
  assert.strictEqual(L.parseScore(7), 7);
  ['', '100', '-1', '2.5', 'ab', null, 100, 1.5].forEach((x) => assert.strictEqual(L.parseScore(x), null, String(x)));
});

// ---------- checking one report ----------
test('a good report passes', () => {
  const r = L.validateReport({ game: 2, matchType: '', team: '4', opp: '9', forScore: '21', againstScore: '14' }, { games: 4, matchTypes: [] });
  assert.deepStrictEqual(r, { ok: true, errors: [] });
});
test('a report without a team number, opponent or scores says what is missing', () => {
  const r = L.validateReport({ game: 1, team: '', opp: '', forScore: '', againstScore: '' }, { games: 4 });
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.errors.map((e) => e.field).sort(), ['againstScore', 'forScore', 'opp', 'team']);
});
test('a skip cannot name their own team as the opponent', () => {
  const r = L.validateReport({ game: 1, team: '5', opp: '05', forScore: 10, againstScore: 9 }, { games: 4 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.errors[0].field, 'opp');
});
test('the game number must be one of the tournament games', () => {
  assert.strictEqual(L.validateReport({ game: 5, team: '1', opp: '2', forScore: 1, againstScore: 2 }, { games: 4 }).ok, false);
  assert.strictEqual(L.validateReport({ game: 0, team: '1', opp: '2', forScore: 1, againstScore: 2 }, { games: 4 }).ok, false);
});
test('a tournament with kinds of match needs one from the list', () => {
  const cfg = { games: 3, matchTypes: ['Triples', 'Singles'] };
  const base = { game: 1, team: '1', opp: '2', forScore: 5, againstScore: 6 };
  assert.strictEqual(L.validateReport(Object.assign({ matchType: 'Triples' }, base), cfg).ok, true);
  assert.strictEqual(L.validateReport(Object.assign({ matchType: '' }, base), cfg).ok, false);
  assert.strictEqual(L.validateReport(Object.assign({ matchType: 'Fours' }, base), cfg).ok, false);
  assert.strictEqual(L.validateReport(Object.assign({ matchType: 'Triples' }, base), { games: 3, matchTypes: [] }).ok, false);
});

// ---------- pairing ----------
test('both skips agree: confirmed, green, and the director is told', () => {
  const g = only(L.pairGames([rep('4', '9', 21, 14), rep('9', '4', 14, 21)]));
  assert.strictEqual(g.status, 'confirmed');
  assert.strictEqual(g.color, 'green');
  assert.strictEqual(g.bothIn, true);
  assert.deepStrictEqual([g.a, g.b, g.scoreA, g.scoreB], ['4', '9', 21, 14]);
});
test('the order the reports arrive in does not matter', () => {
  const x = rep('4', '9', 21, 14), y = rep('9', '4', 14, 21);
  const one = only(L.pairGames([x, y])), two = only(L.pairGames([y, x]));
  assert.deepStrictEqual([one.status, one.scoreA, one.scoreB], [two.status, two.scoreA, two.scoreB]);
});
test('the two skips disagree: red for the game, scores not copied', () => {
  const g = only(L.pairGames([rep('4', '9', 21, 14), rep('9', '4', 14, 20)]));
  assert.strictEqual(g.status, 'conflict');
  assert.strictEqual(g.color, 'red');
  assert.strictEqual(g.bothIn, true);
  assert.strictEqual(g.scoreA, null);
});
test('a skip who swapped the two scores is a mismatch, not a match', () => {
  const g = only(L.pairGames([rep('4', '9', 21, 14), rep('9', '4', 21, 14)]));
  assert.strictEqual(g.status, 'conflict');
});
test('one report only: waiting, grey, and not yet "both in"', () => {
  const g = only(L.pairGames([rep('4', '9', 21, 14)]));
  assert.strictEqual(g.status, 'waiting');
  assert.strictEqual(g.color, 'grey');
  assert.strictEqual(g.bothIn, false);
  assert.match(g.reason, /team 9/);
  assert.strictEqual(L.readyGames([g], 0).length, 0);
});
test('a tie can be confirmed', () => {
  const g = only(L.pairGames([rep('4', '9', 12, 12), rep('9', '4', 12, 12)]));
  assert.strictEqual(g.status, 'confirmed');
});
test('the same game number with a different kind of match is a different game', () => {
  const games = L.pairGames([
    rep('4', '9', 21, 14, { matchType: 'Triples' }), rep('9', '4', 14, 21, { matchType: 'Triples' }),
    rep('4', '9', 8, 15, { matchType: 'Singles' })
  ]);
  assert.strictEqual(games.length, 2);
  assert.deepStrictEqual(games.map((g) => [g.matchType, g.status]), [['Singles', 'waiting'], ['Triples', 'confirmed']]);
});
test('different game numbers are different games', () => {
  const games = L.pairGames([rep('4', '9', 21, 14), rep('9', '4', 14, 21), rep('4', '2', 10, 11, { game: 2 }), rep('2', '4', 11, 10, { game: 2 })]);
  assert.deepStrictEqual(games.map((g) => [g.game, g.a, g.b, g.status]), [[1, '4', '9', 'confirmed'], [2, '2', '4', 'confirmed']]);
});

// ---------- duplicates and edits ----------
test('a skip who sends the same game again: the newest report counts', () => {
  const first = rep('4', '9', 21, 14, { reporter: 's4' });
  const fixed = rep('4', '9', 21, 15, { reporter: 's4' });
  const theirs = rep('9', '4', 15, 21);
  const g = only(L.pairGames([first, theirs, fixed]));
  assert.strictEqual(g.status, 'confirmed');
  assert.strictEqual(g.scoreB, 15);
  assert.strictEqual(L.latestReports([first, fixed]).length, 1);
});
test('sending the identical report twice changes nothing', () => {
  const x = rep('4', '9', 21, 14, { reporter: 's4' });
  const g = only(L.pairGames([x, Object.assign({}, x), rep('9', '4', 14, 21)]));
  assert.strictEqual(g.status, 'confirmed');
});
test('editing after a mismatch can turn red into green, and the time of the change is kept', () => {
  const wrong = rep('9', '4', 14, 20, { reporter: 's9' });
  const mine = rep('4', '9', 21, 14);
  assert.strictEqual(only(L.pairGames([mine, wrong])).status, 'conflict');
  const fixed = rep('9', '4', 14, 21, { reporter: 's9' });
  const g = only(L.pairGames([mine, wrong, fixed]));
  assert.strictEqual(g.status, 'confirmed');
  assert.strictEqual(g.readyAt, fixed.updatedAt);
});
test('two skips on the same team who agree count as one report', () => {
  const g = only(L.pairGames([rep('4', '9', 21, 14, { reporter: 'a' }), rep('4', '9', 21, 14, { reporter: 'b' }), rep('9', '4', 14, 21)]));
  assert.strictEqual(g.status, 'confirmed');
});
test('two skips on the same team who disagree make the game red', () => {
  const g = only(L.pairGames([rep('4', '9', 21, 14, { reporter: 'a' }), rep('4', '9', 20, 14, { reporter: 'b' }), rep('9', '4', 14, 21)]));
  assert.strictEqual(g.status, 'conflict');
  assert.match(g.reason, /team 4/);
});
test('rows that are not usable are ignored (own team as opponent, missing scores)', () => {
  const games = L.pairGames([rep('4', '4', 1, 2), rep('4', '9', NaN, 2), rep('', '9', 1, 2)]);
  assert.strictEqual(games.length, 0);
});

// ---------- letter team numbers ----------
test('letter team numbers pair like any others', () => {
  const g = only(L.pairGames([rep('1B', '3B', 18, 12), rep('3B', '1B', 12, 18)]));
  assert.strictEqual(g.status, 'confirmed');
  assert.deepStrictEqual([g.a, g.b], ['1B', '3B']);
});
test('1 and 1B are different teams', () => {
  const games = L.pairGames([rep('1', '2', 10, 5), rep('2', '1B', 5, 10)]);
  assert.strictEqual(games.length, 2);
  assert.ok(games.every((g) => g.status === 'waiting'));
});
test('numbers typed in different styles still meet (lower case, leading zero)', () => {
  const rows = [{ reporter: 'a', game: 1, matchType: '', team: '1b', opp: '03b', forScore: 18, againstScore: 12, updatedAt: 1 },
    { reporter: 'b', game: 1, matchType: '', team: '3B', opp: '1B', forScore: 12, againstScore: 18, updatedAt: 2 }];
  assert.strictEqual(only(L.pairGames(rows)).status, 'confirmed');
});

// ---------- a wrong opponent number ----------
test('a skip names the wrong opponent: the two reports stay unmatched, and the director gets a hint', () => {
  // Team 4 really played team 9 but typed 6. Team 9 reported correctly.
  const games = L.pairGames([rep('4', '6', 21, 14), rep('9', '4', 14, 21)]);
  assert.strictEqual(games.length, 2);
  assert.ok(games.every((g) => g.status === 'waiting' && g.color === 'grey' && !g.bothIn));
  assert.ok(games.every((g) => g.scoreA === null));
  const fourNine = games.find((g) => g.a === '4' && g.b === '9');
  assert.strictEqual(fourNine.needsLook, true);
  assert.match(fourNine.notes[0], /Team 4 says they played team 6/);
  assert.strictEqual(L.readyGames(games, 0).length, 0);
});
test('once the wrong opponent number is corrected the game confirms', () => {
  const wrong = rep('4', '6', 21, 14, { reporter: 'skip-4' });
  const theirs = rep('9', '4', 14, 21);
  const fixed = rep('4', '9', 21, 14, { reporter: 'skip-4' });   // sent later: replaces the wrong one
  const games = L.pairGames([wrong, theirs, fixed]);
  assert.strictEqual(only(games).status, 'confirmed');
});
test('a waiting game with no clash has no hint', () => {
  assert.strictEqual(only(L.pairGames([rep('4', '9', 21, 14)])).needsLook, false);
});

// ---------- the director's choice ----------
test('the director can settle a red game, and it turns green', () => {
  const x = rep('4', '9', 21, 14), y = rep('9', '4', 14, 20);
  const res = [{ game: 1, matchType: '', a: '4', b: '9', scoreA: 21, scoreB: 14, resolvedAt: y.updatedAt + 500 }];
  const g = only(L.pairGames([x, y], res));
  assert.strictEqual(g.status, 'resolved');
  assert.strictEqual(g.color, 'green');
  assert.strictEqual(g.resolved, true);
  assert.deepStrictEqual([g.scoreA, g.scoreB], [21, 14]);
});
test('if a skip changes a report after the director chose, the choice no longer holds', () => {
  const x = rep('4', '9', 21, 14), y = rep('9', '4', 14, 20);
  const res = [{ game: 1, matchType: '', a: '4', b: '9', scoreA: 21, scoreB: 14, resolvedAt: y.updatedAt + 500 }];
  const later = rep('9', '4', 14, 19, { reporter: 'skip-9' });
  const g = only(L.pairGames([x, y, later], res));
  assert.strictEqual(g.status, 'conflict');
  assert.match(g.reason, /changed a score after/);
});
test('a director choice for another game is ignored', () => {
  const x = rep('4', '9', 21, 14), y = rep('9', '4', 14, 21);
  const res = [{ game: 2, matchType: '', a: '4', b: '9', scoreA: 5, scoreB: 5, resolvedAt: y.updatedAt + 5 }];
  const g = only(L.pairGames([x, y], res));
  assert.deepStrictEqual([g.status, g.scoreA, g.scoreB], ['confirmed', 21, 14]);
});
test('a director can change an agreed game; repeating the agreed score changes nothing', () => {
  const x = rep('4', '9', 21, 14), y = rep('9', '4', 14, 21);
  const change = [{ game: 1, matchType: '', a: '4', b: '9', scoreA: 21, scoreB: 13, resolvedAt: y.updatedAt + 5 }];
  const g = only(L.pairGames([x, y], change));
  assert.deepStrictEqual([g.status, g.scoreA, g.scoreB, g.resolved], ['resolved', 21, 13, true]);
  const same = [{ game: 1, matchType: '', a: '4', b: '9', scoreA: 21, scoreB: 14, resolvedAt: y.updatedAt + 5 }];
  assert.strictEqual(only(L.pairGames([x, y], same)).status, 'confirmed');
});
test('an old director choice does not change an agreed game after a report was sent later', () => {
  const x = rep('4', '9', 21, 14), y = rep('9', '4', 14, 20);
  const res = [{ game: 1, matchType: '', a: '4', b: '9', scoreA: 5, scoreB: 5, resolvedAt: y.updatedAt + 1 }];
  const later = rep('9', '4', 14, 21, { reporter: 'skip-9' });   // sent after the director chose
  const g = only(L.pairGames([x, y, later], res));
  assert.deepStrictEqual([g.status, g.scoreA], ['confirmed', 21]);
});

// ---------- summary and notices ----------
test('the board counts green, red and grey', () => {
  const games = L.pairGames([
    rep('1', '2', 10, 5), rep('2', '1', 5, 10),
    rep('3', '4', 10, 5), rep('4', '3', 6, 10),
    rep('5', '6', 10, 5)
  ]);
  assert.deepStrictEqual(L.summarize(games), { green: 1, red: 1, grey: 1, total: 3 });
});
test('the director is told about each game once both reports are in, right or wrong', () => {
  const games = L.pairGames([
    rep('1', '2', 10, 5), rep('2', '1', 5, 10),
    rep('3', '4', 10, 5), rep('4', '3', 6, 10),
    rep('5', '6', 10, 5)
  ]);
  const ready = L.readyGames(games, 0);
  assert.deepStrictEqual(ready.map((g) => g.a).sort(), ['1', '3']);
  const newest = Math.max(...ready.map((g) => g.readyAt));
  assert.strictEqual(L.readyGames(games, newest).length, 0);   // nothing new after the last look
});

// ---------- words for the skip ----------
test('the skip sees plain words for each colour', () => {
  const grey = only(L.pairGames([rep('4', '9', 21, 14)]));
  assert.strictEqual(L.myWords(grey, '4').color, 'grey');
  assert.match(L.myWords(grey, '4').title, /team 9/);
  const red = only(L.pairGames([rep('4', '9', 21, 14), rep('9', '4', 14, 20)]));
  assert.strictEqual(L.myWords(red, '9').color, 'red');
  const green = only(L.pairGames([rep('4', '9', 21, 14), rep('9', '4', 14, 21)]));
  assert.strictEqual(L.myWords(green, '9').title, 'Confirmed');
});

// ---------- Copy scores ----------
test('Copy scores gives for and against in team-number order, one row per team', () => {
  const games = L.pairGames([
    rep('1', '3', 20, 10), rep('3', '1', 10, 20),
    rep('2', '4', 8, 15), rep('4', '2', 15, 8)
  ]);
  const out = L.copyScores(games, { game: 1, matchType: '', group: '', teams: 4 });
  assert.strictEqual(out.text, '20\t10\n8\t15\n10\t20\n15\t8');
  assert.strictEqual(out.copied, 4);
  assert.deepStrictEqual(out.missing, []);
});
test('Copy scores leaves an empty row for a team without a green result, so rows stay lined up', () => {
  const games = L.pairGames([
    rep('1', '2', 20, 10), rep('2', '1', 10, 20),     // green
    rep('3', '4', 9, 9), rep('4', '3', 9, 8),         // red
    rep('5', '6', 7, 3)                               // grey
  ]);
  const out = L.copyScores(games, { game: 1, matchType: '', group: '', teams: 6 });
  assert.strictEqual(out.text, '20\t10\n10\t20\n\t\n\t\n\t\n\t');
  assert.deepStrictEqual(out.missing, ['3', '4', '5', '6']);
  assert.strictEqual(out.copied, 2);
});
test('Copy scores uses the director\'s score for a game they settled', () => {
  const x = rep('1', '2', 20, 10), y = rep('2', '1', 10, 19);
  const games = L.pairGames([x, y], [{ game: 1, matchType: '', a: '1', b: '2', scoreA: 20, scoreB: 10, resolvedAt: y.updatedAt + 1 }]);
  assert.strictEqual(L.copyScores(games, { game: 1, matchType: '', group: '', teams: 2 }).text, '20\t10\n10\t20');
});
test('Copy scores covers one game number at a time', () => {
  const games = L.pairGames([rep('1', '2', 20, 10), rep('2', '1', 10, 20), rep('1', '2', 5, 6, { game: 2 }), rep('2', '1', 6, 5, { game: 2 })]);
  assert.strictEqual(L.copyScores(games, { game: 2, matchType: '', group: '', teams: 2 }).text, '5\t6\n6\t5');
  assert.strictEqual(L.copyScores(games, { game: 3, matchType: '', group: '', teams: 2 }).text, '\t\n\t');
});
test('Copy scores copes with letter team numbers, one numbering at a time', () => {
  const games = L.pairGames([rep('1B', '2B', 15, 9), rep('2B', '1B', 9, 15), rep('1', '2', 11, 12), rep('2', '1', 12, 11)]);
  assert.deepStrictEqual(L.groupsIn(games), ['', 'B']);
  assert.strictEqual(L.copyScores(games, { game: 1, matchType: '', group: 'B', teams: 2 }).text, '15\t9\n9\t15');
  assert.strictEqual(L.copyScores(games, { game: 1, matchType: '', group: '', teams: 2 }).text, '11\t12\n12\t11');
});
test('Copy scores runs past the last reported team when the director says how many teams there are', () => {
  const games = L.pairGames([rep('1', '2', 3, 4), rep('2', '1', 4, 3)]);
  const out = L.copyScores(games, { game: 1, matchType: '', group: '', teams: 5 });
  assert.strictEqual(out.text.split('\n').length, 5);
});
test('Copy scores keeps kinds of match apart', () => {
  const games = L.pairGames([rep('1', '2', 3, 4, { matchType: 'Pairs' }), rep('2', '1', 4, 3, { matchType: 'Pairs' }), rep('1', '2', 9, 8, { matchType: 'Singles' }), rep('2', '1', 8, 9, { matchType: 'Singles' })]);
  assert.strictEqual(L.copyScores(games, { game: 1, matchType: 'Singles', group: '', teams: 2 }).text, '9\t8\n8\t9');
});
test('Copy scores does not guess when a team has two green results in one game', () => {
  const games = L.pairGames([rep('1', '2', 3, 4), rep('2', '1', 4, 3), rep('1', '3', 5, 6, { reporter: 'other' }), rep('3', '1', 6, 5)]);
  const out = L.copyScores(games, { game: 1, matchType: '', group: '', teams: 3 });
  assert.deepStrictEqual(out.clashes, ['1']);
  assert.strictEqual(out.text.split('\n')[0], '\t');
});

// ---------- rows from the database ----------
test('rows from the database are read into the same shape', () => {
  const row = { reporter_id: 'u1', game_no: 2, match_type: '', team_id: '1b', opp_id: '3B', score_for: 5, score_against: 6, updated_at: '2026-12-11T10:00:00Z' };
  const r = L.fromRow(row);
  assert.deepStrictEqual([r.game, r.team, r.opp, r.forScore, r.againstScore, r.updatedAt], [2, '1B', '3B', 5, 6, Date.parse('2026-12-11T10:00:00Z')]);
  const rs = L.resolutionFromRow({ game_no: 2, match_type: '', team_a: '1B', team_b: '3B', score_a: 5, score_b: 6, resolved_at: '2026-12-11T10:05:00Z' });
  assert.strictEqual(rs.scoreA, 5);
});
test('rows from the other skip carry no name, and still pair', () => {
  const mine = L.fromRow({ reporter_id: 'me', game_no: 1, match_type: '', team_id: '4', opp_id: '9', score_for: 21, score_against: 14, updated_at: 1000 });
  const theirs = L.fromRow({ game_no: 1, match_type: '', team_id: '9', opp_id: '4', score_for: 14, score_against: 21, updated_at: 2000 });
  assert.strictEqual(only(L.pairGames([mine, theirs])).status, 'confirmed');
});

// ---------- winners (for marking knockout winners in the sheet later) ----------
test('a settled game names its winner', () => {
  const g = only(L.pairGames([rep('4', '9', 21, 14), rep('9', '4', 14, 21)]));
  assert.deepStrictEqual([g.outcome, g.winnerTeam], ['win', '4']);
  const h = only(L.pairGames([rep('4', '9', 10, 15), rep('9', '4', 15, 10)]));
  assert.deepStrictEqual([h.outcome, h.winnerTeam], ['win', '9']);
});
test('a tie has no winner', () => {
  const g = only(L.pairGames([rep('4', '9', 12, 12), rep('9', '4', 12, 12)]));
  assert.deepStrictEqual([g.outcome, g.winnerTeam], ['tie', null]);
});
test('a red or waiting game has no winner yet', () => {
  assert.strictEqual(only(L.pairGames([rep('4', '9', 21, 14), rep('9', '4', 14, 20)])).outcome, null);
  assert.strictEqual(only(L.pairGames([rep('4', '9', 21, 14)])).winnerTeam, null);
});
test('a game the director settled names the winner from the director\'s score', () => {
  const x = rep('4', '9', 21, 14), y = rep('9', '4', 18, 20);
  const g = only(L.pairGames([x, y], [{ game: 1, matchType: '', a: '4', b: '9', scoreA: 14, scoreB: 21, resolvedAt: y.updatedAt + 1 }]));
  assert.deepStrictEqual([g.winnerTeam, g.resolved], ['9', true]);
});
test('winners() lists settled games with who settled them', () => {
  const games = L.pairGames([rep('1', '2', 10, 5), rep('2', '1', 5, 10), rep('3', '4', 7, 7), rep('4', '3', 7, 7), rep('5', '6', 1, 2)]);
  const w = L.winners(games);
  assert.deepStrictEqual(w.map((x) => [x.a, x.b, x.outcome, x.winnerTeam, x.by]), [['1', '2', 'win', '1', 'agreed'], ['3', '4', 'tie', null, 'agreed']]);
});
test('a team can have winners in different game numbers (knockout rounds) and letter ids work', () => {
  const games = L.pairGames([rep('1B', '2B', 9, 3, { game: 1 }), rep('2B', '1B', 3, 9, { game: 1 }), rep('1B', '3B', 4, 8, { game: 2 }), rep('3B', '1B', 8, 4, { game: 2 })]);
  assert.deepStrictEqual(L.winners(games).map((x) => [x.game, x.winnerTeam]), [[1, '1B'], [2, '3B']]);
});

// ---------- a game with several matches (CA Bears) ----------
test('one game number can hold several matches between the same two teams, each settled on its own', () => {
  // Game 1 = Triples + Singles; Game 3 = Pairs A + Pairs B
  const rows = [
    rep('1', '2', 20, 10, { matchType: 'Triples' }), rep('2', '1', 10, 20, { matchType: 'Triples' }),
    rep('1', '2', 5, 9, { matchType: 'Singles' }), rep('2', '1', 9, 5, { matchType: 'Singles' }),
    rep('1', '2', 15, 15, { game: 3, matchType: 'Pairs A' }), rep('2', '1', 15, 16, { game: 3, matchType: 'Pairs A' }),
    rep('1', '2', 7, 6, { game: 3, matchType: 'Pairs B' })
  ];
  const games = L.pairGames(rows);
  assert.deepStrictEqual(games.map((g) => [g.game, g.matchType, g.status, g.winnerTeam]),
    [[1, 'Singles', 'confirmed', '2'], [1, 'Triples', 'confirmed', '1'], [3, 'Pairs A', 'conflict', null], [3, 'Pairs B', 'waiting', null]]);
  assert.strictEqual(L.copyScores(games, { game: 1, matchType: 'Singles', group: '', teams: 2 }).text, '5\t9\n9\t5');
});

// ---------- two different skips on the other team (the skip's view must agree with the director's) ----------
test('two people on team 9 who disagree make the game red for team 4 too, not green', () => {
  // What team 4 is shown: their own report, plus each team 9 report with an opaque ref and no name
  const mine = L.fromRow({ reporter_id: 'me', game_no: 1, match_type: '', team_id: '4', opp_id: '9', score_for: 21, score_against: 14, updated_at: 1000 });
  const one = L.fromRow({ ref: 'r11', game_no: 1, match_type: '', team_id: '9', opp_id: '4', score_for: 14, score_against: 20, updated_at: 2000 });
  const two = L.fromRow({ ref: 'r12', game_no: 1, match_type: '', team_id: '9', opp_id: '4', score_for: 14, score_against: 21, updated_at: 3000 });   // newest, matches team 4
  assert.strictEqual(only(L.pairGames([mine, one, two])).status, 'conflict');
  // the same two reports as the director sees them (with real identities) give the same colour
  const dirOne = Object.assign({}, one, { reporter: 'u-1' }), dirTwo = Object.assign({}, two, { reporter: 'u-2' });
  assert.strictEqual(only(L.pairGames([mine, dirOne, dirTwo])).status, 'conflict');
});
test('the same other skip editing their report is still one report (same ref, newest counts)', () => {
  const mine = L.fromRow({ reporter_id: 'me', game_no: 1, match_type: '', team_id: '4', opp_id: '9', score_for: 21, score_against: 14, updated_at: 1000 });
  const first = L.fromRow({ ref: 'r11', game_no: 1, match_type: '', team_id: '9', opp_id: '4', score_for: 14, score_against: 20, updated_at: 2000 });
  const fixed = L.fromRow({ ref: 'r11', game_no: 1, match_type: '', team_id: '9', opp_id: '4', score_for: 14, score_against: 21, updated_at: 3000 });
  assert.strictEqual(only(L.pairGames([mine, first, fixed])).status, 'confirmed');
});

// ---------- a visitor's phone key ----------
test('a visitor keeps the key their phone already has for the tournament', () => {
  const old = { key: 'a'.repeat(40), code: 'OLDCODE', name: 'Vic' };
  assert.strictEqual(L.pickGuestKey(old, () => 'b'.repeat(40)), 'a'.repeat(40), 'same key even though a new code is typed');
  assert.strictEqual(L.pickGuestKey(null, () => 'b'.repeat(40)), 'b'.repeat(40), 'first time: a new key');
  assert.strictEqual(L.pickGuestKey({ key: 'short' }, () => 'b'.repeat(40)), 'b'.repeat(40), 'a damaged record gets a new key');
});

// ---------- two skips on the same team (opaque refs for the teammate) ----------
test('a skip is shown red when a teammate sent a different score, even if the other team matches them', () => {
  const mine = L.fromRow({ reporter_id: 'me', game_no: 1, match_type: '', team_id: '4', opp_id: '9', score_for: 21, score_against: 14, updated_at: 1000 });
  const mate = L.fromRow({ ref: 'r20', game_no: 1, match_type: '', team_id: '4', opp_id: '9', score_for: 20, score_against: 14, updated_at: 2000 });
  const them = L.fromRow({ ref: 'r21', game_no: 1, match_type: '', team_id: '9', opp_id: '4', score_for: 14, score_against: 21, updated_at: 3000 });
  const g = only(L.pairGames([mine, mate, them]));
  assert.strictEqual(g.status, 'conflict');
  const w = L.myWords(g, '4');
  assert.deepStrictEqual([w.color, w.title], ['red', 'Your team sent two scores']);
  assert.strictEqual(L.myWords(g, '9').title, 'Scores do not match', 'the other team is just told the scores do not match');
});
