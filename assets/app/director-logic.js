/* ============================================================
   director-logic.js - the rules for the Director tools home,
   kept apart from the screens so they can be tested on their own
   (tests/director-hub.test.js, run with `npm test`).

   Used only when DIRECTOR_ON in app.js is true (it is false until
   Giulia switches it on). Available as window.SWDDirectorLogic in
   the browser and through require() in tests. Plain functions: no
   page, no network, no clock (the caller passes today's date).

   Written for Giulia (to decide and switch on) and the tournament
   directors such as Anne (to use). Words are plain on purpose.
   ============================================================ */
(function (root) {
  'use strict';

  // A tournament in the "This week" group is one that starts in the next 14 days, or ended in the last 7 days
  // (or is on today). Anything further ahead is "Coming up"; anything older is "Past".
  var AHEAD_DAYS = 14, BEHIND_DAYS = 7;

  // "Run this event" (/app/run/<id>) is not switched by a flag: it is open to any director, and the only tournament it
  // has been set up for is this one (the old hidden Director tools block linked to it by hand). A tournament can also say
  // "runInApp": true in events-data.json. Anything else does not get the button, so the hub never offers an empty screen.
  var RUN_EVENT_IDS = ['womens-vet-novice-pairs-2026'];

  function dayNumber(iso) { var p = String(iso).split('-'); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000); }
  function daysBetween(a, b) { return dayNumber(b) - dayNumber(a); }
  function enc(s) { return encodeURIComponent(s); }
  function validRange(d) { return !!(d && /^\d{4}-\d{2}-\d{2}$/.test(d.start) && /^\d{4}-\d{2}-\d{2}$/.test(d.end)); }

  // Postponed tournaments have no real date yet: they go with the undated ones at the end of "Coming up".
  function undated(x) { return !validRange(x.dates) || (x.e && x.e.status === 'postponed'); }

  // Which group a tournament belongs in: 'today', 'week', 'coming' or 'past'.
  function bucket(x, today) {
    if (undated(x)) return 'coming';
    var d = x.dates;
    if (d.start <= today && today <= d.end) return 'today';
    if (d.start > today) return daysBetween(today, d.start) <= AHEAD_DAYS ? 'week' : 'coming';
    return daysBetween(d.end, today) <= BEHIND_DAYS ? 'week' : 'past';
  }

  // Order the tournaments for the hub:
  //   top     "Today" when something is on today, otherwise "This week": the tournaments on today first, then the others by start date
  //   coming  everything later, by date (tournaments with no date yet go last)
  //   past    older ones, newest first (shown folded away)
  function groupTournaments(list, today) {
    var tops = [], coming = [], undatedList = [], past = [], hasToday = false;
    (list || []).forEach(function (x) {
      var b = bucket(x, today);
      if (b === 'today') { hasToday = true; tops.push({ x: x, first: 0 }); }
      else if (b === 'week') tops.push({ x: x, first: 1 });
      else if (b === 'past') past.push(x);
      else if (undated(x)) undatedList.push(x);
      else coming.push(x);
    });
    function byStart(a, b) { return a.dates.start < b.dates.start ? -1 : a.dates.start > b.dates.start ? 1 : (a.id < b.id ? -1 : 1); }
    tops.sort(function (a, b) { return (a.first - b.first) || byStart(a.x, b.x); });
    coming.sort(byStart);
    undatedList.sort(function (a, b) { return a.id < b.id ? -1 : 1; });
    past.sort(function (a, b) { return a.dates.end < b.dates.end ? 1 : a.dates.end > b.dates.end ? -1 : (a.id < b.id ? -1 : 1); });
    return {
      topTitle: hasToday ? 'Today' : 'This week',
      top: tops.map(function (t) { return t.x; }),
      coming: coming.concat(undatedList),
      past: past
    };
  }

  // A short phrase for a card: "Today", "Tomorrow", "In 5 days", "Ended 2 days ago", "Date to come".
  function whenWords(x, today) {
    if (undated(x)) return x.e && x.e.status === 'postponed' ? 'New date to come' : 'Date to come';
    var d = x.dates;
    if (d.start <= today && today <= d.end) return 'On today';
    if (d.start > today) { var n = daysBetween(today, d.start); return n === 1 ? 'Tomorrow' : 'In ' + n + ' days'; }
    var k = daysBetween(d.end, today);
    return k === 1 ? 'Ended yesterday' : 'Ended ' + k + ' days ago';
  }

  // Does this tournament's data say it has live scoring (a draw or scores sheet, or a gated one)?
  function supportsScores(e) {
    var ls = e && e.liveScoring; if (!ls || typeof ls !== 'object') return false;
    return !!(ls.pubUrl || (Array.isArray(ls.sheets) && ls.sheets.length) || ls.gated);
  }
  function supportsRun(e) { return !!e && (e.runInApp === true || RUN_EVENT_IDS.indexOf(e.id) >= 0); }

  // The buttons for one tournament. `flags` says which tools are switched on: { entry, score, edit } (true/false).
  // A tool whose switch is off is never in the list, so the hub never links to a screen that sends people home.
  function toolsFor(x, flags) {
    flags = flags || {};
    var e = x.e || {}, id = enc(x.id), out = [];
    if (flags.entry === true && e.inAppEntry === true) out.push({ key: 'entries', label: 'Entries and payments', line: 'See who has entered and mark payments received.', href: '/app/entries/for/' + id });
    if (flags.score === true && supportsScores(e)) out.push({ key: 'scores', label: 'Scores board', line: 'See every game’s scores and settle any that do not match.', href: '/app/score/' + id + '/board' });
    if (flags.edit === true) out.push({ key: 'edit', label: 'Edit this tournament', line: 'Change the flyer, fee, deadline and other details.', href: '/app/edit/' + id });
    if (supportsRun(e)) out.push({ key: 'run', label: 'Run this event', line: 'Teams, draw, scores and standings on the day.', href: '/app/run/' + id });
    return out;
  }
  // Always there, and not a director tool: how players see the tournament.
  function publicLink(x) { return { key: 'public', label: 'See the public page', line: 'How players see this tournament.', href: '/app/events/' + enc(x.id) }; }

  // The actions that are not about one tournament. Only when the editor is switched on.
  function globalActions(flags) {
    flags = flags || {};
    if (flags.edit !== true) return [];
    return [
      { key: 'copy', label: 'Start next year’s tournament as a copy', line: 'Pick a finished tournament and copy it. You fill in the new date.', href: '/app/edit' },
      { key: 'new', label: 'Add a new tournament', line: 'Start with a blank form.', href: '/app/edit-new' }
    ];
  }

  var api = { AHEAD_DAYS: AHEAD_DAYS, BEHIND_DAYS: BEHIND_DAYS, RUN_EVENT_IDS: RUN_EVENT_IDS, groupTournaments: groupTournaments, bucket: bucket, whenWords: whenWords,
    supportsScores: supportsScores, supportsRun: supportsRun, toolsFor: toolsFor, publicLink: publicLink, globalActions: globalActions };
  root.SWDDirectorLogic = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
