# Proposal

## Why

The applicant bids only on remote roles. Today a run can still fetch, write a resume for and save hybrid and on-site jobs: Jobright's feed, BestJobs and DevJob.ro are not remote searches at all, eJobs, Hipo, RemJobs and FirstEngineer are searched without their remote filters, and the US boards' remote filters let mixed jobs through (Built In's "Fully Remote" search also lists "Remote or Hybrid" and "In-Office or Remote"). Each such job costs a tab visit and an OpenAI call and puts an application where it cannot be taken.

## What Changes

- **Remote searches.** eJobs opens its remote list, Hipo its Remote-filtered search, RemJobs asks its API for `workplace=remote`, FirstEngineer adds `remote=remote`. The US boards' existing remote filters stay.
- **A card check.** Every board passes along the work type its card carries (Jobright's chip, Built In's label, BestJobs' `workMode`, DevJob's and RemJobs' `workplace`, FirstEngineer's tag, Dice's place line, Hipo's place), and the worker drops a card whose label, title or location says hybrid or on-site before the duplicate check: never stored, listed or opened.
- **A posting check.** A posting's own work-type field (Jobright `workModel`, eJobs *Mod de lucru*, BestJobs `remote`/`partialRemote`, Built In's header), its `JobPosting` structured data and requirement statements in its description ("3 days a week in the office") are read once it is visited; a hybrid or on-site posting is reported with the reason and is not generated for or saved.
- **Greenhouse** keeps a job only when its location says remote and names no hybrid or on-site arrangement.
- **One shared file**, `workplace.js`, holds the vocabulary and the rules. It is injected first into every board's tab and imported by the service worker.
- **The panel** counts dropped cards in the queue line (`· N not remote`) and shows a dropped posting's reason on its row.

## Capabilities

### New Capabilities

- `remote-only-jobs`: Which jobs a run keeps: remote searches, the card and posting checks, what counts as hybrid or on-site, and how drops are reported.

### Modified Capabilities

- `eu-job-boards`: the eJobs, Hipo, RemJobs and FirstEngineer search URLs carry the boards' remote filters.

## Impact

- New `jobright-monitor/workplace.js`.
- `jobright-monitor/background.js`: imports `workplace.js`; EU search URLs; `ensureContentScript` injects `workplace.js` first; card gate in the duplicate filter; posting gate before generation; `notRemote` count in `DETAIL_STATUS`, reset by Clear.
- Every content script: a `workplace` field on streamed jobs and posting readings; Greenhouse's location rule; Hipo, RemJobs and FirstEngineer request URLs.
- `jobright-monitor/manifest.json`: `workplace.js` first in every content script; version 2.2.0.
- `jobright-monitor/sidepanel.js`: the not-remote note and tally.
- `jobright-monitor/README.md`: a Remote only section; board notes.
- No backend or dashboard change.
