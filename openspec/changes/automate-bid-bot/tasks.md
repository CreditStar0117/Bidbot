# Tasks

Phases follow design decision 9. Until group 4 is in, plans can only be run by hand from the Automation tab; the schedule is switched on by task 4.4, so a half-built phase never runs unattended.

## 1. Plan runner (phase 1)

- [ ] 1.1 Plan storage and validation in the worker (`LIST_PLANS`, `SAVE_PLAN`, `DELETE_PLAN`): steps of board, titles, profile or route, cap; refuse unsupported boards, missing profiles and region mismatches. Verify in the worker test harness: each refusal names its step; a valid plan round-trips.
- [ ] 1.2 Run a plan as (step, title) pairs through the existing START path, starting each pair when the stream has ended and the queue is empty, and keeping the board's `seen` set across a step's titles. Verify in the harness with stubbed tabs: four titles run in order; a card found under two titles is visited once.
- [ ] 1.3 Plan progress in `chrome.storage.session`, resumed by the watchdog. Verify: restarting the harness worker mid-step finishes that step's queue, then starts the next step, and repeats no finished step.
- [ ] 1.4 Stop ends the plan; a pause switch blocks scheduled starts. Verify: Stop during step 2 of 5 leaves steps 3–5 unrun and the plan recorded as stopped.

## 2. Schedule (phase 1)

- [ ] 2.1 Slots from days and times per plan; one alarm for the next slot; skip when a run is active; grace window for missed slots. Verify with a fake clock: busy slot skipped, slot 1 h late runs, slot 3 h late recorded missed.
- [ ] 2.2 Panel: Settings → Automation tab with plans (steps, titles, profile or route, cap), schedule, pause switch; Generate shows the next start. Verify in the verify harness (headless Chrome): create, edit and delete a plan; refusals show; next start text matches the schedule.
- [ ] 2.3 README section for plans and the schedule (Chrome must be open; grace window; one run at a time). Verify every control it names exists.

## 3. Routing (phase 1)

- [ ] 3.1 Routing rules per region with fallback; refuse cross-region rules; default EU rules once both EU templates are saved. Verify in the harness: "Senior Big Data Engineer" → data profile; "Backend Developer (Go)" → fallback; cross-region rule refused.
- [ ] 3.2 Resolve the profile per job for duplicate check, generation and save (country tab). Verify: a routed job's `/get-item` and `/save-data` carry the routed applicant and country; the job row shows the profile used.
- [ ] 3.3 Panel: routing editor under Automation; README routing section. Verify in the verify harness: rules can be added, reordered and removed, and the defaults appear.

## 4. Safety and accounting (phase 2)

- [ ] 4.1 `blocked` in `PING`/`FEED_STATUS` from every content script (challenge, sign-in), and the worker ending a step as blocked and moving on. Verify with fixture pages: a Cloudflare interstitial and a Glassdoor sign-in wall read as blocked; the plan continues; nothing on the page is clicked.
- [ ] 4.2 Retries with backoff (30 s, 2 min, 5 min) for network errors, OpenAI 429/5xx and tabs that do not load. Verify in the harness with a fake clock: 429, 429, 200 saves once with two retries counted; four failures leave the job unsaved.
- [ ] 4.3 Daily resume cap per applicant (default 150), reset at local midnight; record OpenAI `usage` per run and day. Verify: the 151st generation of a day is refused and later steps only collect; tokens add up in the history.
- [ ] 4.4 Switch the schedule on. Until 4.1–4.3 are in, a plan can be saved and run by hand from the Automation tab, but no slot alarm is ever set; this task removes that guard. Verify in the harness: before, saving an enabled plan sets no alarm; after, it sets the next slot's alarm.

## 5. Quality gate (phase 2)

- [ ] 5.1 Quality rules on profiles; EU templates ship rules for their prompts. Verify: loading "EU · Full stack" fills the rules (5 roles, 7/5/5/5/2, six skill lines, ≥25 words, banned verbs).
- [ ] 5.2 Gate check on parsed answers (roles/titles/dates, bullet counts, skill lines, words per bullet, banned words, headline, placeholders, fixed summary). Verify with canned answers in the harness: each rule fails its own case and passes a clean answer.
- [ ] 5.3 Unattended flow: regenerate once with the failures appended after the job description and master resume (prompt unchanged), then save with `hold: true` and reasons. Attended runs show warnings only. Verify: fail-then-pass saves unheld with one regeneration counted; fail-twice posts `hold` with reasons; a manual run warns and saves.
- [ ] 5.4 Backend: `/save-data` accepts `hold` and `holdReasons`; a held record is `pending` whatever the tab's Automatic setting; dashboard shows the reasons on pending rows. Verify with a request against a test database: held + Automatic → pending with reasons; no `hold` → unchanged behaviour.

## 6. History and notifications (phase 2)

- [ ] 6.1 History entries in the extension (last 60): plan, slot, per step and title counts with reasons, tokens; shown in the panel. Verify in the verify harness after a stubbed plan: the entry lists every step and title with counts.
- [ ] 6.2 Backend `POST /api/runs` and `GET /api/runs` with a `runs` table; unsent entries retried after a later run. Verify: entries posted while the backend is down arrive after the next run.
- [ ] 6.3 Dashboard Runs view. Verify in the dashboard: entries listed newest first with the step breakdown.
- [ ] 6.4 `notifications` permission and a notification at the end of each unattended run (saved, held, blocked, cap), opening the entry when clicked. Verify with the harness's notification stub: the text for 31 saved, 4 held, Hipo and eJobs blocked is one line.
- [ ] 6.5 README sections for safety, the gate, holds, history and notifications. Verify every control and file it names exists.

## 7. Application assist (phase 3)

- [ ] 7.1 Record each saved job's application host in the run history; after two weeks of runs, list the most frequent hosts. Verify: the history export groups saved jobs by apply host.
- [ ] 7.2 Applicant details and stored answers on profiles, kept out of OpenAI requests and backend posts. Verify in the harness: neither appears in any outgoing request body.
- [ ] 7.3 Job bid pane: saved jobs with application status "none", Apply, Mark applied (sets `apply_status` through the existing endpoint). Verify in the verify harness against a stub backend: list, apply status change, and the row leaving the list.
- [ ] 7.4 Filler kit plus fillers for the top three hosts from 7.1: fill by label/name, attach the record's PDFs from the backend, list empty required fields, never press submit or touch a CAPTCHA, detect the confirmation page. Verify against saved form pages per host: fields filled, files attached, empty required fields listed, and no submit event fired.
- [ ] 7.5 Backend endpoint serving a record's resume and cover-letter PDFs to the extension. Verify: the files returned are byte-identical to those filed for the record.
- [ ] 7.6 README section for application assist, including that it never submits. Verify every control it names exists.

## Workflow follow-up

- Archive the change once merged, so its specs join `openspec/specs/`.
- Revisit unattended submission as its own change only with the evidence named in design's Open Questions.
