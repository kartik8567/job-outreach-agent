# QA pass, 18 Dec 2026

The whole pipeline was checked in two ways:

1. **Automated, with mock providers** (mock LLM, mock Gmail, offline fixtures, no network): `npm test`, 212 tests.
2. **Live, read-only**: every page, asset and page API of the running app (port 8209), plus the counts on Today and Emails compared against the database. Nothing was sent, no Gmail draft was made or changed, and no model was called (0 new `api_usage` rows).

## Checklist

| # | Step | What was checked | Where | Result |
|---|---|---|---|---|
| 1 | Discovery | ATS boards, HN, funding feeds and job alerts find companies; running twice adds nothing; suppressed domains are never re-added | discover: "running discovery twice does not duplicate anything", "suppressed domains are never re-added by discovery"; sources: "funding feeds: headlines parsed in code ..."; funding-names: "discovery never re-adds a company whose name was skipped" | Pass |
| 2 | Already-emailed leads | A new job post or news item for a company already emailed is kept on that company as history, never a new company or a new email | duplicates: "discovery: a new lead for a company already emailed is kept on it as history, never a new company" | Pass |
| 3 | Filters | Role, seniority, place, freshness, scam posts, job-board domains | match: "role, seniority and location filter ..."; sources: "freshness ..."; icp: "scam job posts are skipped with the reason"; live-fixes: "job boards and aggregators are never a company domain" | Pass |
| 4 | ICP and website | Fit score with reasons, auto-skip, website from the article / ATS page / likely domains, parked domains rejected | icp: "a real software startup scores high ...", "the gate: a failing company is skipped before research ...", "likely domains: a parked / for-sale page is rejected ..." | Pass |
| 5 | Research | Every brief fact has a source URL that was seen; search and fetch budgets hold | pipeline: "every fact in the brief carries a source URL that was actually seen"; live-fixes: "research never goes past the per-company search and fetch budgets" | Pass |
| 6 | Contact | Only addresses published on a page; never guessed; founders first | pipeline: "contacts are only addresses literally published on a page ..."; founders tests | Pass |
| 7 | Tailored resume | Only content from the base resume; at most 2 pages; base fallback | resume: "the validator rejects anything that is not in the base resume", "the tailored resume renders to a PDF of at most 2 pages" | Pass |
| 8 | Writer | Hook, proof with a number, ask; the word budget includes the plan and P.S.; never saved over 140 words | review: "writer: hook, proof with a number, the ask ..."; freefix: "the writer never saves an email over 140 words ..." | Pass |
| 9 | Rules and free fixes | Length (P.S., then plan, then filler; hook, proof and ask kept), subject, links, dashes, markdown, contractions, short sentence, wrong project or job, company names or numbers not in the brief. All in code, no model call | freefix: all 13 tests | Pass |
| 10 | Fact checker | Facts checked, opinions not judged; real errors still flag; skipped when the code checks fail | checker: "opinions and self-assessments are not judged ...", "real errors still flag ..."; cost-modes: "the paid fact check is skipped when the code checks already fail" | Pass |
| 11 | Fix button | "Fix (free)" when code can fix it; "Rewrite with AI (~₹x)" only for a fact problem, with the reason | freefix: "Fix button: ..."; review: "old-style unsent email: Send is blocked ..., and the free fix repairs it in code (no model call)" | Pass |
| 12 | Review queue | One email at a time; emailed companies never appear; queue = To review + Needs fix | review: "Emails tabs and the review queue ..."; live check below | Pass |
| 13 | Send guard: same email twice | Second Send refused | send: "double click: two Sends at once give exactly one message ..."; duplicates: "send guard: the same email twice is refused ..." | Pass |
| 14 | Send guard: same company, another row | Refused for the same name, website domain, recipient address or recipient domain: "Already emailed X on D (to addr). Open that email." Also refused for a Gmail draft and in the writer | duplicates: "send guard: ... a second company with the same domain, name or address"; send route test (409 "Already emailed Tiffinbox") | Pass |
| 15 | Worker | Re-checks inside the same transaction as the claim; a queued duplicate is held, never sent | duplicates: "the worker re-checks in the same transaction ..." | Pass |
| 16 | Follow-up | Only after 6 days without a reply, once, same thread, same address; never after a reply | gmail: "follow-up is prepared only after 6 days without a reply, once, in the same thread", "no follow-up when they replied"; duplicates: "the planned follow-up is the only exception ..." | Pass |
| 17 | Reply tracking | Sent and replies detected from Gmail; negative replies suppress the domain | gmail: "sync detects Sent, then a reply from their domain", "negative reply detection ignores quoted text" | Pass |
| 18 | Skip and undo | Skip moves the email to Skipped with the reason; Undo brings it back | review: "Emails tabs and the review queue ..." | Pass |
| 19 | Categories | One category per email: To review, Ready to send, Queued, Sent, Replied, Follow-up due, Needs fix, Skipped, Bounced | duplicates: "one category per email ..." | Pass |
| 20 | Counts | Emails tab counts = Today counts = the database | duplicates: "one category per email ... Today matches the Emails tabs"; live check below | Pass |
| 21 | Backfill | Emailed companies compared with each other and with unemailed rows | duplicates: "backfill report ..."; live `npm run duplicates` | Pass |

## Live results (read-only)

- Health: `/healthz` 200.
- Pages: `/`, `/emails`, `/review`, `/settings`, `/activity` and 13 company pages all 200. All 8 assets at `?v=20261218j` are 200. Every page API is 200.
- Counts on Today = counts on Emails: To review 2, Ready to send 0, Queued 0, Sent 8, Replied 0, Follow-up due 0, Needs fix 1, Skipped 2, Bounced 0 (13 emails, each in exactly one tab).
- Sent in the database (emails 4, 5, 6, 7, 8, 10, 11, 13) = Sent + Replied + Follow-up due + Bounced.
- Review queue: Hevo Data, Plutas.ai, Quickhyre AI. None of them has been emailed.
- Today to-dos: no emailed company appears.
- Each emailed company (Plane, Starloom AI, DocsDocs Technologies, Unmannd, Chargze, Probus, AtomCrest, Curium) shows the "Emailed on ... to ..." banner and has no Send button.
- `npm run duplicates`: 8 emailed companies, 0 conflicts between them, 0 twin rows.
- No API usage during the QA.

## Free fixes applied to the unsent emails

| Email | Before | Free fix | After |
|---|---|---|---|
| 2 Hevo Data | Held: the Sales Desk backend was put under the 360DT job | Moved to "In my Sales Desk CRM project, ..."; the hook is backed by the brief (hevodata.com/engineering) | Clean, To review. Old Gmail draft: delete in Gmail |
| 12 Plutas.ai | Held: hybrid search and the eval script (RAG project) were put under 360DT | The project-only details were removed; the 360DT chatbot line (5,000+ chunks) stays, which is true for that job | Clean, To review. Old Gmail draft: delete in Gmail |
| 1 Quickhyre AI | Fixed by hand earlier | Left alone | Needs fix (held by the earlier check) |
| 4 DocsDocs | Sent by Kartik before this pass | Not touched | Sent |

Cost of the fixes: $0.

## Bugs found and fixed

1. **Paying twice for one email.** "Fix automatically" called the model again for problems code can fix (length, subject, links, dashes). These are now fixed in code for free, both right after the writer answers and behind the Fix button. A paid rewrite is offered only for a fact problem, with the reason and the price.
2. **Emails could be saved over 140 words.** The 30-day plan and the P.S. were not counted in the writer's word budget. The budget now includes them, and code trims anything over 140 before saving.
3. **Achievements under the wrong job (Hevo, Plutas).** The writer was told what each achievement says, not where it came from. It now gets a "where each achievement comes from" list, and code moves a misplaced achievement back to its project or job without a model call.
4. **Company facts not in the brief.** These were caught only by the paid checker and fixed by a paid rewrite. Code now drops a company sentence whose names or numbers are not in the sourced brief.
5. **A company could be emailed twice through another row.** The only guard was on the same company row. Send, the worker, Gmail drafts, the writer and the pipeline now also match the same name, website domain, recipient address and recipient domain.
6. **The worker re-check was not atomic.** The worker checked the send rules before claiming the row, in a separate step. It now claims and re-checks in one transaction under a lock, so a duplicate queued earlier is held.
7. **New leads for emailed companies could create a new company.** Discovery now keeps them on the emailed company as history ("New job post: X (already emailed on D)").
8. **Lists followed the company stage, not the email.** Needs-you and the review queue could show a company whose email was already sent or skipped. Both now use the email's category.
9. **Missing categories.** The Emails page had 6 tabs, with no Replied, Follow-up due or Bounced. It now has 9, in the same names and colours on Today, Emails and the company page.
10. **Unclear wording.** "Gmail draft out of date" now reads "Old Gmail draft, delete in Gmail". "You skipped this company" was shown for automatic skips; these now show the real reason (for example the duplicate check) with Undo.
11. **Chargze's old Gmail draft.** Email 10 was sent but its old Gmail draft still exists. It stays marked "Old Gmail draft, delete in Gmail" on the Sent tab so it is not sent from Gmail by mistake.

Each fix has tests in `test/freefix.test.js`, `test/duplicates.test.js` or `test/review.test.js`.

---

# QA pass, 19 Dec 2026

Every feature was walked through the way Kartik uses it, after the simpler Today page went in. Two places were used:

- **Mock app** (`MOCK_MODE=1`, its own database, port 8219): everything that would send mail or spend money. `scripts/qa-walkthrough.js` repeats the walk-through as 48 scripted checks (it refuses to run against an app that is not in mock mode). All 48 pass.
- **Tests:** `npm test`, 227 tests, all pass (4 new in `test/qa.test.js` for the bugs below).
- **Live app** (127.0.0.1:8209): read-only. Pages, timings and screenshots on the real data. Nothing was sent, no Gmail draft was made, and no paid model call was made.

Screenshots are in `docs/screenshots/qa-19dec/` (1536x730, 1366x768, 390x844 and dark mode).

## Walk-through

| Area | What was done | Result |
|---|---|---|
| Sign in | Wrong password, right password, opening a page with no session, a session that ran out mid-page | Wrong password: "That password is not right." A page opened without a session now goes to sign-in **and back to that page** afterwards; an expired session says "You were signed out. Sign in again to carry on where you were." (was: dropped on Today with no message) |
| Today | Replies first, one Review button, quiet status line, To do / Sent / Replies tabs, In progress list | Pass. The spend in the status line turns red with "over your $x budget" when today's spend passes the daily budget (the simpler page had lost this) |
| Run now | Press Run now, press it again, watch the panel to the end | The panel shows at once; a second press shows the same run; every step goes running → done; summary "Done in 6 s: 2 emails ready for you, 2 not a fit." with a Start reviewing button; the feed is plain sentences |
| Review queue | Open, read, edit, Send, Send again, Skip, Undo, keys S/N/E/K, empty state | Send moves to the next email by itself; Send twice sends once; Skip + Undo restore the email. **Bug:** editing an email that is already a Gmail draft crashed with a server error on Save or Send. Now the Edit button is "Edit in Gmail" for those, with a line saying Send sends the Gmail draft as it is, and the server answers a clear 409 |
| Emails | Every tab, counts against the database, labels, Sent time + address, follow-up after 6 days (mock clock) | Counts on Today = Emails = database. A sent email marked 7 days old moves to Follow-up due. Sent rows show time and address |
| Company page | Why picked, score and reasons, research notes, contact + Edit contact, website, Not a fit / It is a fit, resume preview + PDF, history, "Already emailed" banner | **Bugs fixed:** two "Replied" badges; "Sending is paused" shown on a company that already replied; a "Not a fit" button on companies already emailed; a red "Flagged" fact check on an email that was already sent (now a collapsed "Fact check before sending" line); "Sent by you by you" in the history |
| Add company | By name + website, a company already emailed, a junk name, a job-board link | Already emailed: "Already emailed X on D (to addr). Open that email." and nothing new is made. Junk names and job-board links get one plain sentence |
| Settings | Every field with bad values, then a good save | Messages now name the field as it is labelled, e.g. "Your daily limit can be at most 25 emails a day", "Daily run time must look like 09:00 (24-hour clock)", "Research only at or above must be a whole number from 0 to 100" (were "Send cap…", "Schedule time must be HH:MM", "ICP threshold…"). A little space added under the sending summary so "Your daily limit" no longer touches it |
| Activity | Read the last 14 days as a non-engineer | **Bug:** raw event names ("icp", "email rechecked", "website search", "renamed"…) showed for 18 kinds of event. Every event the app records now has a plain label ("Fit check: fit score 52 of 100, not a fit", "Name cleaned up", "Website not found", "A page would not load"…); a test fails if a new event is added without one. Companies added by hand read "Added by you", not "Found: via manual" |
| Errors | Worker stopped, API key missing / rejected / out of credit, spend over budget, Gmail disconnected, a site that will not load, a missing company | Worker stopped and Gmail disconnected already had an alert. **Added:** "The Claude API key is not set" and "The Claude API stopped working" (rejected key or no credit, until a call works again) on Today; spend over budget in red. A site that will not load is "A page would not load" in the history; a missing company is a 404 with one sentence |
| Phones | 390x844 on every page | **Bug:** the top bar cut off Settings and Sign out. On phones the menu now shows icons only (names stay for screen readers and as tooltips) |
| Review: paused | Sending paused after a bounce | The message now has an "Open Settings to resume" button |
| Speed | Time until each page is usable, on live data | Today was 1.7 s on the first load after a restart (the Gmail and model clients were built on the first request). They are now built at start-up. Steady state: every page usable in 0.1–0.8 s; APIs 20–230 ms |
| Dark mode, 1366x768 | Today, Review, Emails, Activity, Settings, Company | No overlapping text, no layout jump |

## Clicks for the main job

Open the app → review → send 3 emails:

| | Clicks |
|---|---|
| Before | 4: Review N emails, then Send three times (each Send opens the next email) |
| After | 4, the same. Nothing left to cut: there is no confirm dialog, Send names the address on the button, and the next email opens by itself. With the keyboard it is 1 click and S S S |

## Left for Kartik

- **Sending is paused** after the bounce from hello@lawvek.ai (that address is now on the do-not-contact list). Resume it in Settings → Sending when ready; the Hevo and Plutas sends are queued behind it.
- **Resume header:** the resume preview shows "Kartik" (no surname) and the contact email from the base resume. Check that this is what you want on every resume.
- **Hunar.AI (email 38)** is in "Needs a small fix": a funded-startup email must not say a job post exists ("Your post"). Edit that line or press Fix.
- **Old Gmail drafts:** the app never edits or deletes Gmail drafts. Ones it marks "Old Gmail draft, delete in Gmail" should be deleted there.
