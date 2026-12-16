// Giulia's TestFlight notes on the entry screens (iPhone, dark mode): a static Enter button, a short team step with a small
// "This is me", green (not red) chosen options with a tick, and a tab bar that steps aside while the keyboard is up.
// No browser: these read the CSS and the screen files and test the small pure functions. Run with `npm test`.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../assets/app/entry-logic.js');
const A = require('../assets/app/app-logic.js');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const appCss = read('assets/app/app.css'), entryCss = read('assets/app/entry.css');
const appJs = read('assets/app/app.js'), entryJs = read('assets/app/entry.js');
const rule = (css, sel) => { const m = css.match(new RegExp('(?:^|\\n)' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}')); return m ? m[1] : null; };

// ---- 1. the Enter button is an ordinary button
test('the Enter this tournament button is in the page, not fixed, not sticky, 48px tall and full width', () => {
  assert.match(appJs, /'<div class="enterbar" id="abar">' \+ primaryBar/);
  assert.ok(!/class="actionbar" id="abar"/.test(appJs), 'the tournament page no longer uses the floating bar');
  const bar = rule(appCss, '.enterbar'), btn = rule(appCss, '.enterbar .btn--wide');
  assert.ok(bar && btn);
  for (const css of [bar, btn]) assert.ok(!/position\s*:\s*(fixed|sticky|absolute)|(^|[\s;])(bottom|top|left|right)\s*:|z-index|transform/.test(css), 'no positioning: ' + css);
  assert.match(btn, /width:\s*100%/);
  assert.match(btn, /min-height:\s*48px/);
  assert.match(appCss, /\.enterbar\[hidden\]\s*\{\s*display:\s*none/, 'the Overview-only hiding still works');
  assert.match(appJs, /abar\.hidden = name !== 'overview'/);
});
test('the club page keeps its own action bar (not part of this note)', () => {
  assert.match(appJs, /class="actionbar actionbar--club"/);
  assert.match(appCss, /\.actionbar \{ position: sticky;/);
});

// ---- 2. the team step
test('the team step has one short instruction line, and the guest hint is a separate short line', () => {
  assert.strictEqual(L.STEP_WORDS.team, 'Tap a position, type two letters, then tap the right name.');
  assert.strictEqual(L.STEP_WORDS.guest, 'Not on the list? Use what I typed.');
  for (const k of Object.keys(L.STEP_WORDS)) assert.ok(L.STEP_WORDS[k].split(/\s+/).length <= 12, k + ' is 12 words or fewer');
  assert.match(entryJs, /esc\(L\.STEP_WORDS\.team\)/);
  assert.ok(!/Playing with someone who is not on the list/.test(entryJs), 'the long paragraph is gone');
  assert.match(entryJs, /data-guest hidden/, 'the guest hint starts hidden');
  const help = rule(entryCss, '.en-help');
  assert.match(help, /font-size:\s*var\(--fs-md\)/, 'body text is 16px (--fs-md)');
  assert.match(appCss, /--fs-md:\s*1rem/);
});
test('the guest hint shows while the box has focus and no list is open, and after nobody matched or the search failed', () => {
  assert.strictEqual(L.guestHintShown(false, 0, ''), false);
  assert.strictEqual(L.guestHintShown(true, 0, ''), true);
  assert.strictEqual(L.guestHintShown(true, 3, ''), false, 'the list already has its own guest option');
  assert.strictEqual(L.guestHintShown(false, 1, 'none'), true);
  assert.strictEqual(L.guestHintShown(false, 0, 'down'), true);
});
test('This is me is a small row button that exists only until a position is marked; then a You tag marks it', () => {
  assert.strictEqual(L.meRow(-1, 0, true), 'button');
  assert.strictEqual(L.meRow(-1, 2, true), 'button');
  assert.strictEqual(L.meRow(1, 1, true), 'tag');
  assert.strictEqual(L.meRow(1, 0, true), 'none');
  assert.strictEqual(L.meRow(1, 2, true), 'none');
  assert.strictEqual(L.meRow(-1, 0, false), 'none', 'no profile name, no button');
  // markup: on the same row as the position, not a full-width ghost button under the field
  assert.match(entryJs, /class="en-pick__head"><span class="en-pick__role"[^>]*>' \+ esc\(r\) \+ '<\/span>/);
  assert.match(entryJs, /class="en-me" type="button" data-me="'/);
  assert.match(entryJs, />This is me<\/button>/);
  assert.ok(!/btn btn--ghost btn--sm" type="button" data-me/.test(entryJs), 'no full-width This is me button any more');
  assert.match(entryJs, /class="en-you" data-you=/);
  assert.match(entryJs, /L\.meRow\(data\.me, i, !!prof\.name\)/);
  // the row button is small and text-style, and right aligned
  assert.match(rule(entryCss, '.en-pick__head'), /justify-content:\s*space-between/);
  const me = rule(entryCss, '.en-me');
  assert.match(me, /background:\s*none/); assert.match(me, /min-height:\s*44px/); assert.match(me, /font-size:\s*var\(--fs-md\)/);
  assert.ok(!/width:\s*100%/.test(me));
});
test('screen readers hear which position This is me fills in', () => {
  assert.strictEqual(L.meLabel('Skip'), 'This is me. Add yourself as Skip');
  assert.ok(L.meLabel('Lead').startsWith('This is me'), 'the spoken name starts with the words on the button');
  assert.match(entryJs, /aria-label="' \+ esc\(L\.meLabel\(r\)\)/);
  assert.match(entryJs, /role="group" aria-labelledby="en-lg-/);
});
test('marking, changing, typing over and picking keep the one-You rule', () => {
  assert.ok((entryJs.match(/paintMe\(\)/g) || []).length >= 5, 'every path that changes data.me repaints');
  assert.match(entryJs, /if \(data\.me === i\) \{ data\.me = -1; paintMe\(\); \}/);
});

// ---- 3. green, with a tick
test('chosen cards in the entry screens are green with a tick, never red', () => {
  assert.strictEqual((entryJs.match(/<fieldset class="payopts en-opts">/g) || []).length, 3, 'who pays, which green, how to pay');
  assert.match(entryJs, /class="payopt__tick" aria-hidden="true">' \+ host\.icon\('check'\)/);
  const on = rule(entryCss, '.en-opts .payopt input:checked + .payopt__box'), tick = rule(entryCss, '.en-opts .payopt input:checked + .payopt__box .payopt__tick');
  assert.match(on, /border-color:\s*var\(--en-ok\)/); assert.match(on, /background:\s*var\(--en-ok-tint\)/);
  assert.match(tick, /background:\s*var\(--en-ok\)/);
  assert.ok(!/brand-red|--primary|tint-blush|#be1e2d/i.test(on + tick), 'no red in the chosen state');
  assert.match(entryCss, /--en-ok:\s*var\(--lawn-green/);
  assert.match(appCss, /--lawn-green:\s*#066738/);
  assert.match(entryCss, /:root\[data-theme="dark"\] \.en-opts \{ --en-ok: #6fdc8c/);
  assert.match(entryCss, /prefers-color-scheme: dark\) \{ :root:not\(\[data-theme="light"\]\) \.en-opts/);
});
test('the greens pass contrast against the card in both themes', () => {
  const lum = (h) => { const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  assert.ok(ratio('#066738', '#e3f3ea') >= 3, 'light border on its tint');
  assert.ok(ratio('#066738', '#ffffff') >= 3, 'light border on a white page');
  assert.ok(ratio('#6fdc8c', '#17382a') >= 3, 'dark border on its tint');
  assert.ok(ratio('#6fdc8c', '#352731') >= 3, 'dark border on the dark card');
  assert.ok(ratio('#ffffff', '#066738') >= 4.5, 'light tick');
  assert.ok(ratio('#0b2a18', '#6fdc8c') >= 4.5, 'dark tick');
  assert.ok(ratio('#ffffff', '#17382a') >= 4.5, 'dark text on its tint');
  assert.ok(ratio('#000000', '#e3f3ea') >= 4.5, 'light text on its tint');
});
test('the Paying screen says "Choose one option in each group below." under the heading, and error styling is untouched', () => {
  assert.strictEqual(L.STEP_WORDS.choose, 'Choose one option in each group below.');
  assert.match(entryJs, /<h1 class="signin__h">Paying<\/h1><p class="en-help">' \+ esc\(L\.STEP_WORDS\.choose\)/);
  assert.match(appCss, /input\[aria-invalid="true"\][^{]*\{ border-color: var\(--brand-red\)/);
  assert.match(entryJs, /class="btn btn--wide" type="submit">Next</, 'the main action keeps its look');
  assert.ok(!/en-opts[^{]*\{[^}]*\.note|\.note[^{]*en-opts/.test(entryCss));
});
test('the entry screens leave room under the last card', () => {
  assert.match(entryJs, /view\.classList\.add\('view--entry'\)/);
  assert.match(rule(entryCss, '.view--entry'), /padding-bottom:\s*calc\(var\(--tabbar-h\) \+ var\(--safe-b\) \+ var\(--s8\)\)/);
});

// ---- 4. the tab bar steps aside for the keyboard
const el = (tag, type, extra) => Object.assign({ tag, type, readOnly: false, disabled: false, editable: false }, extra);
test('which fields bring up the keyboard', () => {
  assert.strictEqual(A.isTextField(el('INPUT', 'text')), true);
  assert.strictEqual(A.isTextField(el('INPUT', 'search')), true);
  assert.strictEqual(A.isTextField(el('INPUT', 'email')), true);
  assert.strictEqual(A.isTextField(el('INPUT', undefined)), true);
  assert.strictEqual(A.isTextField(el('TEXTAREA')), true);
  assert.strictEqual(A.isTextField(el('DIV', undefined, { editable: true })), true);
  for (const t of ['checkbox', 'radio', 'button', 'submit', 'range', 'file']) assert.strictEqual(A.isTextField(el('INPUT', t)), false, t);
  assert.strictEqual(A.isTextField(el('SELECT')), false);
  assert.strictEqual(A.isTextField(el('INPUT', 'text', { readOnly: true })), false);
  assert.strictEqual(A.isTextField(el('INPUT', 'text', { disabled: true })), false);
  assert.strictEqual(A.isTextField(null), false);
});
test('keyboardOpen: focus plus a clearly shorter visible area is a keyboard; focus alone is not, when the phone can tell', () => {
  const field = el('INPUT', 'text');
  assert.strictEqual(A.keyboardOpen(field, { shrink: 336, scale: 1 }), true, 'focus + shrunk viewport => on');
  assert.strictEqual(A.keyboardOpen(field, { shrink: 0, scale: 1 }), false, 'focus kept but the viewport is back to full height (keyboard put away with Back) => off');
  assert.strictEqual(A.keyboardOpen(field, { shrink: A.KEYBOARD_MIN_SHRINK, scale: 1 }), false, 'a small change is not a keyboard');
  assert.strictEqual(A.keyboardOpen(field, { shrink: A.KEYBOARD_MIN_SHRINK + 1, scale: 1 }), true);
  assert.strictEqual(A.keyboardOpen(field, { shrink: 336, scale: 2.5 }), false, 'pinch-zoom is not a keyboard');
  assert.strictEqual(A.KEYBOARD_MIN_SHRINK, 120);
});
test('keyboardOpen: no visual viewport on the phone => focus alone decides', () => {
  assert.strictEqual(A.keyboardOpen(el('INPUT', 'text'), null), true);
  assert.strictEqual(A.keyboardOpen(el('TEXTAREA'), null), true);
  assert.strictEqual(A.keyboardOpen(el('BUTTON'), null), false);
  assert.strictEqual(A.keyboardOpen(null, null), false);
});
test('keyboardOpen: no text field in focus => bar stays, however the viewport looks', () => {
  assert.strictEqual(A.keyboardOpen(null, { shrink: 336, scale: 1 }), false);
  assert.strictEqual(A.keyboardOpen(el('BUTTON'), { shrink: 336, scale: 1 }), false);
  assert.strictEqual(A.keyboardOpen(el('INPUT', 'checkbox'), { shrink: 336, scale: 1 }), false);
});
test('describeViewport measures against the tallest the window has been (Android shrinks the window itself), and copes without a visual viewport', () => {
  assert.deepStrictEqual(A.describeViewport({ innerHeight: 844, visualViewport: { height: 508, scale: 1 } }, 844), { shrink: 336, scale: 1 }, 'iPhone: the window stays tall');
  assert.deepStrictEqual(A.describeViewport({ innerHeight: 508, visualViewport: { height: 508, scale: 1 } }, 844), { shrink: 336, scale: 1 }, 'Android: the window shrank too');
  assert.deepStrictEqual(A.describeViewport({ innerHeight: 844, visualViewport: { height: 844, scale: 1 } }, 844), { shrink: 0, scale: 1 }, 'keyboard put away');
  assert.deepStrictEqual(A.describeViewport({ innerHeight: 844, visualViewport: { height: 508, scale: 1 } }), { shrink: 336, scale: 1 }, 'no baseline given');
  assert.strictEqual(A.describeViewport({ innerHeight: 844 }, 844), null);
});
test('the keyboard class is set on focus, cleared on blur, on every new screen, and hides the bar and gives its space back', () => {
  assert.match(appJs, /document\.addEventListener\('focusin'/);
  assert.match(appJs, /document\.addEventListener\('focusout'/);
  assert.match(appJs, /visualViewport\.addEventListener\('resize'/);
  assert.match(appJs, /window\.addEventListener\('resize', syncKeyboardSoon\)/, 'the window changing size is rechecked too');
  assert.match(appJs, /Logic\.describeViewport\(window, kbBase\)/);
  assert.match(appJs, /classList\.toggle\('kb-open', open\)/);
  assert.match(appJs, /document\.documentElement\.classList\.remove\('kb-open'\);\s*\/\/ a new screen starts with the tab bar showing/, 'cleared when a screen changes');
  assert.match(appJs, /syncKeyboard\(\);\s*\/\/ the field that had focus may be gone/, 'checked again once the new screen is drawn');
  assert.match(appJs, /'pagehide'/); assert.match(appJs, /'visibilitychange'/);
  assert.match(rule(appCss, 'html.kb-open .tabbar'), /display:\s*none/);
  const root = rule(appCss, 'html.kb-open');
  assert.match(root, /--tabbar-h:\s*0px/); assert.match(root, /--safe-b:\s*0px/);
  assert.match(rule(appCss, 'html.kb-open .view'), /padding-bottom:\s*calc\(var\(--s8\) \+ 30vh\)/, 'room to scroll the last matches above the keyboard');
});
test('the service worker version moved on, so phones fetch the new files', () => {
  assert.ok(Number(/const VERSION = 'swd-v(\d+)';/.exec(read('sw.js'))[1]) >= 191);
});

// ---- 5. "I have paid on PayPal: check now" (a payment approved in the phone's browser that was never taken)
const pend = (o) => Object.assign({ id: 'e1', status: 'pending', method: 'paypal', paypalOrderId: '5O190127TN364715T', needsReview: '' }, o);
test('the check-now button shows only for a pending PayPal entry that has a PayPal order', () => {
  assert.strictEqual(L.canCheckPayPal(pend()), true);
  for (const status of ['paid', 'received', 'refunded']) assert.strictEqual(L.canCheckPayPal(pend({ status })), false, status);
  for (const method of ['check', 'cash']) assert.strictEqual(L.canCheckPayPal(pend({ method })), false, method);
  for (const paypalOrderId of ['', undefined, null, 'x', 'bad id!', 'a'.repeat(65)]) assert.strictEqual(L.canCheckPayPal(pend({ paypalOrderId })), false, String(paypalOrderId));
  assert.strictEqual(L.canCheckPayPal(pend({ needsReview: 'amount_mismatch' })), false, 'the director is already checking a payment');
  assert.strictEqual(L.canCheckPayPal(null), false);
});
test('capture is never called without an order id, and uses the entry\'s own order', () => {
  assert.deepStrictEqual(L.captureArgs(pend()), { entryId: 'e1', orderId: '5O190127TN364715T' });
  assert.strictEqual(L.captureArgs(pend({ paypalOrderId: '' })), null);
  assert.strictEqual(L.captureArgs(pend({ status: 'paid' })), null);
  assert.match(entryJs, /var args = L\.captureArgs\(entry\);\s*if \(!args\) return Promise\.resolve\(\);/);
  assert.match(entryJs, /api\.capture\(args\.entryId, args\.orderId\)/);
});
test('every answer the return screen knows is handled', () => {
  assert.strictEqual(L.checkOutcome({ status: 'paid' }).kind, 'paid');
  assert.strictEqual(L.checkOutcome({ status: 'review' }).kind, 'review');
  const wait = L.checkOutcome({ status: 'checking' });
  assert.strictEqual(wait.kind, 'wait'); assert.match(wait.text, /not told us yet.*do not need to pay again/);
  const nf = L.checkOutcome(null, { code: 'not_approved', status: 409 });
  assert.strictEqual(nf.kind, 'notFinished');
  assert.strictEqual(nf.text, 'PayPal says the payment was not finished. Tap Pay with PayPal to finish it.');
  assert.strictEqual(L.checkOutcome(null, { code: 'already_paid' }).kind, 'paid', 'a second tap after paying is fine');
  assert.strictEqual(L.checkOutcome(null, { code: 'payment_declined' }).kind, 'error');
  assert.match(L.checkOutcome(null, { code: 'payment_declined' }).text, /did not accept/);
  assert.match(L.checkOutcome(null, { code: 'order_mismatch' }).text, /does not match/);
  assert.match(L.checkOutcome(null, { code: 'rate_limited' }).text, /wait a few minutes/);
  assert.match(L.checkOutcome(null, { status: 401, code: 'sign_in_needed' }).text, /sign in/i);
  assert.match(L.checkOutcome(null, { code: 'something_new' }).text, /did not work/);
  assert.match(L.checkOutcome(undefined).text, /not told us yet/, 'an answer we do not know means wait, never paid');
});
test('the entry screen wires the button under Pay with PayPal, with plain words and a live message', () => {
  assert.match(entryJs, /id="en-paynow">Pay with PayPal<\/button>' : ''\) \+\s*\(L\.canCheckPayPal\(entry\) \? '<button class="btn btn--ghost btn--wide" type="button" id="en-checkpay">I have paid on PayPal: check now<\/button>/);
  assert.match(entryJs, /id="en-checkmsg" role="status" aria-live="polite" hidden/);
  assert.match(entryJs, /paypalOrderId: r\.paypal_order_id \|\| ''/, 'the saved row carries the order id');
  assert.match(entryJs, /if \(o\.kind === 'paid'\) \{ host\.go\('\/app\/entries\/' \+ args\.entryId \+ '\?new=1', true\)/);
  assert.match(entryJs, /if \(o\.kind === 'review'\) \{ redraw\(\)/);
  assert.match(entryJs, /if \(capturing\[key\]\) return Promise\.resolve\(\);/, 'one check at a time');
});

// ---- 6. the welcome screens stay away from the PayPal return address
test('the first-run welcome never covers the PayPal return, the entry screens, or an address someone was sent back to', () => {
  assert.strictEqual(A.skipWelcome('/app/entries/abc123/paypal', null), true);
  assert.strictEqual(A.skipWelcome('/app/entries', null), true);
  assert.strictEqual(A.skipWelcome('/app/entries/abc123', null), true);
  for (const p of ['/app/privacy', '/app/terms', '/app/signin']) assert.strictEqual(A.skipWelcome(p, null), true, p);
  assert.strictEqual(A.skipWelcome('/app', null), false, 'a normal first visit still gets the welcome');
  assert.strictEqual(A.skipWelcome('/app/events', ''), false);
  assert.strictEqual(A.skipWelcome('/app/entriesx', null), false);
  assert.strictEqual(A.skipWelcome('/app/events/x', '/app/entries/abc123/paypal?r=ok&token=5O190127TN364715T'), true, 'sent here after sign-in');
  assert.strictEqual(A.skipWelcome('/app', '/app/my'), true);
  assert.strictEqual(A.skipWelcome('/app', 'https://elsewhere.example/'), false, 'only our own addresses count');
  assert.strictEqual(A.skipWelcome('/app', 5), false);
  assert.match(appJs, /if \(Logic\.skipWelcome\(location\.pathname, store\('afterSignIn'\)\)\) return;/);
});
test('signed out on the PayPal return address: the whole address, token included, is kept for after sign-in', () => {
  const fn = entryJs.split('function payPalReturn')[1].split('if (ret.kind === \'cancel\')')[0];
  assert.match(fn, /host\.store\('afterSignIn', root\.location\.pathname \+ root\.location\.search\)/);
  assert.match(entryJs, /function wireSignIn[\s\S]*?host\.store\('afterSignIn', root\.location\.pathname \+ root\.location\.search\)/);
  assert.match(appJs, /var back = store\('afterSignIn'\) \|\| '\/app\/my';\s*history\.replaceState\(\{ depth: 0 \}, '', back\);/, 'sign-in brings them back to it');
});
