# Design

## Context

A run is: the board's tab streams `JOB_FOUND` cards → the worker's duplicate filter (`drainChecks`) → the visit queue (`drain`: open, `SCRAPE_DETAIL`, generate, save). Each board's search was checked on 2026-12-14 for a remote filter and for what its cards and postings say about the work type:

| Board | Remote search | Card | Posting |
|---|---|---|---|
| Jobright | none (personalized feed) | work-type chip | `__NEXT_DATA__` `jobResult.workModel` ("Remote"), metadata-row chip |
| Dice | `filters.workplaceTypes=Remote` | place line "Remote • Today" | JSON-LD `jobLocationType: TELECOMMUTE` |
| Glassdoor | `remoteWorkType=1` | — | JSON-LD |
| Built In | `/jobs/remote` ("Fully Remote", id 2) — 8 of 25 cards plain "Remote", the rest "Remote or Hybrid" / "In-Office or Remote" | label beside `fa-house-building` | the same label, first on the page; JSON-LD |
| Jobgether, Himalayas | remote-only boards | — | JSON-LD / description |
| Greenhouse | location must say remote | `location.name` | description |
| BestJobs | none; API items carry `workMode` (`remote`/`hybrid`/`onsite`) | `workMode` | `job.remote`, `job.partialRemote` (hybrid) |
| DevJob | none; feed items carry `workplace` (`remote`/`hybrid`/`office`) — 79/42/14 of 135 | `workplace` | — |
| eJobs | `/locuri-de-munca/remote/<q>` ("271 … in Remote (de acasa)") | — | summary row titled "Mod de lucru" |
| Hipo | filter form POST redirects to `/cautajobfiltre/Toate-Domeniile/Toate-Orasele/Remote/<q>` (26 vs 1138 for "data engineer") | place "Remote" | — |
| RemJobs | API `workplace=remote` (384 vs 2335) | row `workplace` | — |
| FirstEngineer | `remote=remote` | `span.tag` "Remote"/"Hybrid" | — |

## Goals / Non-Goals

**Goals:**
- No hybrid or on-site job is generated for or saved, on any board.
- Drop as early as the evidence allows: in the search, then at the card (free), then at the posting (one visit, no OpenAI call).
- One place for the vocabulary and the rules.

**Non-Goals:**
- Location eligibility beyond what boards already do (time zones, "US only"); Greenhouse's US rule is unchanged.
- Manual mode: a pasted description is the user's own choice and is not checked.
- Reading free text for "remote" to keep a job the board's search did not vouch for.

## Decisions

1. **One file, two contexts.** `workplace.js` is an IIFE that sets `globalThis.BidbotWorkplace` and is a no-op when loaded again. Content scripts get it first (manifest lists and `ensureContentScript`); the module service worker gets it with `import "./workplace.js"`. It touches the DOM only inside the collectors, so the worker can load it. Alternative — raw evidence only, rules in `background.js` — would still need the label vocabulary in every content script.
2. **Content scripts collect, the worker decides.** A card or reading carries `workplace: string[]` (the board's own labels). The worker's `verdict()` weighs labels, title, location and description. This keeps every drop visible in one place (`notRemoteCount`, the row note) and needs no change to the board scripts' limits.
3. **Hybrid or on-site anywhere wins; nothing said keeps the job.** A job stays only if nothing says hybrid or on-site. A job nothing speaks for is kept, because every board's search is already remote or (Jobright, BestJobs, DevJob) every card carries a label.
4. **Mixed labels are not remote** (`MIXED_IS_REMOTE = false`). "Remote or Hybrid" and "In-Office or Remote" name a hybrid or office arrangement, and the applicant asked for no hybrid and no on-site. One constant flips it. A place beside remote ("Remote or New York" on Dice, a Greenhouse office list) is not a work type and is kept.
5. **Labels are matched whole.** A short text is a label only if it is nothing but work-type words, optionally followed by a place or date ("Hybrid in Dallas, TX", "Remote • Today"). Cards are scanned for such elements; titles are split at separators and brackets. "Hybrid Cloud Engineer", "Remote Data Engineer" and company names are not labels.
6. **Descriptions are read for requirements only**: office days per week, "this role is hybrid/on-site", labelled fields ("Work type: Hybrid", "Mod de lucru: Hibrid"), "Location: … (Hybrid)", "not a remote role", "must be able to work on-site" (not "occasionally"), "commuting distance", Romanian "program hibrid" / "zile pe săptămână la birou". "Hybrid cloud", occasional visits and office locations do not count.
7. **The card gate runs before the claim and the collector**, so a non-remote card neither costs a `/get-item` call nor holds its company. The posting gate runs before generation; a dropped posting has no save, so the existing rule releases its claim.

## Risks / Trade-offs

- [A board relabels its work type] → the posting check still reads structured data and the description; a label that is no longer found only means the card check passes.
- [A requirement phrase misses] → the job is kept and generated for, as before this change; phrases are listed in one array to extend.
- [A remote job's description trips a phrase] → it is dropped with the phrase on its row, so the rule can be corrected.
- [Fewer jobs per run] → expected; runs page further to reach 50 because only accepted jobs count toward the limit.
