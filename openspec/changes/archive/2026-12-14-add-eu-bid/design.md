# Design

## Context

`jobright-monitor` is an MV3 extension. Each US board has one content script (300–500 lines) that answers the same messages (`PING`, `START_STREAM`, `STOP_STREAM`, `ACCEPTED`, `FORGET`, `SCRAPE_DETAIL`) and streams `JOB_FOUND`. `background.js` keeps a `SOURCES` table (name, start URL, tab patterns, script), runs the duplicate filter, opens each job in a tab to read it, generates the resume from the single active profile in `chrome.storage.local.profile`, and POSTs to the backend. The backend files each record under the dashboard tab named by `user` (the profile's country) and renders A4 PDFs; nothing there is US-specific.

The six EU sites were inspected on 2026-12-14:

| Board | Results | Paging | Posting page |
|---|---|---|---|
| BestJobs | JSON API `/api/proxy/v2/jobs?limit=24&locale=en&keyword=…&location[]=romania` (`items[]`: `title`, `companyName`, `slug`) | `cursor=<nextCursor>` | `.job-description`; `__NEXT_DATA__` `job.description` |
| DevJob | JSON `/api/jobsLight` — every live job at once (`name`, `company`, `jobUrl`, `isPaused`, `activeFrom`) | none | client-rendered SPA at `/jobs/<jobUrl>` |
| eJobs | live Nuxt page; only some cards are server-rendered; `.job-card`, `[data-testid="b2c-job-card-title-link"]`, `.job-card-content-middle__info--darker` | scroll to render, then click `a.jobs-list-paginator__button--next` (client navigation) | `.jobs-show-main-description__content`; Cloudflare blocks non-browser fetches |
| Hipo | server-rendered `.job-item`, `a.job-title[title]`, `.company-name` | `…/<slug>/N`, `a.page[rel=next]` | `#anunt-content`; `JobPosting` JSON-LD |
| RemJobs | JSON API `/api/jobs?q=…&region=europe&page=N` (15 a page, `rows[]`: `id`, `title`, `company{slug,name}`, `closed`) | `page`, `page.pages` | `/job/<company-slug>/<title-slug>-<id>`; blocked to non-browser fetches |
| FirstEngineer | server-rendered `article.c`, `h3 a[href^="/job/"]`, `.m` = "Company · Place · posted …" | `&page=N` | `JobPosting` JSON-LD; `.desc` |

The URL the user gave for RemJobs (`/job`) is a 404; its search is the home page with `?q=`.

## Goals / Non-Goals

**Goals:**
- An EU board is one small adapter file; protocol, limits, matching, paging loop and description fallbacks live once.
- Switching between US and EU bidding is one Load + Save.
- The EU resume rules the applicant wrote are honoured, with the parts that do not fit this work history corrected and recorded.

**Non-Goals:**
- EU variants of the US boards (Himalayas, Jobgether, Greenhouse with an EU country). Possible later as a region parameter.
- Several search titles in one run, automatic prompt choice by job title, applying to jobs. These are in the separate bid-automation plan.
- Any dashboard change, and any backend change beyond the renderer fix in decision 9.

## Decisions

### 1. A shared EU kit plus one adapter per board

`content-eu-kit.js` defines `globalThis.BidbotEuKit.run(adapter)`: the message listener, the per-tab dedupe map, `FEED_STATUS`, the 50-accepted / 400-candidate / 20-page limits, the title matcher (same rule as Greenhouse/Himalayas), the paging loop and the description reader. An adapter supplies `key`, `isListPage()`, `pages(ctx)` — an async generator yielding arrays of `{title, company, href}` — and `detail` hints (primary selectors, an optional embedded-data reader).

The manifest lists `["content-eu-kit.js", "content-<board>.js"]` for each EU host, `SOURCES[key].script` becomes that array, and `ensureContentScript` passes `files: [].concat(script)`. Both files guard against double injection.

*Alternative:* copy a US script six times. Rejected: ~2,000 duplicated lines whose fixes would have to be made six times, and the README already warns how US copies drift.

### 2. Read results the way each site serves them

APIs where the site has a public one (BestJobs, DevJob, RemJobs), fetched server-rendered pages where it renders on the server (Hipo, FirstEngineer), and the live page where it does neither (eJobs: scroll until no new cards, then press Next, which is client-side navigation so the script survives). Every request is from the board's own tab, so it is same-origin, carries the user's session, and passes the site's bot checks the way the user's own browsing does. Requests are one at a time with an 800 ms gap.

RemJobs rows have no link, so the link is built as `/job/<company.slug>/<slugified title>-<id>`; a matching anchor on the live page is preferred when there is one.

### 3. Open every EU posting in a tab, as the US boards do

Descriptions are read by visiting, not prefetched. The duplicate filter runs before the visit, so nothing is read for a company already applied to; DevJob's postings render client-side and have to be visited anyway; and one path for every EU board is easier to keep working. The reader tries the adapter's primary selectors, then `JobPosting` JSON-LD, then the adapter's embedded-data reader (`__NEXT_DATA__` on BestJobs), then the element holding the most paragraph and list text. It waits up to 15 s for any of them to produce at least 200 characters, which covers client-rendered pages.

### 4. Region lives on boards and on the profile; the worker enforces it

`SOURCES[key].region` is `US` or `EU`. The profile gains `region` (default `US`, so stored profiles keep working). `START` compares them before opening any tab and answers with an error the panel already shows on the status line. The worker is the single place the rule lives, as it is for "only boards with a content script".

*Alternative:* switch the profile automatically when the board changes. Rejected: it silently changes what is sent to employers.

### 5. Saved profiles in `chrome.storage.local.savedProfiles`; templates are files

`savedProfiles` is `{ [name]: fields }` with every profile field except `apiKey`. Templates are declared in `background.js` (`PROFILE_TEMPLATES`) and point at text files under `presets/`, read with `fetch(chrome.runtime.getURL(...))` as the resume templates are. Loading returns fields to the panel, which fills the form and leaves it dirty: Save applies, Revert undoes. "Save as" stores the named profile and saves the form as the active one in the same step.

The active profile stays at `chrome.storage.local.profile`, so nothing has to migrate.

### 6. Fixed summary and placeholder guard sit in generation

`generateResume` refuses before the request when `/\{\{[A-Z0-9_]+\}\}/` matches the master resume or fixed summary. After parsing, a non-blank `profile.fixedSummary` replaces `SUMMARY` before the page is built, so the panel, the stored HTML and the PDF all show the pinned text. The model is still asked for a SUMMARY, so the answer contract and the "no SUMMARY means malformed" check are unchanged.

### 7. Emphasis is an allow-list applied after escaping

Text is escaped exactly as now; then `**x**` becomes `<strong>x</strong>`, and only the exact escaped forms `&lt;strong&gt;`, `&lt;/strong&gt;`, `&lt;b&gt;`, `&lt;/b&gt;` are turned back into tags, balanced per string: an unclosed one is closed at the end, and a closing tag with nothing open stays escaped text. A tag with attributes is never restored, so nothing executable can come through. Skill labels have `*` stripped. EU-1 gains `strong, b { font-weight: 700; }`, which the backend's PDF renderer reads like any other rule (it applies no browser defaults).

### 8. The EU prompts

Both prompts keep the applicant's rules — fixed summary, SDLC-ordered bullets, ≥25 words, 60 % achievement bullets, banned verbs, `<strong>` keywords, one tool per function per project, every required skill in a bullet, 30+ skills in exactly six categories — and add the builder's output format and a screening rule. Corrections, since the rules came from another applicant's prompt:

- Bullet counts named Capgemini 7, EPAM Systems 5, infoShare Academy 5. Mapped by position: eSolutions.tech 7, Deloitte 5, ALTEN Romania 5, Bigstep 5, Info World 2.
- The "consulting firm" licence (align fully with the JD, as client work) applies to eSolutions.tech, Deloitte and ALTEN Romania. Client names are never written.
- Seniority: eSolutions.tech senior; Deloitte and ALTEN mid; Bigstep and Info World early. The full-stack prompt says "system architecture, API design, code-quality governance" where the original said "data architecture, pipeline design".
- One cloud provider per role: eSolutions.tech the JD's cloud, else GCP; Deloitte AWS; ALTEN and Bigstep none unless needed; Info World none.
- "Do not add tools, projects, industries or metrics" for eSolutions predates the master resume, which now provides its projects and tools; metrics follow the 60 % rule.
- Certifications from the profile are included (the Cambridge Advanced English certificate matters to EU employers). The university project is left out: the template has no projects section.
- Screening skips a job only when it requires fluency in a language other than English or Romanian. The resume is written in English even for Romanian postings.
- Headline: "Senior Software Engineer" (full stack); "Senior Data Engineer" (data). Data skill categories: Languages & Frameworks, Big Data & Processing, Streaming & Orchestration, Cloud & Infrastructure, Databases & Storage, DevOps & Testing.

Country defaults to "Romania", where the applicant applies from; it is an editable field.

### 9. The backend renderer ignores generated-content rules

Verifying task 4.3 showed every EU-1 PDF broken: section headings were solid teal bars with no readable text, and each bullet list sat on a teal block. `parseCss` read `h2.section::before { background: var(--accent) }` as `h2.section` because `readCompound` strips pseudo selectors, so the caption's 8 px square was painted across the whole heading, in the heading's own colour. `ul li::before` and `.cert-item::before` did the same to bullets and certifications.

`parseCss` now drops any selector aimed at a pseudo-element (`::x`, or the legacy `:before`, `:after`, `:first-line`, `:first-letter`). The renderer draws list bullets itself and never reads `content`, so nothing is lost. Pseudo-classes such as `:first-child` are still read as the element, as before. `docx.js` shares `parseCss`, so the .docx is fixed too.

Compared template by template, old reader against new, only two styles change: EU-1 (the misapplied backgrounds go), and SF-1, whose `ul li::before` and `.skills p::before` set `color: var(--navy)`, so its bullets and skill lines printed navy. They now print in the body colour, as SF-1 already looks in the browser. DE-1, DA-1, FS-1, FS-2 and SF-2 are unchanged.

*Alternative:* rewrite EU-1 without `::before`, like the FS/SF-2/DA styles. Rejected: the template is the user's design and renders correctly in the browser; the fault is the reader applying a rule to the wrong box.

## Risks / Trade-offs

- [Sites change markup or APIs] → selectors and endpoints sit at the top of each adapter; the description reader falls back to structured data and then the densest block, and flags the fallback in the panel.
- [eJobs and RemJobs block non-browser clients] → requests come from the user's own tab, so they look like the user browsing; a challenge page yields no cards, the run ends cleanly, and the user passes it in the tab and presses Start again.
- [RemJobs link built from the title] → the site resolves by the trailing id; when a built link fails, the visit fails, nothing is saved, and the next run retries.
- [DevJob's posting page could not be inspected without a browser] → it is read by the generic reader only; if that proves weak, add a selector to `content-devjob.js`.
- [Romanian-language postings] → the prompt tells the model to write in English and keep the job's terms.
- [Templates ship placeholders] → the placeholder guard refuses generation until they are filled.
- [Region check blocks a deliberate cross-region run] → change the profile's region; one field.

## Migration Plan

Reload the extension. The stored profile reads as region US and keeps working on US boards. For EU: Settings → Profile → load "EU · Full stack" or "EU · Data engineer", fill the `{{…}}` placeholders and the applicant name, then Save as a named profile. Rollback is reverting the commit; the extra profile fields are ignored by the older build.
