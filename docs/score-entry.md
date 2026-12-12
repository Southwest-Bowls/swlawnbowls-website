# Skip score entry (draft, switched off)

Status: first version, written 2026-12-11. Local draft. Nothing is applied to the database and the feature is OFF.
Written for: Giulia Gallo (to decide and to switch on), and Anne Nunes and the other tournament directors (to use).

## What it does

The draw stays in the director's Google Sheet. The app does not hold the draw.

1. A skip gives their own team number once per tournament (from their draw card). They cannot send scores without it.
   Only the skip sends scores (pairs and triples).
2. For each game the skip picks the game number (and the kind of match if the tournament has them), types the other
   team's number and both scores, checks them on a "Check your score" step, and sends.
3. The app pairs the two reports. A reports "A vs B, a to b". B reports "B vs A, b to a".
   - both in and agree: green, confirmed
   - both in and different: red for both, flagged for the director
   - one only: grey, waiting
   Nothing is confirmed by one person alone.
4. Once a match is green (both agree, or the director settled it) it is locked in the database: skips can no longer add,
   change or withdraw a report for it. Only a director can change it, by choosing a new score ("Change this score" on the
   board) or by removing a report, which opens the match again. A skip is told "That game is confirmed. Ask the tournament director."
5. The director has one board per game number showing every match as green, red or grey. A red match is settled by tapping
   one skip's version or typing the right score. A "Copy scores" button copies the agreed scores for one game as tab-separated
   text, one row per team in team-number order (Pts for, Pts vs), ready to paste at team 1's cell of the sheet
   (the standard template has team N on row N+4). Only green matches are copied; other teams get an empty row so rows stay lined up.
6. The director is told in the app (a yellow "N games have both scores in" bar on the board) when both reports for a game are in,
   whether they match or not. Phone alerts are not part of this draft.
7. Every settled match also gets a stored winner (see "Winners and the knockout day").

Not built: any write-back to Google Sheets (a later step). Not built: the CA Bears screens (the data model allows them).

## Switching it on

`var SCORE_ON = false;` near the top of `assets/app/app.js` (next to SAVE_ON). While false: the addresses below send people Home,
My SWD shows nothing extra, and the score files are never downloaded. To switch on: apply the SQL, set it to true, bump the
service worker version in `sw.js`, merge. Giulia decides when.

Addresses: `/app/score/<event id>` (skip), `/app/score/<event id>/board` (director), `/app/score-code` (type a tournament code).
My SWD shows a "Scores" section when SCORE_ON is true: open tournaments for signed-in members, a "Score board" link for
directors, and "Enter scores with a tournament code" for people not signed in.

## Files

| File | What |
|---|---|
| `member-platform/supabase/0020_score_entry.sql` | Tables, row-level security, functions, triggers. NOT APPLIED. Number 0020 leaves 0016 to 0019 free for the alerts work. |
| `assets/app/score-logic.js` | The pairing and Copy rules as plain functions (also used in the browser) |
| `assets/app/score-entry.js`, `score-entry.css` | The three screens, loaded only when needed |
| `assets/app/app.js` | Flag, three routes, a small loader, one placeholder on My SWD (all additive) |
| `tests/score-logic.test.js` | Rules tests, run by `npm test` |
| `member-platform/tests/score-entry-rls.test.js` | Database tests on a local in-memory Postgres (PGlite), run by `npm test` inside `member-platform` after `npm install` |
| `scripts/score-entry-preview.mjs` | Local preview with made-up people and a pretend database. Sends nothing anywhere |

Preview: `node scripts/score-entry-preview.mjs`, then open http://localhost:8793/preview.

## Who is a director (do this at go-live; not done in this draft)

The board and the director's powers use the existing `public.is_link_admin()` check (table `link_admins`, from 0007). No director
is added by this work. At go-live Giulia adds the three directors, using the email each one signs in with, in the Supabase SQL Editor:

    insert into public.link_admins (email) values ('anne-signin-email'), ('bill-signin-email'), ('giulia-signin-email')
    on conflict do nothing;

(Emails must be lower case. To remove one: `delete from public.link_admins where email = '...'`.) These people can then also
use "Run this event", so add only people who should have that.

## Director setup, per tournament

On the board (or `/app/score/<event id>/board`, also reachable from My SWD): Setup, then number of teams, number of games,
optional kinds of match (for example Triples, Singles), then "Open score entry". Close it when the tournament is over.
Team ids may carry a letter (Vet Novice Pairs: 1B). Plain numbers and letter numbers are kept apart, and Copy scores has one
button per numbering.

## Players without a Southwest account (decided with Anne, December 2026)

Visiting players from other divisions and countries play in Southwest tournaments, so entry also works without an account.

- The director makes a six-character tournament code on the board ("Players without a Southwest account"). It uses letters and
  digits with no 0, O, 1 or I. The board shows it and can copy a link that opens the right tournament with the code filled in.
- A visitor types the code, a name or initials, and their team number. Their phone makes a random key kept on that phone.
  Only a hash of the key is stored. After that the screens are the same as for members.
- Abuse resistance:
  - Two matching reports are always needed to confirm. One person alone can never make a game green.
  - Wrong codes: 8 tries in 10 minutes per phone, 30 per 10 minutes for everyone, then guesses pause. The cost: someone flooding
    wrong guesses can pause the no-account path for a few minutes. Signed-in members are not affected.
  - Writes: 20 per 10 minutes per phone, 600 per 10 minutes per tournament.
  - A team number someone already gave (member or visitor) is refused for visitors; the director can remove a claim.
  - The director can make a new code (the old one stops at once) or switch the code off, and sees a name and "(no account)"
    next to every report.
  - Visitors can only report as their own claimed team, only while the tournament is open, only for games and kinds of match
    the director set up, with scores 0 to 99.
  - Known limit: someone who has the code and claims a team number before its real skip does could send wrong scores for it.
    The real skip then sees red, the director sees names and fixes it. A quick way to free a squatted number is the Remove button.
- Names are cleared automatically (see "Names are kept for the tournament day only"). The director can also tap "Remove guest
  names now": visitors' names and phone keys are deleted at once, the scores stay.

## Names are kept for the tournament day only

- A signed-in member's name is taken automatically from their verified membership record (nobody types it, and a skip cannot
  set a different one). If the account is not linked to a membership record the director just sees "Member". Visitors type a name or initials.
- A name lasts until 6 am California time on the morning after the skip last used score entry (claimed a team, or sent or
  changed a score). A two-day tournament keeps names while skips keep sending scores; a name is cleared the first morning
  after its owner stopped.
- Clearing is done inside the database by `score_clear_expired_names()`, which blanks the display names (members' and visitors')
  that are past that time. It runs whenever any report is written and whenever a director opens the board, so it needs no
  serverless function (the site is near the Vercel limit) and no schedule. Optional belt and braces: if pg_cron is switched on in
  Supabase, a one-line schedule is in a comment at the bottom of the SQL file.
- Scores, team numbers, results, winners and the visitor phone-key hash stay (the keys go with the manual "Remove guest names now").
  If a skip sends another score later, a member's name comes back for that day; a visitor's name stays blank until they give it again.

## What it collects

| Data | Who | Kept | Who can see it |
|---|---|---|---|
| Team number (like 7 or 1B) | each skip, per tournament | with the tournament record | the skip; directors |
| Name (members: from their membership record, automatic; visitors: typed, name or initials, 40 characters) | each skip, per tournament | cleared automatically at 6 am California time the morning after it was last used; also removed when the account is deleted, or when the director taps Remove guest names now | directors only |
| Scores, game number, kind of match, opponent's team number | each skip, per game | as the tournament record | the skip sees their own and, once they have reported a game, the other skip's numbers for that game; directors see all |
| Who sent a report | sign-in id (members) or hash of a phone key (visitors) | members: cleared when the account is deleted (scores stay); visitors: cleared by "Remove guest names now"; the name shown for it is cleared as above | directors (as a name until cleared) |
| Director's chosen score and who chose it | directors | with the tournament record | directors |
| Stored winner per settled match | automatic | with the tournament record | directors |
| Tournament code | director | until rotated | directors |
| Rate-limit log (hash of phone key, time) | automatic, visitors only | deleted after one day | nobody through the app |

No email, phone number, location or payment data is collected by this feature. The server's own request logs (which hold IP
addresses) are the hosting provider's and are not read by this feature.

## Privacy text and store data-form changes it would need

Do these in the same pass as the pending privacy-text fix, and ask before publishing anything.

Privacy policy (`legal-data.json` and `privacy.html`, plus the in-app copy; they must match):
- New paragraph: "If you are the skip of a team, you can send your team's game scores. We keep your team number, the scores you
  send, the game they belong to, and the name you give. Only tournament directors see your name. Visiting players without an
  account can do the same with a tournament code, a name or initials, and a team number; a random key on your phone stands in
  for an account."
- Retention: "Names are kept only for the tournament day. Members' names come from their membership record and visitors' names are what they type; both are cleared automatically at 6 am California time on the morning after the player last used score entry, and tournament directors can clear them sooner. Scores, team numbers and results stay as the tournament record. Deleting your account removes your name and clears the link between you and your scores."
- Say that a member's name is taken from their membership record, not typed.
- Mention that the other skip in a game sees your score for that game once they have sent theirs.

Apple App Privacy ("nutrition labels"): add Other User Content (scores and team numbers) and Name (the name given when sending
scores), linked to the user for members, used for App Functionality, not for tracking. Visitors use a random identifier, not an account.

Google Play Data safety: add Personal info > Name (optional, shared with tournament directors) and App activity > Other
user-generated content (scores, team numbers); collected for app functionality; deletion available through the existing
delete-account route plus the director's "Remove guest names".

Because this adds screens and new data, it ships in a new store release, not only on the website.

## Fixes after code review

- A visitor keeps the same phone key for a tournament when they come back or type a new code, so their team number and scores stay theirs.
- The other skip's reports are shown with an opaque label (`ref`, a row number, no identity), so two people on one team who disagree show red to the other skip, as on the director's board.
- Each match's result is refreshed under a database lock for that match, so two skips saving at the same moment cannot both miss each other.
- A skip is also shown the reports of other skips on their own team for a match they reported, so a team whose skips disagree is red for everyone (not green for one of them).
- A report cannot be pulled out of a settled match by changing the opponent or team number (visitors and members); the team number is frozen while a settled match depends on it.
- The director's list keeps reports apart by row number even after an account or phone key is removed. The board refreshes from the moment a tournament has a setup (including right after the director creates it). A visitor's code must belong to the tournament on the screen; another tournament's code is refused and nothing is sent to it.
- Opening a score screen and leaving before its files finish loading no longer draws the score screen over the new screen.

## Winners and the knockout day (Southwest triples, second day)

The table `score_results` holds one row per settled match: the two teams, the two scores, `outcome` ('win' or 'tie'),
`winner_team`, who settled it ('agreed' or 'director') and when. Database triggers keep it current as reports, edits,
withdrawals and director choices arrive. It uses the same rule as `score-logic.js`; a test runs random sequences through both
and checks they agree. A later "mark winners in the sheet" step (the "x" next to the winning team) reads this table; nothing
writes to the sheet in this draft. The board shows "Team N wins" on settled matches.

## Games with several matches (CA Bears)

A match is identified by (game number, kind of match). Game 1 = Triples + Singles, Game 2 = Rinks, Game 3 = Pairs A + Pairs B
are three games whose kinds of match are Triples, Singles, Rinks, Pairs A, Pairs B in the director's list. Each match is paired,
settled and has its own winner. Both the skip and director screens already offer the kinds of match. What is NOT done: a CA Bears
layout in Copy scores (the Bears sheet has uneven rink columns), and a team-number rule for sub-matches.

## Tests and what is and is not verified

- `npm test`: 221 tests pass, including 60 for the rules and 4 for the app.js hooks and preview server.
- Database file tested on PGlite (local Postgres in memory, with stand-ins for Supabase's auth and roles): 46 tests for row-level
  security, locked matches, the code, the no-account path, rate limits, results, names and clearing, and the parity run.
- Screens exercised in a real browser against the local preview at 390 and 320 pixel widths, dark mode and extra large text.

Not verified: the SQL on a real Supabase project (PGlite is Postgres but not Supabase; run it first on a branch or practice
event, then the advisors); the PostgREST upsert calls (`on_conflict` with merge-duplicates) against the real API; Safari on a real iPhone;
the Capacitor store apps; anything over real mobile signal; the director's "Copy scores" paste into a real Google Sheet; the
guest path with the real publishable key (the app sends no Authorization header for guest calls); tab bar overlap on small phones
with the real browser chrome; screen reader use.

## Decisions made (Giulia, December 2026)

1. Settled matches are locked in the database; only a director changes them. Done.
2. The wrong-code lockout (it can pause the visitor path for a few minutes) is acceptable. Kept as designed.
3. Names are kept for the tournament day only, cleared automatically the next morning; manual button kept. Done.
4. Members' names come from their account, no typing. Done.
5. Directors are added at go-live (Anne, Bill Brault, Giulia Gallo); see "Who is a director".

Still open: phone alerts for the director when both reports are in are not built; CA Bears Copy-scores layout is not built.
