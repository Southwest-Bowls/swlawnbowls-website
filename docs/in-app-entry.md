# Enter and pay in the app, then get a badge

Written for Giulia, and for Anne when she runs a tournament. Status: LOCAL DRAFT, switched off, PayPal sandbox only. Nothing here has been pushed, deployed, or run against the real database or the real PayPal.

Plain summary: a signed-in player taps Enter on a tournament, gives the team name and players, says who is paying, and chooses PayPal, check or cash. PayPal payers go to PayPal's own page and come back. Everyone gets a status and a picture badge. Directors get a list with buttons to mark received or refunded, and a copy-for-Google-Sheets export.

This builds on the earlier design in `docs/entries/` (read `00-decisions-2026-10.md` first). Where this file differs, this file describes what the code actually does.

## What the player sees

1. Event page, button **Enter this tournament** (only for tournaments marked `inAppEntry`, and only when the switch is on).
2. If signed out: **Sign in**, then straight back to the form.
3. Step 1, **Your team**: team name, one name per position (Skip, Vice, Lead, as the tournament needs). A **This is me** button fills in the player's own name.
4. Step 2, **Paying**: who is paying for the team (a player from the list, or **Someone else**); which green, only when the tournament has two (**No preference**, **Green A**, **Green B**, in that order, worded the same); how to pay: **PayPal**, **check** (with the mailing address from the event) or **cash at the green**.
5. Step 3, **Check your entry**, then **Enter now** or **Enter and go to PayPal**. A second tap does nothing.
6. PayPal: the browser goes to PayPal's own approval page. We never see or type card details. After approving, PayPal sends the person to `/app/entries/<id>/paypal`, the app takes the payment, and shows **You are in** with the badge.
7. Check or cash: **You are entered**, status **Waiting for your check** (or cash), until the director marks it received.

Other screens: **My entries** (`/app/entries`, also a small card on My SWD), one entry (`/app/entries/<id>`), and for directors `/app/entries/for/<event id>`.

Cancel, failure and coming back: cancelling at PayPal shows **You did not pay. Your entry is saved. Nothing was charged.** with **Try PayPal again** or **Pay by check or cash instead**. A declined payment, a timeout or PayPal being down shows a plain sentence and leaves the entry saved and unpaid. Opening the return page twice, tapping twice, or coming back later is safe: the server uses one PayPal order per entry, records each PayPal capture once, and answers "already paid" the second time.

## Statuses

| Status | Words the player sees | Set by |
|---|---|---|
| pending | Not paid yet / Waiting for your check / Waiting for your cash | the server when the entry is created |
| paid | Paid | the server only, after a PayPal capture that is COMPLETED, in the exact amount and currency, for this entry's own order |
| received | Payment received | a director, for check or cash only |
| refunded | Refunded | a director, only after money was taken (paid or received) |

**Refund rule (Giulia):** nobody is refunded before the tournament. After it, the director (Anne) refunds players herself in PayPal. The app does not refund: there is no refund call anywhere in the code (a test checks this), and the app never asks PayPal for refund permission. A director only records afterwards that it was done (**Mark refunded**, with a second confirming tap and a reminder to refund in PayPal first). If PayPal tells the server about a refund, the entry only gets a note "refund_seen_in_paypal" on the director's list; its status does not change by itself.

## Files

| File | What it is |
|---|---|
| `api/entries/[action].js` | THE one function. Routes create, order, capture, status, webhook. |
| `api/entries/_lib/router.js` | The router, the three off switches, wiring from environment variables |
| `api/entries/_lib/inapp.js` | The rules: create, price, order, capture, status, webhook |
| `api/entries/_lib/inapp-store.js` | Memory store (tests, preview), database store over REST (draft), sign-in check |
| `api/entries/_lib/paypal.js` | The existing PayPal Orders v2 client, sandbox only. One small addition: return and cancel addresses can be passed in |
| `api/entries/_lib/service.js`, `store.js`, `mailer.js`, `fee.js`, `config.js` | The earlier receipt-token backend. Its five handler files (create, order, capture, status, webhook) were removed to make room for the one function; the library code and its 70 tests stay, and the new code reuses its fee, date, event and PayPal-error helpers. It can be retired later |
| `member-platform/supabase/0022_in_app_entries.sql` | Tables and row-level security. NOT applied |
| `assets/app/entry-logic.js` | Rules and words for the screens, badge layout, export (testable) |
| `assets/app/entry.js`, `entry.css` | The screens |
| `assets/app/entry-badge.js` | Draws the badge to a picture on the phone |
| `assets/app/app.js` | Small additions behind `var ENTRY_ON = false;` |
| `scripts/entry-preview.mjs` | Local preview with made-up people and a pretend PayPal |
| `tests/in-app-entry-*.test.js`, `member-platform/tests/in-app-entries-rls.test.js` | The tests |

## How a tournament opts in

Add one line to the tournament in `events-data.json`: `"inAppEntry": true`. For two greens also `"greens": ["A", "B"]`. The positions come from `paypal.playerLabels` when it has labels, otherwise from the format (singles: Player; pairs: Skip, Lead; triples: Skip, Vice, Lead; fours: Skip, Vice, Second, Lead). Rinks, 2+2 and blank formats have no fixed positions, so they cannot be entered in the app. The price comes from the `fee` text on the server (a per-person fee is multiplied by the team size; a bare "$45" with no "per team" or "per person" is treated as unclear and the tournament stays closed to in-app entry). A tournament without `inAppEntry` behaves exactly as before.

## Function count (Vercel Hobby allows 12)

Deployed functions today: 10 (`agenda.pdf`, `check-capacity`, `events`, `health`, `ics`, `live-scoring`, `sync-links`, `tournaments`, `push/notify`, `push/test`). The entry function is **1**, not 5, so switching it on makes **11**. A test (`in-app-entry-router.test.js`) fails if the count would go above 12. Other branches in progress add no functions as of this draft; check again before switching on.

## Switching it on (all of these, in this order; none done)

1. **Apply the database file.** Review `member-platform/supabase/0022_in_app_entries.sql`, then run it as one file in the Supabase SQL Editor. It needs `public.is_link_admin()` from 0007. Add each director's sign-in email to `link_admins` (Anne's too).
2. **Vercel environment variables** (names only; values go in the Vercel dashboard, never in git or chat):
   - `ENTRIES_IN_APP` = `on` (the function answers "not switched on" otherwise)
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (server only), `SUPABASE_ANON_KEY` (the public key, used only to check who is signed in)
   - `HUB_PAYPAL_ENV` = `sandbox`, `HUB_PAYPAL_CLIENT_ID`, `HUB_PAYPAL_CLIENT_SECRET`, `HUB_PAYPAL_WEBHOOK_ID`
   - `ENTRIES_PUBLIC_URL` (optional; defaults to the website's Vercel address, which is where PayPal sends people back)
3. **Let the function deploy.** In `.vercelignore`, delete the line `/api/entries/` (and its two comment lines above it). Then there are 11 functions.
4. **Switch on the screens.** In `assets/app/app.js` change `var ENTRY_ON = false;` to `var ENTRY_ON = true;`, and bump `VERSION` in `sw.js` so phones fetch the new file. (The test `in-app entry ships switched off` must then be changed too.)
5. **Mark a tournament.** Add `"inAppEntry": true` to its entry in `events-data.json`.
6. **Webhook.** In the PayPal developer dashboard, under the sandbox app, add a webhook to `<site address>/api/entries/webhook` for payment capture completed, refunded and reversed. Copy its id into `HUB_PAYPAL_WEBHOOK_ID`.
7. **Privacy wording** (below) approved and published.

**Going live with real money** is a further, separate step, and the code deliberately cannot do it today: `paypal.js` refuses to talk to PayPal unless `HUB_PAYPAL_ENV` is exactly `sandbox` (tests cover `live`, `production`, `Sandbox` and blank). To go live someone must create a live PayPal REST app for the Division's account, add the live base address behind an explicit, reviewed code change and update the guard tests, set live credentials and a live webhook id in Production only, and do a full dry run with Anne first (see `docs/entries/06-risks-and-test-plan.md`). Until then use the sandbox.

## What is kept

In `app_entries`: team name, players with positions, green choice, who is paying (a name), the sign-in email, an optional phone, how they pay, the amount and currency, status and dates, the PayPal order id, the team number once the draw gives it, and a short note when something odd happened. In `app_entry_payments`: PayPal's order and capture ids, amount, currency, status. **Never** card numbers, PayPal logins, bank details: the person logs in and approves on PayPal's own page, and PayPal tells us only the result and ids.

Who sees it: a player sees only their own entries; directors see all entries for their tournaments; payments are written only by the server. Deleting an account clears the link to the person (the entry stays as the tournament's record, with the team and names the player typed). **Contact details (email and phone) are kept until the day after the tournament** (decision, Giulia, Dec 12): the server saves the tournament's last day on the entry (`event_end_date`), and `app_entry_clear_contacts()` blanks both from 6 am California time on the day after. It runs whenever anyone enters, whenever a director opens the list, and (optional) from a daily pg_cron job; the SQL file has the one line. Everything else stays as the tournament's record.

### Privacy wording that needs approving (draft)

> **Entering a tournament in the app.** When you enter a tournament in the app we keep your team name, the names and positions of your teammates (as you typed them), the green you asked for, who is paying, how you chose to pay, the amount, your sign-in email and, if you give it, your phone number. The tournament director sees this so they can run the tournament, mark payments received, and make the draw. If you pay with PayPal you do it on PayPal's own page; we never see your card or PayPal login, only PayPal's confirmation, the order number and the amount. Teammates you enter are named by you, not by them. Tell us if a name is wrong. We keep your email and phone number only until the day after the tournament, then they are deleted. The rest of the entry (team, names, amount, status) is kept as the tournament's record; ask the director to correct or remove your details.

The privacy text in the app and on the website already differ (see project notes). Bring this wording in with John's changes, and ask before publishing.

## No team names

Teams are not named in the app (Giulia, Dec 15). The form asks only for the players. The server stores the players' names in playing order as the label (`team_name` column, up to 60 characters) so lists and exports still have something to show; the team number comes from the draw. A typed team name is ignored. The badge shows the players, not a team name.

## The badge

Once the entry is paid (PayPal confirmed, or the director has marked the check or cash received) the player can open **Your badge**; before that the entry page says it appears once payment is in, and after a refund it is gone: a picture made on the phone with the Division's look: header band in the tournament's colour (women pink, men blue, mixed yellow, open grey, as in the app), logo, "Southwest Bowls Division", the tagline in plain text, tournament name, date and place, team name, each position with the player's name, **Team number: after the draw** until a director sets it (then the number, large), the green if one was chosen, and the entry reference. It deliberately shows no payment status or amount. **Save image** downloads the PNG (the page also says to press and hold the picture if the phone ignores the download); **Share** uses the phone's share sheet when it can share a picture, and is hidden otherwise. Nothing is uploaded.

Decided (Giulia, Dec 12): the badge waits until paid (`BADGE_NEEDS_PAYMENT = true` in `entry-logic.js`), the same rule as wallet passes.

### Wallet passes later (not built)

Both would be built by a server function from the same data the badge uses (`badgeModel`: tournament, date, venue, team, players with positions, team number, reference, band colour). `docs/entries/09-wallet-pass.md` has the earlier thinking; in short:

- **Apple Wallet:** an Apple Pass Type ID and a signing certificate from the Division's Apple Developer account (the LLC enrolment that is currently blocked), plus Apple's intermediate certificate. The server builds and signs a `.pkpass` (event ticket layout, logo and strip images at 1x/2x/3x). Updates later (team number, status) go through Apple's pass update service, which needs a web service address and an auth token per pass. Certificate and key live in Vercel environment variables, never in the repository.
- **Google Wallet:** a Google Wallet API issuer account (free, in the Google Pay and Wallet Console) and a service account with its key. The server creates an event ticket class and object and returns a signed "Save to Google Wallet" link. The object can be patched later through the API.
- Either needs a function. Today there is room for one more (12 limit), and it would sit in the same `[action]` router as a new action, so it adds no function.

## Test plan with PayPal sandbox buyer accounts

Fake money only. Use the sandbox app and a sandbox personal (buyer) test account from the PayPal developer dashboard; its login is a test login. Set up steps 1 to 6 above on a Vercel Preview deployment, not Production, with two test sign-ins (a player, a director) and a test tournament with `inAppEntry` and a fee of a few dollars.

1. Pay: enter with PayPal, approve as the buyer, return: status **Paid**, badge appears, director list shows Paid and the amount.
2. Close the PayPal window without paying; later open **My entries**: still **Not paid yet**, **Pay with PayPal** works.
3. Cancel on PayPal's page: **You did not pay**; **Try PayPal again** reuses the same order; **Pay by check or cash instead** changes the method.
4. Approve, then reload the return page twice and tap quickly: one payment in the director's list, no second order.
5. Approve in PayPal, then close the browser before it returns: open **My entries**, open the entry: status checks the order with PayPal and shows Paid.
6. Webhook late or repeated: use the dashboard's webhook "resend"; nothing doubles. Try it with the app's return skipped.
7. Declined payment: use the sandbox buyer funding that declines; plain message, entry stays saved.
8. Amount check: change the fee in `events-data.json` between entering and paying; a new order is made at the new price.
9. Check and cash: enter, director marks received, player's status changes; director taps undo; director marks refunded (with the second tap) only after a pretend refund in the sandbox PayPal dashboard.
10. A second sign-in cannot see or open the first person's entry (it shows "couldn't find that entry"); a non-director cannot open the director list.
11. Production guard: on a preview deployed with `HUB_PAYPAL_ENV` blank or anything but `sandbox`, PayPal entry answers "PayPal is not available" and check and cash still work.
12. Open the app on an iPhone and an Android phone at 390 px: sign in, enter, pay, return, save the badge, share it.
13. Export: **Copy for Google Sheets**, paste into a sheet (columns line up; a team name starting with `=` is shown as text).

## Tests in this draft

- `npm test` (root): `tests/in-app-entry-server.test.js` (create, order, capture, idempotency, cancel and failure, webhook, refunds never automatic), `tests/in-app-entry-router.test.js` (one function, three off switches, function count, sandbox guard, database request shapes, no secrets or emoji in the new files), `tests/in-app-entry-logic.test.js` (form rules, plain words, badge layout, tab-separated export, the off switch in `app.js`). All use fakes; none touch a network.
- Row-level security: `member-platform/tests/in-app-entries-rls.test.js` runs the real SQL file on an in-memory Postgres (PGlite): `cd member-platform && npm install && npm test`.

## What was not verified

- The SQL has run only on PGlite with stand-ins for Supabase's `auth` pieces and roles, never on Supabase itself. Check it in a scratch project first.
- The database store (`createRestInAppStore`) and the sign-in check (`createSupabaseAuth`) were tested against fake responses only; never against Supabase. Row and column names are checked against the SQL by reading, not by running.
- PayPal: only the existing client's request shapes against a fake. Not tested with PayPal's real sandbox: the approval link name (`payer-action`), the return address format, the `ORDER_NOT_APPROVED` and `ORDER_ALREADY_CAPTURED` answers, webhook signature checking and the `custom_id` on refund events. The webhook verifies the parsed body, as the earlier backend did; if PayPal's check fails on re-serialised bodies in the sandbox, the raw body needs to be passed through.
- The screens were checked in Chrome through `scripts/entry-preview.mjs` (made-up people, pretend PayPal, a 390 px wide frame, dark mode only): enter, PayPal approve, cancel, decline, check entry, director mark received, undo, refund with two taps, team number, badge drawing. Not checked: light mode, a real phone, Safari or iPhone share and save, the clipboard copy (it never answered in the test browser; a two-second fallback box was added and not seen working), screen readers, very large text sizes.
- In the store app (the wrapped version), PayPal's return goes to the web address in the system browser; whether it comes back into the wrapped app needs universal links or an in-app browser tab, and has not been tried.
- Emails (confirmation to the player, notice to the director) are NOT built into this flow. The earlier mailer is not called. PayPal sends its own receipt.
- One team per player per tournament, and notifying teammates who are named by someone else (see `00-decisions-2026-10.md`) are not built; one person gets one entry per tournament, and teammates are just names.
- Members and guests: both may enter (decided, Giulia, Dec 12), so there is no dues check. Everyone signs in first (email, or Apple or Google once switched on), which is how entries are kept and found again. A no-account guest path is not built.

## Decisions

Decided (Giulia, Dec 12): the badge appears only after payment; email and phone are kept until the day after the tournament; members and guests may both enter.

Still open:

1. Switch-on plan and who tests (Anne) on a Preview deployment first.
2. The withdrawal rule text. Giulia says the current rule is "wonky". The screens now say: "Refunds: nobody is refunded before the tournament. After it, the director refunds players in PayPal." Needs Giulia's wording, then it goes into the privacy and terms round.
3. Whether to retire the older receipt-token backend (`service.js` and its tests) now that the router replaces its handlers.
4. Approval of the privacy wording above by John and Linda.
