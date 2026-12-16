/* ============================================================
   event-editor.js - the director's screens for changing a
   tournament themselves: a list, one form per tournament, and
   "Start next year as a copy".

   Loaded on demand by app.js, and only when the EDIT_ON flag in
   app.js is true (it is false until Giulia turns it on). Needs
   event-editor-logic.js first (the rules) and the helpers app.js
   hands over in `host` (sign-in, database requests, toast, ...).

   Addresses:  /app/edit                    the list (directors only)
               /app/edit/<id>               the form for one tournament
               /app/edit/<id>/copy          start next year as a copy
               /app/edit-new                a brand new tournament
   Data:       member-platform/supabase/0021_event_editor.sql (table event_overrides)
   Words: short and plain on purpose; many directors are older. Every value a director typed is escaped before it is drawn.
   ============================================================ */
(function (root) {
  'use strict';
  var L = root.SWDEventEdit;

  function enc(s) { return encodeURIComponent(s); }
  function slug(s) { return String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); }
  function loadCss(href) {
    return new Promise(function (resolve) {
      if (document.querySelector('link[data-ee]')) return resolve();
      var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; l.setAttribute('data-ee', '1');
      l.onload = l.onerror = function () { resolve(); };
      document.head.appendChild(l);
      setTimeout(resolve, 1500);
    });
  }
  // What went wrong, in words a director can act on
  function words(e) {
    var m = String((e && e.message) || ''), st = e && e.status;
    if (st === 401) return 'Please sign in again.';
    if (st === 403 || /row-level security|permission denied/i.test(m)) return 'Only tournament directors can save changes. Ask Giulia to add your sign-in email.';
    if (st === 404 || /does not exist|schema cache|relation/i.test(m)) return 'The tournament editor has not been switched on yet.';
    if (st === 409 || (e && e.conflict) || /duplicate|unique/i.test(m)) return 'Someone else changed this tournament after you opened it. Nothing of theirs was replaced and nothing was saved. Press “Load their changes”, then make your change again.';
    if (/check constraint|violates|cannot change what kind/i.test(m)) return 'One of the boxes was not accepted. Please check each box and try again.';
    if (e && (e.name === 'TypeError' || /failed to fetch|network|load failed/i.test(m))) return 'No signal. What you typed is still here. Try Save again when you have signal.';
    return 'That did not work. Please try again in a moment.';
  }
  // A fresh sign-in token for every write. A form left open for an hour holds an old token; freshToken() renews it from the
  // refresh token, so Save still works and nothing typed is lost.
  function writeToken(host) {
    return host.freshToken().then(function (tok) {
      if (!tok) { var e = new Error('signed out'); e.status = 401; throw e; }
      return tok;
    });
  }
  function conflictError() { var e = new Error('changed by someone else'); e.status = 409; e.conflict = true; return e; }
  // Change or remove an existing row only if nobody else has touched it since this screen read it (the database stamps updated_at on
  // every write). If nothing matched, find out why: someone else changed or removed it (a conflict), or this person is not allowed.
  function guardedWrite(host, method, id, row, body, tok) {
    var q = 'event_overrides?event_id=eq.' + enc(id) + (row && row.updated_at ? '&updated_at=eq.' + enc(row.updated_at) : '');
    return host.restReq(method, q, body, tok, 'return=representation').then(function (res) {
      if (res && res.length) return res;
      return host.restReq('GET', 'event_overrides?select=updated_at&event_id=eq.' + enc(id), null, tok).then(function (cur) {
        if (!cur || !cur.length || (row && row.updated_at && cur[0].updated_at !== row.updated_at)) throw conflictError();
        var e = new Error('row-level security'); e.status = 403; throw e;
      });
    });
  }
  function errBox(host, e) { return '<div class="note" role="alert"><b>That did not work.</b>' + host.esc(words(e)) + '</div>'; }

  /* ---------------- reading: the file, plus the database rows ---------------- */
  function load(host) {
    return host.freshToken().then(function (tok) {
      if (!tok) { var e = new Error('signed out'); e.status = 401; throw e; }
      return Promise.all([
        host.getJSON('/events-data.json'),
        host.restReq('GET', 'event_overrides?select=event_id,is_new,hidden,copied_from,fields,updated_at,updated_by&order=event_id', null, tok),
        host.memberRpc('is_link_admin').then(function (ok) { return ok === true; }, function () { return false; })
      ]).then(function (r) {
        var base = ((r[0] && r[0].events) || []).filter(function (e) { return e && e.id && !/^paypal-test/.test(e.id); });
        var rows = Array.isArray(r[1]) ? r[1] : [];
        var merged = L.mergeOverrides({ events: base }, rows, { includeHidden: true }).events;
        return { tok: tok, director: r[2], base: base, rows: rows, merged: merged };
      });
    });
  }
  function rowOf(S, id) { return S.rows.filter(function (r) { return r.event_id === id; })[0] || null; }
  function baseOf(S, id) { return S.base.filter(function (e) { return e.id === id; })[0] || null; }
  function mergedOf(S, id) { return S.merged.filter(function (e) { return e.id === id; })[0] || null; }
  // A tournament a director created in the app can later appear in events-data.json with the same id. The file then wins:
  // the database row (is_new) is ignored on the pages, so editing it would change nothing members see.
  function ignoredNewRow(S, r) { return !!(r && r.is_new && baseOf(S, r.event_id)); }
  function isPast(host, e) { var d = host.parseDates(e.date); return !!(d && d.end < host.todayISO()); }

  // The page every screen starts from: signed in, and a director
  function gate(host, title, run) {
    var rootEl = host.view;
    function shellOnly(inner) { return host.backLink('/app/my', 'My SWD') + '<div class="intro"><h1>' + host.esc(title) + '</h1></div>' + inner; }
    if (!host.memberSession()) {
      host.store('afterSignIn', location.pathname);
      rootEl.innerHTML = shellOnly('<p>Sign in with your director address to continue.</p><div class="actions"><a class="btn btn--wide" href="/app/signin">Sign in</a></div>');
      return Promise.resolve();
    }
    return load(host).then(function (S) {
      if (rootEl !== host.view) return;
      if (!S.director) { rootEl.innerHTML = shellOnly('<p>This page is for tournament directors.</p>'); return; }
      return run(S, rootEl);
    }).catch(function (e) { if (rootEl === host.view) rootEl.innerHTML = shellOnly(errBox(host, e)); });
  }

  /* =====================================================================
     The list
     ===================================================================== */
  function listScreen(host) {
    host.setTitle('Edit tournaments');
    return gate(host, 'Edit tournaments', function (S, rootEl) {
      var esc = host.esc, today = host.todayISO();
      function tags(e) {
        var r = rowOf(S, e.id), t = [];
        if (ignoredNewRow(S, r)) r = null;   // an ignored draft is not a change members can see
        if (r && r.hidden) t.push('Draft: members cannot see it yet');
        else if (r && r.is_new) t.push('New');
        else if (r) t.push('Changed by a director');
        return t;
      }
      function row(e, past) {
        var t = tags(e), yr = L.eventYear(e);
        return '<li class="ee-row"><a class="ee-row__main" href="/app/edit/' + esc(e.id) + (past ? '?old=1' : '') + '"><b>' + esc(e.title || e.id) + '</b>' +
          '<small>' + esc(e.date || 'Date to come') + '</small>' + (t.length ? '<span class="ee-tag">' + t.map(esc).join(' · ') + '</span>' : '') + '</a>' +
          (past && yr ? '<a class="btn btn--wide ee-copybtn" href="/app/edit/' + esc(e.id) + '/copy">Start ' + (yr + 1) + ' as a copy</a>' : '') + '</li>';
      }
      var upcoming = [], past = [], drafts = [];
      S.merged.forEach(function (e) {
        var r = rowOf(S, e.id);
        if (r && r.hidden) drafts.push(e); else if (isPast(host, e)) past.push(e); else upcoming.push(e);
      });
      function byDate(a, b) { var x = host.parseDates(a.date), y = host.parseDates(b.date); return (x ? x.start : '9') < (y ? y.start : '9') ? -1 : 1; }
      upcoming.sort(byDate); drafts.sort(byDate); past.sort(function (a, b) { return byDate(b, a); });
      var h = host.backLink('/app/my', 'My SWD') + '<div class="intro"><h1>Edit tournaments</h1><p class="muted">Change a tournament here. Members see your change the next time they open the app.</p></div><div class="ee">' +
        '<a class="btn btn--wide ee-big" href="/app/edit-new">Add a new tournament</a>';
      if (drafts.length) h += '<section class="ee-sec"><h2>Your drafts</h2><p class="muted">Only directors can see these until you choose to show them.</p><ul class="ee-list">' + drafts.map(function (e) { return row(e, false); }).join('') + '</ul></section>';
      h += '<section class="ee-sec"><h2>Coming up</h2>' + (upcoming.length ? '<ul class="ee-list">' + upcoming.map(function (e) { return row(e, false); }).join('') + '</ul>' : '<p class="muted">No tournaments coming up. Start a new year from a past tournament below.</p>') + '</section>';
      if (past.length) h += '<section class="ee-sec"><details class="ee-past"' + (upcoming.length ? '' : ' open') + '><summary><h2>Past tournaments (' + past.length + ')</h2></summary><p class="muted">To plan next year, tap “Start next year as a copy”. The old tournament stays exactly as it is.</p><ul class="ee-list">' + past.map(function (e) { return row(e, true); }).join('') + '</ul></details></section>';
      rootEl.innerHTML = h + '</div>';
      return undefined;
    });
  }

  /* =====================================================================
     Start next year as a copy
     ===================================================================== */
  function copyScreen(host, params, id) {
    host.setTitle('Start next year');
    return gate(host, 'Start next year', function (S, rootEl) {
      var esc = host.esc, src = mergedOf(S, id);
      if (!src) { rootEl.innerHTML = host.backLink('/app/edit', 'Edit tournaments') + host.state('empty', 'Tournament not found', 'It may have been removed.', '<a class="btn" href="/app/edit">Back to the list</a>'); return; }
      var yr = L.eventYear(src), choices = yr ? [yr + 1, yr + 2] : [new Date().getFullYear() + 1], year = choices[0];
      function newId() { return L.idForYear(src.id, year); }
      function exists() { return S.merged.some(function (e) { return e.id === newId(); }) || S.rows.some(function (r) { return r.event_id === newId(); }); }
      function draw(msg) {
        var c = L.copyForNextYear(src, year);
        rootEl.innerHTML = host.backLink('/app/edit', 'Edit tournaments') + '<div class="intro"><h1>Start ' + year + ' as a copy</h1><p class="muted">From: ' + esc(src.title) + '</p></div><div class="ee">' +
          (choices.length > 1 ? '<div class="ee-q"><span class="ee-q__t">Which year?</span><div class="ee-pick">' + choices.map(function (y) { return '<button type="button" class="ee-pickbtn" data-ee-year="' + y + '" aria-pressed="' + (y === year) + '">' + y + '</button>'; }).join('') + '</div></div>' : '') +
          '<div class="ee-card"><p class="ee-card__k">The new tournament will be called</p><p class="ee-card__v">' + esc(c.fields.title) + '</p></div>' +
          '<div class="ee-card"><p><b>Copied from last year:</b> the name, the kind of game, the club, the contact, the fee, the rules and the schedule.</p>' +
          '<p><b>Left empty for you to fill in:</b> the date, the deadline, the flyer and any notice.</p>' +
          '<p><b>Entries start closed</b>, and the copy starts as a draft that only directors can see. Last year’s tournament is not changed.</p></div>' +
          (msg ? '<div class="note" role="alert"><b>Cannot make the copy.</b>' + msg + '</div>' : '') +
          '<div class="actions"><button class="btn btn--wide ee-big" type="button" data-ee-make>Make the copy</button><a class="btn btn--ghost btn--wide ee-big" href="/app/edit">Cancel</a></div></div>';
      }
      draw(exists() ? 'A tournament with this year already exists. <a class="textlink" href="/app/edit/' + esc(newId()) + '">Open it</a> instead.' : '');
      rootEl.addEventListener('click', function (ev) {
        var y = ev.target.closest('[data-ee-year]');
        if (y) { year = +y.getAttribute('data-ee-year'); draw(exists() ? 'A tournament with this year already exists. <a class="textlink" href="/app/edit/' + esc(newId()) + '">Open it</a> instead.' : ''); return; }
        var b = ev.target.closest('[data-ee-make]'); if (!b) return;
        if (exists()) { draw('A tournament with this year already exists. <a class="textlink" href="/app/edit/' + esc(newId()) + '">Open it</a> instead.'); return; }
        var c = L.copyForNextYear(src, year), v = L.validateFields(c.fields, { isNew: true });
        if (!v.ok) { draw('Something in last year’s entry could not be copied. Start a new tournament instead and type it in.'); return; }
        b.disabled = true;
        writeToken(host).then(function (tok) {
          return host.restReq('POST', 'event_overrides', { event_id: c.id, is_new: true, hidden: true, copied_from: src.id, fields: v.clean }, tok, 'return=minimal');
        }).then(function () {
          host.refreshEvents(); host.toast('Copy made', 'Now fill in the date and the flyer.'); host.go('/app/edit/' + c.id);
        }, function (e) { b.disabled = false; draw(esc(words(e))); });
      });
    });
  }

  /* =====================================================================
     The form for one tournament
     ===================================================================== */
  function formScreen(host, params, id) {
    host.setTitle(id ? 'Edit tournament' : 'New tournament');
    return gate(host, id ? 'Edit tournament' : 'New tournament', function (S, rootEl) {
      var esc = host.esc, baseEv = id ? baseOf(S, id) : null, row = id ? rowOf(S, id) : null, isNew, ev;
      if (!id) { isNew = true; ev = L.skeletonEvent(''); ev.entriesStatus = 'closed'; }
      else if (baseEv) { isNew = false; ev = mergedOf(S, id); }
      else if (row && row.is_new) { isNew = true; ev = L.applyFields(L.skeletonEvent(id), L.sanitizeFields(row.fields)); }
      else { rootEl.innerHTML = host.backLink('/app/edit', 'Edit tournaments') + host.state('empty', 'Tournament not found', 'It may have been removed.', '<a class="btn" href="/app/edit">Back to the list</a>'); return; }
      if (id && !isNew && isPast(host, ev) && !params.get('old')) {
        var yr = L.eventYear(ev);
        rootEl.innerHTML = host.backLink('/app/edit', 'Edit tournaments') + '<div class="intro"><h1>' + esc(ev.title) + '</h1><p class="muted">' + esc(ev.date || '') + '</p></div><div class="ee">' +
          '<div class="note" role="note"><b>This tournament is over.</b>Changing it changes last year’s page. To plan the next one, start a copy instead.</div>' +
          (yr ? '<a class="btn btn--wide ee-big" href="/app/edit/' + esc(id) + '/copy">Start ' + (yr + 1) + ' as a copy</a>' : '') +
          '<a class="btn btn--ghost btn--wide ee-big" href="/app/edit/' + esc(id) + '?old=1">I need to fix a mistake in this old entry</a></div>';
        return;
      }
      var F = L.formValues(ev), hidden = isNew ? (row ? row.hidden : true) : false, errs = {}, saving = false, lastAuto = '';
      var oldYear = row && row.copied_from ? L.yearOfId(row.copied_from) : 0;
      var BOWLS = ['2', '3', '4'], bowls = (/\b([234])[- ]bowls?\b/i.exec(F.formatDetails) || [])[1] || '';

      function get(path) { var p = path.split('.'); return p.length === 2 ? F[p[0]][p[1]] : F[path]; }
      function set(path, v) { var p = path.split('.'); if (p.length === 2) F[p[0]][p[1]] = v; else F[path] = v; }
      function input(path, label, hint, o) {
        o = o || {};
        var v = get(path), idf = 'ee-' + path.replace('.', '-'), e = errs[path];
        if (Array.isArray(v)) v = v.join('\n');   // rules and schedule: one line each
        return '<div class="ee-field"><label class="ee-q__t" for="' + idf + '">' + esc(label) + '</label>' + (hint ? '<span class="muted ee-hint" id="' + idf + '-h">' + esc(hint) + '</span>' : '') +
          (o.area ? '<textarea class="ee-input ee-input--area" id="' + idf + '" rows="' + (o.rows || 4) + '" data-ee-f="' + path + '"' + (e ? ' aria-invalid="true"' : '') + (hint ? ' aria-describedby="' + idf + '-h"' : '') + '>' + esc(v) + '</textarea>'
            : '<input class="ee-input" id="' + idf + '" type="' + (o.type || 'text') + '" ' + (o.mode ? 'inputmode="' + o.mode + '" ' : '') + 'autocomplete="off" data-ee-f="' + path + '" value="' + esc(v) + '"' + (o.ph ? ' placeholder="' + esc(o.ph) + '"' : '') + (e ? ' aria-invalid="true"' : '') + (hint ? ' aria-describedby="' + idf + '-h"' : '') + '>') +
          (o.date ? '<label class="ee-datepick"><span>Or pick the date</span><input type="date" data-ee-pickdate="' + o.date + '" aria-label="Pick the date for ' + esc(label) + '"></label>' : '') +
          '<span class="ee-err" data-ee-err="' + path + '" role="alert">' + esc(e || '') + '</span></div>';
      }
      function pick(name, label, options, current, hint) {
        return '<div class="ee-q" role="group" aria-label="' + esc(label) + '"><span class="ee-q__t">' + esc(label) + '</span>' + (hint ? '<span class="muted ee-hint">' + esc(hint) + '</span>' : '') +
          '<div class="ee-pick">' + options.map(function (o) { return '<button type="button" class="ee-pickbtn" data-ee-pick="' + name + ':' + esc(o[0]) + '" aria-pressed="' + (o[0] === current) + '">' + esc(o[1]) + '</button>'; }).join('') + '</div>' +
          '<span class="ee-err" data-ee-err="' + name + '" role="alert">' + esc(errs[name] || '') + '</span></div>';
      }
      function stale(list) {
        var n = L.staleYearLines(list, oldYear); if (!n.length) return '';
        return '<p class="ee-stale" role="note">Check ' + (n.length === 1 ? 'line ' + (n[0] + 1) : 'lines ' + n.map(function (i) { return i + 1; }).join(', ')) + ': still ' + (n.length === 1 ? 'mentions' : 'mention') + ' ' + oldYear + '.</p>';
      }
      function sections() {
        var s = {};
        s.entries = '<section class="ee-sec"><h2>Entries</h2>' +
          pick('status', 'Are entries open?', [['open', 'Open'], ['closed', 'Closed'], ['auto', 'Automatic']], F.entriesStatus, '“Automatic” follows the deadline.') +
          input('fee', 'Entry fee', 'For example: $60/team', {}) +
          input('deadline', 'Entry deadline', 'For example: Entry deadline: April 20, 2027', { date: 'deadline' }) + '</section>';
        s.flyer = '<section class="ee-sec"><h2>Flyer</h2>' + input('flyerUrl', 'Flyer link', 'Paste a link from Google Drive, Google Docs or the Division website. In Google Drive, share it as “Anyone with the link”.', { type: 'url', mode: 'url', ph: 'https://' }) +
          '<a class="textlink ee-test" href="#" data-ee-test-flyer>Test the link (opens in a new tab)</a></section>';
        s.game = '<section class="ee-sec"><h2>The game</h2>' +
          pick('format', 'Kind of game', L.FORMATS.map(function (f) { return [f, L.FORMAT_LABEL[f]]; }), F.format) +
          pick('bowls', 'Bowls each', BOWLS.map(function (b) { return [b, b + ' bowls']; }), bowls, 'This fills in the line below. You can change that line.') +
          input('formatDetails', 'Game details', 'For example: Triples, 2 bowls each', { area: true, rows: 3 }) + '</section>';
        s.where = '<section class="ee-sec"><h2>Name, date and place</h2>' +
          input('title', 'Name of the tournament', '', {}) + input('subtitle', 'Short line under the name (optional)', '', {}) +
          input('date', 'Date', 'For example: Saturday, May 1, 2027', { date: 'date' }) + input('time', 'Time', 'For example: 8:00 AM – 5:00 PM', {}) +
          input('club.name', 'Club', '', {}) + input('club.address', 'Club address', '', {}) + input('club.phone', 'Club phone', '', { type: 'tel', mode: 'tel' }) + '</section>';
        s.notice = '<section class="ee-sec"><h2>Notice banner</h2><p class="muted">Use this for a change members must not miss, such as a new date or a new place. Leave it empty if there is no news.</p>' +
          input('alertLabel', 'Notice title', 'For example: Change of venue', {}) + input('alert', 'Notice text', '', { area: true, rows: 3 }) + '</section>';
        s.contact = '<section class="ee-sec"><h2>Contact</h2><p class="muted">This is shown to everyone on the tournament page.</p>' +
          input('contact.name', 'Name', '', {}) + input('contact.phone', 'Phone', '', { type: 'tel', mode: 'tel' }) + input('contact.email', 'Email', '', { type: 'email', mode: 'email' }) +
          input('contact.mailTo', 'Mail entries to (optional)', '', {}) + input('contact.payableTo', 'Checks payable to (optional)', '', {}) + '</section>';
        s.rules = '<section class="ee-sec"><h2>Rules</h2>' + input('rules', 'One rule on each line', 'Press Enter to start a new line.', { area: true, rows: 8 }) + '<div data-ee-stale="rules">' + stale(F.rules) + '</div></section>';
        s.schedule = '<section class="ee-sec"><h2>Schedule</h2>' + input('schedule', 'One item on each line', 'For example: 8:00 AM — Check-in', { area: true, rows: 5 }) + '<div data-ee-stale="schedule">' + stale(F.schedule) + '</div></section>';
        s.show = '<section class="ee-sec"><h2>Who can see it</h2>' + pick('show', 'Show this tournament to members?', [['0', 'Not yet (draft)'], ['1', 'Yes, show it']], hidden ? '0' : '1', 'A draft can only be seen by directors.') + '</section>';
        return s;
      }
      function draw() {
        var s = sections(), order = isNew ? ['where', 'entries', 'game', 'flyer', 'notice', 'contact', 'rules', 'schedule', 'show'] : ['entries', 'flyer', 'game', 'where', 'notice', 'contact', 'rules', 'schedule'];
        var n = Object.keys(errs).length;
        rootEl.innerHTML = host.backLink('/app/edit', 'Edit tournaments') + '<div class="intro"><h1>' + (isNew ? (id ? esc(F.title || 'New tournament') : 'New tournament') : esc(ev.title)) + '</h1>' +
          '<p class="muted">' + (isNew ? (hidden ? 'A draft: only directors can see it.' : 'Shown to members.') : (row && !isStale() ? 'Changed by a director. “Revert to the original” at the bottom goes back to the website’s version.' : 'Change what you need, then press Save.')) + '</p></div><div class="ee">' +
          '<div class="ee-preview" aria-live="polite"><b>What members will see</b><p data-ee-pv></p><p class="ee-banner" data-ee-pv-banner></p></div>' +
          '<div class="ee-summary note" role="alert"' + (n ? '' : ' hidden') + '><b>Please check the boxes marked in red.</b>Nothing was saved yet.</div>' +
          '<div class="ee-conflict note" role="alert" data-ee-conflict hidden><b>Someone else changed this tournament.</b>Nothing was saved, and their changes were not replaced. <button class="btn btn--ghost ee-big" type="button" data-ee-reload>Load their changes</button> Your typing here will be replaced, so copy anything you want to keep first.</div>' +
          order.map(function (k) { return s[k]; }).join('') +
          '<section class="ee-sec ee-sec--end">' +
          (isNew ? (row ? '<button class="btn btn--ghost btn--wide ee-big" type="button" data-ee-revert>Delete this tournament</button>' : '')
            : (row && !isStale() ? '<button class="btn btn--ghost btn--wide ee-big" type="button" data-ee-revert>Revert to the original</button><p class="muted">This removes your changes and goes back to the version in the website’s own file.</p>' : '')) +
          '</section></div>' +
          '<div class="ee-bar"><p class="ee-bar__pv" data-ee-pv></p><button class="btn btn--wide ee-big" type="button" data-ee-save>' + (id ? 'Save' : 'Save as a draft') + '</button></div>';
        preview();
      }
      function preview() {
        var line = L.previewLine(F), banner = F.alert ? 'Notice: ' + (F.alertLabel ? F.alertLabel + ' – ' : '') + F.alert : '';
        rootEl.querySelectorAll('[data-ee-pv]').forEach(function (el) { el.textContent = line; });
        var b = rootEl.querySelector('[data-ee-pv-banner]'); if (b) { b.textContent = banner; b.hidden = !banner; }
      }
      function showErrors() {
        rootEl.querySelectorAll('[data-ee-err]').forEach(function (el) { var k = el.getAttribute('data-ee-err'); el.textContent = errs[k] || ''; });
        rootEl.querySelectorAll('[data-ee-f]').forEach(function (el) { if (errs[el.getAttribute('data-ee-f')]) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid'); });
        var sum = rootEl.querySelector('.ee-summary'); if (sum) sum.hidden = !Object.keys(errs).length;
      }
      function showConflict() {
        var box = rootEl.querySelector('[data-ee-conflict]'); if (!box) return;
        box.hidden = false; box.scrollIntoView && box.scrollIntoView({ block: 'center' });
      }
      function reloadTheirs(btn) {
        btn.disabled = true;
        load(host).then(function (S2) {
          if (rootEl !== host.view) return;
          S = S2; row = rowOf(S, id);
          if (!baseEv && !(row && row.is_new)) { rootEl.innerHTML = host.backLink('/app/edit', 'Edit tournaments') + host.state('empty', 'Tournament not found', 'Someone removed it.', '<a class="btn" href="/app/edit">Back to the list</a>'); return; }
          ev = baseEv ? mergedOf(S, id) : L.applyFields(L.skeletonEvent(id), L.sanitizeFields(row.fields));
          F = L.formValues(ev); hidden = isNew ? (row ? row.hidden : true) : false; errs = {};
          bowls = (/\b([234])[- ]bowls?\b/i.exec(F.formatDetails) || [])[1] || '';
          draw(); host.toast('Their changes are loaded', 'Make your change again, then press Save.');
        }).catch(function (e) { btn.disabled = false; host.toast('Could not load', words(e)); });
      }
      function isStale() { return !!(baseEv && row && row.is_new); }   // the ignored draft described above
      function pickErrorKey(k) { return k === 'entriesStatus' ? 'status' : k; }
      function autoDetails() { return F.format ? L.FORMAT_LABEL[F.format] + (bowls ? ', ' + bowls + ' bowls each' : '') : ''; }
      function refreshDetails(prev) {
        if (F.formatDetails === '' || F.formatDetails === prev) {
          F.formatDetails = autoDetails();
          var el = rootEl.querySelector('[data-ee-f="formatDetails"]'); if (el) el.value = F.formatDetails;
        }
      }

      rootEl.addEventListener('input', function (ev2) {
        var el = ev2.target.closest('[data-ee-f]'); if (!el) return;
        var path = el.getAttribute('data-ee-f');
        if (path === 'rules' || path === 'schedule') F[path] = el.value.split(/\r?\n/);
        else set(path, el.value);
        if (path === 'club.name' || path === 'club.address') F.club.mapUrl = L.mapLinkFor(F.club.name, F.club.address);   // the map link follows the club (there is no box for it)
        if (errs[path]) { delete errs[path]; showErrors(); }
        preview();
      });
      rootEl.addEventListener('change', function (ev2) {
        var d = ev2.target.closest('[data-ee-pickdate]'); if (!d || !d.value) return;
        var which = d.getAttribute('data-ee-pickdate'), text = which === 'deadline' ? L.deadlineText(d.value) : L.longDate(d.value);
        if (!text) return;
        F[which] = text; var el = rootEl.querySelector('[data-ee-f="' + which + '"]'); if (el) el.value = text;
        delete errs[which]; showErrors(); preview();
      });
      rootEl.addEventListener('click', function (ev2) {
        var p = ev2.target.closest('[data-ee-pick]');
        if (p) {
          var kv = p.getAttribute('data-ee-pick').split(':'), name = kv[0], val = kv[1], prev = autoDetails();
          if (name === 'status') F.entriesStatus = val;
          else if (name === 'format') { F.format = val; refreshDetails(prev); }
          else if (name === 'bowls') { bowls = bowls === val ? '' : val; refreshDetails(prev); }
          else if (name === 'show') hidden = val === '0';
          p.parentNode.querySelectorAll('[data-ee-pick]').forEach(function (b) { b.setAttribute('aria-pressed', String((name === 'bowls' ? bowls : val) === b.getAttribute('data-ee-pick').split(':')[1])); });
          delete errs[name]; showErrors(); preview();
          return;
        }
        var t = ev2.target.closest('[data-ee-test-flyer]');
        if (t) {
          ev2.preventDefault();
          var c = L.checkFlyerUrl(F.flyerUrl);
          if (!c.ok) { errs.flyerUrl = c.error; showErrors(); return; }
          if (!c.url) { host.toast('Paste the flyer link first'); return; }
          window.open(c.url, '_blank', 'noopener');
          return;
        }
        var s = ev2.target.closest('[data-ee-save]'); if (s) { save(s); return; }
        var rl = ev2.target.closest('[data-ee-reload]'); if (rl) { reloadTheirs(rl); return; }
        var r = ev2.target.closest('[data-ee-revert]'); if (r) { revert(r); }
      });

      function fieldsToSave() {
        if (isNew) {
          var all = JSON.parse(JSON.stringify(F));
          all.entriesStatus = F.entriesStatus;
          return all;
        }
        return L.diffFromBase(baseEv, F);
      }
      function save(btn) {
        if (saving) return;
        var fields = fieldsToSave();
        if (!isNew && !Object.keys(fields).length) {
          if (row) { host.toast('Nothing is different from the original', 'Use “Revert to the original” to remove your earlier changes.'); }
          else host.toast('Nothing to save', 'You have not changed anything yet.');
          return;
        }
        var v = L.validateFields(fields, { isNew: isNew });
        errs = {};
        Object.keys(v.errors).forEach(function (k) { errs[pickErrorKey(k)] = v.errors[k]; });
        if (isNew && !v.errors.title && !F.title) errs.title = 'Name of the tournament: please type a name.';
        if (!v.ok) { showErrors(); var first = rootEl.querySelector('[aria-invalid="true"]'); if (first) { first.scrollIntoView({ block: 'center' }); first.focus(); } host.toast('Please check the boxes marked in red'); return; }
        var theId = id;
        if (isNew && !theId) {
          var base = slug(v.clean.title) || 'tournament', n = 1; theId = base.slice(0, 80);
          while (S.merged.some(function (e) { return e.id === theId; }) || S.rows.some(function (x) { return x.event_id === theId; })) { n++; theId = (base.slice(0, 76) + '-' + n); }
          if (!L.isValidId(theId)) { errs.title = 'Name of the tournament: please use letters or numbers in the name.'; showErrors(); return; }
        }
        saving = true; btn.disabled = true;
        var call = writeToken(host).then(function (tok) {
          if (row && isStale()) {
            // The file now has this tournament, so the old draft row is ignored and the database will not turn it into an ordinary change
            // (a row cannot change its kind). Remove the ignored draft, then save an ordinary change in its place.
            return guardedWrite(host, 'DELETE', theId, row, null, tok).then(function () {
              row = null;   // gone: if the next step fails, a second Save must not look for it again
              return host.restReq('POST', 'event_overrides', { event_id: theId, is_new: false, hidden: false, fields: v.clean }, tok, 'return=representation');
            });
          }
          return row
            ? guardedWrite(host, 'PATCH', theId, row, isNew ? { fields: v.clean, hidden: hidden } : { fields: v.clean }, tok)
            : host.restReq('POST', 'event_overrides', { event_id: theId, is_new: isNew, hidden: isNew ? hidden : false, fields: v.clean }, tok, 'return=representation');
        });
        call.then(function (res) {
          if (!res || !res.length) { var e = new Error('row-level security'); e.status = 403; throw e; }
          host.refreshEvents();
          host.toast('Saved', hidden && isNew ? 'It is a draft: members cannot see it yet.' : 'Members will see it the next time they open the app.');
          if (!id) { host.go('/app/edit/' + theId, true); return; }
          // Keep the version used for the next conflict check together with the values it belongs to: take it from our own write
          // (what the database stored), and do not read the table again. If someone else saves after us, the next Save is refused
          // as a conflict instead of quietly replacing their change with these values.
          row = Object.assign({}, row || {}, { event_id: theId, is_new: isNew, hidden: isNew ? hidden : false, fields: v.clean }, res[0]);
          S.rows = S.rows.filter(function (x) { return x.event_id !== theId; }).concat([row]);
          S.merged = L.mergeOverrides({ events: S.base }, S.rows, { includeHidden: true }).events;
          ev = isNew ? L.applyFields(L.skeletonEvent(theId), L.sanitizeFields(row.fields)) : mergedOf(S, id) || ev;
          draw();
        }).catch(function (e) { if (e && e.status === 409) showConflict(); host.toast('Could not save', words(e)); }).then(function () { saving = false; btn.disabled = false; });
      }
      function revert(btn) {
        if (!row) return;
        var label = btn.textContent;
        if (!btn.dataset.sure) { btn.dataset.sure = '1'; btn.textContent = 'Tap again to ' + (isNew ? 'delete it' : 'go back to the original'); setTimeout(function () { btn.dataset.sure = ''; btn.textContent = label; }, 4000); return; }
        btn.disabled = true;
        writeToken(host).then(function (tok) { return guardedWrite(host, 'DELETE', id, row, null, tok); }).then(function () {
          host.refreshEvents();
          if (isNew) { host.toast('Deleted'); host.go('/app/edit'); return; }
          host.toast('Back to the original');
          return load(host).then(function (S2) { if (rootEl !== host.view) return; S = S2; row = rowOf(S, id); ev = mergedOf(S, id); F = L.formValues(ev); errs = {}; draw(); });   // the row and the values come from the same read
        }).catch(function (e) { btn.disabled = false; if (e && e.status === 409) showConflict(); host.toast('Could not remove', words(e)); });
      }
      draw();
      return undefined;
    });
  }

  /* =====================================================================
     A link on My SWD for directors
     ===================================================================== */
  function mySection(host, el) {
    if (!el || !host.memberSession() || host.directorHub) return Promise.resolve();   // with the Director tools home on, the editor is reached from there
    var rootEl = host.view;
    return host.memberRpc('is_link_admin').then(function (ok) {
      if (ok !== true || host.view !== rootEl) return;
      el.innerHTML = '<section class="block"><h2>Tournament editor</h2><ul class="list list--plain"><li><a class="rcard" href="/app/edit"><span class="rcard__body"><span class="rcard__title">Edit tournaments</span><span class="rcard__meta">Flyer, fee, deadline, format, and next year’s copy</span></span></a></li></ul></section>';
    }).catch(function () {});
  }

  root.SWDEventEditUI = {
    cssHref: '/assets/app/event-editor.css',
    prepare: function () { return loadCss('/assets/app/event-editor.css'); },
    listScreen: listScreen, copyScreen: copyScreen, formScreen: formScreen, mySection: mySection,
    _test: { words: words, guardedWrite: guardedWrite }
  };
})(this);
