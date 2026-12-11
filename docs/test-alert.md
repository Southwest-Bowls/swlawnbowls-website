# "Send me a test alert": how it stays safe

Written for the webmaster and whoever reviews alert changes. Status: draft, not live. The database file
(`member-platform/supabase/0016_test_alert.sql`) has not been run.

## What it does
In the store app, More > App settings > Tournament alerts, once alerts are on for the phone, a button
"Send me a test alert" sends one notification ("Test alert: SW Bowls alerts are working on this phone.") to that
phone and no other. Tapping it opens the app home. The page shows the result in plain words.

## Why it cannot reach anyone else
- **New, separate endpoint** `POST /api/push/test` (`api/push/test.js`, logic in `api/push/_lib/testAlert.js`). The
  broadcast sender `api/push/notify.js` is untouched.
- **It does not use `NOTIFY_SECRET` and ignores `NOTIFY_LIVE`.** A secret that can message everyone is the wrong key
  for a button every member can press. This endpoint can only message the caller's own phone, so the dry-run
  switch has nothing to protect and is not read. A test in `tests/test-alert.test.js` fails if either name appears.
- **Who is asking comes from Supabase, not from the request.** The app sends the member's sign-in token; the server
  asks Supabase `/auth/v1/user` who it belongs to. No token, or a bad one, gets 401 before any database or phone
  is touched. The body names no person.
- **One phone, checked in the database.** The body carries this phone's alert token. The database function
  `claim_test_alert(member id, token)` returns it only if that token is registered to that signed-in member; a
  made-up token or someone else's gets "no_device". It returns at most one row. The code builds exactly one message:
  no list, no event ids, no loop.
- **One test per phone per minute.** The function records `last_test_alert_at` in the same statement that checks
  ownership, so two quick taps cannot both pass. The time is recorded before sending, so a failing send cannot be
  used to hammer Apple or Google either.
- **The function is closed to app users.** `claim_test_alert` is granted to the service role only (same pattern as
  `devices_for_events` in 0015). A member cannot call it directly or ask about other people's phones.
- **If the phone is gone** (Apple 410 or Firebase UNREGISTERED), only that one token is forgotten, using the existing
  `forget_devices` function with a one-item list.
- **Sending reuses the existing code** (`sendApns` for iPhone, the same Firebase call and keyless Google sign-in for
  Android). No new credentials.

## Answers the app can show
sent, rate limited (wait a minute), this phone is not set up (turn alerts off and on), iPhone or Android alerts not
set up on our side (APNs key or Google keyless setup missing), signed out, could not send. The server returns a short
code in `result`; the wording lives in `assets/app/app.js` (`TEST_ALERT_SAYS`).

## Before it goes live (needs a person)
1. Run `0016_test_alert.sql` in the Supabase SQL Editor (after 0013 and 0015).
2. Deploy. Nothing new to set in Vercel: it uses the existing `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
   Firebase and Apple settings from `docs/alerts-keyless-setup.md`.
3. Try it on a real TestFlight iPhone and a real Android phone. The automated tests use fake senders and a fake
   database only; nothing here has been sent to a real phone.
