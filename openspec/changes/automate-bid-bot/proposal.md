# Proposal

## Why

Every bid today starts with a person at the panel: pick one board, type one title, pick the right profile, press Start, and come back to see whether it worked. Covering the full-stack family (software, frontend, backend, full stack) and data engineering across thirteen boards in two regions is dozens of manual runs a day. Applying to the saved jobs is then entirely by hand, on a different form at every site. BidBot should do the whole bid on its own, on a schedule: fetch the job links, make the resume, open the application, fill every field, upload the documents and submit. It should report what it did and hand a person only the steps a machine must not take.

## What Changes

- **Bid plans and a schedule.** A plan is an ordered list of steps; each step is a board, one or more search titles, and a profile or "route by title". The plan runs at set times on set days, from the service worker, with or without the panel open. Each step is capped, and so is each applicant per day.
- **Several titles per step.** One step searches every title in turn on its board, so "software engineer, frontend engineer, backend engineer, full stack engineer" is one step, not four runs.
- **Profile routing by job title.** Routing rules send each job to the saved profile whose rule matches its title, for example data titles to *EU · Data engineer* and the rest to *EU · Full stack*. The resume, the country tab and the duplicate check then follow that profile.
- **Unattended-run safety.** The existing watchdog is extended to cover a whole plan:
  - a board showing a challenge or sign-in page is skipped and reported, never bypassed;
  - transient failures are retried with backoff;
  - a daily resume cap stops generation;
  - token use is recorded.
- **Run history and notifications.** Every run leaves a summary (per step: found, new, generated, saved, held, failed, and why). It is kept in the extension, sent to the backend for a *Runs* view in the dashboard, and announced by a desktop notification.
- **Resume quality gate.** Before an unattended save, the answer is checked against the profile's rules: roles and dates unchanged, bullet counts, skill lines, fixed summary, placeholders, banned words. A failing answer is regenerated once with the failures listed. If it fails again, it is saved as *held for review* even when the country tab is Automatic.
- **Automatic applying.** After a job is saved, BidBot applies to it.
  - **Finding the form.** It follows the posting to the application form: the board's own Apply, an external company ATS, a new tab or redirect.
  - **Filling.** It fills every field it can answer: text, selects, custom dropdowns, radios, checkboxes, dates, phone and location widgets. It walks multi-step forms with their Next buttons.
  - **Documents.** It uploads the job's resume and cover letter.
  - **Submitting.** It submits, detects the confirmation, and records a receipt.
  - **Answers** come, in order, from:
    - the profile's applicant details;
    - stored answers;
    - facts derived from the master resume;
    - matching to the form's options;
    - for open questions, generated text.
  - **Eligibility, legal and diversity questions** are answered only from the profile.
  - **Per-site knowledge** lives in small site adapters on top of one generic form engine. The first adapters are for the common ATSs, then the boards' own Apply, then the ATSs that need a sign-in.
- **Submit modes per site.**
  - *Automatic*: submits when every check passes. This is the default for a newly supported site (one with an adapter); a host with no adapter is filled by the generic engine in supervised mode.
  - *Supervised*: fills; the person presses Approve and BidBot submits.
  - *Assist*: fills and stops.

  A site that fails three times in a row drops to supervised and says so.
- **Situations that need a person go to a "Needs you" list**, with the tab left open: a sign-in, a CAPTCHA or bot check, a verification code, an unknown required question, an error that will not clear, an assessment, or an apply-by-email posting. After a sign-in, BidBot continues and reuses that session. BidBot never solves CAPTCHAs, creates accounts or reads email codes.
- **Never twice.** A job already applied to, by BidBot, by hand or by the site's own record, is not applied to again.
- **Caps and pacing.** Applications have a daily cap per applicant, one application at a time.
- New extension permission: `notifications`.

## Capabilities

### New Capabilities

- `bid-scheduler`: Bid plans, their steps and titles, the schedule that starts them, the caps that bound them, and running a plan without the panel.
- `unattended-runs`: Keeping an unattended plan safe and observable: challenge and failure handling, retries, the daily cap, run history and notifications.
- `job-application`: Applying to a saved job end to end: finding the application form, filling every field from the profile and the answer sources, uploading the documents, submitting by the site's mode, handing blocked steps to the person, and recording each application with a receipt.

### Modified Capabilities

- `bid-profiles`: adds routing rules that choose the profile for a job by its title, within one region; the routed profile also supplies the applicant details used to apply.
- `resume-composition`: adds the quality gate that checks an answer against the profile's rules before an unattended save.

## Impact

- `jobright-monitor/background.js`:
  - plan runner and scheduler on `chrome.alarms`, reusing the existing START path per step and title;
  - per-job profile resolution for generation, duplicate check and save;
  - quality gate, retry/backoff, challenge detection, caps, token accounting;
  - run history; notifications.
- Content scripts:
  - a common way to report "this page is a challenge or sign-in page";
  - a generic application form engine, with one small adapter file per application site (as the EU boards share `content-eu-kit.js`).
- `jobright-monitor/sidepanel.*`:
  - Settings gains an **Automation** tab: plans, schedule, caps, routing;
  - Generate shows the next scheduled run and the last run's summary;
  - Job bid becomes the applications view: queue, Needs you, Approve (supervised sites), per-site modes, receipts.
- Profiles: applicant details, stored answers, application preferences (consents, attestation, generated answers allowed), routing rules and quality rules are added; the EU templates ship quality rules for their prompts.
- `backend`:
  - `/save-data` accepts a `hold` flag with reasons, so a held job stays pending whatever the tab's setting;
  - `/api/runs` stores and lists run summaries;
  - a record's resume and cover letter (PDF, or Word where a site accepts only Word) are served to the extension for uploading;
  - application receipts are stored per record, and `apply_status` records whether BidBot or the person applied.
- `frontend` (dashboard): a *Runs* view, the hold reasons on pending records, and each record's application receipt.
- `manifest.json`: `notifications` permission; host permissions and content scripts (all frames, for embedded forms) for the application sites with adapters.
