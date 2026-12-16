/* ============================================================
   score-entry.js - the skip's score screen and the director's board.

   Loaded on demand by app.js, and only when the SCORE_ON flag in
   app.js is true (it is false until Giulia turns it on). Needs
   score-logic.js first (the pairing rules) and the helpers app.js
   hands over in `host` (sign-in, database requests, toast, ...).

   Addresses:  /app/score/<event id>          the skip's screen
               /app/score/<event id>/board    the director's board
               /app/score-code                skips without an account: type the tournament code
   Data:       the tables in member-platform/supabase/0020_score_entry.sql
   Two ways in for a skip:
     signed in (a Southwest member)         ordinary requests, protected by row-level security
     no account (visiting players)          the tournament code + a name + a team number; the phone makes a
                                            random key that is kept on the phone and only its hash is stored
   Words: kept short and plain on purpose; many members are older.
   Written in the same plain style as app.js (no build step).
   ============================================================ */
(function (root) {
  'use strict';
  var L = root.SWDScoreLogic;
  var POLL_MS = 20000;
  var timers = [];

  function enc(s) { return encodeURIComponent(s); }
  function jwtSub(tok) { try { return JSON.parse(atob(tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub || ''; } catch (e) { return ''; } }
  function clearTimers() { timers.forEach(clearInterval); timers = []; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
  function newKey() {
    var a = new Uint8Array(20);
    (root.crypto || root.msCrypto).getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  var GUEST_WORDS = {
    bad_code: 'That code did not work. Check it with the tournament director.',
    too_many_tries: 'Too many tries. Please wait a few minutes, or ask the director.',
    closed: 'Score entry is closed for this tournament.',
    slow_down: 'Please wait a few minutes and try again.',
    team_taken: 'Another skip already gave that team number. Check it with the director.',
    join_first: 'Please give your team number first.',
    bad_input: 'Please check the numbers and try again.',
    wrong_event: 'That code is for a different tournament. Check that you have the code for this one.',
    locked: 'That game is confirmed, so it cannot be changed. Ask the tournament director.'
  };

  /* ---------------- requests for a signed-in member ---------------- */
  function makeApi(host) {
    function tok() {
      return host.freshToken().then(function (t) {
        if (!t) { var e = new Error('signed out'); e.status = 401; throw e; }
        return t;
      });
    }
    function req(method, path, body, prefer) { return tok().then(function (t) { return host.restReq(method, path, body, t, prefer); }); }
    function rpc(fn, args) { return host.memberRpc(fn, args); }
    return {
      guest: false,
      isDirector: function () { return rpc('is_link_admin').then(function (ok) { return ok === true; }, function () { return false; }); },
      config: function (id) { return req('GET', 'score_events?event_id=eq.' + enc(id) + '&select=*').then(function (r) { return r && r[0] || null; }); },
      openEvents: function () { return req('GET', 'score_events?open=eq.true&select=event_id,games&order=event_id'); },
      // what the skip screen needs, in one shape for members and guests
      setup: function (id) {
        return Promise.all([
          this.config(id),
          tok().then(function (t) { return host.restReq('GET', 'score_teams?event_id=eq.' + enc(id) + '&reporter_id=eq.' + enc(jwtSub(t)) + '&select=team_id', null, t); })
        ]).then(function (r) { var row = r[1] && r[1][0]; return { cfg: r[0], team: row ? row.team_id : '', name: '' }; });
      },
      games: function (id) {
        return Promise.all([
          tok().then(function (t) { return host.restReq('GET', 'score_reports?event_id=eq.' + enc(id) + '&reporter_id=eq.' + enc(jwtSub(t)) + '&select=*&order=game_no,match_type', null, t); }),
          rpc('score_counterparts', { p_event: id }).catch(function () { return []; }),
          rpc('score_my_resolutions', { p_event: id }).catch(function () { return []; })
        ]).then(function (r) { return { reports: r[0] || [], others: r[1] || [], resolutions: r[2] || [] }; });
      },
      saveTeam: function (id, team, name) {
        return tok().then(function (t) {
          return host.restReq('POST', 'score_teams?on_conflict=event_id,reporter_id', { event_id: id, reporter_id: jwtSub(t), team_id: team }, t, 'resolution=merge-duplicates,return=minimal');
        });
      },
      sendReport: function (id, r) {
        return tok().then(function (t) {
          return host.restReq('POST', 'score_reports?on_conflict=event_id,game_no,match_type,reporter_id', {
            event_id: id, reporter_id: jwtSub(t), game_no: r.game, match_type: r.matchType || '', team_id: r.team, opp_id: r.opp, score_for: r.forScore, score_against: r.againstScore
          }, t, 'resolution=merge-duplicates,return=minimal');
        });
      },
      // director
      clearNames: function () { return rpc('score_clear_expired_names').catch(function () {}); },
      allReports: function (id) { return req('GET', 'score_reports?event_id=eq.' + enc(id) + '&select=*&order=game_no'); },
      allTeams: function (id) { return req('GET', 'score_teams?event_id=eq.' + enc(id) + '&select=reporter_id,team_id,reporter_name'); },
      allGuests: function (id) { return req('GET', 'score_guests?event_id=eq.' + enc(id) + '&select=key_hash,team_id,name'); },
      allResolutions: function (id) { return req('GET', 'score_resolutions?event_id=eq.' + enc(id) + '&select=*'); },
      codeRow: function (id) { return req('GET', 'score_codes?event_id=eq.' + enc(id) + '&select=code,enabled').then(function (r) { return r && r[0] || null; }); },
      setCode: function (id, enabled, rotate) { return rpc('score_set_code', { p_event: id, p_enabled: enabled, p_rotate: rotate }); },
      forgetGuests: function (id) { return rpc('score_forget_guests', { p_event: id }); },
      removeClaim: function (id, reporterId) { return req('DELETE', 'score_teams?event_id=eq.' + enc(id) + '&reporter_id=eq.' + enc(reporterId)); },
      removeGuest: function (id, hash) { return req('DELETE', 'score_guests?event_id=eq.' + enc(id) + '&key_hash=eq.' + enc(hash)); },
      resolve: function (id, g, scoreA, scoreB) {
        return req('POST', 'score_resolutions?on_conflict=event_id,game_no,match_type,team_a,team_b',
          { event_id: id, game_no: g.game, match_type: g.matchType || '', team_a: g.a, team_b: g.b, score_a: scoreA, score_b: scoreB }, 'resolution=merge-duplicates,return=minimal');
      },
      saveSetup: function (id, c) {
        return req('POST', 'score_events?on_conflict=event_id', { event_id: id, open: !!c.open, teams: c.teams, games: c.games, match_types: c.matchTypes }, 'resolution=merge-duplicates,return=minimal');
      }
    };
  }

  /* ---------------- requests for a skip without an account ---------------- */
  // g = { key, code, name }. No sign-in is sent; the functions check the code and limit the rate themselves.
  function makeGuestApi(host, g, eventId) {
    function call(fn, args) {
      return host.memberFetch('/rest/v1/rpc/' + fn, args).then(function (r) {
        if (r && r.error) { var e = new Error(GUEST_WORDS[r.error] || 'That did not work.'); e.code = r.error; throw e; }
        return r;
      });
    }
    // The code decides which tournament the requests go to, so check it is the tournament on the screen (when the screen
    // names one) before anything is read or sent.
    function state() {
      return call('score_guest_state', { p_code: g.code, p_key: g.key }).then(function (s) {
        if (eventId && s.event_id !== eventId) { var e = new Error(GUEST_WORDS.wrong_event); e.code = 'wrong_event'; throw e; }
        return s;
      });
    }
    function checked(fn) { return state().then(fn); }
    return {
      guest: true,
      state: state,
      setup: function () {
        return state().then(function (s) {
          return { cfg: { event_id: s.event_id, open: s.open, games: s.games, teams: s.teams, match_types: s.match_types || [] }, team: s.team, name: s.name || g.name || '' };
        });
      },
      games: function () { return state().then(function (s) { return { reports: s.reports || [], others: s.others || [], resolutions: s.resolutions || [] }; }); },
      saveTeam: function (id, team, name) { return checked(function () { return call('score_guest_join', { p_code: g.code, p_key: g.key, p_team: team, p_name: name }); }); },
      sendReport: function (id, r) {
        return checked(function () { return call('score_guest_report', { p_code: g.code, p_key: g.key, p_game: r.game, p_match_type: r.matchType || '', p_opp: r.opp, p_for: r.forScore, p_against: r.againstScore }); });
      }
    };
  }
  function guestRecord(host, id) { var g = host.store('guest:' + id); return g && g.key && g.code ? g : null; }

  /* ---------------- small pieces of markup ---------------- */
  function statusIcon(color) {
    // Always shown with words; colour is never the only signal
    var p = color === 'green' ? '<path d="M20 6 9 17l-5-5"/>' : color === 'red' ? '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>' : '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>';
    return '<svg class="sc-ico" viewBox="0 0 24 24" aria-hidden="true">' + p + '</svg>';
  }
  function badge(host, color, text) { return '<span class="sc-badge sc-badge--' + color + '">' + statusIcon(color) + host.esc(text) + '</span>'; }
  function eventTitle(host, id) {
    return host.getJSON('/events-data.json').then(function (d) {
      var evs = Array.isArray(d) ? d : (d && d.events) || [];
      var e = evs.filter(function (x) { return x.id === id; })[0];
      return e ? (e.title || e.short || id) : id;
    }, function () { return id; });
  }
  function eventList(host) {
    return host.getJSON('/events-data.json').then(function (d) { return (Array.isArray(d) ? d : (d && d.events) || []).map(function (e) { return { id: e.id, title: e.title || e.short || e.id }; }); }, function () { return []; });
  }
  function head(host, title, sub, backHref, backLabel) {
    return host.backLink(backHref, backLabel) + '<div class="intro"><h1>' + host.esc(title) + '</h1>' + (sub ? '<p class="muted">' + host.esc(sub) + '</p>' : '') + '</div>';
  }
  function errBox(host, e) {
    var msg = e && e.status === 401 ? 'Please sign in again.' : (e && e.message) || 'Try again in a moment.';
    return '<div class="note" role="alert"><b>That did not work.</b>' + host.esc(msg) + '</div>';
  }
  function loadCss(href) {
    return new Promise(function (resolve) {
      if (document.querySelector('link[data-sc]')) return resolve();
      var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; l.setAttribute('data-sc', '1');
      l.onload = l.onerror = function () { resolve(); };
      document.head.appendChild(l);
      setTimeout(resolve, 1500);
    });
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy') ? resolve() : reject(new Error('copy failed')); } catch (e) { reject(e); } finally { document.body.removeChild(ta); }
    });
  }
  function winnerLine(g, me) {
    if (!g.outcome) return '';
    if (g.outcome === 'tie') return 'A draw.';
    return g.winnerTeam === me ? 'Your team won.' : 'Team ' + g.winnerTeam + ' won.';
  }

  /* The ways in for someone who is not signed in: sign in, or use the tournament code */
  function guestForm(host, opts) {
    return '<section class="sc-card"><h2>Playing without a Southwest account?</h2>' +
      '<p>Ask the tournament director for the tournament code. You also give a name or your initials, so the director knows who sent the scores. Only the director sees it.</p>' +
      '<form data-guest-form novalidate><label class="sc-field"><span class="sc-q__t">Tournament code</span><input class="sc-input sc-input--code" name="code" value="' + host.esc(opts.code || '') + '" autocomplete="off" autocapitalize="characters" maxlength="8" inputmode="text"></label>' +
      '<label class="sc-field"><span class="sc-q__t">Your name or initials</span><input class="sc-input" name="name" value="' + host.esc(opts.name || '') + '" autocomplete="off" maxlength="40"></label>' +
      '<p class="sc-err" id="sc-guest-err" role="alert">' + host.esc(opts.error || '') + '</p>' +
      '<div class="actions"><button class="btn sc-big" type="submit">Continue</button></div></form></section>';
  }
  function readGuestForm(form) {
    return { code: String(form.elements.code.value || '').replace(/\s+/g, '').toUpperCase(), name: String(form.elements.name.value || '').trim() };
  }

  /* =====================================================================
     The skip's screen
     ===================================================================== */
  function skipScreen(host, params, id) {
    clearTimers();
    host.setTitle('Enter scores');
    var rootEl = host.view;
    var S = { api: null, guest: false, gname: '', cfg: null, team: '', name: '', reports: [], games: [], title: id, form: { game: 0, matchType: '', opp: '', forScore: '', againstScore: '' }, step: 'edit', errors: {}, editing: false, busy: false, changing: false, gate: '' };
    function alive() { return host.view === rootEl; }
    function shell(inner) { return head(host, 'Enter scores', S.title, '/app/my', 'My SWD') + '<div class="sc">' + inner + '</div>'; }

    function applyGames(g) {
      S.reports = (g.reports || []).map(L.fromRow);
      S.games = L.pairGames(S.reports.concat((g.others || []).map(L.fromRow)), (g.resolutions || []).map(L.resolutionFromRow));
    }
    function loadGames() { return S.api.games(id).then(applyGames); }

    function btnGroup(name, values, current, label) {
      return '<div class="sc-q"><p class="sc-q__t" id="sc-l-' + name + '">' + host.esc(label) + '</p><div class="sc-pick" role="group" aria-labelledby="sc-l-' + name + '">' +
        values.map(function (v) { return '<button type="button" class="sc-pickbtn" data-pick="' + name + '" data-v="' + host.esc(v) + '" aria-pressed="' + (String(v) === String(current)) + '">' + host.esc(v) + '</button>'; }).join('') + '</div>' +
        (S.errors[name] ? '<p class="sc-err" role="alert">' + host.esc(S.errors[name]) + '</p>' : '') + '</div>';
    }
    function field(name, label, value, hint, attrs) {
      return '<label class="sc-field"><span class="sc-q__t">' + host.esc(label) + '</span>' + (hint ? '<span class="muted">' + host.esc(hint) + '</span>' : '') +
        '<input class="sc-input" name="' + name + '" value="' + host.esc(value) + '" autocomplete="off" ' + (attrs || '') + (S.errors[name] ? ' aria-invalid="true"' : '') + '>' +
        (S.errors[name] ? '<span class="sc-err" role="alert">' + host.esc(S.errors[name]) + '</span>' : '') + '</label>';
    }
    function teamCardHtml() {
      var nameVal = S.name || S.gname || '';
      return '<section class="sc-card"><h2>Your team number</h2><p>Only the skip sends scores. Look at your draw card and type your own team number once. You need it before you can send scores.</p>' +
        '<form data-team-form>' + field('myTeam', 'Your team number', S.changing ? S.team : '', 'A number like 7. Some events add a letter, like 1B.', 'inputmode="text" autocapitalize="characters" maxlength="4" enterkeyhint="done"') +
        (S.guest ? field('myName', 'Your name or initials', nameVal, 'Only the tournament director sees this, and only for the day of the tournament.', 'maxlength="40" autocomplete="name"') : '<p class="muted">The director sees your name from your Southwest membership, for the day of the tournament only.</p>') +
        '<div class="actions"><button class="btn sc-big" type="submit">Save my team number</button>' + (S.changing ? '<button class="btn btn--ghost sc-big" type="button" data-team-cancel>Cancel</button>' : '') + '</div></form></section>';
    }
    function formHtml() {
      var f = S.form, cfg = S.cfg, games = [];
      for (var i = 1; i <= cfg.games; i++) games.push(i);
      if (S.step === 'review') {
        var exists = S.reports.some(function (r) { return r.game === f.game && r.matchType === f.matchType; });
        return '<section class="sc-card"><h2>Check your score</h2>' +
          '<p class="sc-review__game">Game ' + f.game + (f.matchType ? ' &middot; ' + host.esc(f.matchType) : '') + '</p>' +
          '<div class="sc-review"><div><span>Team ' + host.esc(S.team) + ' (you)</span><b>' + host.esc(f.forScore) + '</b></div><div><span>Team ' + host.esc(f.opp) + '</span><b>' + host.esc(f.againstScore) + '</b></div></div>' +
          (exists ? '<p class="muted">You already sent this game. Sending again replaces it.</p>' : '') +
          '<div class="actions"><button class="btn sc-big" type="button" data-send' + (S.busy ? ' disabled' : '') + '>' + (S.busy ? 'Sending' : 'Send score') + '</button><button class="btn btn--ghost sc-big" type="button" data-back-edit>Change</button></div></section>';
      }
      return '<section class="sc-card"><h2>' + (S.editing ? 'Change a score' : 'Send a score') + '</h2>' +
        btnGroup('game', games, f.game || '', 'Which game was it?') +
        (cfg.match_types && cfg.match_types.length ? btnGroup('matchType', cfg.match_types, f.matchType, 'What kind of match?') : '') +
        '<form data-score-form novalidate>' +
        field('opp', 'The other team’s number', f.opp, 'Ask them if you are not sure.', 'inputmode="text" autocapitalize="characters" maxlength="4"') +
        '<div class="sc-two">' + field('forScore', 'Your score', f.forScore, 'Team ' + S.team, 'inputmode="numeric" pattern="[0-9]*" maxlength="2"') +
        field('againstScore', 'Their score', f.againstScore, f.opp ? 'Team ' + f.opp : 'Other team', 'inputmode="numeric" pattern="[0-9]*" maxlength="2"') + '</div>' +
        '<div class="actions"><button class="btn sc-big" type="submit">Check score</button>' + (S.editing ? '<button class="btn btn--ghost sc-big" type="button" data-cancel-edit>Cancel</button>' : '') + '</div></form></section>';
    }
    function listHtml() {
      var items = S.reports.slice().sort(function (a, b) { return (a.game - b.game) || (a.matchType < b.matchType ? -1 : 1); }).map(function (r) {
        var g = S.games.filter(function (x) { return x.game === r.game && x.matchType === r.matchType && ((x.a === r.team && x.b === r.opp) || (x.a === r.opp && x.b === r.team)); })[0];
        if (!g) return '';
        var w = L.myWords(g, r.team), mine = r.forScore, theirs = r.againstScore;
        if ((g.status === 'confirmed' || g.status === 'resolved') && g.scoreA != null) { mine = g.a === r.team ? g.scoreA : g.scoreB; theirs = g.a === r.team ? g.scoreB : g.scoreA; }
        return '<li class="sc-game sc-game--' + w.color + '"><div class="sc-game__top"><span class="sc-game__name">Game ' + r.game + (r.matchType ? ' &middot; ' + host.esc(r.matchType) : '') + '</span>' + badge(host, w.color, w.title) + '</div>' +
          '<p class="sc-game__score"><span>Team ' + host.esc(r.team) + '</span> <b>' + mine + '</b> <i>to</i> <b>' + theirs + '</b> <span>Team ' + host.esc(r.opp) + '</span></p>' +
          '<p class="muted">' + host.esc(w.text) + (winnerLine(g, r.team) ? ' ' + host.esc(winnerLine(g, r.team)) : '') + '</p>' +
          (w.color === 'green' ? '' : '<div class="actions"><button class="btn btn--ghost" type="button" data-edit="' + r.game + '|' + host.esc(r.matchType) + '">Change my score</button></div>') + '</li>';
      }).join('');
      return '<section class="sc-card" id="sc-list-wrap"><div class="sc-listhead"><h2>Your games</h2><button class="btn btn--ghost btn--sm" type="button" data-refresh>Refresh</button></div>' +
        (items ? '<ul class="sc-games">' + items + '</ul>' : '<p class="muted">No scores sent yet.</p>') + '</section>';
    }
    function draw() {
      if (!alive()) return;
      if (S.gate) { rootEl.innerHTML = shell(S.gate); return; }
      var cfg = S.cfg;
      if (!cfg || !cfg.open) { rootEl.innerHTML = shell(host.state('empty', 'Score entry is not open', 'The tournament director opens it on the day of the tournament.')); return; }
      var top = S.team && !S.changing
        ? '<div class="sc-me"><span>Your team</span><b>Team ' + host.esc(S.team) + '</b><button class="btn btn--ghost btn--sm" type="button" data-team-change>Change</button></div>'
        : '';
      rootEl.innerHTML = shell(top + (S.team && !S.changing ? formHtml() + listHtml() : teamCardHtml()));
    }
    function refreshList() {
      return loadGames().then(function () {
        if (!alive()) return;
        var el = rootEl.querySelector('#sc-list-wrap'); if (el) el.outerHTML = listHtml();
      });
    }
    function readInputs() {
      ['opp', 'forScore', 'againstScore'].forEach(function (n) { var i = rootEl.querySelector('input[name="' + n + '"]'); if (i) S.form[n] = i.value; });
    }
    function resetForm() { S.form = { game: 0, matchType: '', opp: '', forScore: '', againstScore: '' }; S.step = 'edit'; S.errors = {}; S.editing = false; }
    function failWords(e) { return e && e.status === 401 ? 'Please sign in again.' : e && e.code ? e.message : e && e.message === 'locked' ? GUEST_WORDS.locked : e && e.status === 403 ? 'It could not be saved. The game may be confirmed already, or score entry may be closed. Ask the tournament director.' : 'Check your signal and try again.'; }

    rootEl.addEventListener('input', function (ev) { var n = ev.target && ev.target.name; if (n && n in S.form) S.form[n] = ev.target.value; });
    rootEl.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var f = ev.target;
      if (f.hasAttribute('data-guest-form')) {
        var v = readGuestForm(f), errEl = rootEl.querySelector('#sc-guest-err');
        if (!v.code || !v.name) { errEl.textContent = !v.code ? 'Type the tournament code.' : 'Type your name or initials.'; return; }
        var rec = { key: L.pickGuestKey(guestRecord(host, id), newKey), code: v.code, name: v.name };
        useGuest(rec).then(function () { host.store('guest:' + id, rec); S.gname = rec.name; return start(); }, function (e) { errEl.textContent = e.message; });
        return;
      }
      if (f.hasAttribute('data-team-form')) {
        var nmEl = rootEl.querySelector('input[name="myName"]');
        var t = L.normalizeTeamId(rootEl.querySelector('input[name="myTeam"]').value), nm = nmEl ? String(nmEl.value || '').trim() : '';
        if (!t) { S.errors = { myTeam: 'Type a number like 7, or 1B.' }; S.name = nm; draw(); return; }
        if (S.guest && !nm) { S.errors = { myName: 'Type your name or initials.' }; draw(); return; }
        S.api.saveTeam(id, t, nm).then(function () { S.team = t; S.name = S.guest ? nm : ''; S.changing = false; S.errors = {}; host.toast('Team ' + t + ' saved'); draw(); },
          function (e) { S.errors = { myTeam: e.code ? e.message : e && e.message === 'locked' ? GUEST_WORDS.locked : 'Could not save. Check your signal and try again.' }; S.name = nm; draw(); });
        return;
      }
      if (f.hasAttribute('data-score-form')) {
        readInputs();
        var fm = S.form;
        var vr = L.validateReport({ game: fm.game, matchType: fm.matchType, team: S.team, opp: fm.opp, forScore: fm.forScore, againstScore: fm.againstScore }, { games: S.cfg.games, matchTypes: S.cfg.match_types || [] });
        S.errors = {};
        vr.errors.forEach(function (e) { if (!S.errors[e.field]) S.errors[e.field] = e.message; });
        if (vr.ok) { fm.opp = L.normalizeTeamId(fm.opp); S.step = 'review'; }
        draw();
      }
    });
    rootEl.addEventListener('click', function (ev) {
      var b = ev.target.closest && ev.target.closest('button'); if (!b) return;
      if (b.hasAttribute('data-pick')) {
        readInputs();
        var n = b.getAttribute('data-pick'), val = b.getAttribute('data-v');
        S.form[n] = n === 'game' ? Number(val) : val; delete S.errors[n]; draw(); return;
      }
      if (b.hasAttribute('data-back-edit')) { S.step = 'edit'; draw(); return; }
      if (b.hasAttribute('data-cancel-edit')) { resetForm(); draw(); return; }
      if (b.hasAttribute('data-team-change')) { S.changing = true; draw(); return; }
      if (b.hasAttribute('data-team-cancel')) { S.changing = false; S.errors = {}; draw(); return; }
      if (b.hasAttribute('data-refresh')) { refreshList().then(function () { host.toast('Up to date'); }, function (e) { host.toast('Could not refresh', failWords(e)); }); return; }
      if (b.hasAttribute('data-edit')) {
        var k = b.getAttribute('data-edit').split('|'), r = S.reports.filter(function (x) { return x.game === Number(k[0]) && x.matchType === (k[1] || ''); })[0];
        if (!r) return;
        S.form = { game: r.game, matchType: r.matchType, opp: r.opp, forScore: String(r.forScore), againstScore: String(r.againstScore) };
        S.editing = true; S.step = 'edit'; S.errors = {}; draw(); window.scrollTo(0, 0); return;
      }
      if (b.hasAttribute('data-send')) {
        if (S.busy) return;
        var f = S.form;
        var lockedGame = S.games.filter(function (g) { return g.game === f.game && g.matchType === f.matchType && (g.status === 'confirmed' || g.status === 'resolved') && (g.a === S.team || g.b === S.team); })[0];
        if (lockedGame) { S.step = 'edit'; draw(); host.toast('That game is confirmed', GUEST_WORDS.locked); return; }
        S.busy = true; draw();
        S.api.sendReport(id, { game: f.game, matchType: f.matchType, team: S.team, opp: L.normalizeTeamId(f.opp), forScore: L.parseScore(f.forScore), againstScore: L.parseScore(f.againstScore) })
          .then(function () { S.busy = false; resetForm(); return loadGames(); })
          .then(function () { host.toast('Score sent'); draw(); window.scrollTo(0, 0); },
            function (e) { S.busy = false; S.step = 'edit'; draw(); host.toast('Score not sent', failWords(e)); });
      }
    });

    // The skip is a guest: build the guest requests and check the code works
    function useGuest(rec) {
      S.guest = true; S.api = makeGuestApi(host, rec, id);
      return S.api.setup();
    }
    function start() {
      return S.api.setup(id).then(function (r) {
        S.cfg = r.cfg; S.team = r.team || ''; S.name = r.name || '';
        return Promise.all([eventTitle(host, id), r.cfg ? loadGames() : null]);
      }).then(function (r) {
        if (!alive()) return;
        S.title = r[0]; S.gate = '';
        draw();
        if (S.cfg && S.cfg.open) timers.push(setInterval(function () { if (!alive()) { clearTimers(); return; } if (document.hidden || S.step === 'review') return; refreshList().catch(function () {}); }, POLL_MS));
      });
    }

    if (host.memberSession()) {
      S.api = makeApi(host);
      var p = host.store('profile'); S.gname = p && p.name || '';
      return start().catch(function (e) { if (alive()) rootEl.innerHTML = shell(errBox(host, e)); });
    }
    // Not signed in: use the code kept on this phone, or ask for one
    var saved = guestRecord(host, id), urlCode = String(params.get('code') || '').toUpperCase();
    eventTitle(host, id).then(function (t) { S.title = t; if (S.gate && alive()) draw(); });
    function askGuest(error) {
      S.gate = '<section class="sc-card"><h2>Southwest member?</h2><p>Sign in with your member email.</p><div class="actions"><a class="btn sc-big" href="/app/signin" data-after-signin>Sign in</a></div></section>' + guestForm(host, { code: urlCode, name: (saved && saved.name) || '', error: error || '' });
      draw();
      var a = rootEl.querySelector('[data-after-signin]'); if (a) a.addEventListener('click', function () { host.store('afterSignIn', location.pathname); });
    }
    if (saved && (!urlCode || urlCode === saved.code)) {
      S.gname = saved.name;
      return useGuest(saved).then(start).catch(function (e) {
        if (!alive()) return;
        if (e.code === 'bad_code') { urlCode = ''; askGuest('That code no longer works. Ask the director for the current one. Your team number and scores stay yours.'); }   // the phone key is kept, so a new code picks up where you left off
        else rootEl.innerHTML = shell(errBox(host, e));
      });
    }
    askGuest('');
    return Promise.resolve();
  }

  /* =====================================================================
     /app/score-code: type the tournament code, no event address needed
     ===================================================================== */
  function codeScreen(host, params) {
    host.setTitle('Tournament code');
    var rootEl = host.view;
    rootEl.innerHTML = head(host, 'Enter scores', 'Without a Southwest account', '/app/my', 'My SWD') + '<div class="sc">' + guestForm(host, { code: String(params.get('code') || '').toUpperCase() }) +
      (host.memberSession() ? '' : '<section class="sc-card"><h2>Southwest member?</h2><p>Sign in instead. Your scores then also appear under My SWD.</p><div class="actions"><a class="btn btn--ghost sc-big" href="/app/signin">Sign in</a></div></section>') + '</div>';
    rootEl.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var v = readGuestForm(ev.target), errEl = rootEl.querySelector('#sc-guest-err');
      if (!v.code || !v.name) { errEl.textContent = !v.code ? 'Type the tournament code.' : 'Type your name or initials.'; return; }
      // The tournament is not known until the code is checked. Check with a throwaway key, then switch to the key this
      // phone already uses for that tournament (if any) so earlier team number and scores stay with this phone.
      var probe = { key: newKey(), code: v.code, name: v.name };
      makeGuestApi(host, probe).setup().then(function (r) {
        var eid = r.cfg.event_id, rec = { key: L.pickGuestKey(guestRecord(host, eid), newKey), code: v.code, name: v.name };
        host.store('guest:' + eid, rec);
        host.go('/app/score/' + eid, true);
      }, function (e) { errEl.textContent = e.message; });
    });
    return Promise.resolve();
  }

  /* =====================================================================
     The director's board
     ===================================================================== */
  function boardScreen(host, params, id) {
    clearTimers();
    host.setTitle('Score board');
    var rootEl = host.view, api = makeApi(host);
    var S = { cfg: null, code: null, title: id, reports: [], resolutions: [], teams: [], guests: [], games: [], game: 1, matchType: '', group: '', copyText: '', sure: '' };
    function alive() { return host.view === rootEl; }
    function shell(inner) { return head(host, 'Score board', S.title, '/app/my', 'My SWD') + '<div class="sc sc--board">' + inner + '</div>'; }
    if (!host.memberSession()) { host.store('afterSignIn', location.pathname); rootEl.innerHTML = head(host, 'Score board', '', '/app/my', 'My SWD') + '<p>Sign in with your director address to continue.</p><div class="actions"><a class="btn btn--wide" href="/app/signin">Sign in</a></div>'; return Promise.resolve(); }

    function nameOf(r) {
      if (r.guestKey) { var g = S.guests.filter(function (x) { return x.key_hash === r.guestKey; })[0]; return ((g && g.name) || 'Visitor') + ' (no account)'; }
      var t = S.teams.filter(function (x) { return x.reporter_id === r.reporter; })[0];
      return t && t.reporter_name ? t.reporter_name : 'Member';
    }
    function load() {
      return api.clearNames().then(function () { return Promise.all([api.allReports(id), api.allResolutions(id), api.allTeams(id), api.allGuests(id), api.codeRow(id).catch(function () { return null; })]).then(function (r) {
        S.teams = r[2] || []; S.guests = r[3] || []; S.code = r[4];
        S.reports = (r[0] || []).map(function (row) { var x = L.fromRow(row); x.guestKey = row.guest_key || ''; x.name = nameOf(x); return x; });
        S.resolutions = (r[1] || []).map(L.resolutionFromRow);
        S.games = L.pairGames(S.reports, S.resolutions);
      }); });
    }
    function seenKey() { return 'scoreSeen:' + id; }
    function setupHtml() {
      var c = S.cfg || { open: false, teams: 16, games: 4, match_types: [] };
      return '<details class="sc-card sc-setup"' + (S.cfg ? '' : ' open') + '><summary>' + (S.cfg ? 'Setup for this tournament' : 'Set up score entry') + '</summary>' +
        '<form data-setup-form>' +
        '<label class="sc-field"><span class="sc-q__t">How many teams?</span><input class="sc-input" name="teams" value="' + host.esc(c.teams) + '" inputmode="numeric" pattern="[0-9]*" maxlength="2"></label>' +
        '<label class="sc-field"><span class="sc-q__t">How many games?</span><input class="sc-input" name="games" value="' + host.esc(c.games) + '" inputmode="numeric" pattern="[0-9]*" maxlength="2"></label>' +
        '<label class="sc-field"><span class="sc-q__t">Kinds of match (optional)</span><span class="muted">Only if a game has more than one match, like Triples, Singles. Separate with commas.</span><input class="sc-input" name="types" value="' + host.esc((c.match_types || []).join(', ')) + '" maxlength="120"></label>' +
        '<p class="sc-status">Skips can send scores: <b>' + (c.open ? 'Yes, it is open' : 'No, it is closed') + '</b></p>' +
        '<div class="actions"><button class="btn sc-big" type="submit">Save setup</button>' +
        '<button class="btn ' + (c.open ? 'btn--ghost' : '') + ' sc-big" type="button" data-toggle-open>' + (c.open ? 'Close score entry' : 'Open score entry') + '</button></div><p class="sc-err" id="sc-setup-err" role="alert"></p></form></details>';
    }
    function codeHtml() {
      var c = S.code;
      var link = c ? location.origin + '/app/score/' + id + '?code=' + c.code : '';
      return '<details class="sc-card sc-setup sc-guests"><summary>Players without a Southwest account</summary>' +
        '<p>Visiting players can send scores with a tournament code, without an account. They give a name or initials and their team number. A score is only confirmed when both teams send the same score.</p>' +
        (c ? '<p class="sc-status">Code: <b class="sc-code">' + host.esc(c.code) + '</b> &middot; ' + (c.enabled ? 'switched on' : 'switched off') + '</p>' : '<p class="sc-status">No code yet.</p>') +
        '<div class="actions">' +
        (c ? '<button class="btn sc-big" type="button" data-code-copy>Copy link</button><button class="btn btn--ghost sc-big" type="button" data-code-toggle>' + (c.enabled ? 'Switch off' : 'Switch on') + '</button><button class="btn btn--ghost sc-big" type="button" data-code-new>' + (S.sure === 'code' ? 'Tap again: old code stops working' : 'Make a new code') + '</button>' : '<button class="btn sc-big" type="button" data-code-new>Make a code</button>') + '</div>' +
        (link ? '<p class="muted">Show or print the code. The link opens the right tournament with the code filled in.</p>' : '') +
        '<h3 class="sc-h3">Who has given a team number</h3>' + claimsHtml() +
        '<div class="actions"><button class="btn btn--ghost sc-big" type="button" data-forget>' + (S.sure === 'forget' ? 'Tap again: remove all guest names' : 'Remove guest names now') + '</button></div>' +
        '<p class="muted">Names (members\u2019 and visitors\u2019) are cleared by themselves the morning after the tournament day. This button clears visitors\u2019 names and phone keys right now. The scores stay.</p></details>';
    }
    function claimsHtml() {
      var rows = [];
      S.teams.forEach(function (t) { rows.push({ team: t.team_id, name: t.reporter_name || 'Member', kind: 'signed in', rm: 'm|' + t.reporter_id }); });
      S.guests.forEach(function (g) { rows.push({ team: g.team_id, name: g.name || 'Visitor', kind: 'no account', rm: 'g|' + g.key_hash }); });
      if (!rows.length) return '<p class="muted">Nobody yet.</p>';
      rows.sort(function (a, b) { return L.compareTeamIds(a.team, b.team); });
      var count = {}; rows.forEach(function (r) { count[r.team] = (count[r.team] || 0) + 1; });
      return '<ul class="sc-claims">' + rows.map(function (r) {
        return '<li><span><b>Team ' + host.esc(r.team) + '</b> ' + host.esc(r.name) + ' <i>(' + r.kind + ')</i>' + (count[r.team] > 1 ? ' <span class="sc-flag">same number twice</span>' : '') + '</span><button class="btn btn--ghost btn--sm" type="button" data-rm="' + host.esc(r.rm) + '" aria-label="Remove team ' + host.esc(r.team) + ' ' + host.esc(r.name) + '">Remove</button></li>';
      }).join('') + '</ul>';
    }
    function summaryHtml() {
      var sum = L.summarize(S.games);
      return '<div class="sc-sum" role="group" aria-label="Summary">' +
        '<div class="sc-tile sc-tile--green">' + statusIcon('green') + '<b>' + sum.green + '</b><span>agree</span></div>' +
        '<div class="sc-tile sc-tile--red">' + statusIcon('red') + '<b>' + sum.red + '</b><span>do not match</span></div>' +
        '<div class="sc-tile sc-tile--grey">' + statusIcon('grey') + '<b>' + sum.grey + '</b><span>waiting</span></div></div>' +
        '<p class="muted">' + plural(S.teams.length + S.guests.length, 'skip has', 'skips have') + ' given a team number.</p>';
    }
    function noticeHtml() {
      var seen = host.store(seenKey()) || 0, ready = L.readyGames(S.games, seen);
      if (!ready.length) return '';
      var bad = ready.filter(function (g) { return g.status === 'conflict'; }).length;
      return '<div class="sc-notice" role="status"><p><b>' + plural(ready.length, 'game has', 'games have') + ' both scores in.</b> ' + (ready.length - bad) + ' agree' + (bad ? ', ' + bad + ' do not match.' : '.') + '</p><button class="btn btn--sm" type="button" data-seen>Got it</button></div>';
    }
    function gameTabsHtml() {
      var n = S.cfg.games, out = [];
      for (var i = 1; i <= n; i++) {
        var gs = S.games.filter(function (g) { return g.game === i; }), red = gs.filter(function (g) { return g.color === 'red'; }).length;
        out.push('<button type="button" class="sc-tab" data-game="' + i + '" aria-pressed="' + (S.game === i) + '">Game ' + i + (red ? '<span class="sc-dot" aria-label="' + red + ' to check"></span>' : '') + '</button>');
      }
      var types = S.cfg.match_types || [];
      return '<div class="sc-tabs" role="group" aria-label="Game">' + out.join('') + '</div>' +
        (types.length ? '<div class="sc-tabs" role="group" aria-label="Kind of match">' + types.map(function (t) { return '<button type="button" class="sc-tab" data-mt="' + host.esc(t) + '" aria-pressed="' + (S.matchType === t) + '">' + host.esc(t) + '</button>'; }).join('') + '</div>' : '');
    }
    function names(list) { return list.map(function (r) { return host.esc(r.name); }).filter(function (x, i, a) { return x && a.indexOf(x) === i; }).join(' and ') || 'a skip'; }
    function changeForm(g, i) {
      return '<details class="sc-change"><summary>Change this score</summary><form class="sc-type" data-type="' + i + '"><label>Team ' + host.esc(g.a) + '<input class="sc-input sc-input--s" name="ta" inputmode="numeric" pattern="[0-9]*" maxlength="2"></label><label>Team ' + host.esc(g.b) + '<input class="sc-input sc-input--s" name="tb" inputmode="numeric" pattern="[0-9]*" maxlength="2"></label><button class="btn sc-big" type="submit">Use this score</button></form></details>';
    }
    function who(list) { var n = names(list); return list.length ? ' (' + n + ')' : ''; }
    function gameRow(g, i) {
      var word = g.status === 'confirmed' ? 'Agreed' : g.status === 'resolved' ? 'Fixed by you' : g.status === 'conflict' ? 'Scores do not match' : 'Waiting';
      var scoreLine = g.scoreA != null ? '<b>' + g.scoreA + '</b> <i>to</i> <b>' + g.scoreB + '</b>' : '<i>no score yet</i>';
      var win = g.outcome === 'tie' ? 'A draw' : g.winnerTeam ? 'Team ' + host.esc(g.winnerTeam) + ' wins' : '';
      var detail = '';
      if (g.status === 'conflict') {
        var opts = [];
        if (g.reportA) opts.push({ label: 'Team ' + g.a + ' says' + who(g.reportsA), a: g.reportA.forScore, b: g.reportA.againstScore });
        if (g.reportB) opts.push({ label: 'Team ' + g.b + ' says' + who(g.reportsB), a: g.reportB.againstScore, b: g.reportB.forScore });
        detail = '<p class="muted">' + host.esc(g.reason) + ' Pick the right score, or type it.</p><div class="sc-opts">' +
          opts.map(function (o) { return '<button type="button" class="btn btn--ghost sc-opt" data-use="' + i + '|' + o.a + '|' + o.b + '"><span>' + o.label + '</span> Team ' + g.a + ' <b>' + o.a + '</b> to <b>' + o.b + '</b> Team ' + g.b + '</button>'; }).join('') + '</div>' +
          '<form class="sc-type" data-type="' + i + '"><label>Team ' + host.esc(g.a) + '<input class="sc-input sc-input--s" name="ta" inputmode="numeric" pattern="[0-9]*" maxlength="2"></label><label>Team ' + host.esc(g.b) + '<input class="sc-input sc-input--s" name="tb" inputmode="numeric" pattern="[0-9]*" maxlength="2"></label><button class="btn sc-big" type="submit">Use this score</button></form>';
      } else if (g.status === 'waiting') {
        var side = g.reportA ? g.a : g.b, miss = g.reportA ? g.b : g.a, rep = g.reportA || g.reportB;
        detail = '<p class="muted">Team ' + host.esc(side) + who(g.reportA ? g.reportsA : g.reportsB) + ' sent ' + rep.forScore + ' to ' + rep.againstScore + '. Waiting for team ' + host.esc(miss) + '.</p>' +
          g.notes.map(function (n) { return '<p class="sc-hint">' + host.icon('alert', 'i--sm') + host.esc(n) + ' Check the team numbers.</p>'; }).join('');
      } else if (g.status === 'resolved') {
        detail = '<p class="muted">You chose this score. Skips cannot change it.</p>' + changeForm(g, i);
      } else {
        detail = '<p class="muted">Sent by ' + names(g.reportsA.concat(g.reportsB)) + '. Skips cannot change it.</p>' + changeForm(g, i);
      }
      return '<li class="sc-game sc-game--' + g.color + '"><div class="sc-game__top"><span class="sc-game__name">Team ' + host.esc(g.a) + ' &amp; team ' + host.esc(g.b) + '</span>' + badge(host, g.color, word) + '</div>' +
        '<p class="sc-game__score">' + scoreLine + (win ? ' <span class="sc-win">' + win + '</span>' : '') + '</p>' + detail + '</li>';
    }
    function listHtml() {
      var rows = S.games.filter(function (g) { return g.game === S.game && g.matchType === S.matchType; });
      var order = { red: 0, grey: 1, green: 2 };
      rows.sort(function (a, b) { return (order[a.color] - order[b.color]) || L.compareTeamIds(a.a, b.a); });
      // index into S.games so buttons can find the game again after a refresh
      return rows.length ? '<ul class="sc-games">' + rows.map(function (g) { return gameRow(g, S.games.indexOf(g)); }).join('') + '</ul>' : '<p class="muted">No scores yet for this game.</p>';
    }
    function copyHtml() {
      var groups = L.groupsIn(S.games.filter(function (g) { return g.game === S.game && g.matchType === S.matchType; }));
      if (groups.length < 1) groups = [''];
      if (groups.indexOf(S.group) < 0) S.group = groups[0];
      var out = L.copyScores(S.games, { game: S.game, matchType: S.matchType, group: S.group, teams: S.group ? 0 : S.cfg.teams });
      S.copyText = out.text;
      return '<section class="sc-card sc-copy"><h2>Copy scores</h2>' +
        (groups.length > 1 ? '<div class="sc-tabs" role="group" aria-label="Which numbering">' + groups.map(function (g) { return '<button type="button" class="sc-tab" data-group="' + host.esc(g) + '" aria-pressed="' + (S.group === g) + '">' + (g ? 'Teams ending ' + host.esc(g) : 'Plain numbers') + '</button>'; }).join('') + '</div>' : '') +
        '<p>Game ' + S.game + (S.matchType ? ', ' + host.esc(S.matchType) : '') + ': ' + plural(out.copied, 'team has', 'teams have') + ' a result that agrees.' +
        (out.missing.length ? ' Not included yet: team ' + out.missing.slice(0, 12).map(host.esc).join(', team ') + (out.missing.length > 12 ? ' and more' : '') + '.' : '') + '</p>' +
        '<p class="muted">Copies two columns, Pts for then Pts vs, one row per team starting at team 1. In the scoresheet, tap the Pts for cell of team 1 for this game, then paste.</p>' +
        '<div class="actions"><button class="btn sc-big" type="button" data-copy' + (out.copied ? '' : ' disabled') + '>Copy scores</button></div>' +
        (out.clashes.length ? '<p class="sc-err" role="alert">Team ' + out.clashes.map(host.esc).join(', team ') + ' is in two agreed games. Left blank.</p>' : '') +
        '</section>';
    }
    function bodyHtml() {
      return summaryHtml() + '<div id="sc-notice">' + noticeHtml() + '</div>' + gameTabsHtml() + '<div id="sc-list">' + listHtml() + '</div><div id="sc-copy">' + copyHtml() + '</div>';
    }
    function draw() {
      if (!alive()) return;
      if (!S.cfg) { rootEl.innerHTML = shell('<p>Score entry is not set up for this tournament yet.</p>' + setupHtml()); return; }
      rootEl.innerHTML = shell('<p class="sc-status">Skips can send scores: <b>' + (S.cfg.open ? 'Yes, it is open' : 'No, it is closed') + '</b></p><div id="sc-body">' + bodyHtml() + '</div>' + setupHtml() + '<div id="sc-guests">' + codeHtml() + '</div>');
    }
    // New reports and conflicts appear without reloading. Started once the board has a tournament to show (including
    // right after the director sets one up); stops by itself when the screen is left.
    function startPolling() {
      if (S.polling || !S.cfg) return;
      S.polling = true;
      timers.push(setInterval(function () {
        if (!alive()) { clearTimers(); return; }
        if (document.hidden) return;
        // never redraw while the director is typing a score
        var typing = Array.prototype.some.call(rootEl.querySelectorAll('.sc-type input'), function (i) { return i.value; });
        if (typing) return;
        load().then(function () { if (alive()) redrawBody(); }, function () {});
      }, POLL_MS));
    }
    function redrawBody() { var el = rootEl.querySelector('#sc-body'); if (el) el.innerHTML = bodyHtml(); }
    function redrawGuests() { var el = rootEl.querySelector('#sc-guests'); var open = el && el.querySelector('details') && el.querySelector('details').open; if (el) { el.innerHTML = codeHtml(); if (open) el.querySelector('details').open = true; } }
    function readSetup(form) {
      var teams = Number(form.elements.teams.value), games = Number(form.elements.games.value);
      var types = form.elements.types.value.split(',').map(L.normalizeMatchType).filter(Boolean).filter(function (t, i, a) { return a.indexOf(t) === i; });
      var err = '';
      if (!(teams >= 2 && teams <= 60)) err = 'Teams: type a number from 2 to 60.';
      else if (!(games >= 1 && games <= 12)) err = 'Games: type a number from 1 to 12.';
      else if (types.length > 8 || types.some(function (t) { return t.length > 30; })) err = 'Use up to 8 kinds of match, each a short name.';
      return { teams: teams, games: games, matchTypes: types, err: err };
    }
    function saveSetup(open, form) {
      var c = readSetup(form), errEl = rootEl.querySelector('#sc-setup-err');
      if (c.err) { errEl.textContent = c.err; return; }
      c.open = open;
      api.saveSetup(id, c).then(function () { return api.config(id); }).then(function (cfg) {
        S.cfg = cfg; if (S.game > cfg.games) S.game = 1; if (cfg.match_types.length && cfg.match_types.indexOf(S.matchType) < 0) S.matchType = cfg.match_types[0]; if (!cfg.match_types.length) S.matchType = '';
        host.toast(open ? 'Saved. Score entry is open' : 'Saved'); return load();
      }).then(function () { draw(); startPolling(); }, function (e) { errEl.textContent = 'Could not save. ' + (e.message || ''); });
    }
    function afterChange(msg) { return load().then(function () { host.toast(msg); redrawBody(); redrawGuests(); }, function (e) { host.toast('Could not update', e.message); }); }
    function twice(what, fn) {   // a risky button needs two taps
      if (S.sure !== what) { S.sure = what; redrawGuests(); setTimeout(function () { if (S.sure === what) { S.sure = ''; if (alive()) redrawGuests(); } }, 4000); return; }
      S.sure = ''; fn();
    }

    rootEl.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var f = ev.target;
      if (f.hasAttribute('data-setup-form')) { saveSetup(S.cfg ? S.cfg.open : false, f); return; }
      if (f.hasAttribute('data-type')) {
        var g = S.games[Number(f.getAttribute('data-type'))], a = L.parseScore(f.elements.ta.value), b = L.parseScore(f.elements.tb.value);
        if (!g || a == null || b == null) { host.toast('Type both scores', 'Whole numbers from 0 to 99.'); return; }
        api.resolve(id, g, a, b).then(function () { return afterChange('Score saved'); }, function (e) { host.toast('Could not save', e.message); });
      }
    });
    rootEl.addEventListener('click', function (ev) {
      var b = ev.target.closest && ev.target.closest('button'); if (!b) return;
      if (b.hasAttribute('data-game')) { S.game = Number(b.getAttribute('data-game')); redrawBody(); return; }
      if (b.hasAttribute('data-mt')) { S.matchType = b.getAttribute('data-mt'); redrawBody(); return; }
      if (b.hasAttribute('data-group')) { S.group = b.getAttribute('data-group'); redrawBody(); return; }
      if (b.hasAttribute('data-seen')) { var m = 0; S.games.forEach(function (g) { if (g.bothIn && g.readyAt > m) m = g.readyAt; }); host.store(seenKey(), m); var n = rootEl.querySelector('#sc-notice'); if (n) n.innerHTML = ''; return; }
      if (b.hasAttribute('data-toggle-open')) { saveSetup(!(S.cfg && S.cfg.open), rootEl.querySelector('[data-setup-form]')); return; }
      if (b.hasAttribute('data-use')) {
        var p = b.getAttribute('data-use').split('|'), g = S.games[Number(p[0])];
        api.resolve(id, g, Number(p[1]), Number(p[2])).then(function () { return afterChange('Score saved'); }, function (e) { host.toast('Could not save', e.message); });
        return;
      }
      if (b.hasAttribute('data-copy')) {
        copyText(S.copyText).then(function () { host.toast('Copied', 'Now paste into the scoresheet.'); }, function () { host.toast('Could not copy', 'Select the text and copy it by hand.'); });
        return;
      }
      if (b.hasAttribute('data-code-copy')) { copyText(location.origin + '/app/score/' + id + '?code=' + S.code.code).then(function () { host.toast('Link copied'); }, function () { host.toast('Could not copy'); }); return; }
      if (b.hasAttribute('data-code-toggle')) { api.setCode(id, !S.code.enabled, false).then(function () { return afterChange(S.code.enabled ? 'Code switched off' : 'Code switched on'); }, function (e) { host.toast('Could not change', e.message); }); return; }
      if (b.hasAttribute('data-code-new')) {
        var run = function () { api.setCode(id, true, true).then(function () { return afterChange('New code made'); }, function (e) { host.toast('Could not make a code', e.message); }); };
        if (S.code) twice('code', run); else run();
        return;
      }
      if (b.hasAttribute('data-forget')) { twice('forget', function () { api.forgetGuests(id).then(function () { return afterChange('Guest names removed'); }, function (e) { host.toast('Could not remove', e.message); }); }); return; }
      if (b.hasAttribute('data-rm')) {
        var q = b.getAttribute('data-rm').split('|'), call = q[0] === 'm' ? api.removeClaim(id, q[1]) : api.removeGuest(id, q[1]);
        call.then(function () { return afterChange('Removed'); }, function (e) { host.toast('Could not remove', e.message); });
      }
    });

    return api.isDirector().then(function (ok) {
      if (!alive()) return;
      if (!ok) { rootEl.innerHTML = shell('<p>This page is for tournament directors.</p>'); return; }
      return Promise.all([api.config(id), eventTitle(host, id)]).then(function (r) {
        S.cfg = r[0]; S.title = r[1];
        if (S.cfg) { S.matchType = (S.cfg.match_types || [])[0] || ''; return load(); }
      }).then(function () {
        draw();
        startPolling();
      });
    }).catch(function (e) { if (alive()) rootEl.innerHTML = shell(errBox(host, e)); });
  }

  /* =====================================================================
     A section on My SWD: links to the tournaments that are open
     ===================================================================== */
  function mySection(host, el) {
    if (!el) return Promise.resolve();
    var rootEl = host.view;
    if (!host.memberSession()) {   // no account: only the way in with a code
      el.innerHTML = '<section class="block"><h2>Scores</h2><ul class="list list--plain"><li><a class="rcard" href="/app/score-code"><span class="rcard__body"><span class="rcard__title">Enter scores with a tournament code</span><span class="rcard__meta">For skips without a Southwest account</span></span></a></li></ul></section>';
      return Promise.resolve();
    }
    var api = makeApi(host);
    return Promise.all([api.openEvents().catch(function () { return []; }), api.isDirector(), eventList(host)]).then(function (r) {
      if (host.view !== rootEl) return;
      var open = r[0] || [], isDir = r[1] && !host.directorHub, evs = r[2], titleOf = function (eid) { var e = evs.filter(function (x) { return x.id === eid; })[0]; return e ? e.title : eid; };
      if (!open.length && !isDir) return;
      var h = '<section class="block"><h2>Scores</h2><ul class="list list--plain">';
      open.forEach(function (o) {
        h += '<li><a class="rcard" href="/app/score/' + host.esc(o.event_id) + '"><span class="rcard__body"><span class="rcard__title">Enter scores</span><span class="rcard__meta">' + host.esc(titleOf(o.event_id)) + '</span></span></a></li>';
        if (isDir) h += '<li><a class="rcard" href="/app/score/' + host.esc(o.event_id) + '/board"><span class="rcard__body"><span class="rcard__title">Score board</span><span class="rcard__meta">' + host.esc(titleOf(o.event_id)) + ' (director)</span></span></a></li>';
      });
      h += '</ul>';
      if (isDir) {
        h += '<div class="sc-pickev"><label class="sc-q__t" for="sc-ev">Director: set up another tournament</label><select id="sc-ev" class="sc-input">' +
          evs.map(function (e) { return '<option value="' + host.esc(e.id) + '">' + host.esc(e.title) + '</option>'; }).join('') + '</select>' +
          '<a class="btn btn--ghost" id="sc-ev-go" href="#">Open the board</a></div>';
      }
      el.innerHTML = h + '</section>';
      var go = el.querySelector('#sc-ev-go');
      if (go) go.addEventListener('click', function (ev) { ev.preventDefault(); host.go('/app/score/' + el.querySelector('#sc-ev').value + '/board'); });
    }).catch(function () {});
  }

  root.SWDScoreUI = {
    cssHref: '/assets/app/score-entry.css',
    prepare: function () { return loadCss('/assets/app/score-entry.css'); },
    skipScreen: skipScreen, boardScreen: boardScreen, codeScreen: codeScreen, mySection: mySection,
    _test: { makeGuestApi: makeGuestApi }   // used by tests/score-entry-screens.test.js
  };
})(this);
