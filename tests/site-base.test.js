// Guards the "site base" setting in assets/app/app.js: every request to our own site goes through
// siteUrl(), so the store app (which bundles these screens) can point them at the live website.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const src = fs.readFileSync(require('node:path').join(__dirname, '..', 'assets/app/app.js'), 'utf8');

test('no fetch() of a site-relative path bypasses siteUrl()', () => {
  const bad = src.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => /fetch\(\s*['"]\//.test(l));
  assert.deepEqual(bad, [], 'fetch of "/..." must be wrapped in siteUrl(): lines ' + bad.map((b) => b[0]).join(', '));
});

test('sign-in return address and calendar links use the site origin, not location.origin', () => {
  const uses = src.split('\n').filter((l) => /location\.origin/.test(l));
  // only the definition of SITE_ORIGIN and the isExternal() check may mention it
  assert.equal(uses.length, 2, 'unexpected location.origin uses: ' + uses.join(' | ').slice(0, 300));
});

test('the setting is empty by default (the website behaves exactly as before)', () => {
  assert.match(src, /var SITE = String\(window\.SWD_SITE_BASE \|\| ''\)/);
});

test('store app: no service worker, and the address-fixing code only runs when the site base is set', () => {
  assert.match(src, /'serviceWorker' in navigator && !SITE/);
  assert.match(src, /if \(SITE\) \{\s*\n\s*var BUNDLED/);
});

test('CORS: the data files and live-scoring endpoint can be read by the store app', () => {
  const v = JSON.parse(fs.readFileSync(require('node:path').join(__dirname, '..', 'vercel.json'), 'utf8'));
  const has = (source) => (v.headers.find((h) => h.source === source) || { headers: [] }).headers.some((h) => h.key === 'Access-Control-Allow-Origin' && h.value === '*');
  assert.ok(has('/(.*)\\.json'));
  assert.ok(has('/api/live-scoring'));
});

test('store app: last good copy of each data file is kept and used only when the connection fails', () => {
  assert.match(src, /function saveCopy\(url, d\)/);
  assert.match(src, /\^HTTP \/\.test\(err\.message\)/);
});

test('store app: iframes (flyer PDFs) are re-pointed, and "Clear offline copies" also removes the saved data copies', () => {
  assert.match(src, /iframe\[src\]/);
  assert.match(src, /t === 'IFRAME'/);
  assert.match(src, /function clearCopies\(\)/);
  assert.match(src, /clearCopies\(\); toast\('Offline copies cleared'\)/);
});

test('alerts: the settings section only shows in the store app for signed-in members, and uses the two device functions', () => {
  assert.match(src, /function pushSection\(\) \{\s*\n\s*if \(!pushPlugin\(\) \|\| !memberSession\(\)\) return '';/);
  assert.match(src, /memberRpc\('register_device'/);
  assert.match(src, /memberRpc\('unregister_device'/);
});

test('alerts: turning off keeps the token until the server confirms; sign out removes the phone first', () => {
  assert.match(src, /function pushTurnOff\(\)[\s\S]*?memberRpc\('unregister_device'[\s\S]*?\.then\(function \(\) \{\s*\n\s*store\('pushToken', null\)/);
  assert.match(src, /function signOut\(\) \{[\s\S]*?unregister_device[\s\S]*?finishSignOut/);
});

test('reviewer sign-in: a password screen exists only behind ?review=1 and uses the password grant', () => {
  assert.match(src, /params\.get\('review'\) === '1'/);
  assert.match(src, /\/auth\/v1\/token\?grant_type=password/);
  assert.match(src, /href="\/app\/signin\?review=1"/);
});

test('alerts: every phone with alerts on is subscribed to all events, and a slow token refresh cannot undo a sign-out', () => {
  assert.match(src, /function syncDeviceEvents\(onlyIfPending\)/);
  assert.match(src, /p_events: evs/);
  assert.doesNotMatch(src, /p_events: saved\(\)/);
  assert.match(src, /store\('pushToken', t\.value\); syncDeviceEvents\(\);/);
  assert.match(src, /function finishSignOut\(\) \{\s*\n\s*sessionEpoch\+\+;/);
});

test('a failed alert-subscription update is remembered and retried', () => {
  assert.match(src, /store\('pushSyncPending', true\)/);
  assert.match(src, /window\.addEventListener\('online', function \(\) \{\s*\n\s*syncDeviceEvents\(true\);/);
  assert.match(src, /syncDeviceEvents\(true\);\s*\n\s*listenForTaps\(\);\s*\n\s*render\(\);\s*\n\s*setTimeout\(welcome/);
});

test('a late token refresh is dropped if the session was cleared or replaced', () => {
  assert.match(src, /ep !== sessionEpoch \|\| !now \|\| now\.refresh !== s\.refresh/);
});

test('token refreshes are shared so two callers cannot reject each other', () => {
  assert.match(src, /if \(refreshing && refreshing\.ep === ep\) return refreshing\.p;/);
});

test('alerts: phones that enabled alerts before the all-events change are migrated at app start', () => {
  assert.match(src, /store\('pushSub'\) === sig\) return;/);
  assert.match(src, /store\('pushSub', sig\)/);
});

test('alerts: tapping a notification opens only /app/events/<id>, and the listener survives turning alerts on', () => {
  assert.match(src, /pushNotificationActionPerformed/);
  assert.match(src, /\^\\\/app\\\/\(events\|results\)\\\/\[a-z0-9-\]\{3,80\}\(\\\?tab=\(draw\|results\)\)\?\$\/\.test\(u\)\)\) go\(u\)/);
  assert.match(src, /u === '\/app\/watch'/);
  assert.match(src, /removeAllListeners\(\);\s*\n\s*listenForTaps\(\);/);
  assert.match(src, /syncDeviceEvents\(true\);\s*\n\s*listenForTaps\(\);/);
});

test('follow a player: list kept on the phone, player pages and a Followed players row on My SWD', () => {
  assert.match(src, /store\('followedPlayers'\)/);
  assert.match(src, /\[\/\^\\\/app\\\/players\\\/\?\$\/, playersPage, 'my'\]/);
  assert.match(src, /\[\/\^\\\/app\\\/player\\\/\(\[\^\/\]\+\)\\\/\?\$\/, playerPage, 'my'\]/);
  assert.match(src, /data-follow-player/);
  assert.match(src, /'Followed players'/);
});

test('follow a player: Home shows the followed players’ latest results', () => {
  assert.match(src, /id="h-fp">Players you follow/);
  assert.match(src, /followedPlayers\(\)\.length \? loadResults\(\)/);
});

test('follow alerts: the phone tells the server which players it follows, and syncs when you follow or unfollow', () => {
  assert.match(src, /var evs = alertScopeIds\(\)\.concat\(followedPlayers\(\)\.slice\(0, 100\)\.map\(playerKey\)\), sig = evs\.join\('\|'\);/);
  assert.match(src, /syncDeviceEvents\(\);   \/\/ phones with alerts on tell the server/);
});

test('follow a player: clubs and one-line leaderboards are not players, and a player page ignores a screen the member has left', () => {
  assert.match(src, /!\/\\b\(club\|lbc\|lawn\|bowling\|bowls\|team\)\\b\/i\.test\(x\)/);
  assert.match(src, /A one-line leaderboard/);
  assert.match(src, /var root = view;\n    return loadResults\(\)\.catch\(function \(\) \{ return \[\]; \}\)\.then\(function \(list\) \{\n      if \(root !== view\) return;\n      var mine/);
});

test('Anne\u2019s quick wins: saved tournaments on Home, zoom for sheets, rules at a glance, venue forecast', () => {
  assert.match(src, /var SAVE_ON = true;/);
  assert.match(src, /id="h-sv">Your saved tournaments/);
  assert.match(src, /EMBED_ZOOMS = \[1, 0\.8, 0\.65, 0\.5\]/);
  assert.match(src, /data-zoom="out"/);
  assert.match(src, /id="h-rules">Rules at a glance/);
  assert.match(src, /https:\/\/api\.open-meteo\.com\/v1\/forecast/);
  assert.match(src, /start > addDays\(today, 14\)/);
});

test('Anne\u2019s list: a private partner note for each tournament and an Entry lists page', () => {
  assert.match(src, /data-partner-note="' \+ esc\(x\.id\)/);
  assert.match(src, /store\('partnerNotes', all\)/);
  assert.match(src, /\[\/\^\\\/app\\\/entry-lists\\\/\?\$\/, entryListsPage, 'more'\]/);
  assert.match(src, /\?tab=entries/);
});
