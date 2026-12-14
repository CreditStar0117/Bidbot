# Spec Delta

## Purpose

Keeps a run that nobody is watching safe and accountable: what happens on challenge pages and transient failures, the daily resume cap, and the history and notifications that report every run, its resumes and its applications.

## ADDED Requirements

### Requirement: A challenged board is skipped, never bypassed
When a board's page is a bot-check, CAPTCHA or sign-in page instead of results, the step SHALL end with the reason "blocked" and the plan SHALL continue with the next step. BidBot SHALL NOT click, solve or work around the check, and SHALL leave the tab open.

#### Scenario: Check page on eJobs
- **WHEN** a scheduled step opens eJobs and the tab shows a verification page
- **THEN** no cards are read, the step is recorded as blocked, the next step starts, and the eJobs tab stays open for the user

### Requirement: Transient failures are retried with backoff
A network error, an OpenAI answer with HTTP 429 or 5xx, or a posting or application tab that does not load SHALL be retried up to 3 times, waiting 30 seconds, 2 minutes and 5 minutes. After the last try the job SHALL be left for a later run. A submit SHALL never be retried; an unconfirmed submit goes to Needs you.

#### Scenario: OpenAI rate limit
- **WHEN** generation for a job answers HTTP 429 twice and then succeeds
- **THEN** the job is saved once and the history counts two retries for it

### Requirement: A daily resume cap bounds generation
Generation SHALL stop for an applicant once the daily cap (default 150, editable) of resumes generated that local day is reached. Steps after that SHALL still collect and filter jobs but SHALL NOT generate, and the history SHALL say the cap was reached.

#### Scenario: Cap reached mid-plan
- **WHEN** the 150th resume of the day is generated during step 2
- **THEN** no further resume is generated that day, and step 2's remaining jobs are recorded as not generated because of the cap

### Requirement: Every run leaves a history entry
Each run SHALL record: plan and slot, or manual; its start and end; per step and title, cards read, new jobs, resumes generated, saved, held, failed, and skipped or blocked with reasons; per job applied to, submitted, waiting for approval, needs you with its reason, or already applied; and the OpenAI tokens used. The last 60 entries SHALL be kept in the extension and shown in the panel.

#### Scenario: Morning run summary
- **WHEN** a plan finishes
- **THEN** its entry shows, for each step and title, the counts and the reason of every failure, hold, skip or block, and the outcome of every application

### Requirement: History reaches the dashboard
Each history entry SHALL be sent to the backend and listed in a Runs view in the dashboard. An entry that cannot be sent SHALL be kept and sent after a later run.

#### Scenario: Backend down during the run
- **WHEN** the backend is not running when a plan ends
- **THEN** the entry stays in the extension and appears in the dashboard after the next run that reaches the backend

### Requirement: A notification closes every unattended run
When a scheduled run ends, finishes early or is skipped, a desktop notification SHALL report the plan's name, the jobs saved and held, the applications submitted, the jobs that need the person, and any blocked board or reached cap. A job that needs a sign-in SHALL also notify when it happens, so the tab can be used while it is open.

#### Scenario: Two boards blocked
- **WHEN** a plan ends with 31 saved, 4 held, 24 applied, 3 needing you, and Hipo and eJobs blocked
- **THEN** the notification says so in one line and opens the run's history entry when clicked
