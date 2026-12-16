/* ============================================================
   director.js - the Director tools home: the list of tournaments
   and, for each one, the tools a director can use.

   Loaded on demand by app.js, and only when the DIRECTOR_ON flag
   in app.js is true (it is false until Giulia switches it on) and
   the signed-in person is a director. Needs director-logic.js first
   and the helpers app.js hands over in `host`.

   Addresses:  /app/director           the hub: tournaments, then actions
               /app/director/<id>      one tournament and its tools
   No data of its own: it only links to the screens that already exist
   (entries, scores, editor, run), each behind its own switch.
   Words: short and plain on purpose; many directors are older.
   ============================================================ */
(function (root) {
  'use strict';
  var L = root.SWDDirectorLogic;

  function loadCss(href) {
    return new Promise(function (ok) {
      if (root.document.querySelector('link[href="' + href + '"]')) return ok();
      var l = root.document.createElement('link'); l.rel = 'stylesheet'; l.href = href; l.onload = ok; l.onerror = ok; root.document.head.appendChild(l);
      setTimeout(ok, 1500);
    });
  }
  function head(host, title, sub, backHref, backLabel) {
    return host.backLink(backHref, backLabel) + '<h1 class="signin__h" tabindex="-1">' + host.esc(title) + '</h1>' + (sub ? '<p class="signin__sub">' + host.esc(sub) + '</p>' : '');
  }

  // One tournament card in the list
  function card(host, x, today) {
    var place = x.club ? ' · ' + x.club : '';
    return '<li><a class="rcard dr-card" href="/app/director/' + encodeURIComponent(x.id) + '"><span class="rcard__body">' +
      '<span class="rcard__title">' + host.esc(x.short || x.e.title) + '</span>' +
      '<span class="rcard__meta">' + host.esc((x.e.date || 'Date to come') + place) + '</span></span>' +
      '<span class="dr-when">' + host.esc(L.whenWords(x, today)) + '</span>' + host.icon('chev', 'i--sm') + '</a></li>';
  }
  function list(host, items, today) { return '<ul class="list list--plain dr-list">' + items.map(function (x) { return card(host, x, today); }).join('') + '</ul>'; }

  // One big button with its line of help underneath (a link, so it works without any script)
  function tool(host, t) {
    return '<li><a class="btn btn--wide dr-tool" href="' + host.esc(t.href) + '" data-dr-tool="' + host.esc(t.key) + '">' + host.esc(t.label) + '</a><p class="dr-line">' + host.esc(t.line) + '</p></li>';
  }

  function flagsOf(host) { var f = host.flags || {}; return { entry: f.entry === true, score: f.score === true, edit: f.edit === true }; }

  /* ---------------- the hub ---------------- */
  function hubScreen(host) {
    var view = host.view, mine = host.token();
    var alive = function () { return host.token() === mine; };
    host.setTitle('Director tools');
    view.innerHTML = head(host, 'Director tools', 'Pick a tournament to work on.', '/app/my', 'My SWD') + '<div class="skel" role="status"><span class="sr-only">Loading…</span><span class="skel__card"></span></div>';
    return host.loadEvents().then(function (events) {
      if (!alive()) return;
      var today = host.todayISO(), g = L.groupTournaments(events, today), acts = L.globalActions(flagsOf(host));
      var h = head(host, 'Director tools', 'Pick a tournament to work on.', '/app/my', 'My SWD');
      if (!events.length) h += '<p class="muted">There are no tournaments to show yet.</p>';
      if (g.top.length) h += '<section class="block dr-sec"><h2>' + host.esc(g.topTitle) + '</h2>' + list(host, g.top, today) + '</section>';
      if (g.coming.length) h += '<section class="block dr-sec"><h2>Coming up</h2>' + list(host, g.coming, today) + '</section>';
      if (g.past.length) h += '<section class="block dr-sec"><details class="dr-past"><summary>Past tournaments (' + g.past.length + ')</summary>' + list(host, g.past, today) + '</details></section>';
      if (acts.length) h += '<section class="block dr-sec"><h2>Other things you can do</h2><ul class="list list--plain dr-tools">' + acts.map(function (t) { return tool(host, t); }).join('') + '</ul></section>';
      view.innerHTML = h;
    }, function () {
      if (!alive()) return;
      view.innerHTML = head(host, 'Director tools', '', '/app/my', 'My SWD') + '<div class="note" role="alert"><b>This did not load.</b>Check your connection and try again.</div>';
    });
  }

  /* ---------------- one tournament ---------------- */
  function eventScreen(host, params, id) {
    var view = host.view, mine = host.token();
    var alive = function () { return host.token() === mine; };
    host.setTitle('Director tools');
    view.innerHTML = head(host, 'Director tools', '', '/app/director', 'Director tools') + '<div class="skel" role="status"><span class="sr-only">Loading…</span><span class="skel__card"></span></div>';
    return host.loadEvents().then(function (events) {
      if (!alive()) return;
      var x = events.filter(function (y) { return y.id === id; })[0];
      if (!x) {
        view.innerHTML = head(host, 'We couldn’t find that tournament', 'It may have been renamed or removed.', '/app/director', 'Director tools') + '<div class="actions"><a class="btn btn--wide" href="/app/director">All tournaments</a></div>';
        return;
      }
      host.setTitle(x.short || x.e.title);
      var tools = L.toolsFor(x, flagsOf(host)), pub = L.publicLink(x);
      var h = host.backLink('/app/director', 'Director tools') + '<h1 class="signin__h" tabindex="-1">' + host.esc(x.e.title) + '</h1>' +
        '<p class="dr-facts"><span>' + host.esc(x.e.date || 'Date to come') + '</span>' + (x.club ? '<span>' + host.esc(x.club) + '</span>' : '') + '</p>';
      if (!tools.length) h += '<div class="note" role="note"><b>Nothing to do here yet</b>No director tools are switched on for this tournament yet.</div>';
      h += '<ul class="list list--plain dr-tools">' + tools.concat([pub]).map(function (t) { return tool(host, t); }).join('') + '</ul>';
      view.innerHTML = h;
    }, function () {
      if (!alive()) return;
      view.innerHTML = head(host, 'Director tools', '', '/app/director', 'Director tools') + '<div class="note" role="alert"><b>This did not load.</b>Check your connection and try again.</div>';
    });
  }

  root.SWDDirectorUI = {
    cssHref: '/assets/app/director.css',
    prepare: function () { return loadCss('/assets/app/director.css'); },
    hubScreen: hubScreen, eventScreen: eventScreen
  };
})(this);
