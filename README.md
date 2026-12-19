# Job Outreach Agent

A personal job-search agent. Every morning it finds companies that are hiring freshers (and startups that just raised a funding round) for backend, full-stack and software engineer roles in Delhi NCR, Bengaluru or remote India. It reads what each company has been building, finds a contact the company or its founder has published, and writes a short, personal email from Kartik. He reads each email on the review screen, edits it if he wants, and presses **Send** there (or creates a Gmail draft and sends it from Gmail). The resume attached is tailored to what the company builds.

**Nothing is sent without Kartik pressing Send on that one email.** There is no automatic sending: the worker only sends rows he asked to send, spaced at least 4 minutes apart, within a daily cap (25 by default, set in Settings; an optional warm-up schedule of 5, 10, then 15 a day can be turned on). A bounce pauses sending until he resumes it in Settings.

## Why it exists

Cold applications through job portals rarely get read. A short note to the right person about something the company actually shipped last month, connected to something Kartik actually built, gets read far more often. But researching 5 companies a day by hand takes hours. This agent does the research and the first draft, and it shows its sources so that every line can be checked. Kartik keeps the final say on every email.

## What it does

```mermaid
flowchart LR
  subgraph Sources
    ATS["Public ATS boards<br/>Greenhouse / Lever / Ashby / SmartRecruiters"]
    HN["HN Who is hiring<br/>(Algolia API)"]
    RJ["Remotive / RemoteOK<br/>(open to India only)"]
    AL["Job-alert emails in Gmail<br/>(read-only)"]
    FN["Funding news RSS<br/>Inc42 / YourStory / TechCrunch / Google News"]
    WS["Claude web search<br/>(lean / deep only)"]
    MAN["Added by Kartik"]
  end
  ATS & HN & RJ & AL & WS & MAN --> D["1. Discover (track: job)<br/>role, level, city, age ≤ 30 days<br/>dedupe by domain"]
  FN --> DF["1. Discover (track: funded)<br/>round ≤ 60 days, own domain resolved"]
  D & DF --> RK["Rank in code<br/>stack fit, recency, contact, place, stage<br/>top 15 job + top 10 funded"]
  RK --> R["2. Research (free mode: no search)<br/>own site + GitHub + job post / funding article<br/>every fact keeps its URL"]
  R --> C["3. Contact<br/>published addresses only<br/>never guessed"]
  C -->|none found| NC["No public contact<br/>show careers page"]
  C --> W["4. Write<br/>facts from brief + profile.json only"]
  W --> K{"Rules check (code)<br/>+ fact checker"}
  K -->|fails| W2["Regenerate once"] --> K2{"Still fails?"}
  K2 -->|yes| FLAG["Flag: needs review"]
  K -->|passes| G["5. Ready for review<br/>+ tailored resume PDF"]
  K2 -->|no| G
  FLAG -->|Kartik checks it| G
  G --> S["Kartik presses Send<br/>(dashboard, or a Gmail draft)"]
  S --> T["6. Track (read-only)<br/>sent / replied"]
  T -->|6 days, no reply| F["One follow-up<br/>same thread, sent only by Kartik"]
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
  WK --> WEB["Public company sites + GitHub API<br/>ATS, HN, Remotive, RemoteOK JSON<br/>funding RSS feeds"]
  WK --> GM["Gmail API<br/>drafts, owner-pressed send, read"]
  APP --> GM
  RES["Resume PDF<br/>(mounted read-only)"] --> APP & WK
```

### The pipeline

Every stage reads its input from Postgres and writes its result back, so a run can stop anywhere (crash, rate limit, laptop closed) and the next run carries on. Running a stage twice does not create duplicates.

| Stage | What happens | Stored |
|---|---|---|
| 1. Discover | Two tracks, all from free sources (see "Sources" below). **Job**: public job-board JSON for 79 companies hiring in India or remote (`data/seed-companies.json`, every board checked with plain HTTP on 17 Dec 2026), the latest HN "Who is hiring" thread, Remotive and RemoteOK (only posts open to India), and job-alert emails in Gmail. **Funded**: startups that announced a funding round in the last 60 days in public RSS feeds. In `lean` mode one Claude web search is added only when fewer than 5 new companies were found; `free` never searches. Filters and ranking are code only (below). | `companies` (unique on domain, `track` job/funded, `funding`, `score`, `score_breakdown`), `job_posts` (unique on URL), `alert_messages` |
| 2. Research | Reads the company's own site (home, about, careers, contact, blog/engineering, press/news, product), checking robots.txt first and waiting 2 seconds between requests to the same site, plus their public GitHub repos (GitHub API) when the site links an org. The job post or the funding article is reused, never fetched again. Repeated navigation/footer/cookie lines are stripped before anything goes to the model. How much paid web search follows depends on **research depth** (`free` 0, `lean` at most 1 and only when the site gave fewer than 2 dated facts, `deep` up to 3: news, public LinkedIn posts as seen in search results, GitHub). Facts whose source URL was not actually seen are thrown away, and the dashboard lists what was dropped. | `research_briefs` (every fact has `source_url`; `usage.mode`), `fetched_pages` |
| 3. Contact | Founders first: names of the founder / CEO / CTO come from the company's about/team pages, its GitHub org's public members and the job post. A founder's address is used only if the founder published it: on the company site, as their GitHub public email, in their GitHub profile README, or on their own site (the proof URL is stored). Otherwise a company inbox (founders@, hello@, team@, careers@, jobs@ ...) is used and the email still greets the founder by name. Addresses are never guessed and LinkedIn is never fetched. Other addresses: accepts only addresses literally written on a page: careers@, jobs@, hiring@, talent@, hr@ and similar, or a named recruiter or founder on a public page. If research reports an address, the agent fetches the cited page itself and checks that the address is there. support@, sales@, privacy@ and similar addresses are skipped. If nothing public exists, the company is marked "No public contact" and the dashboard shows its careers page. | `contacts` with `source_url`, `source_kind`, `contact_type` (founder / person / company) and `greet_name`; `company_people` |
| 4. Write | 100 to 140 words, positive and specific, built to get him hired: "Hi Riya," for a named founder, else "Hi <Company> team,". A hook about something they shipped, why it is impressive, then one problem and how he solved the same kind of problem with a real number from his resume (the **main example**, chosen in code before writing: AI products get the RAG chatbot or the AI content pipeline, drones / robotics / sensing get BlazeEye or SignalMind, developer tools and data reliability get the Sales Desk production backend, fintech the lead pipeline and the Razorpay work, CRM and marketing the lead pipeline or Sales Desk, otherwise a rotation; the next email leads with a different project when a good alternative exists, never the same one three times in a row; rule `proof` checks the email leads with it and borrows no other project's name or numbers). The problem is either a "Do you already ...?" question built on a sourced fact or a pattern teams like theirs usually hit, rotated in code. About half the emails add one line on what he would build in his first 30 days, and about 2 in 5 a one-line P.S. idea after the signature (both chosen in code). The ask: "I'd love to be part of the team" and a 15-minute call this week. Funding is never mentioned (rule `funding`), on either track; funded-track emails must not claim a job post exists (rule `no_job_post`). The subject is under 7 words, curiosity or a specific compliment, and reads like a person wrote it (no "Application for", "Opportunity", colon templates or emoji, never "Your X and a Y I built"), and its kind rotates: a short question, a plain statement about their product, 3 to 5 lowercase words, and only occasionally "their feature + one thing of his". A subject with the same shape as one of the last 10 (names and nouns folded to X) fails. Recent openings and subjects are passed to the writer and a near-repeat fails the rules. The signature (name, portfolio or GitHub, phone) is added by code, so there is at most one link. | `emails` with the rules result and the checker result |
| 5. Send | **Send** on the review screen, after one confirm naming the recipient. It sends that one email (the Gmail draft with `drafts.send` if there is one, else `messages.send`), plain text plus the PDF, one recipient, no CC/BCC, no tracking or bulk headers. Blocked with a plain reason when the email needs a check, the contact is not confirmed, the address is suppressed, sending is paused, or today's cap is reached. A Send pressed less than 4 minutes after the last one is queued ("Queued, sends at hh:mm") and the worker sends it then. **Create Gmail draft** is still there (or **Download .eml** before Gmail is connected). | `emails.send_state` (queued / sending / sent / failed / bounced), `send_requested_at`, `sent_at`, Gmail message and thread id |
| 6. Track | Sync every 2 hours: a draft was sent from Gmail (the message appears in SENT), they replied (a message from their domain is in the thread), or it bounced (a delivery failure in the thread or the inbox), which suppresses the address and pauses sending until Kartik resumes it in Settings. After 6 days with no reply, one short follow-up is written for the same thread; it has its own Send button and is never sent automatically. Only an explicit "stop emailing us" / "unsubscribe" puts the domain on the suppression list. | `emails.status`, `suppression` |
| 7. Answer replies | On each sync the full text of every reply is stored (quoted history and signatures stripped). Haiku sorts it into one of seven kinds: interested / call invite, not now, a question or request, a take-home task, rejection, auto-reply, stop. An auto-reply needs no answer; a stop request suppresses the company; a rejection gets a short gracious answer and the company is marked Rejected. For the rest Haiku writes his answer in the same voice as the first emails (60 to 140 words, answers every question, moves to a call, no funding talk), from his resume and the research brief only. Salary, availability and notice period are never guessed: they come as a [fill in: ...] placeholder and Send stays blocked until he edits it. The answer goes through the same rules and fact check. Only the newest unanswered reply per company gets a draft; if he already answered in Gmail, no draft. Send uses the same button, cap, gap and bounce pause, in the same Gmail thread (In-Reply-To / References, "Re:" subject), to the address that replied, with the resume only if they asked for it. A reply answer never counts as a second first email. One classify call and one writing call per reply, shown in Activity. `scripts/replies.js` syncs, lists and drafts from the command line. | `replies`, `emails` (kind `reply`) |

### How emails are checked

Haiku writes the drafts by default, so every draft is checked by code, whichever model wrote it:

* **Writing rules** (`src/pipeline/rules.js`): body 90 to 140 words before the signature; the exact greeting; no funding words (raised, round, Series A, investors, valuation, crores ...); banned phrases ("I hope this email finds you well", "I am excited/thrilled to", "passionate about", "leverage", "I came across", "delve", "synergy", "reach out", "I wanted to", "cutting-edge", "innovative", "Dear Hiring Manager" and about 40 more); no em dashes; at most 3 sentences starting with "I"; written as Kartik ("my resume", never "your resume"); at most one link; at most one exclamation mark; no bullet lists, markdown or `[placeholders]`; a short human subject with no clickbait, colon template or emoji; no opening or subject close to a recent email.
* **Grounding** (`src/pipeline/checker.js`): sentences are split into clauses. Any number or technology in a clause about Kartik ("I built", "my", or a clause that carries on from one, such as "..., cutting 1,832 records to 903") must appear in `profile.json`. In a clause about the company ("A 30 kg payload and a 30 km range ...") it must appear in the brief or the profile. "I built a Kafka pipeline handling 2 million events" fails because neither Kafka nor "2 million" is in his resume.
* **Fact checker** (LLM, then verified in code): lists every claim and marks it a fact or an opinion. Only facts are checked. A company fact must cite a URL that is in the brief or the job post the email answers (a supported claim about the round with no URL is tied to the funding article). A fact about Kartik must quote text that really appears in `profile.json`, and may only name technologies and numbers that are in the resume entry it quotes ("built Sales Desk on TypeScript" fails because that project's stack has no TypeScript). Opinions (interest, enthusiasm, comfort, "familiar ground", the ask) are kept for the record but never hold an email; a claim that names a technology or a number is always treated as a fact. "Fresher" / "graduated 2026" counts as supported by the 2026 degree. The model's own "supported: true" is not trusted on its own.

If a draft fails, it is regenerated once with the exact problems listed. If it still fails, it is saved with a **Needs review** flag and is not drafted automatically. Kartik can edit it on the company page (the rules re-run for free), or mark it "I checked it", and then send it or create the draft.

### The tailored resume

Every email attaches a resume tailored to that job post (or, with no job post, to the company's field), built from Kartik's own `resume.html` (the file next to `RESUME_PDF_PATH`). Tailoring is deterministic code (`src/resume/`), with no model call, and it may only **reorder, select and emphasise**:

* the company's field is read from the research brief: AI puts the RAG / LLM work first, fintech the payments and data-pipeline work, devtools the Docker / CI / backend work; the review screen shows one "why these projects first" line;
* skill groups, and the skills inside each group, ordered by how well they match the job post's title, text and stack hints;
* the 3 or 4 most relevant projects, in order of relevance (the rest are left out);
* inside each job, the most relevant bullet moves to the top (bullets never move between jobs);
* the summary's opening role ("Full-stack developer" in the base) is swapped for one of five fixed phrases: Backend developer, Full-stack developer, Node.js developer, Python developer, Software engineer.

Before a PDF is made, a validator compares the result with the base resume: same name, contact line, jobs and headers; every skill, bullet and project must exist in the base, with no duplicates; and every word on the page must appear in the base resume (plus the five role phrases). Anything else fails, and the email falls back to the base PDF. Headless Chromium renders the page (`Kartik_Resume_<Company>.pdf`, at most 2 pages; the last project is dropped if needed). The review screen shows a preview, the list of changes vs the base and a Tailored/Base switch per company. Settings has a "Tailor resume per job" switch.

## The dashboard

| Page | What it is for |
|---|---|
| **Today** (`/`) | Next run time and whether the worker is running, companies researched today vs the daily limit, spend today and this month vs the budgets (with rupees), Gmail and API key status. Then **Needs you**: replies to read, emails that need a check, emails ready for review, follow-ups, errors with a Retry button, companies that need their website set. Then the pipeline board. |
| **Company** (`/company/:id`) | The review screen. Email editor with a live word count and the writing rules ticking green or red as you type. Why this company: the job post, hooks, recent facts and tech stack with source links, the contact with how it was found and a confidence level, the fact-check result. The tailored resume preview and what changed. History of every stage. The contact shows its type (founder, person, company inbox) and the proof link. Primary action **Send** (disabled with the reason when it cannot send; "Queued, sends at hh:mm" with Cancel when spaced), then **Create Gmail draft** (or **Download .eml** before Gmail is connected); Regenerate, Edit contact, Skip (with Undo), Interview/Rejected. Keys: J/K next/previous in the review queue, E edit, D draft. |
| **Review** (`/review`) | The review queue, the main button on Today. One email at a time with the tailored resume and why the company was chosen, and progress ("3 of 12 left · 2 sent today · 23 sends left"). **Send** (one click, names the recipient, then the next email), **Save & next** (moves it to Ready), **Edit** inline, **Skip** (with Undo). Keys: S send, N save & next, E edit, K skip. An email that fails a rule shows what fails and **Fix (free)**: code fixes length, subject, links, dashes, markdown, contractions, a missing short sentence and a project put under the wrong job, with no model call. Only a fact problem that code cannot fix offers **Rewrite with AI (~₹0.3)**, with the reason and the price shown before you confirm. Sends and queued sends update live, with the error and a Retry when one fails. |
| **Emails** (`/emails`) | Every email in exactly one tab, with counts: To review, Ready to send, Queued (with the send time), Sent (date, time, recipient), Replied, Follow-up due (6+ days, no reply), Needs fix (free or paid fix), Skipped (with the reason), Bounced. Today shows the same counts. An email whose old Gmail draft is out of date says "Old Gmail draft, delete in Gmail". There is no "send all": each send is its own click. |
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
npm run clean-funded -- --dry-run      # re-read funded companies' headlines with the current name rules (free); drop --dry-run to apply
npm run recheck                        # re-run only the fact checker on emails that need review (one Haiku call each, capped at $0.05 a run)
npm run rewrite -- --companies 8,5 --founders   # rewrite unsent first emails in the current style (capped at $0.03 a run; no drafts, nothing sent)
npm run fix-emails                     # free code fixes on unsent emails that fail the rules (no model calls); --ids 2,12 for some only
npm run fix-emails -- --paid --max-usd 0.04   # also rewrite, once, the ones still left with a fact problem
npm run duplicates                     # list companies already emailed and any twin rows (same name, domain or recipient domain); --apply skips the twins
npm run icp -- --max-usd 0.05          # find missing websites and re-score every company for fit (ICP)
npm run build-profile             # re-parse the resume HTML into data/profile.json
npm test                          # needs: docker compose up -d postgres
```

The CLI reads `.env` from the project folder if it exists. Use `DATABASE_URL=postgres://outreach:outreach@127.0.0.1:5649/outreach` to reach the compose database from the host.

## Going live

1. **Profile.** `npm run build-profile` parses `resume.html` into `data/profile.json`, which is gitignored and holds the only facts the writer may use about Kartik. The postal address is never copied. `data/profile.example.json` is the committed copy.
2. **Anthropic API key.** At https://console.anthropic.com go to Settings, then API keys, and create a key for this project only. Add a small amount of credit ($5 lasts over a month at 25 companies a day in free mode). Put it in `.env` as `ANTHROPIC_API_KEY=...` and set `MOCK_MODE=0`. (The app runs inside Docker, so it needs a key. `ant auth login` would only cover tools run on the host.)
3. **Gmail.** Create the new name-based Gmail, then follow [docs/GMAIL_SETUP.md](docs/GMAIL_SETUP.md): a Google Cloud project, the Gmail API, a consent screen, a Desktop OAuth client, then "Connect Gmail" on the Settings page. You create these yourself. The app never creates Google accounts or credentials.
4. **Secrets.** Copy `.env.example` to `.env`. Set `ADMIN_PASSWORD` and `SESSION_SECRET`, and generate `TOKEN_ENC_KEY` with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Set `FROM_EMAIL` to the new Gmail. `.env` is gitignored.
5. `docker compose up -d --build`. The worker runs every day at 09:00 Asia/Kolkata (`SCHEDULE_TIME`) and processes `DAILY_LIMIT` companies (default 25). You can also press "Run pipeline now" on the dashboard.

### Sources

All discovery sources are free; none uses the Claude API except the optional single search in `lean` mode and a capped Haiku fallback for job-alert emails the code parser cannot read.

| Source | Endpoint | Notes |
|---|---|---|
| Greenhouse | `boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true` | Seed list in `data/seed-companies.json` |
| Lever | `api.lever.co/v0/postings/{token}?mode=json` | |
| Ashby | `api.ashbyhq.com/posting-api/job-board/{token}` | |
| SmartRecruiters | `api.smartrecruiters.com/v1/companies/{id}/postings` | Returns 200 for unknown ids, so seeds were kept only with `totalFound > 0` |
| Workable, Recruitee | `apply.workable.com/api/v1/widget/accounts/{x}`, `{x}.recruitee.com/api/offers` | Parsers exist; no seed company used them when checked |
| HN Who is hiring | `hn.algolia.com/api/v1` | Latest thread, remote roles open to India |
| Remotive, RemoteOK | `remotive.com/api/remote-jobs`, `remoteok.com/api` | Only posts whose location allows India (worldwide, APAC, India) |
| Adzuna, Jooble (optional) | `api.adzuna.com/v1/api/jobs/in/search`, `POST jooble.org/api/{key}` | Only with `ADZUNA_APP_ID` + `ADZUNA_APP_KEY` / `JOOBLE_API_KEY` in `.env` (otherwise skipped with a note in Settings). One pass a day: his roles in Delhi, Gurugram, Noida, Bengaluru and remote India, 5 requests each. Same filters as every source; the same job from both is kept once; the company waits for the automatic website finder and the ICP check. Keys never appear in logs or errors |
| Funding news | Inc42 `/buzz/feed/`, YourStory `/category/funding/feed`, TechCrunch `/tag/funding/feed/`, 3 Google News RSS queries | Headlines parsed in code: company, amount, round, investors, date. Fund closes, market reports and rumours ("reportedly", "in talks") are skipped. Prefixes such as "Y Combinator-backed", "Bengaluru-based" or "Fintech startup" and trailing words ("to", "reportedly") are stripped; roundups ("Funding Wrap: A, B, C raise ...") are split into one company each, or dropped if a name cannot be split cleanly; generic phrases ("Bengaluru startup"), large established companies (DeepSeek, OpenAI, Tata ...) and non-tech businesses (hospitals, rehab centres, schools, restaurants and food brands, NGOs) are dropped. A name that was skipped before is never added again. The startup's own domain is resolved from the article or by checking `name.com/.ai/.in/.io/.co` whose page title names the company |
| Job-alert emails | Gmail API, `newer_than:3d from:(...)`, read-only | LinkedIn, Naukri, Internshala, Wellfound, Instahyre, Cutshort, Indeed (choose in Settings). Never modified, labelled or deleted; no other mail is read. Links are kept as the "Apply link" and never opened. Parsed in code; up to 3 Haiku calls per run for emails the parser cannot read (`api_usage` stage `alerts`). Each message is read once (`alert_messages`) |

Entrackr's feeds returned 404 when checked and are not used.

### Filters and ranking (code only, no LLM)

Every candidate must pass: role (backend, full stack, SWE, software developer, SDE, Node.js, Python), place (Delhi NCR, Bengaluru, remote open to India; "India" with no city also passes but scores 0 for place), experience (fresher, new grad, 0-1 or 0-2 years, entry, junior; senior, lead, staff, principal, manager and 3+ years are dropped), freshness (job posts ≤ 30 days, undated posts kept; funding ≤ 60 days), not contacted before, not on the do-not-contact list, and a verified own domain.

Ranking points (`src/pipeline/score.js`, stored per company and shown under "Why this company"): stack fit 5 per matching skill up to 30 (Node.js, Express, TypeScript, JavaScript, React, Next.js, Python, FastAPI, PostgreSQL, Docker, AWS, GCP, REST); recency up to 25 (job ≤ 3 / 7 / 14 / 30 days; funded ≤ 14 / 30 / 60 days); public contact 15; Delhi NCR or remote 10, Bengaluru 5; fresher wording 10; Seed to Series B 10; contract- or internship-only posts −15 unless the title is a strong match. Each run takes the top `DAILY_LIMIT` (default 25), of which up to `FUNDED_PER_DAY` (default 10) are funded startups. One lead per company.

Moving from the mock demo to live: run `docker compose down -v` once to drop the demo data. The seed only runs in mock mode.

## Cost estimate

Prices are Anthropic's published first-party API prices (checked 2026-11-03):

* Claude Haiku 5.5: $0.10 per million input tokens and $0.50 per million output tokens, for prompts under 100k tokens. Above 100k the price is 5 times higher, so each request is kept well under that.
* Claude Sonnet 5.5: $2 per million input tokens and $10 per million output tokens.
* Web search: $10 per 1,000 searches.
* Web fetch: no per-call fee, only the tokens it adds.

INR figures use 88 INR per USD.

### Research depth (`RESEARCH_MODE`, also on the Settings page)

| Mode | Web searches | What research reads |
|---|---|---|
| `free` (default) | 0, discovery 0 | Own site (crawler + up to 2 Claude web fetches restricted to their domain and github.com), GitHub repos, the job post or funding article |
| `lean` | at most 1 per company, only when the site gave fewer than 2 dated facts from the last 12 months; discovery 1 a day only when fewer than 5 new companies were found | Same as free, plus that one search |
| `deep` | up to 3 per company (`MAX_SEARCHES_PER_COMPANY`), discovery 3 a day | Same, plus news and LinkedIn posts in search results |

Any single company can be deep-researched from its page ("Deep research (~₹3)", `POST /api/companies/:id/deep-research`); the email is then rewritten from the new brief. All caps (per company, per day) are counted from the recorded usage in `api_usage`, so a retry or a second run never pays twice. A per-company lock stops the worker and the CLI from researching the same company at once. Web fetch pages are capped at 3,000 tokens (`WEB_FETCH_MAX_CONTENT_TOKENS`), page excerpts at 2,000 characters each in free/lean, research notes at 1,500 output tokens; system prompts are cached. Every request stays far below 100k input tokens. The fact checker runs only when the code rules and source checks have passed, so a draft that will be rewritten anyway costs no checker call.

### Cost per mode (all Haiku 5.5)

From the live `api_usage` table before this change (deep mode, 6 companies over 2 runs): research 18 searches ($0.18) + $0.02 tokens, discovery 6 searches ($0.06) + $0.005 tokens, writing + checking $0.01. Per company that is 3 searches ($0.030) + $0.0033 research tokens + $0.0017 write/check = **$0.035**, and discovery is $0.0325 a day. Search was 86% of the bill. Free and lean drop the searches; their token figures are estimates from the smaller pages and output caps.

| Per company | free | lean | deep |
|---|---|---|---|
| Searches | 0 | 0.5 on average × $0.01 = $0.005 | 3 × $0.01 = $0.030 |
| Research tokens | $0.0025 | $0.0028 | $0.0033 |
| Write + check tokens | $0.0017 | $0.0017 | $0.0017 |
| **Total** | **$0.0042 (₹0.37)** | **$0.0095 (₹0.84)** | **$0.035 (₹3.08)** |
| Discovery per day | $0 | about $0.005 | $0.033 |

| Per month (30 days) | free | lean | deep |
|---|---|---|---|
| 5 a day | 5 × $0.0042 × 30 = **$0.63 (₹55)** | (5 × $0.0095 + $0.005) × 30 = $1.58 (₹139) | (5 × $0.035 + $0.033) × 30 = $6.24 (₹549) |
| 25 a day (default) | 25 × $0.0042 × 30 = **$3.15 (₹277)** | (25 × $0.0095 + $0.005) × 30 = $7.28 (₹640) | (25 × $0.035 + $0.033) × 30 = $27.24 (₹2,397) |

The Settings page shows these estimates for the current companies-per-day (`GET /api/settings` → `researchModes`), next to the real spend recorded from every API response (input and output tokens, `web_search_requests`). A regeneration adds about $0.002. Sonnet 5.5 for writing + checking adds about $0.03 per company.

To switch models, use the Settings page ("All Haiku 5.5" or "Sonnet 5.5 for writing + checking"), or set `MODEL_DISCOVER`, `MODEL_RESEARCH`, `MODEL_WRITER` and `MODEL_CHECKER`. Sonnet 5.5 requests use the server-side refusal fallback (`fallbacks: "default"`). Haiku 5.5 has no server-side fallback, so a refused Haiku request fails, and the company is retried on the next run.

## Safety rules

- **Real company domains only.** Job boards, aggregators and ATS hosts (weekday.works, naukri, cutshort, lever.co ...) are never used as a company's domain. A post found through one is resolved to the company's own site for free (website in the post, a known company, the seed list, or a link on the post page); otherwise it waits as "Website not verified" in the Found column until you set the website on the company page.
- **Contacts seen only in search** (for example an address shown in a LinkedIn result) are accepted only if they are on the company's own domain, are marked "seen in a public search result", and rank below anything read on the company's own site. LinkedIn is never fetched.

* **Kartik sends, one email at a time.** Gmail scopes are `gmail.compose` and `gmail.readonly`. An email is sent only after Kartik presses Send on it and confirms; nothing is sent automatically. A database guard (a conditional update under a lock, a check that a send request exists, a unique message id) makes a double click or a retry send once. A daily send cap (25 by default, set in Settings, never above 25; an optional warm-up of 5 / 10 / 15 a day by week can be turned on), at least 4 minutes between sends, and a bounce pauses all sending.
* **Public contacts only.** An address is used only if it is written on a page whose URL is stored with it. Email patterns are never guessed (no `firstname@company.com`). There is no LinkedIn login or scraping with anyone's account. LinkedIn is seen only through public search results.
* **Polite fetching.** robots.txt is respected, the user agent is generic (`JobResearchBot/1.0`), requests to one site are at least 2 seconds apart, private and loopback addresses are blocked, and responses are capped in size.
* **Facts are sourced.** Every company fact keeps its URL. Facts about Kartik come only from `profile.json`. Unsourced facts are dropped, and the checker blocks invented claims.
* **One first email per company.** Send, the worker, Gmail drafts, the writer and the pipeline all refuse a first email to a company already emailed: the same company row, the same name (Plutas.ai = Plutas), the same website domain, or the same recipient address or domain. The worker re-checks inside the send transaction. A new job post or funding news for an emailed company is kept on that company as history, never as a new company. The only second email is the follow-up in the same thread, to the same address, when you press Send on it.
* **Emails are right the first time.** The word budget includes the 30-day plan and the P.S.; code trims anything over 140 words before saving, fixes the format rules, moves an achievement back to the job or project it came from, and drops company sentences whose names or numbers are not in the sourced brief. The paid fact check runs only on an email that already passes these.
* **Daily cap.** `DAILY_LIMIT` (default 25) companies per day.
* **Suppression.** An explicit "stop emailing us" or "unsubscribe" in a reply puts the domain on a permanent do-not-contact list. You can also add domains by hand. A suppressed domain is never rediscovered, written to or drafted to. At most one follow-up is written per company, never after a reply, and only Kartik sends it.
* **Secrets.** `.env` and `data/profile.json` are gitignored. The Gmail refresh token is stored encrypted (AES-256-GCM, `TOKEN_ENC_KEY`). The dashboard password is hashed (scrypt) in memory. Sessions are signed, HttpOnly, SameSite=Strict cookies, and state-changing API calls need a custom header.
* **No accidental real calls.** Without `ANTHROPIC_API_KEY`, or with `MOCK_MODE=1`, every provider is a mock. Tests block all outbound network access.

## Project layout

```
src/
  pipeline/   discover, research, score, contact, writer, rules, checker, drafts, tracker, run, prompts, match
  providers/  llm (anthropic + mock), http (polite fetcher + mock), gmail (Google + mock)
  sources/    ats.js (Greenhouse, Lever, Ashby, SmartRecruiters, Workable, Recruitee), hn.js, remote.js, funding.js, alerts.js
  server/     Express app + auth        worker/  scheduler + job loop      jobs/  queue
migrations/   SQL migrations            public/  dashboard (plain HTML/CSS/JS ES modules)
  resume/     parse, tailor, validate, render the per-job resume PDF
data/seed-companies.json                fixtures/  offline data for tests and the demo (feeds/, alerts/)
scripts/      build-profile, build-fixtures, seed-demo
test/         node:test suites against Postgres (107 tests)
```
