# Director tools home (draft, switched off)

Written for Giulia Gallo (to decide and to switch on) and for tournament directors such as Anne Nunes (to use). Status: local draft on branch `claude/director-hub`. No database change, no new secret, and the feature ships OFF.

## What it is

Until now a director's tools were scattered: a hidden "Director tools (beta)" box on My SWD (tap your name five times), a score card, a tournament editor card, and "For directors" links at the bottom of My entries. The Director tools home puts them in one place.

1. **My SWD** shows one prominent card, **Director tools**, at the top of the director area. Only directors see it.
2. The card opens **the hub** (`/app/director`). It lists the tournaments:
   - **Today** (when a tournament is on today) or **This week**: tournaments starting in the next 14 days or finished in the last 7 days. Anything on today comes first, then by date.
   - **Coming up**: later tournaments by date. Tournaments with no date yet (or postponed) are last.
   - **Past tournaments**: older ones, newest first, folded away until tapped.
3. Tapping a tournament opens **its tools** (`/app/director/<tournament id>`): the tournament's name, date and place, then big buttons, each with one line saying what it does:

   | Button | Goes to | Shown when |
   |---|---|---|
   | Entries and payments | `/app/entries/for/<id>` | `ENTRY_ON` is true and the tournament has `"inAppEntry": true` |
   | Scores board | `/app/score/<id>/board` | `SCORE_ON` is true (for every tournament: the board itself is set up in the database by the director, which is why the line says "Set up the board first") |
   | Edit this tournament | `/app/edit/<id>` | `EDIT_ON` is true |
   | Run this event | `/app/run/<id>` | the tournament is one the run feature exists for (see below) |
   | See the public page | `/app/events/<id>` | always |

   If none of the four director tools is on for a tournament the screen says "No director tools are switched on for this tournament yet" (the public page button is still there).
4. At the bottom of the hub, only when `EDIT_ON` is true: **Start next year's tournament as a copy** (opens the editor's list, where each past tournament has its copy button) and **Add a new tournament**.
5. On a tournament's public page, a director sees a small row **Director tools for this tournament**. Everyone else sees nothing.

A tool whose own switch is off is never shown, so the hub never links to a screen that would send the person home. A test checks every link the hub can produce, for all eight combinations of the three switches.

### Run this event

`/app/run/<id>` has no switch of its own: it is open to any director, and only works for a tournament that has teams and games in the database. The only one so far is `womens-vet-novice-pairs-2026` (the old hidden box linked to it by hand). The hub shows the button for that tournament, and for any tournament that says `"runInApp": true` in `events-data.json`.

## Who sees it

Only people who are signed in **and** listed in `link_admins` (the same `is_link_admin()` check the entries list, score board and editor already use). A signed-in person who is not a director who opens `/app/director...` is sent Home. Someone who is signed out is taken to the sign-in screen and, after signing in, brought back to the address they opened (the same `afterSignIn` note the entry screens use); if they turn out not to be a director they are then sent Home. In both cases the hub files are not downloaded. The answer is asked once per sign-in and kept for the session (so the tournament page row costs no extra request). This only decides what to show: the database enforces the real rule on every read and write.

If the check cannot be made (no signal), the person sees "This didn't load. Try again", not Home.

## When the hub is on, what changes on My SWD

Only the **director** parts move into the hub. What players use stays where it is.

- The hidden five-tap "Director tools (beta)" box is not used (directors see the card automatically).
- Score card: the director's "Score board" links and "set up another tournament" picker are gone. A skip still sees "Enter scores".
- Tournament editor card: gone (the hub reaches the editor).
- Entries: the "Entries lists for directors" link is gone; on My entries, the "For directors" block is one button, **Open Director tools**. A player still sees "My entries".

With the hub off, all of this is exactly as it is today.

## How to switch it on

1. The tools you want in the hub must be on first (each has its own steps in `docs/in-app-entry.md`, `docs/score-entry.md`, `docs/event-editor.md`). The hub works with any mix: it only shows what is on.
2. Each director's sign-in email must be in `link_admins` (see "Who is a director" in `docs/score-entry.md`).
3. In `assets/app/app.js` change `var DIRECTOR_ON = false;` to `var DIRECTOR_ON = true;`.
4. Bump `VERSION` in `sw.js` so phones fetch the new file. The test "the Director tools home ships switched off" must then be changed too.

## Files

| File | What |
|---|---|
| `assets/app/director-logic.js` | The rules: order of tournaments, which buttons, their words. Plain functions, tested |
| `assets/app/director.js`, `director.css` | The two screens, loaded only when a director opens one |
| `assets/app/app.js` | The switch, the director check, two routes, the My SWD card and the tournament page row |
| `assets/app/score-entry.js`, `entry.js`, `event-editor.js` | A one-line change each: hide the director parts when the hub is on |
| `scripts/director-hub-preview.mjs` | Local preview, all switches forced on in what it serves |
| `tests/director-hub.test.js` | The tests |

## Trying it on this computer

`PORT=8801 node scripts/director-hub-preview.mjs`, then open http://localhost:8801/preview. Sign in as **Dana Director** (a director) or **Pat Sample** (a player, sent Home from the hub). Tournaments are made up and dated around today so every group has something. The pretend database is empty apart from "who is a director", so the entries list, score board and editor open but show no data. Nothing leaves the computer and no file is changed on disk. Open it at 390 px wide.
