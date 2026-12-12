# Rolling the tournaments over to a new year

Written for Giulia and whoever helps with the website. Plain steps, no coding.

Every year the tournaments come back with new dates and a new flyer. The script
`scripts/rollover-events.mjs` makes next year's entries from this year's, so
nobody retypes them. The flyer person then fixes only what changed.

Nothing goes live until the change is merged to `main`. The script only edits
`events-data.json` on your computer.

## 1. Run it (once, when the preliminary schedule is ready)

In Terminal, from the website folder (use a branch or a worktree, not `main`):

    node scripts/rollover-events.mjs --from 2027 --to 2028

That is a dry run. It prints one block per tournament and changes nothing. Read
it. Then run the same line with `--write` on the end to save:

    node scripts/rollover-events.mjs --from 2027 --to 2028 --write

Run it twice and the second time adds nothing, so a repeat is safe.

Then run `npm test`, check the pages, and open a pull request as usual. The pull
request is the moment to look at the "needs a look" lines below.

## 2. Where the dates come from

The script reads `scripts/rollover-dates/<year>.json` (for 2027 that is
`scripts/rollover-dates/2027.json`). It holds one line per tournament: the start
and end date, the row it matched in Anne's preliminary schedule, and a
`confidence` of `high` or `check`.

- To make the file for a new year, copy the 2027 one, then replace the dates by
  reading Anne's sheet (the same sheet the `/2027-tournament-schedule` page shows).
  Keys are last year's ids, for example `mumma-mixed-pairs-2027`.
- A tournament with no line in the file gets the date **Date to be confirmed**.
  Nothing is guessed.
- The script writes the weekday itself, so a wrong weekday cannot be typed. The
  test compares the weekday to Anne's sheet too.
- If Anne's sheet changes, edit the dates file and the date in `events-data.json`
  by hand for the entries that changed (the script never overwrites an entry that
  already exists).

## 3. What each new entry looks like

Copied from last year: subtitle, time, schedule, format, format details, club,
fee, rules, novice definition, livestream notice, contact, category.

Not copied, because they belong to last year: flyer, conditions of play, PayPal
button, the entry and live scoring sheets, the registration link and
instructions, the deadline, any alert, status (for example "cancelled") and
`entriesStatus`.

Every new entry has:

- a new id and a title with the new year (a title with no year, such as "24th
  Jack Beckley Friendship Tournament", gets the next number, "25th", and is
  flagged so a person checks it);
- `entriesStatus: "upcoming"`, so the app says **Upcoming** and never "Entries
  open", no entries-open alert is sent, and the entries server does not take
  entries;
- the line **"Details for 2027 are being confirmed. The flyer will be posted here
  when it is ready."** in the `deadline` field. On the website it shows in the
  entry deadline box, and in the app on the tournament page under "Entry". It is
  not an `alert`, on purpose: an alert on every tournament would put dozens of
  notices in the app's bell.

## 4. The flyer step (the person who has the flyer)

When a director sends the flyer, open that tournament's entry in
`events-data.json` (search for its id, for example `groves-mixed-triples-2027`)
and compare it with the flyer. Fix only what differs:

1. **date** and **time**, if Anne's sheet and the flyer disagree.
2. **club** (name, address, map link) if the venue changed, **contact**, **fee**,
   **formatDetails**, **schedule**, **rules**, **noviceDefinition**.
3. **flyer** and **cops**: add the PDF under `pdfs/<id>/` and fill `localPath`
   (and `externalUrl` if the flyer is online).
4. **deadline**: replace the "being confirmed" line with the real one, for
   example `Entry deadline: Saturday, October 16, 2027`.
5. **How people enter**: `registrationUrl` / `registrationLabel`, or
   `registrationInstructions`, or the `paypal` block, and the `entries` and
   `liveScoring` sheet links, as the flyer says.
6. When the organizer opens entries, change `entriesStatus` from `"upcoming"` to
   `"open"`. That is the signal that sends the "Entries are open" alert and shows
   the Enter button. Not before.
7. Run `npm test`, then open a pull request.

Until a flyer is checked, the entry keeps the note, so visitors can see it is not
final.

## 5. What the script cannot know (it prints these as "!" lines)

- **Text copied from last year that mentions a date or year.** The novice
  definition says "if you started bowling on or after April 1, 2024..." and some
  rules mention "October 3" or "2026". These are copied as they were, and listed
  so the flyer person fixes them. The novice date in particular moves every year.
- **Titles and subtitles that say "Inaugural", "2nd Annual", or a number.**
- **A date match marked `check`** in the dates file (the name or venue in Anne's
  sheet differs from the entry, or two rows were combined).
- **A venue that changed.** The club is copied from last year. Compare it with the
  Location column in Anne's sheet.
- **Tournaments in Anne's sheet with no entry from last year**, and the other way
  round. The script does not invent entries. Add a new tournament by copying an
  existing entry by hand, as in README.md.

## 6. Things to know

- **A "Date to be confirmed" entry does not appear in the app's Upcoming list or
  on the home screen** until it has a date, because the app has nothing to sort it
  by. It is still found by search, on its club page, and by its link. It is never
  shown as Past or Completed. Fill the date as soon as it is known. (The old
  website lists skip entries without a date too.)
- When a "Date to be confirmed" entry later gets a real date, anyone who saved
  it is told "has a new date". That is correct, and there is nothing to do.
- `api/sync-links.js` (the calendar link and deadline sync) only looks at one year
  of the Google Calendars and has its own list of 2026 names inside the file.
  When the 2027 calendar is in use, that file needs its year and name list updated
  by a developer. Until then the 2027 entries are not touched by it.
- `paypal-test-coronado` is a test page, not a tournament. The script skips it.
  It says "delete after use", so you may want to remove it.
- To undo before merging: `git checkout events-data.json`.
