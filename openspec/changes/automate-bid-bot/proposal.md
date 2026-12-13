# Proposal

## Why

Every bid today starts with a person at the panel: pick one board, type one title, pick the right profile, press Start, and come back to see whether it worked. Covering the full-stack family (software, frontend, backend, full stack) and data engineering across thirteen boards in two regions is dozens of manual runs a day. Applying to the saved jobs is entirely by hand. BidBot should be able to bid on its own, on a schedule, and report what it did, with a human deciding only what has to be decided.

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
- **Application assist (Job bid pane).** For a saved job, BidBot:
  - opens the application page and fills the fields it recognises from the profile's applicant details and stored answers;
  - attaches that job's resume and cover letter PDFs;
  - lists any required question it could not answer.

  It never submits: the human reviews and presses Submit. The record is then marked applied.
- New extension permission: `notifications`.

## Capabilities

### New Capabilities

- `bid-scheduler`: Bid plans, their steps and titles, the schedule that starts them, the caps that bound them, and running a plan without the panel.
- `unattended-runs`: Keeping an unattended plan safe and observable: challenge and failure handling, retries, the daily cap, run history and notifications.
- `application-assist`: Helping apply to a saved job: applicant details, form filling on known application pages, attaching the job's documents, and recording the application, without submitting on the user's behalf.

### Modified Capabilities

- `bid-profiles`: adds routing rules that choose the profile for a job by its title, within one region.
- `resume-composition`: adds the quality gate that checks an answer against the profile's rules before an unattended save.

## Impact

- `jobright-monitor/background.js`:
  - plan runner and scheduler on `chrome.alarms`, reusing the existing START path per step and title;
  - per-job profile resolution for generation, duplicate check and save;
  - quality gate, retry/backoff, challenge detection, caps, token accounting;
  - run history; notifications.
- Content scripts: a common way to report "this page is a challenge or sign-in page". Application fillers for the most common application hosts, one small file each, sharing a filler kit (as the EU boards share `content-eu-kit.js`).
- `jobright-monitor/sidepanel.*`:
  - Settings gains an **Automation** tab: plans, schedule, caps, routing;
  - Generate shows the next scheduled run and the last run's summary;
  - Job bid becomes application assist.
- Profiles: applicant details, stored answers, routing rules and quality rules are added; the EU templates ship quality rules for their prompts.
- `backend`:
  - `/save-data` accepts a `hold` flag with reasons, so a held job stays pending whatever the tab's setting;
  - `/api/runs` stores and lists run summaries;
  - resume and cover-letter PDFs are served to the extension for attaching.
- `frontend` (dashboard): a *Runs* view and the hold reasons on pending records.
- `manifest.json`: `notifications` permission; host permissions for the application hosts the fillers support.
