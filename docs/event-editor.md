# Director tournament editor (draft, switched off)

Status: first version, written 2026-12-11. Local draft on branch `claude/event-editor`. Nothing is applied to the database and the feature is OFF.
Written for: Giulia Gallo (to decide and to switch on), and Anne Nunes and the other tournament directors (to use).

## What it does

Today every change to a tournament (a flyer link, the fee, 2-bowl or 3-bowl triples, the deadline, whether entries are open, the
contact, the rules, the schedule) means editing `events-data.json` by hand. With this feature a director does it in the app:

1. My SWD shows a "Tournament editor" box to signed-in directors. It opens **Edit tournaments**.
2. The list shows drafts, "Coming up", and "Past tournaments". Each past tournament has a big button **Start 2027 as a copy**.
3. A tournament opens as one simple form with big buttons. Date and deadline have a date picker (no typing). "Open / Closed /
   Automatic" is three big buttons. The flyer is a pasted link. At the top a card says **What members will see** and it updates
   as the director types. **Save** is always at the bottom of the screen.
4. **Revert to the original** removes the director's changes and goes back to what `events-data.json` says.
5. **Add a new tournament** starts a blank form.

Boxes a director can change (and nothing else): name, short line under the name, date, time, kind of game (singles, pairs, triples,
fours, rinks), game details (for example "Triples, 2 bowls each"), entry fee, entry deadline, entries open / closed / automatic,
contact (name, phone, email, mail-to address, checks payable to), club (name, address, phone), rules (a list), schedule (a list),
flyer link, and the notice banner (title and text). PayPal buttons, entry lists, draw sheets and results cannot be changed here.

### Start next year as a copy
Copies a tournament to a **new id with the new year** (`womens-ca-bears-2026` becomes `womens-ca-bears-2027`). The old entry is never
touched: the copy is a new row, and a test checks the old tournament is identical afterwards.

- Copied: name (year swapped), short line, time, kind of game, game details, fee, club, contact, rules, schedule.
- Left empty for the director to fill in: **date, deadline, flyer, notice**. **Entries start closed.**
- Never copied: PayPal, entry list sheet, draw sheet, live scoring link, conditions of play, status.
- The copy starts as a **draft only directors can see**. The director chooses "Yes, show it" when ready.
- Rules and schedule lines that still mention last year are marked "Check line 7: still mentions 2026" because they are copied word
  for word and may hold an old date.
- Past tournaments open with "This tournament is over" and offer the copy first. "I need to fix a mistake in this old entry" is a
  second, smaller button, so last year's entry is not edited by mistake.

## How it works

```
events-data.json  (the base, still edited by Giulia for anything the editor cannot change)
        +  public.event_overrides  (database; only the changed boxes, or a whole new tournament)
        =  what the app shows
```

At startup the app reads `event_overrides` and lays it over `events-data.json` (`mergeOverrides` in
`assets/app/event-editor-logic.js`). Same pattern as `event_links` (0007). If the table is missing, empty, slow (3.5 seconds) or the network
fails, the app shows `events-data.json` exactly as before. Rules of the merge: a changed box wins; a box not mentioned is untouched;
an empty value clears the box; "automatic" removes an explicit open/closed; a new flyer link replaces both the old file link and the old
local file (the app prefers the local file); a row that says it is a new tournament can never take over an id that already exists in
`events-data.json`; every value is checked again on the way in, and one bad value is dropped without breaking the page.

**Important for Giulia:** if a box has been changed in the app, editing the same box in `events-data.json` will not show, because the
app's change wins. Use "Revert to the original" first (or edit the box in the app).

### Files
| File | What |
|---|---|
| `member-platform/supabase/0021_event_editor.sql` | Table, checks, row-level security, stamp trigger. **NOT APPLIED.** Number 0021 is the next free one after 0020 (score entry). |
| `assets/app/event-editor-logic.js` | The rules: what may be changed, the merge, the copy, the form diff. Plain functions, also used by `event.html` |
| `assets/app/event-editor.js`, `event-editor.css` | The screens, loaded only when a director opens one |
| `assets/app/app.js` | Flag `EDIT_ON`, the merge in `loadEvents`, four routes, one box on My SWD (all additive) |
| `event.html` | Flag `OVERRIDES_ON`, merge before the page draws |
| `tests/event-editor-*.test.js`, `member-platform/tests/event-editor-*.js` | Tests (`npm test` in the repo root, and in `member-platform`) |
| `scripts/event-editor-preview.mjs` | Local preview with made-up people and a pretend database. Sends nothing anywhere |

Addresses: `/app/edit`, `/app/edit/<id>`, `/app/edit/<id>/copy`, `/app/edit-new`.

## The data it stores

One row per changed or director-created tournament in `public.event_overrides`:

| Column | Meaning |
|---|---|
| `event_id` | Tournament id: lower-case letters, digits and hyphens, 3 to 80 characters, unique |
| `is_new` | false: changes to a tournament in `events-data.json` (only changed boxes). true: created by a director (everything is in the row) |
| `hidden` | New tournaments only. true = a draft members cannot see |
| `copied_from` | For a copy: the id it came from |
| `fields` | The changed boxes as JSON, limited to the list above, each with a length limit |
| `updated_at`, `updated_by` | Filled in by the database (not by the app): when, and the director's sign-in email |

Two directors at once: the form remembers the `updated_at` it loaded. Save and Revert only match that exact version (`updated_at=eq.<value>`). If the row changed or was removed meanwhile, nothing is written, the director sees "Someone else changed this tournament" and a "Load their changes" button. Every write also asks the app for a fresh sign-in token first, so a form left open for hours still saves.

Checks in the database (and the same checks in the browser, with plain-word messages; one shared list of cases is run against both
so they cannot drift apart): only the allowed box names; each text has a length limit; **no `<` or `>` and no control characters**;
the flyer link must be **https** and from Google Drive, Google Docs, swlawnbowls.org, swlawnbowls-website.vercel.app or
static1.squarespace.com; email and phone have a shape; the map link must be a Google Maps link; at most 40 rules and 30 schedule lines.
On top of that the app **escapes everything it draws** (`esc()`), and `mergeOverrides` re-checks every value read from the database.

## Who can edit, and privacy

- **Who:** only people in `public.link_admins`, checked by `public.is_link_admin()` (the same list that already controls event links and
  "Run this event"). Everyone, signed in or not, can read the changes (they are public tournament details). Drafts are readable only by
  directors. Writing is allowed only to directors; the table's own grants stop signed-out visitors even if a policy were wrong.
- **To add a director** (do this at go-live, not done in this draft), in the Supabase SQL Editor, using the email the person signs in with:
  `insert into public.link_admins (email) values ('their-sign-in-email');`
- **Privacy impact:** only tournament details. The one piece of personal information is the **tournament contact** (name, phone, email,
  postal address), which the Division already publishes on every tournament page. No member data, no entries, no payments. The editor
  records the director's sign-in email (who changed it, when) in `updated_by`. Nothing here needs a change to the privacy policy, but
  Giulia may want to mention that director edits are logged with the director's email.
- **Safety:** a director can break only the boxes in the list. Revert removes the row. There is no history of earlier edits (a later
  step could add one).

## Flyer links now, and file upload later

First version: the director pastes an https link. Google Drive "view" links and Google Docs "edit" links are converted to the "preview"
form so they show inside the app. In the Drive share box the director chooses "Anyone with the link". A "Test the link" button opens it.
Note `static1.squarespace.com` is allowed because the Division's old flyers live there, but CLAUDE.md warns Squarespace links stop working
when the subscription ends. The better home is the Division website or Drive.

**Later: a real file upload (design only, not built).**
- A public Supabase Storage bucket `event-flyers` (public read). Path `<event id>/<year>-flyer.pdf`.
- Storage policies: anyone can read; only `is_link_admin()` can insert, update or delete. Limit: PDF, JPG or PNG, 5 MB, checked by the
  bucket settings and again in the app.
- The form gets a big "Choose a flyer file" button (the phone's file picker, so older directors can pick straight from Files or Photos);
  after upload the app stores the public link in the same `flyerUrl` box, so nothing else changes.
- The check constraint `eo_flyer_url` (and `FLYER_RE` in the logic file) gets one more allowed address:
  `https://<project>.supabase.co/storage/v1/object/public/event-flyers/...`. That is one new migration.
- Keep old flyers when a copy is made: the copy starts with no flyer anyway.

## Alerts: the gap (design only, not built)

Alerts such as "Entries are open" are sent by `.github/workflows/notify.yml` when `events-data.json` changes on `main`
(`scripts/diff-notifications.mjs`). **An edit made in the app goes to the database, so it does not change `events-data.json` and
sends no alert today.** That includes entries opened, a new date or time, and a cancellation made through the notice title.

How to close the gap later:
1. A Supabase Database Webhook on `event_overrides` (insert and update) calls a new endpoint, for example `/api/push/overrides-changed`,
   with a shared secret (like `NOTIFY_SECRET`).
2. The endpoint reads `events-data.json` and all override rows, builds the "before" (with the old row) and "after" (with the new row)
   merged events using the same `mergeOverrides`, and passes them to `diffNotifications()`.
3. The results go through the existing sender. The "Entries are open" alert already de-duplicates with `claim_alert('entries-open:<id>')`
   from 0017, so opening, closing and reopening alerts only once.
4. Until then, Giulia (or a director) can also set `entriesStatus` in `events-data.json` for the one change that must alert.

## Where the changes show, and where they do not (yet)

- **The app:** everything that reads tournaments through `loadEvents` (lists, detail, home, calendar, search, alerts bar).
- **event.html (the website page):** yes, behind its own flag `OVERRIDES_ON`. It reads the same rows and uses the same merge. It still
  has no idea of `entriesStatus` (it shows the PayPal form whenever the file has one), exactly as before.
- **Not merged:** `site-home*.html`, `tournaments-*.html`, `open-tournaments.html`, `api/events.js`, `api/sync-links.js`,
  `api/_lib/gatedScoring.js`, the alert scripts, the "Run this event" and score-entry tournament pickers, and the welcome-screen count.
  These read `events-data.json` directly. A new director-created tournament will therefore not appear on those pages or in those pickers.
  Merging them is the same few lines each, but each needs its own check, so they are left for a second step.
- The app is the first target, as intended.

## Switching it on (Giulia decides when)

1. Run `member-platform/supabase/0021_event_editor.sql` in the Supabase SQL Editor as one file. Applying it changes nothing for members.
2. Add the directors to `link_admins`.
3. Set `var EDIT_ON = true;` in `assets/app/app.js` (and `const OVERRIDES_ON = true;` in `event.html` for the website page).
4. Bump `VERSION` in `sw.js`, then merge. (The draft does not bump it so it does not clash with other branches.)

To undo: set the flags to false. The commented drop statements at the bottom of the SQL file remove the table.

## Testing

- `npm test` (repo root): rules, merge, validation and whitelist, the copy, escaping on the real screens (with planted `<img onerror>`
  text), the flag-off wiring, and a check that every real tournament in `events-data.json` passes through the form unchanged and can be copied.
- `npm test` inside `member-platform` (after `npm install`): row-level security and the field checks on a local in-memory Postgres (PGlite).
  The database and the browser code are run on the same list of about 100 cases and must agree.
- Preview: `node scripts/event-editor-preview.mjs`, then open http://localhost:8794/preview. Made-up people, a pretend database,
  nothing sent anywhere. `/preview/go?who=director&to=/app/edit` signs in and opens a screen in one step.
- Not tested: the real Supabase project (nothing was applied), a real phone, VoiceOver, and the real Google Drive flyer preview (the preview
  used a made-up Drive id).
