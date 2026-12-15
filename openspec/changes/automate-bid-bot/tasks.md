# Tasks

Phases follow design decision 17. Two guards keep a half-built phase from running on its own:

- Until group 4 is in, plans can only be run by hand from the Automation tab; task 4.4 switches the schedule on.
- Until tasks 11.3 and 11.4 are in, every site applies in supervised mode whatever its setting; task 11.2 holds that guard and 11.4 removes it.

## 1. Plan runner (phase 1)

- [x] 1.1 Plan storage and validation in the worker (`LIST_PLANS`, `SAVE_PLAN`, `DELETE_PLAN`): steps of board, titles, profile or route, cap, Apply switch (on for a new step); refuse unsupported boards, missing profiles and region mismatches. Verify in the worker test harness: each refusal names its step; a valid plan round-trips.
- [x] 1.2 Run a plan as (step, title) pairs through the existing START path, starting each pair when the stream has ended and the queue is empty, and keeping the board's `seen` set across a step's titles. Verify in the harness with stubbed tabs: four titles run in order; a card found under two titles is visited once.
- [x] 1.3 Plan progress in `chrome.storage.session`, resumed by the watchdog. Verify: restarting the harness worker mid-step finishes that step's queue, then starts the next step, and repeats no finished step.
- [x] 1.4 Stop ends the plan; a pause switch blocks scheduled starts. Verify: Stop during step 2 of 5 leaves steps 3–5 unrun and the plan recorded as stopped.

## 2. Schedule (phase 1)

- [x] 2.1 Slots from days and times per plan; one alarm for the next slot; skip when a run is active; grace window for missed slots. Verify with a fake clock: busy slot skipped, slot 1 h late runs, slot 3 h late recorded missed.
- [x] 2.2 Panel: Settings → Automation tab with plans (steps, titles, profile or route, cap), schedule, pause switch; Generate shows the next start. Verify in the verify harness (headless Chrome): create, edit and delete a plan; refusals show; next start text matches the schedule.
- [x] 2.3 README section for plans and the schedule (Chrome must be open; grace window; one run at a time). Verify every control it names exists.

## 3. Routing (phase 1)

- [x] 3.1 Routing rules per region with fallback; refuse cross-region rules; default EU rules once both EU templates are saved. Verify in the harness: "Senior Big Data Engineer" → data profile; "Backend Developer (Go)" → fallback; cross-region rule refused.
- [x] 3.2 Resolve the profile per job for duplicate check, generation and save (country tab). Verify: a routed job's `/get-item` and `/save-data` carry the routed applicant and country; the job row shows the profile used.
- [x] 3.3 Panel: routing editor under Automation; README routing section. Verify in the verify harness: rules can be added, reordered and removed, and the defaults appear.

## 4. Safety and accounting (phase 2)

- [x] 4.1 `blocked` in `PING`/`FEED_STATUS` from every content script (challenge, sign-in), and the worker ending a step as blocked and moving on. Verify with fixture pages: a Cloudflare interstitial and a Glassdoor sign-in wall read as blocked; the plan continues; nothing on the page is clicked.
- [x] 4.2 Retries with backoff (30 s, 2 min, 5 min) for network errors, OpenAI 429/5xx and tabs that do not load. Verify in the harness with a fake clock: 429, 429, 200 saves once with two retries counted; four failures leave the job unsaved.
- [x] 4.3 Daily resume cap per applicant (default 150), reset at local midnight; record OpenAI `usage` per run and day. Verify: the 151st generation of a day is refused and later steps only collect; tokens add up in the history.
- [x] 4.4 Switch the schedule on. Until 4.1–4.3 are in, a plan can be saved and run by hand from the Automation tab, but no slot alarm is ever set; this task removes that guard. Verify in the harness: before, saving an enabled plan sets no alarm; after, it sets the next slot's alarm.

## 5. Quality gate (phase 2)

- [x] 5.1 Quality rules on profiles; EU templates ship rules for their prompts. Verify: loading "EU · Full stack" fills the rules (5 roles, 7/5/5/5/2, six skill lines, ≥25 words, banned verbs).
- [x] 5.2 Gate check on parsed answers (roles/titles/dates, bullet counts, skill lines, words per bullet, banned words, headline, placeholders, fixed summary). Verify with canned answers in the harness: each rule fails its own case and passes a clean answer.
- [x] 5.3 Unattended flow: regenerate once with the failures appended after the job description and master resume (prompt unchanged), then save with `hold: true` and reasons. Attended runs show warnings only. Verify: fail-then-pass saves unheld with one regeneration counted; fail-twice posts `hold` with reasons; a manual run warns and saves.
- [x] 5.4 Backend: `/save-data` accepts `hold` and `holdReasons`; a held record is `pending` whatever the tab's Automatic setting; dashboard shows the reasons on pending rows. Verify with a request against a test database: held + Automatic → pending with reasons; no `hold` → unchanged behaviour.
- [x] 5.5 Lengthen short bullets before the gate, in every run: the bullets under the minimum go to the model on their own, with their role; a rewrite is used only if it reaches the minimum, is not a run-on, keeps every figure and `<strong>` keyword, and adds no other markup, banned word or placeholder; what is still short gets one more request; any failure keeps the bullets as they were. Verify: short bullets lengthened in a Start run and a plan run (no regeneration); a rewrite dropping a keyword asked for again; a failed request keeps the answer and the row says why; the row says how many were lengthened.

## 6. History and notifications (phase 2)

- [x] 6.1 History entries in the extension (last 60): plan, slot, per step and title counts with reasons, tokens; shown in the panel. Verify in the verify harness after a stubbed plan: the entry lists every step and title with counts.
- [x] 6.2 Backend `POST /api/runs` and `GET /api/runs` with a `runs` table; unsent entries retried after a later run. Verify: entries posted while the backend is down arrive after the next run.
- [x] 6.3 Dashboard Runs view. Verify in the dashboard: entries listed newest first with the step breakdown.
- [x] 6.4 `notifications` permission and a notification at the end of each unattended run (saved, held, blocked, cap), opening the entry when clicked. Verify with the harness's notification stub: the text for 31 saved, 4 held, Hipo and eJobs blocked is one line. Group 11 adds the application counts.
- [x] 6.5 README sections for safety, the gate, holds, history and notifications. Verify every control and file it names exists.

## 7. Application data (phase 3)

- [x] 7.1 Applicant details, stored answers and application preferences on profiles:
  - preferences are consents, attestation, generated answers allowed, and per-site modes;
  - the setup asks the seed questions once (design Open Questions);
  - EEO answers default to "prefer not to say".

  Verify in the worker test harness:
  - they round-trip with the profile;
  - a routed job uses the routed profile's details;
  - with `fetch` stubbed, no OpenAI request body contains any applicant detail or stored answer.
- [x] 7.2 Record each saved job's application host in the run history (the host where the form was found, else the posting's Apply link). Verify: the history groups saved jobs by apply host, the data that orders each adapter wave.
- [x] 7.3 Backend `GET /api/records/:id/files/{resume|cover}.{pdf|docx}`. The Word copy is built with `docx.js` on first request. Verify against a test database:
  - the PDFs are byte-identical to the filed ones;
  - the `.docx` parses and holds the resume's text.

## 8. Form engine and locator (phase 3)

- [x] 8.1 `content-apply-kit.js`, which reads the form:
  - field discovery;
  - question text (label, `aria-*`, legend, nearby text, placeholder, name);
  - required fields;
  - field kind;
  - step buttons in English and Romanian;
  - validation messages;
  - the confirmation.

  Verify with fixture forms: one fixture with every field kind yields the right question, kind and required flag for each field.
- [x] 8.2 Setters with read-back for text, native select, custom dropdown (React-Select, Select2, MUI Autocomplete), radio, checkbox, date, phone with a country picker, location autocomplete and rich text. Verify in headless Chrome on fixture pages built with React and those widget libraries: every value is held in the page's own state, not only in the DOM; a widget that ignores synthetic events reads back as unfilled.
- [x] 8.3 File upload through `DataTransfer`, for file inputs and drop zones, with Word chosen when `accept` excludes PDF. Verify in headless Chrome: the fixture's handler receives a File with the right name, type and bytes; a Word-only input gets the `.docx`.
- [ ] 8.4 The locator:
  - each board script reports its Apply control and kind (on board, link out, email);
  - follow new tabs (`openerTabId`) and redirects;
  - run content scripts in all frames for embedded forms;
  - apply by email, and "no form found";
  - LinkedIn and Indeed are never followed.

  Add `all_frames` and host permissions to the manifest. Verify with one saved posting per board: each reaches its form or email, and an iframe-embedded Greenhouse form is filled inside its frame.

  Status: saved postings from RemJobs, BestJobs, Glassdoor, eJobs, Jobgether, Hipo, Dice, BuiltIn, DevJob.ro and FirstEngineer pass in `test/saved-pages.test.mjs`. Each one reaches its form, its board's Apply, or Needs you with the reason (sign in, unlock, apply by phone). Still open:
  - the Jobright and Himalayas postings: both showed a security check when opened, and BidBot does not answer those;
  - an iframe-embedded Greenhouse form saved from an employer's page. The frame case passes only on a built fixture (`test/locator.test.mjs`).
- [x] 8.5 Detecting each situation in design decision 14: sign-in, account required, challenge, verification code, assessment, already applied, closed, excluded site, language. Verify with one fixture per situation: each is reported with its reason, and nothing on the page is clicked.

## 9. Answer engine (phase 3)

- [x] 9.1 The question bank: intents with English and Romanian patterns, plus label normalisation. Verify with a table of labels taken from the fixture forms: each maps to its intent; an unknown label maps to none; no label maps wrongly to a protected intent.
- [x] 9.2 The answer sources in order, each with a confidence:
  1. applicant details;
  2. stored answers;
  3. derived from the master resume (years per skill with overlaps counted once, current title, degree);
  4. option matching (ranges, yes/no in English and Romanian, language levels, countries);
  5. generated text, for open questions only.

  Protected intents are answered only from 1 and 2. Verify with unit tests:
  - "years with Kafka" from the EU master resume equals the hand count;
  - 12 years picks "10+";
  - "yes" picks "Da";
  - a fuzzy option match is a guess, not allowed in automatic;
  - a protected question with no stored answer returns none.
- [x] 9.3 Generated answers:
  - the request carries the question, the job description, the tailored and master resumes, and the length limit;
  - answers are cached per record and question;
  - they are marked generated;
  - the profile can turn them off.

  Verify with OpenAI stubbed:
  - the request holds no applicant detail;
  - the answer fits the limit;
  - a second ask uses the cache;
  - turned off, a required open question goes to Needs you.
- [x] 9.4 Answering in Needs you stores the answer on the profile ("remember" on by default) and continues the job. Verify in the verify harness: after answering once, the next fixture form with the same question is filled automatically.

## 10. Site adapters (phases 3–4)

Each adapter is one file on the kit, with its hosts in the manifest. It ships only when its saved pages pass under `jobright-monitor/test/fixtures/apply/<site>/`, with no personal data in them. The saved pages are every form step, the confirmation, and the already-applied and closed pages.

Passing means:
- every field is filled, and every value is kept;
- the right files are uploaded;
- the final check passes;
- the submit control is pressed on the fixture, and the confirmation is recognised;
- the already-applied and closed pages are recognised.

Within a wave, 7.2's counts set the order.

- [ ] 10.1 Greenhouse (boards, job-boards, embeds) and Lever.

  Built: `apply-greenhouse.js` and `apply-lever.js`, loaded on their hosts. Greenhouse and Lever now start automatic.

  Verified:
  - On the saved pages (`test/adapters.test.mjs`): each form is read with its adapter, submit is pressed once and the confirmation is recognised, and the closed pages are recognised.
  - On the live forms (`test/live-ats.mjs`: Greenhouse's form and its embed, and Lever's form), with nothing submitted or sent: every answered field is kept, both files are uploaded, and the final check passes. Greenhouse's uploads were answered locally.
  - The older boards.greenhouse.io now redirects to job-boards.greenhouse.io.

  Still open:
  - the already-applied pages, which a site shows only after an application. Neither site's is known yet;
  - a real submission, which none of these checks makes.
- [ ] 10.2 Ashby, Workable and SmartRecruiters.

  Built: `apply-ashby.js` and `apply-workable.js`, loaded on their hosts. Ashby and Workable now start automatic. The live forms also led to engine fixes that every site gets:
  - a fieldset's heading label, and a label that points at no input, are read as the question;
  - a radio drawn over a hidden one is read from the ARIA radio around it;
  - a file question drops "Choose file";
  - a Submit held disabled for a moment is waited for.

  The answer engine now matches lengths of time ("30 days" picks "1 month"). When the profile's value fits no option, it uses the person's stored answer. It no longer reads "open-source" as a question about where the job was found.

  Verified:
  - On the saved pages (`test/adapters.test.mjs`): each form is read with its adapter, text fields and the resume are kept, submit is pressed once, and the closed pages are recognised. Ashby's autofill box is left alone and its checkbox groups are one question each.
  - On the live forms (`test/live-ats.mjs`), with nothing submitted or sent: every answered field is kept and the final check passes on Ashby's own form and Workable's (Hugging Face). Also on two more Ashby forms (Supabase, Cohere: phone, location) and one more Workable form (Blueground). The closed postings are recognised live too.

  Still open:
  - SmartRecruiters. Its form is behind a DataDome check, shown to the headless browser and to the person's own browser driven for the tests, so it has been neither saved nor tried. It has no adapter and stays supervised.
  - The confirmations show only after a real application. The test pages for them are built from each site's own page code and words: Ashby's success box, and Workable's "Your application has been submitted successfully."
  - Already-applied pages. Neither site's page code has an already-applied notice, so a second application is the site's own decision. Not seen.
  - A real submission, which none of these checks makes.
- [ ] 10.3 Wave 2: Teamtailor, Recruitee, Personio, BambooHR, Breezy and JOIN.

  Built: `apply-teamtailor.js` and `apply-recruitee.js`, loaded on each company's subdomain of `teamtailor.com` and `recruitee.com`. Both now start automatic.
  - Teamtailor: the posting's Apply opens the form over the page; the locator goes to the form's own page (`/jobs/<id>/applications/new`) instead. A posting that no longer exists is recognised; a closed one ("This position is no longer active") the engine already knew.
  - Recruitee: the form waits hidden in a tab of the posting, whose first Apply is a tab a click does not open; the locator goes to `/o/<job>/c/new`. The success tab, the already-applied tab and "We couldn't find this job" are recognised. A question answered by video (a Ziggeo recorder) is one question, the person's: the rest of the form is filled, the job goes to Needs you, and **Continue** carries on in the tab once it is recorded. The recorder's own file boxes are left alone.

  Fixes that every site gets:
  - the locator follows an ATS posting's own Apply, two hops at most (design decision 9), and `applylink.js` now runs on ATS pages too;
  - a form hidden on the page is not taken for the form;
  - a "Required" said to screen readers beside the "*" is read as the mark;
  - a number box takes the number alone ("91000 EUR" → 91000, "60k" → 60000);
  - a phone box that keeps its calling code in its own text takes the whole number;
  - a page that says the person already applied is no confirmation, even where it thanks them, and said after submit it ends the job as already applied;
  - a file the person has put in themselves counts as answered;
  - "We couldn't find this job" reads as closed.

  Verified:
  - On the saved pages (`test/adapters.test.mjs`): each form is read with its adapter, text fields, choices and the resume are kept, submit is pressed once, the closed pages are recognised, and each posting's Apply leads to the form's own page. Recruitee's success and already-applied pages are built from its own page, which holds both tabs hidden beside the form.
  - On the live forms (`test/live-ats.mjs`), with nothing submitted or sent: every answered field is kept and the final check passes on Teamtailor's form (Windsor AI) and Recruitee's (Mia-Platform). On Make's Recruitee form every field but the video question is kept, and the video question is left to the person.
  - In the worker (`test/applying.test.mjs`): a video question goes to Needs you and Continue carries on once it is recorded; a submission turned away as already applied ends as already applied.

  Still open:
  - Personio, BambooHR, Breezy and JOIN: no adapter yet; they stay supervised.
  - Teamtailor's confirmation was not seen: its page code does not hold it, and nothing is sent to see it. The engine's general reading of a confirmation applies. Its resume upload asks Teamtailor for an upload slot first (a POST), which the live check does not send, so the upload itself was not seen to finish.
  - Teamtailor's already-applied page. Not seen.
  - A real submission, which none of these checks makes.
- [ ] 10.4 Wave 3: board-native apply on eJobs, BestJobs, Hipo, DevJob.ro and Dice, and on Jobright and Himalayas where they have their own flow, including each one's sign-in detection.
- [ ] 10.5 Wave 4: Workday, iCIMS, Oracle/Taleo and SuccessFactors. The person signs in once, the session is reused, and Workday's multi-step forms are walked. Also verify on a fixture tenant: after the sign-in page turns into the form, the job continues without a second Needs-you entry.
- [x] 10.6 The engine alone on a host with no adapter. Verify on two fixture forms from sites without an adapter: filled, waiting for Approve, never submitted on its own.

  Verified in `test/saved-pages.test.mjs` on two saved forms: Vistulo's own form, and a Lever form. Lever had no adapter then; it has one since (10.1), and the test still runs without it.

## 11. Submission, queue, receipts and views (phase 3)

- [x] 11.1 The application queue and job states in `chrome.storage.local`:
  - an application tab in its own unfocused window;
  - a step's Apply switch in the Automation tab;
  - a plan ends when both its pairs and its queue are done;
  - the watchdog resumes the queue.

  Verify in the worker harness:
  - three saved jobs, one held, queue two;
  - a restart while filling resumes;
  - the plan ends after the last application.
- [x] 11.2 Submit modes per site:
  - automatic where an adapter exists, supervised otherwise;
  - the final check of design decision 13;
  - Approve;
  - the breaker;
  - the guard that keeps every site supervised until 11.3 and 11.4 are in.

  Verify:
  - each failed check sends the job to Needs you, naming the check;
  - three engine failures switch a site to supervised and notify;
  - three sign-ins in a row do not.
- [x] 11.3 Never twice:
  - `apply_status` is checked before opening;
  - `submitting` is written before the click;
  - a submit is never retried;
  - the site's already-applied message marks the record applied, by the person.

  Verify:
  - a worker restart in `submitting` never presses submit again;
  - a record already applied is skipped.
- [x] 11.4 Receipts:
  - `POST /api/applications` and the `applications` table;
  - `apply_status` with `applied_by`;
  - the confirmation screenshot from `captureVisibleTab`;
  - Needs-you and unconfirmed outcomes are stored too.

  Then lift 11.2's guard. Verify against a test database: a confirmed fixture application stores every field with its source, the files and the screenshot, and the record shows applied by BidBot.
- [x] 11.5 Needs you in the Job bid pane:
  - each job with its reason and Continue, plus an answer box for an unknown question;
  - the tab kept open, at most five;
  - a drafted email and the files for apply-by-email;
  - a notification at once for a sign-in;
  - polling for the form after a sign-in.

  Verify in the verify harness: each situation from 8.5 is listed with its reason.
- [x] 11.6 Daily application cap (default 40) and at least one minute between submissions. Consents: processing ticked; marketing and talent-pool off unless allowed; attestation only when on. Verify with a fake clock and a consent fixture:
  - the 41st application waits for the next day;
  - two submissions are at least 60 s apart;
  - each box is set as specified.
- [x] 11.7 The Job bid pane: queue, Needs you, waiting for approval, per-site modes, receipts, and Apply by hand. The dashboard shows each record's receipt. Verify in the verify harness against a stub backend, and in the dashboard.
- [x] 11.8 History entries and notifications count the applications. Verify:
  - the entry lists each application's outcome;
  - the notification reads "31 saved, 4 held, 24 applied, 3 need you" for that case.

## 12. Docs

- [x] 12.1 README section on applying:
  - modes and Needs you;
  - what BidBot never does: CAPTCHAs, accounts, codes, LinkedIn, Indeed;
  - where applicant details go;
  - how to add an adapter and its fixtures.

  Verify that every control and file it names exists.

## Workflow follow-up

- Archive the change once merged, so its specs join `openspec/specs/`.
- After the first week with wave 1 on automatic, read the receipts per site before starting wave 2.
