# Tasks

## 1. Board plumbing in the worker

- [ ] 1.1 Give every `SOURCES` entry a `region` (`US` for the existing eight) and let `script` be a file list; `ensureContentScript`/`tell`/`visitJob` inject `[].concat(script)`. Verify with the worker test harness that a list is passed to `chrome.scripting.executeScript` and a single file still works.
- [ ] 1.2 Add the six EU `SOURCES` entries with their search-URL builders and tab patterns, and the EU hosts to `manifest.json` (host permissions and content scripts, version 2.1.0). Verify each builder yields the URL in the spec for "full stack developer" and that `manifest.json` parses.

## 2. EU content-script kit and adapters

- [ ] 2.1 Write `content-eu-kit.js`: message protocol, dedupe, `FEED_STATUS`, limits, title matcher, paging loop, description reader with fallbacks. Verify with a DOM fixture test that a stub adapter's pages stream only matching titles and stop at the limits.
- [ ] 2.2 Write the BestJobs, DevJob, Hipo, RemJobs and FirstEngineer adapters. Verify each against the saved pages/API answers: cards read with title, company and absolute link, and the next page requested.
- [ ] 2.3 Write the eJobs adapter (live scroll, then Next). Verify against a fixture that cards are read and the Next link is followed.
- [ ] 2.4 Verify the description reader on saved posting pages: Hipo `#anunt-content`, FirstEngineer JSON-LD, BestJobs `.job-description`, and the densest-block fallback.

## 3. Profiles

- [ ] 3.1 Add `region` and `fixedSummary` to the profile defaults, and the region check to `START`. Verify in the harness: a US profile + eJobs is refused with no tab opened; an EU profile + Hipo starts.
- [ ] 3.2 Add saved profiles (`LIST_PROFILES`, `LOAD_PROFILE`, `SAVE_PROFILE_AS`, `DELETE_PROFILE`) and the two templates. Verify: Save as stores no API key; loading a template returns its file contents; a template cannot be deleted.
- [ ] 3.3 Write `presets/eu-master-resume.txt`, `presets/eu-fullstack-prompt.txt` and `presets/eu-data-engineer-prompt.txt`. Verify both prompts ask for the builder's answer shape and the master resume holds the four placeholders.
- [ ] 3.4 Panel: group the board picker by region, add Region and the saved-profile controls to Profile and Fixed summary to ChatGPT setting. Verify in the sidepanel harness that Load fills the form as unsaved, Save as lists the name, and Revert undoes a Load.

## 4. Resume composition

- [ ] 4.1 Apply the fixed summary after parsing and refuse unfilled placeholders before the request. Verify: the built HTML holds the fixed summary; a `{{FULL_NAME}}` master resume makes no OpenAI call.
- [ ] 4.2 Allow `<strong>`/`<b>`/`**` emphasis in bullets and summary, strip `*` from skill labels. Verify the spec's escaping scenarios.
- [ ] 4.3 Add the `strong, b` rule to EU-1. Verify the backend renders an EU-1 resume with emphasis to PDF without error and uses the bold face.

## 5. Documentation and integration

- [ ] 5.1 README: EU boards, regions, saved profiles, fixed summary, placeholders, how to add a board. Verify every file it names exists.
- [ ] 5.2 Run the full harness suite and a syntax check of every changed script; record the results.

## Workflow follow-up

- Archive the change once merged, so its specs become `openspec/specs/`.
