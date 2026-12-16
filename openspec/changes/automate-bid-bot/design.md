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
- **Where postings apply.** A posting applies on its board (eJobs, BestJobs, Hipo, Dice), on an employer's ATS (Greenhouse, Lever, Ashby, Workable, SmartRecruiters, Teamtailor, Recruitee, Personio, Workday, iCIMS and others), or by email. Every one of these forms differs: in fields, widgets, steps, sign-in and how it confirms.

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
- A saved job is applied to without anyone: form found, every field filled, documents uploaded, submitted, confirmed and recorded. Only what a machine must not do is handed to the person, once, with the tab ready.

**Non-Goals:**
- **Solving or bypassing CAPTCHAs, bot checks or sign-in walls**, creating accounts, reading email or SMS codes, or disguising automated traffic. A board that challenges is skipped and reported; an application that does goes to the person.
- **LinkedIn Easy Apply and Indeed Apply.** Both stay excluded, as boards and as application sites.
- **Assessments, tests and video interviews.** They go to the person.
- **Storing passwords.** Sign-ins are the person's own, in Chrome; BidBot only reuses the session Chrome keeps.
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
- data titles go to the profile saved from *EU · Data engineer*: `data engineer`, `big data`, `etl`, `data platform`, `analytics engineer`;
- everything else goes to the profile saved from *EU · Full stack*.

A template cannot be saved under its own name (the EU-bid change refuses it, so a template is never shadowed). A profile therefore records the template it was loaded from (`template`), and the defaults point at the saved profiles made from each, once both exist.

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

Attended runs show the gate's findings as warnings in the job row but do not hold. The person watching is the reviewer. A held job is never applied to until it is approved.

*Why not just trust the model?* Unattended, a wrong date or a hallucinated employer would reach an employer with nobody watching.

### 5. Challenge pages end a step, not the plan

Every content script answers `PING` and `FEED_STATUS` with `blocked: "challenge" | "signin" | null`. The value is set from the page title and known markers, such as a Cloudflare interstitial, a login form where the results should be, or Glassdoor's sign-in wall.

A blocked board ends its step with reason `blocked` and the plan moves on. The tab is left open for the human to pass the check. Nothing is clicked or solved.

### 6. Retries, caps and token accounting

- **Retries.** Transient failures (network, HTTP 429/5xx from OpenAI, a posting tab that did not load) are retried up to 3 times with backoff (30 s, 2 min, 5 min) within the run. After that, the job is left for the next run, as today.
- **Daily resume cap.** Per applicant, default 150. Generation stops when it is reached, and the rest of the plan only collects. Counted on the extension side and reset at local midnight.
- **Daily application cap.** Per applicant, default 40, with at least one minute between submissions; see decision 13.
- **Token accounting.** OpenAI's `usage` from each answer is recorded per run and per day and shown in the history. It is not a cap; the resume count is.

### 7. Run history: extension first, backend second

Each run writes a summary to `chrome.storage.local` (the last 60). It holds:

- the plan, slot, start and end;
- per step and title: cards, new, generated, saved, held, failed, blocked or skipped, with reasons;
- per job applied to: submitted, waiting for approval, needs you (with the reason), already applied;
- tokens used.

The summary is also POSTed to `/api/runs`. If the backend is down it is kept and sent on the next run. The dashboard gets a *Runs* view.

A desktop notification (`chrome.notifications`) closes each run, for example: "Morning EU plan: 31 saved, 4 held, 24 applied, 3 need you, Hipo blocked". A sign-in that a job is waiting for notifies at once, since the person can clear it while the tab is open.

### 8. Applying is a second queue in the same run

A saved, unheld job from a step with **Apply** on joins the plan's **application queue**. The queue is worked one job at a time in one application tab, in its own unfocused window (`chrome.windows.create({ focused: false })`), while later pairs keep collecting and generating in the board's tab. The plan ends when both are empty. The Job bid pane's **Apply** puts a job on the same queue by hand.

Each job moves through stored states:

`queued → opening → filling → ready → submitting → confirmed | waiting-approval | needs-you | already-applied | closed`

The queue and states live in `chrome.storage.local`, not session storage, so they survive a Chrome restart as well as a worker restart. The watchdog resumes the queue.

**Never twice.** Three guards:

- before opening, the record's `apply_status` is read from the backend; anything but `none` skips the job;
- `submitting` is written before the submit control is pressed. A job found in `submitting` after a restart is never submitted again: its tab is checked for the confirmation, else the job goes to Needs you as "not confirmed";
- the site's own "you have already applied" message marks the record applied, by the person.

*Why its own window:* `chrome.tabs.captureVisibleTab` needs the tab to be the active one in its window, for the receipt screenshot. A minimised window cannot be captured, and an active tab in a separate window does not interrupt the board's tab. *Alternative:* applying after the plan's last pair. Rejected: a 40-application day would then start hours late, after the morning's postings have their first applicants.

### 9. Finding the form

The job's posting URL is opened in the application tab, and a **locator** works out where the form is:

1. **Board-native apply.** Each board's existing content script learns one more thing: where its Apply control is, and whether it applies on the board, links out, or shows an email. For example: eJobs and BestJobs apply on the board behind a sign-in; Hipo and DevJob.ro often link to the employer; RemJobs, FirstEngineer, Himalayas, Built In and Jobgether link out; Greenhouse is already the ATS.
2. **Links out.** The locator follows the Apply link, including one that opens a new tab (`tabs.onCreated` with `openerTabId`, adopted as the application tab) and chains of redirects. It stops at the first page that holds a form with a file input or with a name and an email field. A board's link often leads to the ATS's own posting, whose Apply then opens the form (Lever's `/apply`, Ashby's `/application`, Teamtailor's form page, Recruitee's `/c/new`). That Apply is followed too, so the form may be two hops from the posting. Where a posting's Apply is a tab or an overlay that a click does not open, the site's adapter names the form's own page. A form hidden on the page (Recruitee's, in a closed tab) is not taken for the form.
3. **Embedded forms.** Greenhouse, Lever and Workable forms are often embedded in an employer's careers page through an iframe. The application content scripts run in all frames, and the engine works in the frame that holds the form.
4. **Apply by email.** A posting with only an email address (a `mailto:` link, or an address next to words such as "send your CV" or "trimite CV-ul") goes to Needs you. It carries the address, a subject and message drafted from the cover letter, and the record's files to download. BidBot does not send email.
5. **Nothing found** after the posting and at most two hops: Needs you, "no application form found".

Sites whose apply runs through LinkedIn or Indeed are never followed.

### 10. One form engine, small site adapters

`content-apply-kit.js` is the generic form engine, loaded in front of every adapter, as `content-eu-kit.js` is for the EU boards: `globalThis.BidbotApplyKit.run(adapter)`.

**The engine:**

- **Finds fields.** It takes every `input`, `select`, `textarea`, `[contenteditable]`, `[role=combobox]`, `[role=listbox]`, `[role=radiogroup]` and checkbox group in the form root.
- **Reads each field's question** from, in order: `<label for>`, a wrapping label, `aria-labelledby`, `aria-label`, the fieldset legend, the nearest preceding text block, the placeholder, then `name`/`id`.
- **Knows what is required** from `required`, `aria-required`, or an asterisk in the label.
- **Knows each field's kind**: text, email, phone, number, date, textarea, native select, custom dropdown, radio group, checkbox, checkbox group, location autocomplete, file, rich text.
- **Walks steps.** It finds Next / Continue / Review / Submit (and their Romanian forms: Următorul, Continuă, Trimite, Aplică) by role and text, never by position.
- **Reads the page.** It reads validation messages (`aria-invalid`, `[role=alert]`, error classes near a field), the confirmation, and the signals of decision 14.

**An adapter** is one small file per site. It names its hosts and overrides only what the engine cannot guess:

- the form root;
- the steps and their buttons;
- widgets with their own behaviour (Workday's prompt lists, Greenhouse's location autocomplete);
- a resume-parse step;
- the confirmation;
- the "already applied" and "closed" pages;
- known questions that this site words its own way.

A host with no adapter is still filled by the engine alone, in **supervised** mode (decision 13).

*Why adapters on an engine:* most of every form is the same fifteen questions in the same widgets; what differs per site is structure and quirks. This is the same split the boards already use. *Alternative:* driving the page through the `debugger` permission (trusted input events). Rejected: it shows Chrome's "is being debugged" bar on every application, and the synthetic DOM events below are enough for these ATSs. A widget that only answers trusted input fails closed: the field is not kept, so the job goes to Needs you.

### 11. Setting a value the page keeps

Every setter ends by reading the value back. A value the page did not keep counts as unfilled.

- **Text, email, number, textarea.** Focus; set `value` through the native setter; dispatch `input` and `change` (bubbling); then `blur`. The content script runs in the isolated world, so React's value tracker sees the change and fires its `onChange`. Vue and Angular listen to the same events.
- **Native select.** Choose the option by matched text, set `selectedIndex`, dispatch `change`.
- **Custom dropdown or combobox.** Click it open; type the answer to filter if it has a search box; wait for `[role=option]` (or the library's option class); click the best match; check the displayed value. This covers React-Select, Select2, MUI Autocomplete and Workday's prompt lists.
- **Radio, checkbox.** `click()` the control or its label, never set `.checked`, so the page's handlers run.
- **Date.** Native `type=date` takes `yyyy-mm-dd`. A text date takes the format shown in its placeholder or pattern. A date picker is typed into when it accepts text, and otherwise driven by its adapter.
- **Phone.** In a country-code picker (intl-tel-input and similar), choose the country by dial code, then type the national number. A single phone field takes the full international number.
- **Location autocomplete.** Type the city and wait for suggestions. Pick the first that names both the city and the country.
- **File.** Fetch the record's file from the backend as a Blob. Wrap it as `new File([blob], "<Name>_Resume.pdf", { type })`, put it in a `DataTransfer`, set `input.files`, and dispatch `input` and `change`. A drop zone gets `dragenter`, `dragover` and `drop` carrying the same `DataTransfer`. The upload counts once the file name shows, or any progress has finished.
- **Rich text.** Focus, select all, and `insertText` through `document.execCommand`, which editors such as Quill and Draft.js handle.

An adapter may run one function in the page's own world, through `chrome.scripting.executeScript({ world: "MAIN" })`, for a widget that only responds to its own API.

### 12. Answering a question

Each field's question is first matched to an **intent**: a key such as `first_name`, `work_auth.EU`, `sponsorship.US`, `notice_period`, `salary_expectation`, `years_experience:<skill>`, `english_level`, `gender`, `why_company`, `consent_processing` or `attestation`.

Matching uses a question bank of patterns in English and Romanian; more languages are added to the bank. A label is normalised before matching: lower case, accents and punctuation stripped, words such as "please" and "your" dropped.

**Sources, first that answers wins:**

| # | Source | Example | Automatic? |
|---|---|---|---|
| 1 | Applicant details (profile) | email, phone, LinkedIn, notice period, work authorisation | yes |
| 2 | Stored answers (question text → answer, per profile) | "How did you hear about us?" → "Job board" | yes |
| 3 | Derived from the master resume | years with Kafka = months of the roles that list it, overlaps counted once; current title; degree; graduation year | yes |
| 4 | Option matching | 12 years → "10+"; "yes" → "Da"; "C1" → "Advanced"; a country name → the option | yes for exact matches and synonyms, otherwise "guess" |
| 5 | Generated (open questions only) | "Why do you want to join us?" | only if the profile allows generated answers |

**Rules:**

- **Protected intents are never generated or guessed.** These are work authorisation, sponsorship, criminal record, non-compete, age, gender, ethnicity, veteran status and disability. They come only from sources 1 and 2. Diversity answers default to "prefer not to say" or the form's nearest equivalent.
- **Generated answers.** The OpenAI request carries the question, the job description, the tailored resume, the master resume and the field's length limit. It carries none of the applicant details or stored answers. Generated answers are cached per record and question, and marked `generated` in the receipt.
- **Required fields.** A required field without an answer allowed in the current mode stops the job: Needs you, naming the question.
- **Optional fields.** An optional field is filled only from sources 1–3; otherwise it is left empty.
- **The bank grows from the person's answers.** In Needs you, the person answers the question in the panel. With "remember" ticked (the default), the answer becomes a stored answer for that profile, and the job continues. Each answered question makes the next form with the same question fully automatic.
- **Consents.** The consent needed to process the application is ticked. Marketing and talent-pool consents stay off unless the profile allows them. "I certify this application is true" is ticked only when the profile's attestation setting is on.

### 13. Submit modes, the final check and the breaker

Each application site has a mode:

- **Automatic** (default for a site with an adapter): submits when the final check passes.
- **Supervised** (default for a host without an adapter): fills to the last step, then waits in the Job bid pane with **Approve**. Approve focuses the tab, then BidBot presses submit.
- **Assist**: fills and stops; the person submits.

**The final check**, run on the last step before pressing submit:

- every required field holds an answer from an allowed source, read back as kept;
- no validation message is showing;
- no challenge is on the page;
- the record is not held, and `apply_status` is still `none`;
- the applicant's daily application cap is not reached, and at least a minute has passed since the last submission.

Any failure sends the job to Needs you with every failed check.

**The breaker.** A site moves from automatic to supervised after three consecutive failures of its own: a value not kept, a validation error that will not clear, no submit control, or no confirmation. A notification says so. Sign-ins, challenges and unanswered questions are the person's part and do not count. Switching a site back to automatic is the person's choice.

### 14. Situations and what BidBot does

| Situation | Detected by | BidBot does |
|---|---|---|
| Sign-in wall | password field or the adapter's sign-in marker where the form should be | Needs you "sign-in required", and a notification at once. Polls the tab every 10 s for the form for up to 30 min, or continues on **Continue**. Later jobs on that site use the same Chrome session. |
| Account must be created | registration form, "create account" with no guest route | Needs you "account required". After the person creates it, as for sign-in. |
| CAPTCHA / bot check | reCAPTCHA/hCaptcha/Turnstile frames shown as challenges, "verify you are human" | Needs you "challenge"; an invisible check that passes by itself is not a stop |
| Email or SMS code | one-time code field, "we sent you a code" | Needs you "verification code" |
| Unknown required question | no allowed answer (decision 12) | Needs you naming the question; the person's answer is stored and the job continues |
| Validation error that persists | error still showing after one re-fill of that field | Needs you with the error text |
| Resume-parse step | adapter marker, or fields filling themselves after the upload | upload first, then overwrite every pre-filled field from the profile |
| Only Word accepted | `accept` without `.pdf` | upload the record's `.docx` from the backend |
| File type or size not possible | `accept` names neither PDF nor Word, or the size limit is below the file | Needs you |
| Cover letter as text | textarea whose question is a cover letter or motivation | paste the record's cover letter text |
| Assessment, test, video | adapter marker, links to known test platforms | Needs you "assessment" |
| Video answer to a form question | adapter marker (Recruitee's recorder), or a file box that takes only video | the rest of the form is filled; Needs you naming the question. The person records it in the tab; **Continue** carries on there |
| Already applied | site's message | mark applied (by the person), no submit. Said after submit was pressed (Recruitee turns a second application away), it ends the job as already applied, never as a confirmation |
| Posting closed or gone | 404, "no longer accepting", redirect to a job list | record closed; `apply_status = cancelled` with reason "closed" |
| Apply by email | decision 9 | Needs you with the drafted email and files |
| LinkedIn / Indeed apply | host | Needs you "excluded site" |
| No progress for 3 minutes, or the tab crashes before submitting | watchdog | start the job again once from the posting, then Needs you |
| Network error or no answer on submit | no confirmation within 60 s | never re-submitted; Needs you "not confirmed" (decision 8) |
| Page not in English or Romanian | `lang`, the bank finds no intents | Needs you "language" |

Needs-you jobs keep their tab open, up to five at a time. Past that, the oldest tab is closed and its job keeps a link to reopen.

### 15. Receipts

On confirmation, the extension POSTs a receipt to the backend: `POST /api/applications`.

**What a receipt holds:**

- the record, site, adapter, URL, start, submit and confirm times, mode, and who submitted (BidBot or the person, after Approve);
- every field as `{ question, answer, source }`, where source is details, stored, derived, option, generated or person;
- files sent;
- a screenshot of the confirmation.

The backend stores receipts in an `applications` table. It sets `apply_status = applied` with `applied_by`. The dashboard shows the receipt on the record. Needs-you and unconfirmed outcomes are stored too, so a site's failures can be counted.

The backend also serves a record's files for upload: `GET /api/records/:id/files/{resume|cover}.{pdf|docx}`, the same bytes that were filed. Word copies are built with the existing `docx.js` when first asked for.

### 16. Which sites first

Adapters are written in waves. Each adapter ships only after its saved form pages pass the fixture tests (task group 10). Within a wave, the run history's count of saved jobs per apply host sets the order.

1. **Public ATS forms with no sign-in:** Greenhouse (also a US board here), Lever, Ashby, Workable, SmartRecruiters.
2. **ATSs common on the EU boards:** Teamtailor, Recruitee, Personio, BambooHR, Breezy, JOIN.
3. **Board-native apply:**
   - eJobs, BestJobs, Hipo, DevJob.ro, Dice: these need a sign-in once;
   - Jobright's and Himalayas' own apply flows, where they have one.
4. **ATSs that need an account per employer:** Workday, iCIMS, Oracle/Taleo, SuccessFactors. These have the most Needs-you sign-ins. Once signed in, Workday's long multi-step forms are the main gain.

### 17. Phases

1. **Plans, schedule, multi-title, routing.** This alone removes the manual starting.
2. **Gate, hold, retries, challenge handling, caps, history, notifications.** These make phase 1 safe to leave alone. Until they are in, a plan can only be started by hand (**Run now**); the schedule is switched on at the end of this phase.
3. **Applying, wave 1:**
   - applicant data and the answer engine;
   - form engine and locator;
   - application queue, modes, receipts, Needs you;
   - Greenhouse, Lever, Ashby, Workable and SmartRecruiters adapters.

   Until the final check, the never-twice guards and receipts are in, every site runs supervised whatever its mode.
4. **Applying, waves 2–4:** the remaining adapters, in the data's order.

## Risks / Trade-offs

- **[Boards notice scheduled traffic]** → One board at a time, the existing request gaps, at most two slots a day by default, caps per step and day, and stop on any challenge. The traffic is the same as the user's own runs, made at times the user chose.
- **[A routed profile is wrong for a job]** → Rules are visible and ordered, the history shows which profile each job used, and a hold or a dashboard reject catches the rest.
- **[The gate is too strict and holds everything]** → Rules are per profile and editable. Held jobs are pending, not lost, and the history counts holds per rule so a bad rule shows up.
- **[Chrome closed at slot time]** → Grace window, then recorded as missed. The notification says so.
- **[A wrong answer reaches an employer]** → Several guards:
  - protected questions come only from what the person wrote;
  - option matches must be exact or synonyms in automatic mode;
  - every value is read back;
  - the receipt shows every answer and its source;
  - generated text is grounded on the resumes and the job description, and can be turned off per profile.

  What remains is accepted with automatic mode: no person reviews a form before it is sent.
- **[Generated or derived figures nobody reviewed]** → Years of experience are computed from the master resume's dates, not written by the model. Generated text is only for open questions and is marked in the receipt.
- **[Site terms or account bans]** → Some sites' terms forbid automated applying, and an employer account can be locked for volume. The guards: one application at a time, at least a minute apart, 40 a day by default, and no LinkedIn or Indeed. Sign-ins are the person's own, and no challenge is ever worked around. The person accepts this risk by turning applying on; a site can be set to supervised or assist at any time.
- **[Applying twice]** → The `submitting` state is written before the click, a submit is never retried, `apply_status` is checked before opening, and the site's own message is honoured (decision 8). The existing one-application-per-company rule still applies across jobs.
- **[A site changes its markup]** → Adapters fail closed: anything not found or not kept sends the job to Needs you, never on to submit. The breaker moves a site to supervised after three such failures.
- **[Background windows are throttled]** → Chrome slows timers in hidden windows. The engine waits on DOM changes (MutationObserver) with generous timeouts rather than on fixed delays, and the application window is a normal unfocused window, not a minimised one.
- **[Personal data]** → Applicant details and stored answers are kept in `chrome.storage.local` with the profile. They are sent to the application form being filled and, inside receipts, to the local backend. They are never sent to OpenAI or to the Google Sheet sync.
- **[Many mediocre applications]** → The quality gate, the hold, and the one-per-company rule bound what is sent, and the caps bound how much.

## Migration Plan

Reload the extension. With no plan defined, nothing runs on its own and attended runs behave as now. The backend's `hold` flag defaults to false, so the current `/save-data` contract is unchanged. The `runs` and `applications` tables are created on first start. `apply_status` gains `applied_by`, empty on existing records. A step's Apply switch only exists on plans, so nothing is applied to until a plan with Apply on runs or Apply is pressed. Rollback is reverting the change. Stored plans, rules, applicant details and stored answers are ignored by the older build.

## Open Questions

These do not change what is built. Each is a default the user can change in the panel, or a later decision:

- **Default schedule:** proposed 08:30 and 13:30 local, Monday to Friday, per plan.
- **Default caps:** proposed 150 resumes and 40 applications per applicant per day, 50 new jobs per step, and at least one minute between submissions.
- **Attestation checkbox:** proposed off by default, so a form that requires "I certify…" goes to Needs you until the person turns it on in the profile.
- **Generated answers:** proposed on by default for open questions, with every one marked in the receipt.
- **Stored answers to seed:** the setup asks once for the common questions (how you heard of the job, willingness to relocate, remote preference, earliest start) so the first forms are not all Needs you.
