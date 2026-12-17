# Job Outreach Agent

A personal job-search agent. Every morning it finds companies that are hiring freshers for backend, full-stack and software engineer roles in Delhi NCR, Bengaluru or remote India. It reads what each company has been building, finds a hiring contact the company has published, and writes a short, personal email from Kartik. Each email lands in his Gmail **as a draft** with his resume attached. He reads it, edits it if he wants, and presses Send himself.

**The system never sends email.** Its Gmail permissions only let it create drafts and read mail. There is no send code path.

## Why it exists

Cold applications through job portals rarely get read. A short note to the right person about something the company actually shipped last month, connected to something Kartik actually built, gets read far more often. But researching 5 companies a day by hand takes hours. This agent does the research and the first draft, and it shows its sources so that every line can be checked. Kartik keeps the final say on every email.

## What it does

```mermaid
flowchart LR
  subgraph Sources
    ATS["Public ATS boards<br/>Greenhouse / Lever / Ashby"]
    HN["HN Who is hiring<br/>(Algolia API)"]
    WS["Claude web search"]
    MAN["Added by Kartik"]
  end
  ATS & HN & WS & MAN --> D["1. Discover<br/>match role, level, city<br/>dedupe by domain"]
  D --> R["2. Research<br/>own site (robots.txt, 1 req / 2s)<br/>+ news, LinkedIn posts in search results, GitHub<br/>every fact keeps its URL"]
  R --> C["3. Contact<br/>published addresses only<br/>never guessed"]
  C -->|none found| NC["No public contact<br/>show careers page"]
  C --> W["4. Write<br/>facts from brief + profile.json only"]
  W --> K{"Rules check (code)<br/>+ fact checker"}
  K -->|fails| W2["Regenerate once"] --> K2{"Still fails?"}
  K2 -->|yes| FLAG["Flag: needs review"]
  K -->|passes| G["5. Gmail DRAFT<br/>+ resume PDF"]
  K2 -->|no| G
  FLAG -->|Kartik approves| G
  G --> S["Kartik presses Send"]
  S --> T["6. Track (read-only)<br/>sent / replied"]
  T -->|6 days, no reply| F["One follow-up DRAFT<br/>same thread"]
  T -->|"not interested / stop"| X["Suppression list"]
```

```mermaid
flowchart TB
  subgraph docker["docker compose (project: outreach)"]
    PG[("PostgreSQL 16<br/>host port 5649")]
    APP["app: Express 5<br/>dashboard + API<br/>port 8209"]
    WK["worker<br/>09:00 IST daily run<br/>job queue (SKIP LOCKED)"]
    SETUP["setup (one-shot)<br/>migrations + demo seed"]
  end
  APP --- PG
  WK --- PG
  SETUP --> PG
  WK --> ANT["Anthropic API<br/>Haiku 5.5 + web search / fetch"]
  WK --> WEB["Public company sites<br/>ATS + HN JSON APIs"]
  WK --> GM["Gmail API<br/>drafts.create + read only"]
  APP --> GM
  RES["Resume PDF<br/>(mounted read-only)"] --> APP & WK
```

### The pipeline

Every stage reads its input from Postgres and writes its result back, so a run can stop anywhere (crash, rate limit, laptop closed) and the next run carries on. Running a stage twice does not create duplicates.

| Stage | What happens | Stored |
|---|---|---|
| 1. Discover | Public job-board JSON for 18 Indian product companies (`config/seed-companies.json`, each token checked on 17 Dec 2026), the latest HN "Who is hiring" thread (remote roles open to India), and up to 3 Claude web searches. Each post is matched on title (backend, full-stack, SWE, SDE 1, Node.js, Python), seniority (no senior/lead/SDE 2, nothing asking 3+ years) and location. Search results are kept only if their URL really came back from the search. | `companies` (unique on domain), `job_posts` (unique on URL) with the reason it matched |
| 2. Research | Reads up to 6 pages of the company's own site (home, about, careers, contact, blog, product), checking robots.txt first and waiting 2 seconds between requests to the same site. Then Claude adds recent news, their public LinkedIn page and posts as seen in search results (it never logs in to LinkedIn), and their GitHub org, with a hard cap of 3 searches. Facts whose source URL was not actually seen are thrown away, and the dashboard lists what was dropped. | `research_briefs` (every fact has `source_url`), `fetched_pages` |
| 3. Contact | Accepts only addresses literally written on a page: careers@, jobs@, hiring@, talent@, hr@ and similar, or a named recruiter or founder on a public page. If research reports an address, the agent fetches the cited page itself and checks that the address is there. support@, sales@, privacy@ and similar addresses are skipped. If nothing public exists, the company is marked "No public contact" and the dashboard shows its careers page. | `contacts` with `source_url` and `source_kind` |
| 4. Write | 120 to 170 words, first person, about one specific recent thing the company did and the 1 or 2 most relevant things Kartik built (with a real number from his resume where there is one), plus a clear ask. The signature (name, LinkedIn, GitHub, phone) is added by code. | `emails` with the rules result and the checker result |
| 5. Draft | `users.drafts.create` with the resume PDF attached. Until Gmail is connected, the button downloads a `.eml` file instead. | Gmail draft id and thread id |
| 6. Track | Read-only sync every 2 hours: the draft was sent (the message appears in SENT), they replied (a message from their domain is in the thread). After 6 days with no reply, one short follow-up is drafted in the same thread. Replies such as "not interested", "no openings", "unsubscribe" or "stop" put the domain on the suppression list. | `emails.status`, `suppression` |

### How emails are checked

Haiku writes the drafts by default, so every draft is checked by code, whichever model wrote it:

* **Writing rules** (`src/pipeline/rules.js`): body 120 to 170 words before the signature; banned phrases ("I hope this email finds you well", "passionate", "leverage", "synergy", "delve", "support you", "Dear Hiring Manager" and about 40 more); no em dashes; at most one exclamation mark; no bullet lists, markdown or `[placeholders]`; a short subject with no clickbait.
* **Grounding** (`src/pipeline/checker.js`): any number or technology in a sentence about Kartik must appear in `profile.json`. In a sentence about the company it must appear in the brief or the profile. "I built a Kafka pipeline handling 2 million events" fails because neither Kafka nor "2 million" is in his resume.
* **Fact checker** (LLM, then verified in code): lists every claim. A company claim must cite a URL that is in the brief. A Kartik claim must quote text that really appears in `profile.json`. The model's own "supported: true" is not trusted on its own.

If a draft fails, it is regenerated once with the exact problems listed. If it still fails, it is saved with a **Needs review** flag and is not drafted automatically. Kartik can edit it on the company page (the rules re-run for free) and then create the draft.

### The tailored resume

Every email attaches a resume tailored to that job post, built from Kartik's own `resume.html` (the file next to `RESUME_PDF_PATH`). Tailoring is deterministic code (`src/resume/`), with no model call, and it may only **reorder, select and emphasise**:

* skill groups, and the skills inside each group, ordered by how well they match the job post's title, text and stack hints;
* the 3 or 4 most relevant projects, in order of relevance (the rest are left out);
* inside each job, the most relevant bullet moves to the top (bullets never move between jobs);
* the summary's opening role ("Full-stack developer" in the base) is swapped for one of five fixed phrases: Backend developer, Full-stack developer, Node.js developer, Python developer, Software engineer.

Before a PDF is made, a validator compares the result with the base resume: same name, contact line, jobs and headers; every skill, bullet and project must exist in the base, with no duplicates; and every word on the page must appear in the base resume (plus the five role phrases). Anything else fails, and the email falls back to the base PDF. Headless Chromium renders the page (`Kartik_Resume_<Company>.pdf`, at most 2 pages; the last project is dropped if needed). The review screen shows a preview, the list of changes vs the base and a Tailored/Base switch per company. Settings has a "Tailor resume per job" switch.

## The dashboard

| Page | What it is for |
|---|---|
| **Today** (`/`) | Next run time and whether the worker is running, companies researched today vs the daily limit, spend today and this month vs the budgets (with rupees), Gmail and API key status. Then **Needs you**: replies to read, emails that need a check, emails ready for review, follow-ups, errors with a Retry button, companies that need their website set. Then the pipeline board. |
| **Company** (`/company/:id`) | The review screen. Email editor with a live word count and the writing rules ticking green or red as you type. Why this company: the job post, hooks, recent facts and tech stack with source links, the contact with how it was found and a confidence level, the fact-check result. The tailored resume preview and what changed. History of every stage. Primary action **Create Gmail draft** (or **Download .eml** before Gmail is connected); Regenerate, Edit contact, Skip (with Undo), Interview/Rejected. Keys: J/K next/previous in the review queue, E edit, D draft. |
| **Activity** (`/activity`) | Day by day: what happened to which company, model calls, searches, fetches and spend by stage. |
| **Settings** (`/settings`) | Gmail (status, reconnect, the 7-day expiry while the Google app is in Testing, disconnect), schedule and limits, target roles and locations, models and budgets, resume tailoring, the do-not-contact list. |

Statuses use the same words, colour and icon everywhere: Finding, Researching, Writing email, Ready for review, Needs your check (with the reason), Draft in Gmail, Sent, Waiting for reply (n days), Follow-up ready, Replied, Interview, Rejected, Skipped, Error (plain-English reason and Retry). Screenshots from the demo data are in `docs/screenshots/`.

## Run it

Requirements: Docker Desktop. Node 24 only if you want to run tests or the CLI on the host.

```bash
docker compose up --build
```

Open http://localhost:8209 and sign in with `demo-password`, or your `ADMIN_PASSWORD`.

With no API key, the stack runs in **MOCK_MODE**: the seeding step runs the real pipeline code against offline fixtures (7 fictional `.example` companies), a mock LLM and a mock Gmail mailbox in Postgres. The dashboard opens already filled, with a company in every column. In mock mode, the company page also has "Simulate: I pressed Send" and "Simulate: they replied" buttons, so you can see tracking, follow-ups and suppression work. Cost figures in mock mode are simulated from typical token counts.

Stop it with `docker compose down`. The database volume is kept. Use `docker compose down -v` to wipe it.

### CLI

```bash
npm install
npm run pipeline -- --limit 3     # discover + research/contact/write 3 companies + drafts + sync
npm run pipeline -- --limit 3 --no-discover
npm run discover
npm run sync-gmail
npm run repair-domains                 # fix companies stored with a job-board domain (free, no API calls)
npm run retry-contact -- --company 25  # look for a contact again from the stored brief, then write
npm run build-profile             # re-parse the resume HTML into data/profile.json
npm test                          # needs: docker compose up -d postgres
```

The CLI reads `.env` from the project folder if it exists. Use `DATABASE_URL=postgres://outreach:outreach@127.0.0.1:5649/outreach` to reach the compose database from the host.

## Going live

1. **Profile.** `npm run build-profile` parses `resume.html` into `data/profile.json`, which is gitignored and holds the only facts the writer may use about Kartik. The postal address is never copied. `data/profile.example.json` is the committed copy.
2. **Anthropic API key.** At https://console.anthropic.com go to Settings, then API keys, and create a key for this project only. Add a small amount of credit ($5 lasts weeks at 5 companies a day). Put it in `.env` as `ANTHROPIC_API_KEY=...` and set `MOCK_MODE=0`. (The app runs inside Docker, so it needs a key. `ant auth login` would only cover tools run on the host.)
3. **Gmail.** Create the new name-based Gmail, then follow [docs/GMAIL_SETUP.md](docs/GMAIL_SETUP.md): a Google Cloud project, the Gmail API, a consent screen, a Desktop OAuth client, then "Connect Gmail" on the Settings page. You create these yourself. The app never creates Google accounts or credentials.
4. **Secrets.** Copy `.env.example` to `.env`. Set `ADMIN_PASSWORD` and `SESSION_SECRET`, and generate `TOKEN_ENC_KEY` with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Set `FROM_EMAIL` to the new Gmail. `.env` is gitignored.
5. `docker compose up -d --build`. The worker runs every day at 09:00 Asia/Kolkata (`SCHEDULE_TIME`) and processes `DAILY_LIMIT` companies (default 5). You can also press "Run pipeline now" on the dashboard.

Moving from the mock demo to live: run `docker compose down -v` once to drop the demo data. The seed only runs in mock mode.

## Cost estimate

Prices are Anthropic's published first-party API prices (checked 2026-11-03):

* Claude Haiku 5.5: $0.10 per million input tokens and $0.50 per million output tokens, for prompts under 100k tokens. Above 100k the price is 5 times higher, so each request is kept well under that.
* Claude Sonnet 5.5: $2 per million input tokens and $10 per million output tokens.
* Web search: $10 per 1,000 searches.
* Web fetch: no per-call fee, only the tokens it adds.

INR figures use 88 INR per USD.

Cost guards: at most 3 searches per company (`MAX_SEARCHES_PER_COMPANY`) and at most 6 page reads per company (`MAX_FETCHES_PER_COMPANY`; the free crawler's reads count first, Claude's web fetches of about 6,000 tokens each get the rest). Discovery gets 3 web searches per day (`DISCOVER_MAX_SEARCHES`). All budgets are counted from the recorded usage, so a retry or a second run never pays twice; notes from a failed attempt are reused. A per-company lock stops the worker and the CLI from researching the same company at once. Extraction calls run with thinking off and capped output on Haiku. Page excerpts sent to the model are capped at about 30,000 characters.

Typical tokens per call (rough):

| Call | Input tokens | Output tokens | Searches |
|---|---|---|---|
| Discovery (once a day) | 12,000 + 2,500 | 1,500 + 900 | 3 |
| Research notes | 38,000 | 1,800 | 3 |
| Research to JSON | 6,000 | 1,400 | 0 |
| Write email | 5,000 | 900 | 0 |
| Fact check | 4,500 | 700 | 0 |

| Per company | All Haiku 5.5 (default) | Sonnet 5.5 for writing + checking |
|---|---|---|
| Searches (3 x $0.01) | $0.030 | $0.030 |
| Research tokens | $0.006 | $0.006 |
| Write + check tokens | $0.002 | $0.035 |
| **Total per company** | **about $0.038 (₹3.3)** | **about $0.071 (₹6.3)** |
| With one regeneration | about $0.040 | about $0.106 |

| Per day at 5 companies | All Haiku 5.5 (default) | Sonnet for writing |
|---|---|---|
| 5 companies + discovery ($0.033) | about $0.22 to $0.25 (**about ₹20 to ₹22**) | about $0.39 (about ₹34) |
| Per month (30 days) | **about ₹600 to ₹670** | about ₹1,000 |

Web search is about 80% of the bill (18 searches a day is $0.18). Token costs on Haiku are close to zero. These are estimates: search results and fetched pages vary in size. The dashboard records the real `usage` from every API response (input and output tokens, `web_search_requests`). It shows the actual spend per company (on each card and company page), per day, and the average per company on the Settings page.

To switch models, use the Settings page ("All Haiku 5.5" or "Sonnet 5.5 for writing + checking"), or set `MODEL_DISCOVER`, `MODEL_RESEARCH`, `MODEL_WRITER` and `MODEL_CHECKER`. Sonnet 5.5 requests use the server-side refusal fallback (`fallbacks: "default"`). Haiku 5.5 has no server-side fallback, so a refused Haiku request fails, and the company is retried on the next run.

## Safety rules

- **Real company domains only.** Job boards, aggregators and ATS hosts (weekday.works, naukri, cutshort, lever.co ...) are never used as a company's domain. A post found through one is resolved to the company's own site for free (website in the post, a known company, the seed list, or a link on the post page); otherwise it waits as "Website not verified" in the Found column until you set the website on the company page.
- **Contacts seen only in search** (for example an address shown in a LinkedIn result) are accepted only if they are on the company's own domain, are marked "seen in a public search result", and rank below anything read on the company's own site. LinkedIn is never fetched.

* **Drafts only.** Gmail scopes are `gmail.compose` and `gmail.readonly`. The code creates drafts and reads threads, and nothing else. Kartik presses Send.
* **Public contacts only.** An address is used only if it is written on a page whose URL is stored with it. Email patterns are never guessed (no `firstname@company.com`). There is no LinkedIn login or scraping with anyone's account. LinkedIn is seen only through public search results.
* **Polite fetching.** robots.txt is respected, the user agent is generic (`JobResearchBot/1.0`), requests to one site are at least 2 seconds apart, private and loopback addresses are blocked, and responses are capped in size.
* **Facts are sourced.** Every company fact keeps its URL. Facts about Kartik come only from `profile.json`. Unsourced facts are dropped, and the checker blocks invented claims.
* **Daily cap.** `DAILY_LIMIT` (default 5) companies per day.
* **Suppression.** "not interested", "no openings", "unsubscribe" or "stop" in a reply puts the domain on a permanent do-not-contact list. You can also add domains by hand. A suppressed domain is never rediscovered, written to or drafted to. At most one follow-up is sent per company, and never after a reply.
* **Secrets.** `.env` and `data/profile.json` are gitignored. The Gmail refresh token is stored encrypted (AES-256-GCM, `TOKEN_ENC_KEY`). The dashboard password is hashed (scrypt) in memory. Sessions are signed, HttpOnly, SameSite=Strict cookies, and state-changing API calls need a custom header.
* **No accidental real calls.** Without `ANTHROPIC_API_KEY`, or with `MOCK_MODE=1`, every provider is a mock. Tests block all outbound network access.

## Project layout

```
src/
  pipeline/   discover, research, contact, writer, rules, checker, drafts, tracker, run, prompts, match
  providers/  llm (anthropic + mock), http (polite fetcher + mock), gmail (Google + mock)
  sources/    ats.js (Greenhouse, Lever, Ashby), hn.js
  server/     Express app + auth        worker/  scheduler + job loop      jobs/  queue
migrations/   SQL migrations            public/  dashboard (plain HTML/CSS/JS ES modules)
  resume/     parse, tailor, validate, render the per-job resume PDF
config/seed-companies.json              fixtures/  offline data for tests and the demo
scripts/      build-profile, build-fixtures, seed-demo
test/         node:test suites against Postgres (86 tests)
```
