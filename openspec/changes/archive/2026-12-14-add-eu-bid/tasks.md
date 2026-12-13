# Tasks

## 1. Board plumbing in the worker

- [x] 1.1 Give every `SOURCES` entry a `region` (`US` for the existing eight) and let `script` be a file list; `ensureContentScript`/`tell`/`visitJob` inject `[].concat(script)`. Verify with the worker test harness that a list is passed to `chrome.scripting.executeScript` and a single file still works.
- [x] 1.2 Add the six EU `SOURCES` entries with their search-URL builders and tab patterns, and the EU hosts to `manifest.json` (host permissions and content scripts, version 2.1.0). Verify each builder yields the URL in the spec for "full stack developer" and that `manifest.json` parses.

## 2. EU content-script kit and adapters

- [x] 2.1 Write `content-eu-kit.js`: message protocol, dedupe, `FEED_STATUS`, limits, title matcher, paging loop, description reader with fallbacks. Verify with a DOM fixture test that a stub adapter's pages stream only matching titles and stop at the limits.
- [x] 2.2 Write the BestJobs, DevJob, Hipo, RemJobs and FirstEngineer adapters. Verify each against the saved pages/API answers: cards read with title, company and absolute link, and the next page requested.
- [x] 2.3 Write the eJobs adapter (live scroll, then Next). Verify against a fixture that cards are read and the Next link is followed.
- [x] 2.4 Verify the description reader on saved posting pages: Hipo `#anunt-content`, FirstEngineer JSON-LD, BestJobs `.job-description`, and the densest-block fallback.

## 3. Profiles

- [x] 3.1 Add `region` and `fixedSummary` to the profile defaults, and the region check to `START`. Verify in the harness: a US profile + eJobs is refused with no tab opened; an EU profile + Hipo starts.
- [x] 3.2 Add saved profiles (`LIST_PROFILES`, `LOAD_PROFILE`, `SAVE_PROFILE_AS`, `DELETE_PROFILE`) and the two templates. Verify: Save as stores no API key; loading a template returns its file contents; a template cannot be deleted.
- [x] 3.3 Write `presets/eu-master-resume.txt`, `presets/eu-fixed-summary.txt`, `presets/eu-fullstack-prompt.txt` and `presets/eu-data-engineer-prompt.txt`. Verify both prompts ask for the builder's answer shape and the master resume holds the four placeholders.
- [x] 3.4 Panel: group the board picker by region, add Region and the saved-profile controls to Profile and Fixed summary to ChatGPT setting. Verify in the sidepanel harness that Load fills the form as unsaved, Save as lists the name, and Revert undoes a Load.

## 4. Resume composition

- [x] 4.1 Apply the fixed summary after parsing and refuse unfilled placeholders before the request. Verify: the built HTML holds the fixed summary; a `{{FULL_NAME}}` master resume makes no OpenAI call.
- [x] 4.2 Allow `<strong>`/`<b>`/`**` emphasis in bullets and summary, strip `*` from skill labels. Verify the spec's escaping scenarios.
- [x] 4.3 Add the `strong, b` rule to EU-1. Verify the backend renders an EU-1 resume with emphasis to PDF without error and uses the bold face.
- [x] 4.4 Make the backend's `parseCss` skip pseudo-element selectors (found in 4.3: EU-1 PDFs had blank teal headings and teal lists). Verify an EU-1 PDF shows its headings and plain bullets, and compare every template's computed styles before and after: only EU-1 and SF-1 may change.

## 5. Documentation and integration

- [x] 5.1 README: EU boards, regions, saved profiles, fixed summary, placeholders, how to add a board. Verify every file it names exists.
- [x] 5.2 Run the full harness suite and a syntax check of every changed script; record the results.

## Verification record (2026-12-14)

- Worker harness (real `background.js`, stubbed `chrome`, fake OpenAI): 20 checks pass — emphasis escaping, skill labels, SOURCES regions and file lists, manifest coverage of every EU search URL, EU search URLs, profile load/save-as/delete with no key in named copies, START refusals both ways with no tab opened, kit-then-adapter injection, placeholder guard with no request, fixed summary, skip answers.
- Content scripts in linkedom against the pages saved on 2026-12-14: 14 checks pass — title matcher, limits/dedupe/dry pages/double injection, every description fallback, BestJobs (API by cursor, embedded and drawn fallbacks, posting), DevJob feed, eJobs scroll-then-Next (synthetic page: the site refuses non-browser fetches), Hipo (pages and posting), RemJobs (built links, closed skipped), FirstEngineer (pages and posting).
- Side panel in headless Chrome through the verify harness: 30 checks pass, no page errors — grouped picker, region notes, template Load/Revert/Save as/Delete, Start refused with the worker's reason.
- Backend: an EU-1 resume renders to PDF with bold keywords and no lost glyphs; computed styles of every template compared before and after the renderer fix — only EU-1 and SF-1 change.
- Found and fixed while verifying: the backend renderer applied `::before` rules to elements (blank EU-1 headings); the BestJobs fallback read the logo letter as the company; the verify harness lacked `getURL`, `storage.session` and the APIs `background.js` now touches at load.

## Workflow follow-up

- Archive the change once merged, so its specs become `openspec/specs/`.
