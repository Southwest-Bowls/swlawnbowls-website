# Tournament entries, payments and director tools: design drafts

The earlier "SWD Hub" project is retired. These documents are the current plan for in-app tournament entry, payments and director tools, replacing the Google Sheets.
`docs/SWD-Hub-PRD.md` is the OLD plan and is kept only as background; where it disagrees with these files, these files win.

| File | What it covers |
|---|---|
| 00-decisions-2026-10.md | **Latest decisions (Oct 27-28 2026). Wins over the files below where they differ.** |
| 01-entry-flow.md | States, screens and edge cases for entering |
| 02-schema.sql | Draft database design (NOT applied) |
| 03-payments.md | PayPal design, check and cash, refunds by hand |
| 04-td-console.md | Director screens |
| 05-notifications-and-copy.md | Email and message wording |
| 06-risks-and-test-plan.md | Risks, tests, go-live gate |
| 07-paypal-sandbox-setup.md | Sandbox app, secrets, tests |
| emails/ | Branded confirmation email template and preview |

**Built draft (2026-12-11, switched off):** `../in-app-entry.md` describes the in-app enter, pay and badge flow as built. The five endpoint files described in `08-backend-notes.md` were folded into one function, `api/entries/[action].js`.
