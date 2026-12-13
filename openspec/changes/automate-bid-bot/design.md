# Design

## Context

BidBot is the `jobright-monitor` MV3 extension plus the local `backend` (Express, port 4500) and its `frontend` dashboard.

What already exists and is relied on here:

- **One run at a time, started by the panel.** START opens or reuses the board's tab, streams cards (`JOB_FOUND`), and filters each card through `/get-item` (one application per company per applicant). It visits survivors in tabs, generates with the active profile, and POSTs `/save-data`. Limits are 50 new jobs, 400 candidates and 20 pages.
- **A one-minute watchdog alarm** (`run-watchdog`) resumes a run's queue after Chrome suspends the service worker (`markRunActive` / `resumeRun`).
- **Profiles.** One active profile, plus named profiles and the EU templates from `add-eu-bid`. Each profile has a region, and START refuses a board of the other region.
- **Backend records:**
  - `status` is `pending | saved | rejected | failed`. Each country tab is either *Automatic* (filed straight away) or *Human-check* (pending until approved in the dashboard).
  - `sent_status` tracks the Google Sheet sync.
  - `apply_status` is `none | applied | cancelled`, set by the dashboard's Apply/Cancel buttons.
- **The Job bid pane** is an empty shell.

What is manual today:

- starting each run;
- one board and one title per run;
- choosing the right profile for the titles being searched;
- noticing a run that stalled on a check page;
- judging every resume;
- applying.

## Goals / Non-Goals

**Goals:**
- A day's bidding runs by itself at set times, across boards, titles and both role families, with the panel closed.
- Nothing unattended is worse than an attended run. Every job is still deduplicated, every resume is still built from the right profile, and anything doubtful goes to a human instead of an employer.
- Every run is accounted for: what it found, what it saved, what it held and what failed.
- Applying takes a review and a click, not a form typed from scratch.

**Non-Goals:**
- **Submitting applications without a human.** Application assist fills and attaches, and the human submits. Unattended submission would be a separate change, considered only after assist has shown, per application host, that it fills correctly; see Open Questions.
- **Solving or bypassing CAPTCHAs, bot checks or sign-in walls**, or disguising automated traffic. A board that challenges is skipped and reported.
- Running without Chrome. The scheduler lives in the extension, so Chrome must be open and the computer awake.
- Writing new board readers. Boards come from the existing US and EU readers.

## Decisions

### 1. A plan runs as a sequence of ordinary runs

The scheduler expands a plan into **(step, title)** pairs and drives each one through the existing START path, as if the panel had pressed Start. When a pair finishes (stream done and queue drained), the next one starts. Between pairs, the board's `seen` set is kept so a card met under two titles is read once; `/get-item` still guards across runs.

*Why:* every safety the attended run has (region check, dedupe, limits, watchdog, stop) applies unchanged. *Alternative:* a separate unattended pipeline. Rejected: two pipelines drift, as the README already warns of the copied US scripts.

The plan's progress is stored in `chrome.storage.session`, next to the run state the watchdog already resumes. The watchdog resumes the plan too: the current pair's queue first, then the following pairs.

### 2. Schedule on `chrome.alarms`, with a grace window

A plan has days of the week and one or more start times. One alarm is kept for the next slot. When it fires:

- if a run is already active (manual or scheduled), the slot is skipped and recorded as skipped;
- if the slot was missed because Chrome was closed or the machine asleep, it still runs within a grace window (default 2 h); otherwise it is recorded as missed.

*Alternative:* the OS scheduler starting Chrome. Rejected for now: it adds per-OS setup, and an open Chrome is already required for signed-in boards.

### 3. Routing picks a profile per job, within the region

A step names either a profile or *route by title*. Routing rules live on the active profile's region: an ordered list of `{ words, profile }`, using the same whole-word title rule as the boards, plus a fallback profile. For each job, generation, the country tab (`user`) and the duplicate check's applicant all come from the routed profile. Every routed profile must have the step board's region; a plan that breaks this is refused when it is saved, not at 3 a.m.

The EU templates ship a default rule set:
- data titles go to *EU · Data engineer*: `data engineer`, `big data`, `etl`, `data platform`, `analytics engineer`;
- everything else goes to *EU · Full stack*.

### 4. The quality gate checks what the prompt promised

A profile may carry **quality rules**. The gate checks a parsed answer against them before an unattended save:

- roles, titles and dates equal to a fixed list;
- bullet count per role;
- number of skill lines;
- minimum words per bullet;
- banned words (e.g. "Led", "Architected", "Collaborated");
- headline equal to a fixed value;
- no `{{…}}`;
- fixed summary present.

The EU templates ship rules matching their prompts (7/5/5/5/2 bullets, six skill lines, ≥25 words, the three banned verbs).

On failure, the job is regenerated once. The failures are appended to the user message as a short list, and the prompt itself is never changed. A second failure saves the job with `hold: true` and the reasons. The backend files a held job as `pending` even when the tab is Automatic, and the dashboard shows why.

Attended runs show the gate's findings as warnings in the job row but do not hold. The person watching is the reviewer.

*Why not just trust the model?* Unattended, a wrong date or a hallucinated employer would reach an employer with nobody watching.

### 5. Challenge pages end a step, not the plan

Every content script answers `PING` and `FEED_STATUS` with `blocked: "challenge" | "signin" | null`. The value is set from the page title and known markers, such as a Cloudflare interstitial, a login form where the results should be, or Glassdoor's sign-in wall.

A blocked board ends its step with reason `blocked` and the plan moves on. The tab is left open for the human to pass the check. Nothing is clicked or solved.

### 6. Retries, caps and token accounting

- **Retries.** Transient failures (network, HTTP 429/5xx from OpenAI, a posting tab that did not load) are retried up to 3 times with backoff (30 s, 2 min, 5 min) within the run. After that, the job is left for the next run, as today.
- **Daily resume cap.** Per applicant, default 150. Generation stops when it is reached, and the rest of the plan only collects. Counted on the extension side and reset at local midnight.
- **Token accounting.** OpenAI's `usage` from each answer is recorded per run and per day and shown in the history. It is not a cap; the resume count is.

### 7. Run history: extension first, backend second

Each run writes a summary to `chrome.storage.local` (the last 60). It holds:

- the plan, slot, start and end;
- per step and title: cards, new, generated, saved, held, failed, blocked or skipped, with reasons;
- tokens used.

The summary is also POSTed to `/api/runs`. If the backend is down it is kept and sent on the next run. The dashboard gets a *Runs* view.

A desktop notification (`chrome.notifications`) closes each run, for example: "Morning EU plan: 31 saved, 4 held for review, Hipo blocked".

### 8. Application assist: fill, attach, stop

The Job bid pane lists saved jobs (from the backend, filtered to `apply_status = none`). **Apply** does the following:

1. Opens the job's posting and follows its apply link. When the application is on a known host, the filler for that host runs.
2. Fills the fields it recognises from the routed profile's **applicant details** and **stored answers**. Applicant details are name, email, phone, LinkedIn, location, work authorisation, notice period, salary expectation and relocation. Stored answers are question text → answer, saved the first time a human answers a question.
3. Attaches the resume and cover-letter PDFs of that record, fetched from the backend.
4. Lists the required fields it left empty and stops.

The human reviews and submits. Afterwards, **Mark applied** in the pane, or a submit the filler sees succeed, sets `apply_status = applied` through the existing endpoint.

Fillers are one small file per application host, sharing a filler kit, the same shape as the EU boards. The first hosts are chosen from data, not guessed: the run history records each saved job's apply host, and the top hosts after two weeks of runs get fillers first.

### 9. Phases

1. **Plans, schedule, multi-title, routing.** This alone removes the manual starting.
2. **Gate, hold, retries, challenge handling, caps, history, notifications.** These make phase 1 safe to leave alone. Until they are in, a plan can only be started by hand (**Run now**); the schedule is switched on at the end of this phase.
3. **Application assist** for the top application hosts.

## Risks / Trade-offs

- **[Boards notice scheduled traffic]** → One board at a time, the existing request gaps, at most two slots a day by default, caps per step and day, and stop on any challenge. The traffic is the same as the user's own runs, made at times the user chose.
- **[A routed profile is wrong for a job]** → Rules are visible and ordered, the history shows which profile each job used, and a hold or a dashboard reject catches the rest.
- **[The gate is too strict and holds everything]** → Rules are per profile and editable. Held jobs are pending, not lost, and the history counts holds per rule so a bad rule shows up.
- **[Chrome closed at slot time]** → Grace window, then recorded as missed. The notification says so.
- **[Filling the wrong field]** → Fillers match labels and names per host, never by position. Nothing is submitted, and the human sees every field before Submit.
- **[Personal data in stored answers]** → Kept in `chrome.storage.local` with the profile, sent only to the application page being filled. Never sent to OpenAI or the backend.

## Migration Plan

Reload the extension. With no plan defined, nothing runs on its own and attended runs behave as now. The backend's `hold` flag defaults to false, so the current `/save-data` contract is unchanged. The `runs` table is created on first start. Rollback is reverting the change. Stored plans, rules and applicant details are ignored by the older build.

## Open Questions

These do not change what is built. Each is a default the user can change in the panel, or a later decision:

- **Default schedule:** proposed 08:30 and 13:30 local, Monday to Friday, per plan.
- **Default caps:** proposed 150 resumes per applicant per day and 50 new jobs per step.
- **Unattended submission:** out of scope here. Proposed criterion for a later change: per application host, at least 50 assisted applications in which the human changed no filled field.
