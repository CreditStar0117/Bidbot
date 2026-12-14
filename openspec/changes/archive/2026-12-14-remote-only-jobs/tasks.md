# Tasks

## 1. Shared rules

- [x] 1.1 Write `workplace.js`: `classify`, `isLabel`, `labelsIn`, `labelNear`, `structured`, `titleLabels`, `requirement`, `verdict`, loadable as a content script and as a worker import. Verify with a unit run over labels, titles and descriptions taken from the boards (including "Hybrid Cloud Engineer", "occasional on-site visits", "3 days a week in the office").

## 2. Searches

- [x] 2.1 eJobs, Hipo, RemJobs and FirstEngineer search URLs in `background.js`, and the request URLs in `content-hipo.js`, `content-remjobs.js`, `content-firstengineer.js`. Verify each START opens the spec's URL and each adapter requests the filtered page.

## 3. Evidence from every board

- [x] 3.1 Cards carry `workplace`: Jobright, Dice, Glassdoor, Built In, Jobgether chips; BestJobs `workMode`; DevJob and RemJobs `workplace`; FirstEngineer tags; Hipo place as location; Greenhouse location. Verify against the saved pages.
- [x] 3.2 Postings carry `workplace`: Jobright `workModel` and metadata row, Built In's header label, eJobs *Mod de lucru*, BestJobs flags, structured data everywhere. Verify against the saved postings.
- [x] 3.3 Greenhouse keeps only locations that classify as remote.
- [x] 3.4 `workplace.js` first in every manifest content script and in `ensureContentScript`.

## 4. Gates and panel

- [x] 4.1 Card gate in `drainChecks` before the claim; posting gate in `drain` before generation; `notRemote` in `DETAIL_STATUS`; reset on Clear. Verify with the worker harness: no collector call, OpenAI call or save for a dropped job, and its claim released.
- [x] 4.2 Panel row note and tally.

## 5. Documentation

- [x] 5.1 README: Remote only section, board notes, file table, adding a board.

## Verification record (2026-12-14)

- Unit run of `workplace.js`: 93 checks pass — labels, titles from the boards' real results, descriptions with and without office requirements.
- Content scripts in linkedom against pages saved from each board on 2026-12-14 (Built In search and posting, Dice search and posting, Jobright posting, BestJobs API and postings, DevJob feed, RemJobs API, FirstEngineer filtered and unfiltered pages, Hipo filtered page, an eJobs posting) plus synthetic Jobright cards and a stubbed Greenhouse API: 34 checks pass. Built In: 8 of 25 cards kept, exactly the plain "Remote" ones; DevJob: 33 of 52 matching jobs kept; Dice: none of 34 dropped.
- Worker harness (real `background.js`, stubbed `chrome` and fetch): 26 checks pass — the six EU START URLs, `workplace.js` injected first, the card gate (4 of 6 dropped, collector asked only about the other 2), the posting gate (description and label drops, "hybrid cloud" kept, 2 OpenAI calls for 4 postings, nothing saved for the dropped ones, claims released).
- Not run: the extension in a real Chrome profile, and Jobright's recommend cards (they need a signed-in session; tested with synthetic cards).
