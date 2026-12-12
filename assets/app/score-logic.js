/* ============================================================
   score-logic.js - the rules for skip score entry, kept apart from
   the screens so they can be tested on their own
   (tests/score-logic.test.js, run with `npm test`).

   Used only when the score-entry flag (SCORE_ON in app.js) is on.
   Available as window.SWDScoreLogic in the browser and through
   require() in tests. Plain functions: no network, no page.

   The idea: each skip reports one game from their own side
   ("team 4 played team 9, 21 to 14"). The other skip reports the
   same game from their side ("team 9 played team 4, 14 to 21").
   This file pairs the two reports and decides the colour:
     green  both reports are in and agree (or the director fixed it)
     red    both reports are in and disagree
     grey   only one report is in so far
   ============================================================ */
(function (root) {
  'use strict';

  var MAX_SCORE = 99;        // same limit as the database check
  var MAX_GAMES = 12;

  // ---------- Team numbers ------------------------------------------------
  // A team number is digits with an optional capital letter after them
  // ("12", "1B"). The letter is used when two greens are numbered
  // separately (Vet Novice Pairs has an A green and a B green).
  function normalizeTeamId(raw) {
    var s = String(raw == null ? '' : raw).replace(/\s+/g, '').toUpperCase();
    var m = /^0*([0-9]{1,3})([A-Z]?)$/.exec(s);
    if (!m || +m[1] === 0) return '';
    return String(+m[1]) + m[2];
  }
  function splitTeamId(id) {
    var m = /^([0-9]+)([A-Z]?)$/.exec(String(id || ''));
    return m ? { n: +m[1], letter: m[2] } : null;
  }
  // The letter part, or '' for plain numbers. Teams with the same letter belong to one numbering.
  function teamGroup(id) { var p = splitTeamId(id); return p ? p.letter : ''; }
  // Sort order: 1, 1A, 1B, 2, 2A, 10 (by number first, then letter)
  function compareTeamIds(a, b) {
    var x = splitTeamId(a), y = splitTeamId(b);
    if (!x || !y) return String(a).localeCompare(String(b));
    return (x.n - y.n) || (x.letter < y.letter ? -1 : x.letter > y.letter ? 1 : 0);
  }
  function pairOf(a, b) { return compareTeamIds(a, b) <= 0 ? [a, b] : [b, a]; }

  // A score typed by a person: whole number 0 to 99. Anything else is null.
  function parseScore(raw) {
    if (typeof raw === 'number') return Number.isInteger(raw) && raw >= 0 && raw <= MAX_SCORE ? raw : null;
    var s = String(raw == null ? '' : raw).trim();
    if (!/^[0-9]{1,2}$/.test(s)) return null;
    return +s;
  }
  function normalizeMatchType(raw) { return String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim(); }

  // ---------- Checking one report before it is sent ------------------------
  // r: { game, matchType, team, opp, forScore, againstScore }
  // cfg: { games: number, matchTypes: string[] }  (from the director's setup)
  // Returns { ok, errors: [{ field, message }] }; messages are plain words for the screen.
  function validateReport(r, cfg) {
    var errors = [], c = cfg || {};
    function bad(field, message) { errors.push({ field: field, message: message }); }
    var team = normalizeTeamId(r && r.team), opp = normalizeTeamId(r && r.opp);
    var maxGames = c.games || MAX_GAMES;
    var game = Number(r && r.game);
    if (!Number.isInteger(game) || game < 1 || game > maxGames) bad('game', 'Pick the game number.');
    var types = c.matchTypes || [];
    if (types.length && types.indexOf(normalizeMatchType(r && r.matchType)) < 0) bad('matchType', 'Pick the kind of match.');
    if (!types.length && normalizeMatchType(r && r.matchType)) bad('matchType', 'This tournament has no kinds of match.');
    if (!team) bad('team', 'Add your own team number first.');
    if (!opp) bad('opp', 'Type the other team’s number, for example 7.');
    if (team && opp && team === opp) bad('opp', 'That is your own team number. Type the other team’s number.');
    if (parseScore(r && r.forScore) == null) bad('forScore', 'Type your team’s score, 0 to ' + MAX_SCORE + '.');
    if (parseScore(r && r.againstScore) == null) bad('againstScore', 'Type the other team’s score, 0 to ' + MAX_SCORE + '.');
    return { ok: errors.length === 0, errors: errors };
  }

  // ---------- Reading rows from the database ------------------------------
  // The database uses snake_case; the rules below use these names.
  function fromRow(row) {
    var t = row.updated_at || row.created_at || row.updatedAt;
    return {
      // who sent it: the account, the visitor key, or an opaque label for the row. A row whose account or key was removed
      // later still has its own row number, so it stays a separate report (the director's list carries `id`, a skip's view carries `ref`).
      reporter: row.reporter_id || row.guest_key || row.ref || (row.id != null ? 'r' + row.id : '') || row.reporter || '',
      game: Number(row.game_no != null ? row.game_no : row.game),
      matchType: normalizeMatchType(row.match_type != null ? row.match_type : row.matchType),
      team: normalizeTeamId(row.team_id != null ? row.team_id : row.team),
      opp: normalizeTeamId(row.opp_id != null ? row.opp_id : row.opp),
      forScore: Number(row.score_for != null ? row.score_for : row.forScore),
      againstScore: Number(row.score_against != null ? row.score_against : row.againstScore),
      updatedAt: typeof t === 'number' ? t : (Date.parse(t) || 0)
    };
  }
  function resolutionFromRow(row) {
    var t = row.resolved_at || row.resolvedAt;
    return {
      game: Number(row.game_no != null ? row.game_no : row.game),
      matchType: normalizeMatchType(row.match_type != null ? row.match_type : row.matchType),
      a: normalizeTeamId(row.team_a != null ? row.team_a : row.a),
      b: normalizeTeamId(row.team_b != null ? row.team_b : row.b),
      scoreA: Number(row.score_a != null ? row.score_a : row.scoreA),
      scoreB: Number(row.score_b != null ? row.score_b : row.scoreB),
      resolvedAt: typeof t === 'number' ? t : (Date.parse(t) || 0)
    };
  }

  // ---------- Pairing -----------------------------------------------------
  function validRow(r) {
    return r && Number.isInteger(r.game) && r.game >= 1 && r.team && r.opp && r.team !== r.opp &&
      parseScore(r.forScore) != null && parseScore(r.againstScore) != null;
  }
  // One report per skip per game: if the same skip sent a game twice (they corrected a mistake),
  // the newest one counts. The database also keeps one row per skip per game; this is the second guard.
  function latestReports(reports) {
    var byKey = {}, order = [];
    (reports || []).forEach(function (raw, i) {
      var r = Object.assign({}, raw, { matchType: normalizeMatchType(raw && raw.matchType) });
      r.team = normalizeTeamId(r.team); r.opp = normalizeTeamId(r.opp);
      if (!validRow(r)) return;
      var who = r.reporter || ('team:' + r.team);
      var k = [r.game, r.matchType, who].join('|');
      if (!(k in byKey)) { byKey[k] = r; order.push(k); return; }
      if ((r.updatedAt || 0) >= (byKey[k].updatedAt || 0)) byKey[k] = r;
    });
    return order.map(function (k) { return byKey[k]; });
  }
  function sameScore(x, y) { return x.forScore === y.forScore && x.againstScore === y.againstScore; }
  // All reports from one side of a pair collapse into one answer, unless the skips on that side disagree.
  function sideOf(list) {
    if (!list.length) return null;
    var first = list[0], split = list.some(function (r) { return !sameScore(r, first); });
    var newest = list.reduce(function (m, r) { return (r.updatedAt || 0) >= (m.updatedAt || 0) ? r : m; }, first);
    return { report: split ? null : newest, reports: list, split: split, updatedAt: newest.updatedAt || 0 };
  }

  // The colour a status is shown in
  function colorOf(status) { return status === 'confirmed' || status === 'resolved' ? 'green' : status === 'conflict' ? 'red' : 'grey'; }

  // reports: rows from fromRow(); resolutions: rows from resolutionFromRow().
  // Returns one object per game (a pair of teams in one game number / kind of match), sorted.
  function pairGames(reports, resolutions) {
    var rows = latestReports(reports), groups = {};
    rows.forEach(function (r) {
      var gk = r.game + '|' + r.matchType;
      var p = pairOf(r.team, r.opp), k = gk + '|' + p[0] + '|' + p[1];
      (groups[k] = groups[k] || { game: r.game, matchType: r.matchType, a: p[0], b: p[1], listA: [], listB: [], gk: gk })[r.team === p[0] ? 'listA' : 'listB'].push(r);
    });
    var resBy = {};
    (resolutions || []).forEach(function (x) {
      var p = pairOf(x.a, x.b);
      var k = x.game + '|' + normalizeMatchType(x.matchType) + '|' + p[0] + '|' + p[1];
      if (!resBy[k] || x.resolvedAt >= resBy[k].resolvedAt) resBy[k] = x;
    });
    var games = Object.keys(groups).map(function (k) {
      var g = groups[k], A = sideOf(g.listA), B = sideOf(g.listB);
      var out = { key: k, game: g.game, matchType: g.matchType, a: g.a, b: g.b, status: 'waiting', color: 'grey', bothIn: false,
        scoreA: null, scoreB: null, reportA: A && A.report, reportB: B && B.report, reportsA: A ? A.reports : [], reportsB: B ? B.reports : [], readyAt: 0, reason: '', notes: [], needsLook: false, resolved: false };
      var both = !!(A && B);
      out.bothIn = both; out.haveA = !!A; out.haveB = !!B;
      out.readyAt = both ? Math.max(A.updatedAt, B.updatedAt) : 0;
      out.lastAt = Math.max(A ? A.updatedAt : 0, B ? B.updatedAt : 0);
      if (!both) {
        var only = A || B, who = A ? g.a : g.b, other = A ? g.b : g.a;
        out.reason = 'Waiting for team ' + other + ' to report.';
        if (only.split) { out.status = 'conflict'; out.reason = 'Two skips on team ' + who + ' sent different scores.'; }
      } else if (A.split || B.split) {
        out.status = 'conflict';
        out.reason = 'Two skips on team ' + (A.split ? g.a : g.b) + ' sent different scores.';
      } else if (A.report.forScore === B.report.againstScore && A.report.againstScore === B.report.forScore) {
        out.status = 'confirmed'; out.scoreA = A.report.forScore; out.scoreB = A.report.againstScore;
        out.reason = 'Both skips agree.';
      } else {
        out.status = 'conflict';
        out.reason = 'The two skips sent different scores.';
      }
      // The director's choice counts while nobody has changed a report since, and it may change a red game or an
      // agreed one (unless it only repeats the agreed score).
      var res = resBy[k];
      if (res && out.bothIn && res.resolvedAt >= out.lastAt && parseScore(res.scoreA) != null && parseScore(res.scoreB) != null &&
          !(out.status === 'confirmed' && res.scoreA === out.scoreA && res.scoreB === out.scoreB)) {
        out.status = 'resolved'; out.resolved = true; out.scoreA = res.scoreA; out.scoreB = res.scoreB;
        out.reason = 'The director chose this score.';
      } else if (res && out.status === 'conflict' && res.resolvedAt < out.lastAt) {
        out.reason += ' A skip changed a score after the director chose one.';
      }
      out.color = colorOf(out.status);
      // The winner, written down once the score is settled, so a later sheet step can mark winners
      // (the knockout day marks the winning team with an "x"). Null until the game is green.
      out.outcome = null; out.winnerTeam = null;
      if (out.scoreA != null && out.scoreB != null) {
        out.outcome = out.scoreA === out.scoreB ? 'tie' : 'win';
        if (out.outcome === 'win') out.winnerTeam = out.scoreA > out.scoreB ? out.a : out.b;
      }
      return out;
    });

    // Hints for the director: the team we are waiting for has reported a different opponent in the same game number.
    var byGame = {};
    games.forEach(function (x) { (byGame[x.game + '|' + x.matchType] = byGame[x.game + '|' + x.matchType] || []).push(x); });
    Object.keys(byGame).forEach(function (gk) {
      var list = byGame[gk];
      list.forEach(function (x) {
        if (x.status !== 'waiting') return;
        var missing = x.haveA ? x.b : x.a;
        list.forEach(function (y) {
          if (y === x) return;
          var rep = y.a === missing ? y.reportA : y.b === missing ? y.reportB : null;
          if (!rep) return;
          var s = 'Team ' + missing + ' says they played team ' + rep.opp + ', not the team named here.';
          if (x.notes.indexOf(s) < 0) x.notes.push(s);
        });
        x.needsLook = x.notes.length > 0;
      });
    });

    games.sort(function (x, y) {
      return (x.game - y.game) || (x.matchType < y.matchType ? -1 : x.matchType > y.matchType ? 1 : 0) || compareTeamIds(x.a, y.a) || compareTeamIds(x.b, y.b);
    });
    return games;
  }

  function summarize(games) {
    var s = { green: 0, red: 0, grey: 0, total: games.length };
    games.forEach(function (g) { s[g.color]++; });
    return s;
  }

  // Games where both reports are in (matching or not) that arrived after `sinceMs`.
  // This is what the director is told about.
  function readyGames(games, sinceMs) {
    return games.filter(function (g) { return g.bothIn && g.readyAt > (sinceMs || 0); });
  }

  // ---------- What a skip sees for their own game --------------------------
  // Words for the skip's own screen. `me` is the skip's team number.
  function myWords(g, me) {
    var mine = g.a === me ? g.reportA : g.reportB;
    var theirs = g.a === me ? g.b : g.a;
    if (g.status === 'confirmed') return { color: 'green', title: 'Confirmed', text: 'Both skips agree.' };
    if (g.status === 'resolved') return { color: 'green', title: 'Confirmed', text: 'The director chose the final score.' };
    var mineSide = g.a === me ? { split: !g.reportA && g.reportsA.length > 1 } : { split: !g.reportB && g.reportsB.length > 1 };
    if (g.status === 'conflict' && mineSide.split) return { color: 'red', title: 'Your team sent two scores', text: 'Two skips on your team sent different scores. Please agree on one and send it again. The director has been told.' };
    if (g.status === 'conflict') return { color: 'red', title: 'Scores do not match', text: 'Please check the card with team ' + theirs + '. The director has been told.' };
    return { color: 'grey', title: 'Waiting for team ' + theirs, text: mine ? 'Your score is in. Team ' + theirs + ' has not sent theirs yet.' : 'Waiting.' };
  }

  // ---------- Copy scores for the Google Sheet -----------------------------
  // The standard scoresheet has one row per team (team N on row N+4) and, for each game,
  // a "Pts for" column and a "Pts vs" column. This makes those two columns for ONE game
  // number as tab-separated text, in team-number order, so it pastes straight in at team 1.
  // Only green games are copied. Teams with no confirmed result get an empty row so every
  // team stays on its own row.
  // opts: { game, matchType, group ('' or a letter), teams (how many teams in this numbering) }
  function copyScores(games, opts) {
    var o = opts || {}, mt = normalizeMatchType(o.matchType), group = o.group || '';
    var byTeam = {}, clash = {}, maxN = 0;
    games.forEach(function (g) {
      if (g.game !== o.game || g.matchType !== mt) return;
      [[g.a, g.scoreA, g.scoreB], [g.b, g.scoreB, g.scoreA]].forEach(function (t) {
        var p = splitTeamId(t[0]); if (!p || p.letter !== group) return;
        if (p.n > maxN) maxN = p.n;
        if (g.color !== 'green') return;
        if (t[0] in byTeam) clash[t[0]] = true; else byTeam[t[0]] = { f: t[1], v: t[2] };
      });
    });
    var n = Math.max(Number(o.teams) || 0, maxN), lines = [], missing = [], clashes = [], copied = 0;
    for (var i = 1; i <= n; i++) {
      var id = String(i) + group;
      if (clash[id]) { clashes.push(id); lines.push('\t'); continue; }
      var row = byTeam[id];
      if (row) { lines.push(row.f + '\t' + row.v); copied++; } else { missing.push(id); lines.push('\t'); }
    }
    return { text: lines.join('\n'), rows: n, copied: copied, missing: missing, clashes: clashes };
  }
  // Every settled game with its winner, in order. This is what a later "mark the winners in the sheet"
  // step reads. A tie has no winner (winnerTeam is null).
  function winners(games) {
    return games.filter(function (g) { return g.outcome; }).map(function (g) {
      return { game: g.game, matchType: g.matchType, a: g.a, b: g.b, scoreA: g.scoreA, scoreB: g.scoreB, outcome: g.outcome, winnerTeam: g.winnerTeam, by: g.resolved ? 'director' : 'agreed' };
    });
  }
  // The letters in use, for tournaments with separately numbered greens ('' means plain numbers).
  function groupsIn(games) {
    var seen = {};
    games.forEach(function (g) { seen[teamGroup(g.a)] = 1; seen[teamGroup(g.b)] = 1; });
    return Object.keys(seen).sort();
  }

  // A visitor's phone key: keep the one this phone already uses for the tournament (so their team number and earlier
  // scores stay theirs, even after the code is changed); make a new one only when there is none.
  function pickGuestKey(previous, makeKey) {
    var k = previous && previous.key;
    return typeof k === 'string' && /^[A-Za-z0-9]{32,128}$/.test(k) ? k : makeKey();
  }

  var api = {
    pickGuestKey: pickGuestKey,
    MAX_SCORE: MAX_SCORE, MAX_GAMES: MAX_GAMES,
    normalizeTeamId: normalizeTeamId, compareTeamIds: compareTeamIds, teamGroup: teamGroup,
    parseScore: parseScore, normalizeMatchType: normalizeMatchType, validateReport: validateReport,
    fromRow: fromRow, resolutionFromRow: resolutionFromRow, latestReports: latestReports,
    pairGames: pairGames, summarize: summarize, readyGames: readyGames, colorOf: colorOf,
    myWords: myWords, copyScores: copyScores, groupsIn: groupsIn, winners: winners
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SWDScoreLogic = api;
})(this);
