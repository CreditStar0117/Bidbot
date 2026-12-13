# Proposal

## Why

BidBot can only bid on US jobs today: every board it reads is a US search, and the one active profile holds a single prompt, master resume and country. The applicant now also bids on EU jobs from Romania, as a full-stack engineer (software, frontend, backend, full stack) and as a data engineer. That needs EU job boards, an EU resume written to a different set of rules, and a way to switch between the US and EU setups without retyping them.

## What Changes

- **Six EU job boards in Auto mode**: BestJobs (`bestjobs.eu`, Romania), DevJob (`devjob.ro`), eJobs (`ejobs.ro`), Hipo (`hipo.ro`), RemJobs (`remjobs.works`, Europe region) and FirstEngineer (`firstengineer.work`). Each searches by the typed title, keeps only cards whose title matches it, and feeds the same pipeline as the US boards: duplicate filter, visit, generate, save.
- **Boards carry a region.** The job board picker groups boards under *United States* and *Europe*.
- **Profiles carry a region**, and Start refuses a board from the other region, so a US resume is never sent to an EU job or the reverse.
- **Saved profiles.** The whole Settings setup (prompt, master resume, style, country, applicant, region, fixed summary, model) can be saved under a name and loaded back in one step. The OpenAI key is shared and never copied into a saved profile.
- **Built-in EU templates**: *EU · Full stack* and *EU · Data engineer*, each a ready prompt plus the shared EU master resume, the EU-1 style, region EU and country Romania. The prompts are the applicant's EU resume rules, corrected for this work history, with a data-engineering variant written to the same rules.
- **Fixed summary.** A profile may hold a summary that is used word for word in place of the model's, because the EU resume's summary must never change.
- **Placeholder guard.** A master resume or fixed summary still holding an unfilled `{{PLACEHOLDER}}` is refused before any OpenAI call, so a resume with a placeholder name is never generated or saved.
- **Inline emphasis.** `<strong>`/`<b>` (and `**markdown bold**`) in bullets and summary render as bold instead of literal tags, everything else stays escaped. The EU-1 template bolds them in the browser and in the backend PDF.
- Content-script injection accepts several files, so boards can share one script kit.

## Capabilities

### New Capabilities

- `eu-job-boards`: Reading EU job boards in Auto mode: board selection by region, title search and matching, paging, and reading each posting's description.
- `bid-profiles`: The applicant setup a run bids with: region, saved profiles, built-in templates, and the region check before a run starts.
- `resume-composition`: How the model's answer becomes the stored resume beyond the existing builder: fixed summary, placeholder refusal, and safe inline emphasis.

### Modified Capabilities

(none: `openspec/specs/` holds no capabilities yet)

## Impact

- `jobright-monitor/manifest.json`: host permissions and content scripts for the six EU hosts; version 2.1.0.
- `jobright-monitor/background.js`: `SOURCES` gains a region and six EU entries; `ensureContentScript` takes a file list; profile defaults gain `region` and `fixedSummary`; saved-profile and template messages; region check on `START`; fixed summary, placeholder guard and inline emphasis in generation.
- New `jobright-monitor/content-eu-kit.js` (shared message protocol, paging loop, title matcher, description reader) and one adapter file per EU board.
- New `jobright-monitor/presets/` with the EU prompts and master resume.
- `jobright-monitor/sidepanel.html` / `.js` / `.css`: grouped board picker, Region and saved-profile controls in Settings → Profile, Fixed summary in ChatGPT setting.
- `jobright-monitor/resume_temples/resume-template-eu1.html`: a `strong` rule so emphasis prints bold.
- `jobright-monitor/README.md`: EU boards, profiles, how to add another board.
- `backend/src/htmlPdf.js`: the stylesheet reader skips rules aimed at generated content (`::before`, `::after`, …). Found while verifying EU-1: those rules were applied to the element itself, so every EU-1 PDF had blank teal section headings and teal-filled bullet lists. The .docx writer shares the reader and is fixed with it. Side effect: SF-1's bullet and skill text prints in its body colour instead of navy, as it already shows in the browser.
- Dashboard: no change. `user` = "Romania" creates that dashboard tab on first save, and PDFs are already A4.
