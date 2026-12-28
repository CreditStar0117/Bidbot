# Jobright Live Feed

A Chrome (MV3) extension. Opens `https://jobright.ai/jobs/recommend`, reads
every recommendation card, and streams **job title · company · link** into a
side panel docked to the right of the window — one card at a time, live.

It reads US boards (Jobright, Dice, Glassdoor, Built In, Jobgether, Himalayas,
Greenhouse) and EU boards (BestJobs, DevJob.ro, eJobs, Hipo, RemJobs,
FirstEngineer, Work Remotely, EU Remote Jobs). Glassdoor, Working Nomads,
CodeMind Jobs and Remotery serve both. See [EU job boards](#eu-job-boards) for the EU side
and [Regions](#regions) for the boards of both.

**Only remote jobs are fetched.** Hybrid and on-site jobs are dropped on every
board — see [Remote only](#remote-only).

## What it does

1. **Opens the page.** Pressing **Start** finds an open recommendations tab or
   creates one, and waits for it to finish loading.
2. **Extracts each card.** Every element whose `data-index` is a number is
   treated as a card; inside it the extension reads the `h2` job title, the
   company name, and the link URL.
3. **Streams to the panel.** Each card that clears the filters below is
   pushed to the panel the instant it does. Nothing is collected up and dumped
   at the end. A card whose board marks it hybrid or on-site never gets there
   ([Remote only](#remote-only)).
4. **Filters out what the collector already has.** Every card found is a
   candidate, not yet a caught item: `/get-item` is asked about it by company
   and title, and one the collector already holds is dropped outright — never
   listed, never stored, never opened. **The list holds only jobs that are new
   to the collector.** With saving on, a card with no company is dropped here
   too, and the run notes it as failed: the collector needs a company for the
   check and for the save, so no resume is written for it.
5. **Visits each survivor.** Opened in its own tab, switched to, and read. If
   the posting's origin links to `https://www.linkedin.com` the tab is closed
   and the job is dropped; otherwise the description block is read out. A
   posting that turns out hybrid or on-site is dropped here, before any
   resume is written for it.
6. **Builds a resume and a cover letter.** The description goes to OpenAI with
   the prompt set under **ChatGPT setting**. The answer is JavaScript — a `resume`
   object baked into the resume template as a static, script-free page, and
   a `coverletter` string.
7. **POSTs it** — but only if the resume built. Each job whose resume and
   cover letter came back is sent to `http://localhost:4500/save-data`; one
   whose generation failed is left unsaved, and retried on the next run.

## Remote only

Every run fetches remote jobs only. Two layers make sure of it.

**1. Each board's search asks for remote jobs**, wherever the board can:

| Board | How its search is kept to remote |
|---|---|
| Dice | `filters.workplaceTypes=Remote` |
| Glassdoor | `remoteWorkType=1` |
| Built In | `/jobs/remote` (its "Fully Remote" filter) |
| Jobgether, Himalayas | remote-only boards |
| Greenhouse | the job's location must say remote (and nothing else — see below) |
| eJobs | its remote list, `/locuri-de-munca/remote/<title>` |
| Hipo | its **Remote** filter, `/cautajobfiltre/Toate-Domeniile/Toate-Orasele/Remote/<title>` |
| RemJobs | `workplace=remote` on its API |
| FirstEngineer | `remote=remote` |
| Work Remotely | every list on it is remote; each card's place is where it hires |
| EU Remote Jobs | every job on it is remote; the search is filtered to your country's region |
| Working Nomads | every job on it is remote; the query asks only for places your country can hold |
| CodeMind Jobs | `workplace=remote` on its search |
| Remotery | every job on it is remote; the lists read are those of the places your country can hold |
| Jobright, BestJobs, DevJob.ro | no filter to ask for — every card carries its work type instead |

**2. Every job is checked against what the board says** (`workplace.js`,
shared by every board's tab and the worker):

- **The card, as it arrives** — its work-type label (Jobright's chip,
  Built In's "Remote or Hybrid", BestJobs' `workMode`, DevJob's `workplace`,
  RemJobs' `workplace`, FirstEngineer's tag), its title ("Data Engineer
  (Hybrid)") and its location. A card that says hybrid or on-site is dropped
  like a duplicate: never listed, never stored, never opened. The queue line
  counts them: `· 12 not remote`.
- **The posting, once read** — its own work-type field (Jobright's
  `workModel`, eJobs' *Mod de lucru*, BestJobs' `remote`/`partialRemote`,
  Built In's header), its `JobPosting` structured data, and what the
  description requires: "3 days a week in the office", "this is a hybrid
  role", "Work type: On-site", "must be able to work onsite", "within
  commuting distance". The row says why, e.g. *Not remote · hybrid per the
  description — "3 days a week in the office" · skipped*, and no resume is
  written or sent.

What counts:

- **Anything that says hybrid or on-site wins.** A job labelled remote whose
  description asks for office days is dropped.
- **A label that offers remote beside hybrid or office is not remote**:
  Built In's "Remote or Hybrid" and "In-Office or Remote" are dropped. To keep
  them, set `MIXED_IS_REMOTE = true` at the top of `workplace.js`. A place
  beside remote ("Remote or New York" on Dice) is not a work type and is kept.
- **Only requirements count in a description.** "Hybrid cloud", "occasional
  on-site visits", "our offices in London" do not make a job hybrid.
- **A job nothing speaks for is kept** — it came from a remote search.

Jobright's recommend page has no search to filter: it shows what your
Jobright job preferences ask for. Setting the work model there to remote only
means fewer of its cards are dropped here.

## Country only

Remote is not the same as remote from here. The same remote search returns
*Berlin, Germany · Remote* — remote inside Germany, for people who already
live and may work there — beside *Europe · Remote*, which someone in
Bucharest can actually take. One EU run of fifty cards had eleven of the
second kind; the other thirty-nine were applications nobody would read.

Settings → Profile → **Bid only in** takes a country name. Blank, which is
how every profile starts, bids on every country, exactly as before. Both EU
templates ship with Romania.

Under it, **Only the country and Europe-wide jobs** narrows it further. Off,
a job is kept whenever a place it names leaves the country in, the whole
world included: *Europe · Remote* and *Worldwide* are jobs someone in
Bucharest can take. On, the job has to be in the country itself (Romania,
Bucharest) or open across a region the country is part of (Europe, the EU,
the EEA, EMEA, CEE), and the worldwide-only ones are dropped with the German
ones.

| Card says | Off | On |
| --- | --- | --- |
| `Bucharest, Romania` | kept | kept |
| `Europe`, `EU`, `EEA`, `EMEA`, `CEE` | kept | kept |
| `anywhere`, `worldwide` | kept | dropped |
| `Berlin, Germany`, `Poland`, `United Kingdom` | dropped | dropped |
| no place, and the posting says `Location: Remote UK` | dropped | dropped |
| no place anywhere | kept | kept |

With a country set, each job is checked twice, the way the remote rule is
(`country.js`, imported by the worker — nothing is injected into a page):

- **The card, as it arrives** — the place the board printed on it ("Poland",
  "Lisbon, Portugal", "Europe") and the place its title sets off
  ("… (Remote from Poland)"). A card anchored elsewhere is dropped like a
  duplicate: never listed, never stored, never opened, and the collector is
  never even asked about it. The queue line counts them: `· 39 elsewhere`.
- **The posting, once read** — sentences that bind where the holder must
  live: "you must be based in Germany", "candidates need to be located in
  Poland", "we can only hire in the Netherlands", "residents of Spain only",
  "you must have the right to work in Ireland". The row says why, e.g.
  *Not Romania · Germany per the description — "must be based in germany" ·
  skipped*, and no resume is written or sent. When the card named no place,
  the posting's own statement of where the job is counts too: "Location:
  Remote UK", "Warsaw, Poland (Remote)", "Remote (Europe)", "This role is
  based in London", "Locație: București".

What counts:

- **A region the country belongs to is open to it.** "Europe", "European
  Union", "EU", "EEA", "EMEA", "CEE", "Eastern Europe" and "Balkans" keep a
  Romanian job; "anywhere" and "worldwide" do too, unless the strict box is
  ticked. "Nordics", "DACH", "Benelux", "Baltics", "Western Europe", "LATAM"
  and "APAC" do not.
- **On a card, the country wins over the places beside it.** "Europe (Poland
  preferred)" and "Romania, Bulgaria, Poland" are both kept.
- **In a posting, a sentence that binds where the holder lives beats the
  card.** A card filed under "Europe" whose description says the person must
  be based in Germany is a German job. With the strict box ticked such a
  sentence can still only rule a job out, never in on a region alone: "you
  must be authorised to work in the EU" on a Bucharest posting leaves the
  card to speak rather than dropping it for saying EU.
- **Only such sentences, and a location line, count in a description.** A
  Berlin headquarters, customers in the US or colleagues in Brazil say
  nothing about where the holder lives, and none of them drops a job. An
  unlabelled phrase such as "Remote (…)" counts only when it is nearly all
  places, so "remote (with trips to Berlin)" says nothing. The card's own
  place, when it has one, comes before the location line.
- **A job that names no place anywhere is kept** — it came from the board's
  own search, the same benefit of the doubt the remote rule gives. That holds
  with the strict box ticked too: the Romanian boards often print no place
  at all, and dropping every such card would silence them.
- **A language is not a place**: "Java / JEE Software Engineer with German"
  is not a German job.

The country names and the places that stand for them — a few dozen cities
per market, not a gazetteer — are the two tables at the top of `country.js`.
A board that starts printing a place neither table knows is kept, so the
fix is a line in `COUNTRIES`.

## What matches what

```
[data-index]                                  <- the card (numeric index only)
  ├─ h2[class*="index_job-title__Riiip"]      <- title, exact class first
  │  h2[class*="index_job-title__"]           <- fallback that survives rebuilds
  ├─ [class*="index_company-name__jnxCX"]     <- company, exact class first
  │  [class*="index_company-name__"]          <- fallback
  └─ a[href*="/jobs/"]                        <- link, absolutised
     a[href]                                  <- fallback
```

`index_job-title__Riiip` and `index_company-name__jnxCX` are Next.js
CSS-modules hashes. The suffix after the double underscore is regenerated
whenever Jobright rebuilds the site, so pinning it alone means the extension
silently returns nothing one day. Both are tried; when the prefix matches but
the pinned hash no longer does, the panel says
`class hash changed, prefix match held`.

### On the job detail page

```
[class*="index_origin__e6tHu"]                <- where the posting came from
  └─ a[href] starts with https://www.linkedin.com  =>  close tab, drop job

  otherwise:
#overview-1                                   <- the description block
   minus  <section> #1 and #2                       (headers, not content)
   minus  [class*="index_top__WAMvJ"]               (chrome)
   minus  [class*="index_job-metadata-row__iYsnl"]  (chrome)
```

The origin element is sometimes the anchor itself and sometimes a wrapper
around one, so both are checked. It keeps its `index_origin__` prefix fallback;
`#overview-1` needs none, because an id survives a rebuild in a way a hashed
class does not. The two dropped classes are hashed, so each is tried as the
pinned hash and then as its prefix (`index_top__`,
`index_job-metadata-row__`), flagging the drift when the prefix is what hit.

`#overview-1` supersedes `index_jobDetailContent__rhs3U`, which in turn had
superseded the per-part reads.

### Two things the trimming gets right

**It prunes a clone, never the live DOM.** Removing those nodes from the real
page would visibly dismantle the tab the user is watching go past.

**The first two sections are resolved *before* anything is removed.** Otherwise
a dropped `index_top__` block that happens to be a `<section>` would shift what
"first two" means and eat a section of real content. There is a regression test
for exactly this case.

## Dice

The **job board** select under Auto/Manual picks where Auto fetches from:
Jobright (everything above), Dice, Glassdoor, Built In, Jobgether, Himalayas
or Greenhouse. Monster is listed but has no fetcher yet, so Start stays off
for it. Every board but Jobright searches by the title typed under the select.

**Several titles at once.** Separate them with commas — `Software Engineer,
Full Stack Engineer, Java Engineer, .NET Engineer` — and Start searches each
in turn on the board picked, up to ten, the same title twice only once. Each
title gets the list a single Start gets: its board is read, its new jobs are
written and saved, and only then does the next title's search open. The
status line says which search is on (*Java Engineer — search 2 of 4*), and
Stop ends the run before its next title.

Under the hood the titles run as a plan nobody saved, one step per title: the
active profile writes every resume (its template too), the checkboxes under
Start apply, and nothing is ever applied to. Being a plan, it gets what a
plan gets: retries, the quality gate (an answer that breaks the profile's
rules is written once more, then held for review), a desktop notification at
the end, and one entry per title in the run history. One title is a run from
the panel, as before.

With Dice, Start opens a fixed search (`DICE_SEARCH_URL` in `background.js`:
full-time, remote, United States, "data engineer") and `content-dice.js` reads
it. Everything after the list (the duplicate filter, the visit queue, the
resume, the save) is the same as for Jobright.

```
[role="listitem"]                                   <- the card
  ├─ a[data-testid="job-search-job-detail-link"]    <- title = its aria-label,
  │                                                    link = its href (/job-detail/<uuid>)
  └─ [data-testid="job-card-company-name"]          <- company
     a[href*="companyname="]                        <- fallback: ?companyname=
```

The card's *first* `aria-label` is not the title: it is a hidden overlay
link labelled "View Details for <title> (<hash>)".

- **Pages.** Dice shows about 34 jobs per page and renders each page on the
  server, so pages 2, 3, … are fetched (`?page=N`) and read without leaving
  the one on screen. This stops at 50 accepted jobs, the last page, or a page
  with nothing new.
- **Job page.** The description is `[class*="__jobDescription"]`; if Dice
  renames that class, the `JobPosting` structured data
  (`script#jobDetailStructuredData`) stands in, and the panel flags it as a
  drift.
- **No LinkedIn rule.** Every Dice page links to Dice's own LinkedIn in its
  footer, so Jobright's "drop LinkedIn postings" check would drop them all.
  Dice jobs are never dropped for it.

## Glassdoor

With Glassdoor, Start opens a fixed search (`GLASSDOOR_SEARCH_URL` in
`background.js`: remote "data engineer" jobs) and `content-glassdoor.js`
reads it. The rest of the pipeline is shared, and there is no LinkedIn rule,
as on Dice.

```
li[data-test="jobListing"]                             <- the card
  ├─ a[data-test="job-title"]                          <- title = its text,
  │  (class JobCard_jobTitle__…)                          link = its href (/job-listing/…)
  └─ [class*="EmployerProfile_compactEmployerName__"]  <- company
```

- **More jobs.** The list starts at about 30 cards. "Show more jobs"
  (`button[data-test="load-more"]`) is pressed until 50 jobs are accepted,
  the button is gone, or a press brings nothing new. A sign-up prompt over
  the list is closed first if one appears.
- **Job page.** The description is `[class*="JobDetails_jobDescription__"]`,
  with the page's `JobPosting` structured data standing in if that class is
  renamed.
- **Bot check.** Glassdoor sometimes answers with a "Humans only" page
  instead of results. In a normal signed-in browser this is rare. When it
  happens the page has no cards, so nothing is found. Pass the check in the
  tab and press Start again.

## Built In

Start opens Built In's remote search for the typed title, narrowed to the
United States (`builtinSearchUrl` in `background.js`), and
`content-builtin.js` reads it. That search also lists "Remote or Hybrid" and
"In-Office or Remote" jobs; their label is read beside the house icon on the
card and they are dropped ([Remote only](#remote-only)).

```
[data-id="job-card"]                  <- the card (id job-card-<job id>)
  ├─ a[data-id="job-card-title"]      <- title = its text, link = its href (/job/<slug>/<id>)
  └─ [data-id="company-title"]        <- company
```

- **Pages.** 25 jobs a page, server-rendered, so pages 2, 3, … are fetched
  (`?page=N`) as on Dice.
- **Job page.** The description is `#job-post-body-<job id>`, with the
  `JobPosting` structured data standing in.

## Jobgether

Start opens Jobgether's search for the typed title, narrowed to jobs open
from the United States (`jobgetherSearchUrl`); every Jobgether job is remote.
`content-jobgether.js` reads it.

```
a[href^="/offer/"]                    <- title = its text, link = its href (/offer/<id>-<slug>)
  closest .group                      <- the card
    a[href*="company="]               <- company (fallback: the logo's alt)
```

- **Pages.** 50 jobs a page, server-rendered, at `/search-offers/N?…`;
  signed out, Jobgether serves ten of them. In the browser Jobgether's own
  script redraws the list with only 20 cards and no pager, so every page —
  the one on screen too — is fetched and read as the server sent it, and the
  pager is read from those.
- **Title.** Jobgether's search matches loosely, so only cards whose title
  matches the search are kept — the same rule as Greenhouse, below.
- **Job page.** The `JobPosting` structured data first — the page also shows
  similar offers, each with its own `[data-role="text"]`, so the markup is
  only the fallback.

## Himalayas

Himalayas publishes a free search API whose results carry the whole
description. Start opens a Himalayas page and `content-himalayas.js` pages
through `/jobs/api/search?q=<title>&country=US` from inside it, 20 jobs a
request, in the API's relevance order (`sort=recent` mixes in every new job
that holds any one of the words). The API still matches loosely, so only jobs
whose title holds the search words in order are kept — the same rule as
Greenhouse, below. Each job arrives with its description, so the visit queue
does not open a page for it — it goes straight to the resume. If the API does
not answer, the job links on the page stand in.

## Greenhouse

Greenhouse is one job board per company, with no public search across them.
`content-greenhouse.js` reads the companies listed in `BOARDS` at the top of
that file through Greenhouse's public Job Board API, keeps the jobs whose
title matches the search and whose location is remote — only remote: not
"Remote or Hybrid - NYC" — and not tied to somewhere outside the US, and
streams them newest first. A title matches when
it holds the search words in order, each a whole word, with at most one other
word between two of them, the last allowed to run on: "data engineer" takes
"Data Engineering Lead" and "Data/ML Engineer" but not "Data Center Electrical
Engineer"; "java engineer" takes "Java Software Engineer" but not "JavaScript
Engineer". Each one
carries its description, as on Himalayas, and is saved with the company's own
posting URL — the page where the application is made.

- **More companies.** Add the board token — the `<token>` in a careers page
  at `job-boards.greenhouse.io/<token>` — to `BOARDS` and reload the extension.
- **The tab.** Start opens MyGreenhouse (`my.greenhouse.io/jobs`) only so the
  script has a page to run on; nothing is read from it, and signed out it is
  just the sign-in page. A company's `job-boards.greenhouse.io` board would
  not do: many redirect to the company's own site.
- **Auto-scroll off** reads only the first six boards.

## EU job boards

The board picker has two groups, **United States** and **Europe**. The EU
boards, all searched by the job title typed under the picker:

| Board | What is read | Postings |
|---|---|---|
| BestJobs (Romania) | its JSON API, 24 a page, by cursor (`location[]=romania`); the cards the page embeds if the API does not answer. No remote filter: each card's `workMode` is checked. Jobs with no employer (reposts such as micro1.ai's, with an empty `companyName`) are left out | `.job-description`; work mode from `job.remote` / `job.partialRemote` |
| DevJob.ro | the whole public feed (`/api/jobsLight`) once, newest first; paused jobs and jobs written for another language than English or Romanian are left out. Each job's `workplace` is checked | read by the generic fallbacks (the page renders in the browser) |
| eJobs | its remote list (`/locuri-de-munca/remote/<title>`), live: scrolled until no card is added, then **Next** pressed | `.jobs-show-main-description__content`; work mode from *Mod de lucru* |
| Hipo | its **Remote**-filtered result pages (`/cautajobfiltre/…/Remote/<title>`), 20 a page, following `rel="next"` | `#anunt-content` |
| RemJobs (Europe) | its JSON API with `region=europe&workplace=remote`, 15 a page; closed jobs skipped | read by the generic fallbacks |
| FirstEngineer | its server-rendered result pages with `remote=remote`, 25 a page; each card's work tag is checked | `.desc`, else its `JobPosting` structured data |
| Work Remotely | the list for your country (`/remote-jobs/romania`), then the field and skill facets that page itself lists and the search names — `data`, `python`, `engineering` and the rest. No country set reads the newest of everywhere | its `JobPosting` structured data, which carries the posting in full where the page shows the board's summary |
| EU Remote Jobs | its search cut to your country's region (`/jobs/?search_keywords=…&search_region=romania`), then that region's own pages, 40 each, following `next` | `.single_job_listing`, else its `JobPosting` structured data |
| Working Nomads | its own search index (`POST /jobsapi/_search`), 50 a page: the title, jobs not expired, and `locations` holding your country or a list it belongs to (Europe, the EU, anywhere). A US profile asks for the USA (and `USA - East`, `USA - West`), North America and anywhere | read by the generic fallbacks (the posting renders in the browser) |
| CodeMind Jobs | its search pages as the server sends them (`/?q=…&workplace=remote&country=…`), 10 a page, following `rel="next"`, up to 40 pages: your country's list, then EMEA, then Worldwide. See [CodeMind Jobs](#codemind-jobs) | the block under **Job description**; a posting of a line or two gets the board's **At a glance** summary before it |
| Remotery | the lists of the roles your title means (`/remote-data-engineer-jobs/romania-remote`), 25 a page, up to 30 pages: your country's, then the jobs open to the whole world, then the region-wide jobs of Europe's (or North America's) list. See [Remotery](#remotery) | the posting's text block, else its `JobPosting` structured data |

Every request is made from the board's own tab, one at a time with a pause, so
it carries your session and passes the site's bot checks the way your own
browsing does. eJobs, RemJobs and EU Remote Jobs refuse anything that is not a
browser; if a
board shows a check page, pass it in the tab and press **Start** again.

The same title rule as Greenhouse applies, so the sites' loose matches are
dropped. A run stops at 50 new jobs, 400 cards read, 20 pages, or three pages
in a row with no matching title. Each posting is opened in a tab, as on the US
boards; the description is read from the board's own block, then the page's
`JobPosting` structured data, then data the page embeds, and last the block
holding the most paragraph text. Anything but the board's own block means its
markup has moved: the job still goes through, and the selector at the top of
that board's file is the thing to update.

### Regions

Every board is US or EU, and so is every profile (Settings → Profile →
**Region**). **Start refuses a board of the other region**, before any tab
opens, so a resume written for one market is never sent to the other. The
panel says so under the picker as soon as the two disagree. A profile saved
before regions existed is a US profile.

**Glassdoor, Working Nomads, CodeMind Jobs and Remotery are the exceptions**: they list
jobs in every country, so they serve both. Which jobs a run sees is picked
from the profile — for Glassdoor its search URL: the profile's own country
for an EU profile (`/Job/romania-remote-data-engineer-jobs-SRCH_IL.0,7_IN203_…`),
Glassdoor's Remote location for a US one. Working Nomads, CodeMind Jobs and
Remotery are told the profile's country and market, and their adapters ask for the
country's jobs, or with no country set, the USA's for a US profile. Each of
the four shows under both groups in a plan's board picker and takes a saved
profile of either market; in the panel's picker the three newer ones say
"(US & EU)".

A plan step opens its board for the profile the step names, since every job
of that step is written with it; a step routed by title, and the panel's
Start, use the active profile.

Glassdoor's country search needs that country's nation id, the number after
`_IN` in one of its own search URLs. `GLASSDOOR_NATIONS` in `background.js`
holds the ones seen so far; a country that is not listed falls back to the
Remote search, and the country rule filters what comes back, so an unknown
country costs relevance rather than correctness.

One thing a board of both markets cannot do is **route by title**: routing
rules are kept per market, so there is no way to say which set a title should
be read against. A step on one of them names a saved profile instead, and
Save says so if it does not.

### Remotery

[Remotery](https://www.remotery.co/) lists remote jobs worldwide, most of them
in the USA. `content-remotery.js` reads its lists as the server sends them.

- **It has no text search.** Every job is filed under one role, so the title you
  type is turned into the site's roles, read from its `/categories` page: "AWS
  Data Engineer" reads *data engineer*, "ML Engineer" *machine learning
  engineer*. A title with no role of its own ("Java Engineer"), and "Software
  Engineer" itself, reads the software, backend, full stack and frontend lists.
  A title like none of them reads the list of every job, which finds little.
  The usual title rule then picks the jobs out.
- **Places.** A US state ("Michigan Only") is written with its country. A
  region's list is mostly single countries' own jobs, so when the profile names
  a country only the region-wide ones are taken from it.
- **Apply.** Other jobs' cards under a posting have Apply links of their own.
  Only the posting's own button counts; a posting without it has no way to apply.

### CodeMind Jobs

[CodeMind Jobs](https://jobs.codemind.site/) is a React app, but every list
is also served as plain HTML at the address the app shows it at, and that is
what `content-codemind.js` reads, from the board's own tab. A run reads:

| Profile | Lists, in order |
|---|---|
| EU with a country | that country (`country=Romania`), then `EMEA`, then `Worldwide` |
| EU with no country | `Europe`, then `EMEA`, then `Worldwide` |
| US | `United States` (or the profile's country), then `Worldwide` |

- **A country's list vouches for it.** The site files a job under every
  country it is open to, more than its row shows: a job for "UK, Ireland or
  Romania" reads "Remote Ireland". A job read from Romania's list carries
  Romania in its location, or the country rule would drop it for the one
  place its row names. EMEA and Worldwide vouch the same way, so the strict
  setting drops them as it does any Europe-wide job. `Europe` vouches for
  nothing: it is every European country's jobs, not the Europe-wide ones.
- **A country the site does not know** (it spells some its own way, such as
  "Czech Republic") comes back unfiltered rather than refused. With a country
  set, a run compares that list's count with the unfiltered count first; when
  they match, it reads `Europe` instead, vouching for nothing.
- **Exclusive jobs are left out.** The site shows their employer and apply
  link to members only, and with no company the duplicate rule has nothing to
  hold the job against and the resume no employer to be written for.
- **The description** is the block under the posting's **Job description**
  heading. When the posting's own text is shorter than a description counts
  as (200 characters), the board's **At a glance** summary and required
  skills go before it. The block holding the most text is never used here:
  around a posting, that is a list of other jobs.
- **Applying** happens on the employer's site. Signed out, the posting's
  **Apply now** (`/api/public/jobs/<id>/go`) leads back to the posting rather
  than to the employer.

### Saved profiles and the EU templates

Settings → Profile → **Saved profiles** keeps a whole setup — prompt, master
resume, fixed summary, resume style, region, country, the country it bids in
and applicant — under a name. **Load** fills the form and leaves it unsaved (**Save** applies it,
**Revert** undoes it); **Save as** stores the form under the name and makes it
the active profile in one step. The API key is never part of a named profile:
**Load** keeps whatever key is typed.

Two templates ship with the extension, under `presets/`:

- **EU · Full stack** — software, frontend, backend and full stack roles;
  headline "Senior Software Engineer".
- **EU · Data engineer** — data and big-data roles; headline "Senior Data
  Engineer".

Both set Region EU, country Romania, **Bid only in** Romania (with the strict
box off) and the EU-1 style, and share one master
resume (`presets/eu-master-resume.txt`) and one fixed summary. To start:

1. Settings → Profile → pick a template → **Load**.
2. ChatGPT setting → in **Master resume**, replace `{{FULL_NAME}}`,
   `{{EMAIL}}`, `{{PHONE}}` and `{{LINKEDIN_URL}}` with your details.
3. Profile → set **Applicant** to your name.
4. Type a name under **Save current settings as** → **Save as**.

Generation is refused while any `{{NAME}}`-style placeholder is left in the
master resume or the fixed summary, so a template's placeholder never reaches
OpenAI or a resume.

### Fixed summary

ChatGPT setting → **Fixed summary**. When set, every resume carries exactly
that paragraph as its summary, whatever the model wrote; blank lets the model
write one per job.

### Bold keywords

The EU prompts ask for technology keywords in `<strong>…</strong>`. In the
summary and bullets, `<strong>`, `<b>` and `**markdown bold**` are rendered
bold; every other tag, and a tag with any attribute, stays visible text.

### Adding another EU board

1. Write `content-<key>.js`: an immediately-run function that calls
   `BidbotEuKit.run({ key, name, isListPage, pages, detail })` —
   `pages(ctx)` is an async generator yielding arrays of
   `{ title, company, href, location, workplace }`; `detail.selectors` lists
   where a posting's description sits, and `detail.workplace()` (optional)
   returns its work-type label. Ask the board's search for remote jobs if it
   can, and pass whatever work type a card carries as `workplace`. `content-hipo.js` (fetched pages) and
   `content-remjobs.js` (a JSON API) are short examples.
2. `background.js` → `SOURCES`: add `{ name, region: "EU", url, patterns,
   script: [EU_KIT, "content-<key>.js"] }`, and a search URL in `sourceUrl`
   if the board has one.
3. `manifest.json`: the host under `host_permissions`, and a
   `content_scripts` entry with
   `["workplace.js", "content-eu-kit.js", "content-<key>.js"]`.
4. `sidepanel.html`: an `<option>` in the Europe group; `sidepanel.js`: the
   key in `SOURCE_NAMES`, `EU_SOURCES` and `SOURCE_OPENING`.
5. Reload the extension.

## Bid plans and the schedule

Settings → **Automation** runs bids without anyone pressing Start.

A **plan** is an ordered list of steps. Each **step** names:

- one **board**;
- the **titles** to search there, one per line — "software engineer",
  "frontend engineer", "backend engineer", "full stack engineer" is one step,
  not four runs;
- the **profile** its resumes are written with: one saved profile of the
  board's region, or **Route by title** (see *Routing* below);
- **New jobs at most**, 1–50, counted across all the step's titles;
- **Apply to the jobs it saves**, on for a new step.

**New plan** opens the editor; **Save plan** checks the whole plan and lists
every reason it cannot be saved, each naming its step: a board BidBot cannot
read, a profile that is not saved, a profile or routing rule of the other
region, a step with no title, a cap out of range, a time that is not `HH:MM`.

Each plan has **days** and **start times** (local, 24-hour, e.g.
`08:30, 13:30`), and **Run on its schedule** to switch it on or off. **Run
now** starts a plan at once, from its first step. **Edit** and **Delete**
(press it twice) do what they say.

### How a plan runs

A plan runs as its (step, title) pairs, one after another. Each pair is an
ordinary run, exactly as if Start had been pressed with that board and title:
the same region check, duplicate filter, visits, generation and save. A pair
starts only when the previous pair's board has finished its harvest and both
queues are empty. A posting found under two titles of a step is read once.

- **One run at a time.** A slot that comes while any run is active — a plan's
  or one you started — is skipped and recorded; **Run now** says why it cannot
  start. **Start** on the Generate tab is refused while a plan runs.
- **Stop** on the Generate tab ends the whole plan: the running pair stops as
  a run you started would, and the steps after it do not run.
- **Pause scheduled starts** stops every scheduled start until it is switched
  off again; each slot that comes meanwhile is recorded as skipped, and is not
  run late when the pause is lifted. **Run now** still works.
- **The worker can be suspended mid-plan.** The plan is written down beside
  the run it is doing; the watchdog alarm picks it up within a minute,
  finishes the pair that was running and goes on with the next. No pair runs
  twice.

### Routing

A step set to **Route by title** lets each job's title choose its profile.
Settings → Automation → **Routing** holds, per **Region**, an ordered list of
rules — some **title words** and the profile they **send to** — and a
**Fallback profile**. A job goes to the profile of the first rule any of whose
words match its title, by the same whole-word rule the boards search with
("big data" matches "Senior Big Data Engineer", "data" does not match
"Metadata"); with no match, to the fallback. **Add rule**, **Move up**,
**Move down** and **Remove** edit the list; **Save routing** checks and keeps
it.

Everything about a routed job follows its profile: the duplicate check's
applicant, the prompt, master resume, fixed summary and resume style it is
written with, and the country tab it is saved under. Its row on the Generate
tab names the profile and the rule that chose it, and the run's history counts
jobs per profile.

A rule may only name profiles of its own region; one that names the other
region's is refused, and so is a plan whose routing could send a job to one.

**The EU defaults.** A template cannot be saved under its own name, so a
profile remembers which template it was loaded from. Once you have saved one
profile from *EU · Data engineer* and one from *EU · Full stack*, EU routing —
until you edit it — offers: `data engineer`, `big data`, `etl`,
`data platform`, `analytics engineer` → the profile saved from *EU · Data
engineer*, everything else → the one saved from *EU · Full stack*.

### Chrome must be open

The schedule lives in the extension, so **Chrome must be open and the
computer awake** for a plan to start. A slot missed while Chrome was closed or
the computer asleep still runs if Chrome comes back within the **late-start
window** (default 120 minutes); later than that it is recorded as missed. A
computer that slept through two slots runs once when it wakes, not twice.

The Automation tab and the Generate tab both show the **next start**.

### Safety in an unattended run

- **A board that asks for a check is left alone.** Every board's script looks
  at its page before reading it: a challenge (Cloudflare, Turnstile,
  PerimeterX, DataDome, hCaptcha, reCAPTCHA, Akamai) or a sign-in wall where
  the results should be. A blocked board reads nothing and clicks nothing; its
  step ends as **blocked**, its tab is left open for you to pass the check,
  and the plan goes on with the next step. A sign-up prompt with a close
  button is not a wall. Nothing is ever solved or bypassed.
- **Failures of the moment are tried again.** In a plan run, no response at
  all (OpenAI or the collector), OpenAI answering 429 or 5xx, and a posting
  tab that does not load are tried again after 30 s, 2 min and 5 min. After
  the last try the job is left unsaved, so a later run picks it up. Each
  retry is counted in the history. A 4xx such as a bad key is not retried,
  and a run you started with **Start** shows its failures at once, as before.
- **A daily resume cap per applicant** (default 150, under Settings →
  Automation). Every resume counts — from a plan, **Start** or **Manual** —
  and once an applicant's cap is reached no more are written for them until
  local midnight. Jobs are still collected and filtered; nothing is saved for
  them, so a later run writes them. The history says when and for whom the
  cap was reached, and counts the jobs it held back.
- **Answers are checked.** Each answer is held to its profile's quality rules
  (see *Quality rules*): a plan run writes a failing answer once more, then
  saves it held for your review if it fails again.
- **Tokens are counted.** OpenAI's `usage` from every answer is added to the
  run's history entry, to its (step, title) pair and to the day. The
  Automation tab shows today's resumes per applicant and the day's tokens.

### Run history and notifications

Every run leaves an entry: a plan's run, a slot skipped or missed, and a run
you started with **Start**. The last 60 are kept and listed under Settings →
Automation → **Run history**, newest first, with the run still going at the
top. Each opens to its (step, title) pairs — board, title and profile — with
what each came to: cards, new, already applied, not remote, written, written
again, saved, held, failed, retries and over the daily cap, the reason for
every failure, hold, skip or block, and the OpenAI tokens the run used.

Each entry is also sent to the collector's `/api/runs` and listed in the
dashboard's **Runs** view, newest first, each opening to its steps. With the
backend down the entry waits in the extension and is sent after the next run
that finds it running; the Run history says how many are still waiting.

A plan's run ends with a desktop notification of one line — "Morning EU: 31
saved, 4 held, Hipo and eJobs blocked", with the daily cap when it was
reached. A slot skipped or missed says so too ("Lunch skipped (13:30): a run
was active"). Clicking it opens the panel on that entry. A run you start
yourself is not announced: you are there.

## Applying

A plan step with **Apply to the jobs it saves** on hands every job it saves to
the application queue. For each one BidBot finds the application form, fills
it from the profile, uploads the job's resume and cover letter, and submits it
according to the site's mode. The **Job bid** tab shows all of it. A job saved
another way can be applied to by hand: **Apply** beside it under **Saved jobs**.

### Before the first application

Settings → **Applying** holds, for each profile (saved with it like the rest):

- **Applicant details**: name, email, phone with its dial code, address,
  LinkedIn, GitHub and portfolio, notice period, earliest start, salary
  expectation, relocation, work mode, where you may work and where you need
  sponsorship, languages, and the voluntary diversity questions ("Prefer not
  to say" picks the form's own option for it).
- **Stored answers**: the questions you have answered, each a `Q:` line and
  an `A:` line. A question asked the same way again is answered from here.
  The first time, **Four common questions first** asks how you heard about
  jobs, relocation, work mode and start date; **Save answers** or **Skip**.
- **Preferences**: whether ChatGPT may answer open questions ("Why do you want
  to join us?"), and whether to tick the attestation, marketing emails and
  talent pools for you. The consent to process the application is always
  given; the other boxes stay off unless ticked here.
- **Other sites**: the common application sites (Greenhouse, Lever, Ashby,
  Workable, SmartRecruiters, Teamtailor, Recruitee, Personio, BambooHR,
  Breezy, JOIN) can be filled from the start. **Allow filling on other sites**
  asks Chrome once for access to every site, so an employer's own careers page
  can be filled too. Without it, such a job goes to Needs you naming the site.

**Where your details go.** Applicant details and stored answers stay in this
Chrome profile's storage, which is not encrypted (see *Your API key*). They
are typed only into the application forms BidBot fills, and each receipt on
your collector keeps the fields as they were sent. They are never sent to
OpenAI: a generated answer's request carries the question, the job
description, and the tailored and master resumes, with nothing added from
Applicant details or Stored answers. Generated answers are cached per job and
question, and the receipt marks them as generated.

### Modes

Each application site has one mode, shown and changed under **Sites** in the
Job bid tab:

- **Automatic**: submits once the final check passes. The default for a site
  with an adapter: **Greenhouse** (job-boards.greenhouse.io,
  boards.greenhouse.io, their EU hosts, and their forms embedded in an
  employer's page), **Lever** (jobs.lever.co, jobs.eu.lever.co), **Ashby**
  (jobs.ashbyhq.com), **Workable** (apply.workable.com), **Teamtailor**
  (<company>.teamtailor.com) and **Recruitee** (<company>.recruitee.com). To
  watch the first few, set them to Supervised under **Sites**.
- **Supervised**: fills to the last step, then waits under **Waiting for
  approval**. **Approve** brings the tab forward and BidBot presses submit.
  The default for every other site.
- **Assist**: fills and stops; you submit, then press **Mark applied**.

The **final check** runs on the last step, before anything is pressed: every
required field holds an answer from an allowed source and reads back as kept;
no validation message shows; no challenge is on the page; the record is not
held and not already applied; the applicant's daily application cap is not
reached; and a minute has passed since the last submission. A failed check
sends the job to Needs you, naming the check.

**The breaker.** Three engine failures in a row on an automatic site (a value
that will not stay, a validation error that will not clear, no submit
control, no confirmation) switch that site to supervised and say so in a
notification. A sign-in, a challenge or a question for you does not count.

**Never twice.** A record already applied to is skipped before anything
opens. `submitting` is written before submit is pressed, and a submit is never
pressed again: after a restart BidBot only looks for the confirmation, and
without one the job goes to Needs you as *not confirmed*. A site that says
you have already applied marks the record applied, by you.

**Pace.** At most **Daily application cap (per applicant)** submissions a day
(default 40, under Settings → Automation); later jobs wait in the queue for
the next day. Submissions are always at least a minute apart.

### Needs you

Whatever BidBot will not or cannot do goes to **Needs you** in the Job bid
tab, with the reason: a sign-in, an account to create, a challenge, a
verification code, an assessment, a form in a language BidBot does not read,
a question it has no allowed answer for, a validation error, a value the site
did not keep, no submit control, no confirmation, no application form, an
apply-by-email posting, a board that asks you to sign in or unlock the job
before it shows an Apply ("Sign in to apply", "Unlock to apply"), a job that
takes applications by phone, or a final check that failed.

- **Continue** goes on from where the job stopped. A question gets an answer
  box; with **Remember for later forms** ticked (the default) the answer is
  added to the profile's stored answers, and the next form with that question
  needs no one.
- **Open tab** brings the job's tab forward. Up to five Needs-you tabs stay
  open; older ones are closed and **Reopen** opens the job again.
- **A sign-in** is announced at once in a notification. Sign in in the tab;
  BidBot looks at it every 10 seconds for 30 minutes and carries on as soon as
  the form appears, with no second entry.
- **Apply by email** shows the address, a drafted message and the files.
  BidBot does not send email.
- **Mark applied** records it applied by you; **Dismiss** drops the job.

### Receipts

Each application that ends (confirmed, already applied, closed, needs you, or
not confirmed) is sent to the collector's `/api/applications`: the job, site,
mode, who submitted, the times, every field with its answer and where the
answer came from, the files, and a screenshot of the confirmation. A confirmed
application marks the record applied by BidBot (by you, when you pressed
Approve or Mark applied); an already-applied page marks it applied by you; a
closed posting cancels it as closed. The other two leave the record as it was.
The
Job bid tab's **Applied** list and the dashboard's Applied column link each
**receipt**. A run's history entry, and its notification, count the
applications ("31 saved, 4 held, 24 applied, 3 need you"), and the entry lists
each one with its outcome.

### What BidBot never does

- Solve, skip or work around a CAPTCHA or any other challenge.
- Create an account, or read an email or SMS code.
- Apply through LinkedIn or Indeed, or follow a link to them.
- Press submit twice for one job.

### Adding an adapter

The engine fills any form on its own; an adapter tells it only what it cannot
guess for one site, and lets that site start automatic. An adapter ships only
when the site's saved pages pass.

Six ship:
- `apply-greenhouse.js`: a closed posting sends you back to the board with
  `?error=true`; the confirmation page.
- `apply-lever.js`: Current location must be one of Lever's suggestions; the
  confirmation page.
- `apply-ashby.js`: the "Autofill from resume" box is left alone (Ashby would
  write over the answers); a group of checkboxes is one question; the location
  field takes one of Ashby's suggestions; after submitting, the form gives way
  to a success box in the employer's own words.
- `apply-workable.js`: a closed posting sends you back to the job list with
  `?not_found=true`; Workable's words after submitting.
- `apply-teamtailor.js`: the posting's Apply opens the form over the page, so
  BidBot goes to the form's own page instead; a posting that no longer exists.
  Teamtailor's words after submitting have not been seen; the engine's general
  reading of a confirmation applies.
- `apply-recruitee.js`: the form waits hidden in a tab of the posting, so
  BidBot goes to its own page (`/o/<job>/c/new`); the success tab, the
  already-applied tab. A question answered by video is left to you: the rest
  of the form is filled, the job goes to Needs you naming the question, and
  once you have recorded it in the tab, **Continue** carries on there.

The rest of those forms the engine handles by itself:
- React-Select dropdowns, the country code beside the phone, the location box;
- uploads that replace their file box;
- radios drawn over hidden ones (Workable);
- a question in a label that points at nothing (Ashby);
- a Submit button held disabled for a moment (Workable);
- a "Required" said to screen readers beside the "*" (Teamtailor);
- a phone box that keeps its calling code in its own text (Recruitee);
- a number box, which takes the number alone ("91000 EUR" → 91000).

The locator follows an ATS posting's own Apply too (Lever's `/apply`, Ashby's
`/application`), so a board's link may take two hops to the form.

SmartRecruiters has no adapter: its form sits behind a DataDome check, which
BidBot does not answer, so it has not been saved or tried. It stays
supervised; when the check shows, the job goes to Needs you.

A saved page has no scripts, so its widgets do not work offline. `node
test/live-ats.mjs [url …]` fills live forms with a made-up applicant and
reports every field and the final check. It never submits. Every request but
a GET is failed, except a GraphQL query, which only reads (Ashby loads its
form with one). An upload to the site's storage is answered on this machine,
so the file never leaves it. Ashby saves each answer to its server as it is
typed; on the live check those saves are failed too. Teamtailor asks its own
server for an upload slot before uploading the resume; that request is failed
too, so on the live check the upload is not seen to finish.

Pages already saved from real sites, with scripts and personal details
removed, are in `test/fixtures/apply/`:
- one posting per board under `postings/`;
- Greenhouse's and Lever's form, confirmation and closed pages;
- Ashby's and Workable's form and closed pages. Their confirmations show only
  after a real application, so those two pages are built from each site's own
  page code and words;
- Teamtailor's posting, form, closed and missing pages;
- Recruitee's posting, two forms (one with a video question) and closed page.
  Its success and already-applied pages are built from its own form page,
  which holds both tabs hidden beside the form;
- an employer's own form under `vistulo/`.

Each file's first comment says where it came from. `test/saved-pages.test.mjs`
and `test/adapters.test.mjs` run on them.

1. Save every step of the site's form, its confirmation, and its
   already-applied and closed pages under `test/fixtures/apply/<site>/`, with
   no personal data in them.
2. Write `apply-<site>.js`, which calls `BidbotApplyKit.use({ name, hosts, … })`
   with only what the site needs: `formRoot`, `steps`, `setters`, `kindOf`,
   `dropZone`, `ignore`, `include`, `groupOf`, `confirmation`,
   `alreadyApplied`, `closed`, `signIn`, `assessment` (see the top of
   `content-apply-kit.js`). Where the posting's own Apply does not lead to the
   form by a link (a tab, an overlay), set `BidbotApplyLink.board` to name the
   form's page, as `apply-recruitee.js` does.
3. Add `{ name, hosts, file: "apply-<site>.js" }` to `ADAPTERS` in
   `applying.js`, so the file is put into frames BidBot injects the kit into.
4. In `manifest.json`, add the hosts to `host_permissions`, and give them a
   `content_scripts` entry that loads `pagecheck.js`, `applylink.js` and
   `content-apply-kit.js`, with the adapter file after them.
5. Add a test that walks the saved pages: every field filled and kept, the
   right files uploaded, the final check passed, submit pressed and the
   confirmation recognised, and the already-applied and closed pages
   recognised (see `test/adapters.test.mjs`). Check the live form with
   `test/live-ats.mjs`.

## What a caught item shows

Every row is a job the collector did **not** already have — duplicates are
filtered out before the list, so they never appear. Each row carries the title,
company and link, then its outcome: saved, dropped as LinkedIn, dropped as not
remote (with what gave it away), or not sent.
Expanding it shows:

| | |
|---|---|
| **Source** | where the posting came from |
| **Trimmed** | how much of `#overview-1` was cut |
| **Resume built** | size, skills lines, bullets per role |
| **Summary** and **Cover letter** | the readable parts of the answer |
| **Answer** | the model's reply, verbatim |

**The job description is not shown.** It is a click away on the job's own page,
and this block is for checking the answer against the prompt — so the space
goes to what came back rather than what went in. `job_des` is still read and
still POSTed; only the panel omits it.

An answer that failed to parse is shown too, under **Answer (did not parse)**,
so the prompt can be fixed against what the model actually said.

### 50 items

A run collects at most **50 items** — and that counts jobs that survived the
duplicate filter, not cards seen on the page. The harvest keeps scrolling while
fewer than 50 have been accepted, so **a feed the collector mostly already
holds is scrolled further** rather than yielding a short list.

That is the whole reason the count is fed back: `content.js` cannot know which
candidates survived, so the worker reports the running total to the tab as
`ACCEPTED`, and the scroll loop reads it.

Four exits, so it always terminates: 50 accepted, the list genuinely ending
(two dry rounds at the bottom), the candidate bound (`MAX_CANDIDATES`, 400 —
in case the collector holds so much that 50 new ones never appear), or the
scroll budget.

The status line reads `Scrolling the list… 12 new of 50` while short, then
`50 new · limit reached, no more scrolling`, and `Watching for new cards ·
12 new of 30 seen` once the harvest is done — seen and new are different
numbers now, and both are shown.

The cap lives in three places, because the three contexts have no shared
module: `MAX_ITEMS` in `content.js` is the scroll target, `MAX_ITEMS` in
`sidepanel.js` backstops the rendered list, and `MAX_STORED` in
`background.js` caps both storage and the filter. **They must agree** —
`verify.js` fails if they drift apart.

### Clear

**Clear** empties the list and leaves it empty. It drops the rendered rows, the
stored jobs, the badge, the pending visit queue and the counters.

It also tells the feed tab to **forget** what it has seen — but only to forget,
not to re-scan. Those are different, and the difference is the whole behaviour:
the content script dedupes per tab, so without dropping that map a later
**Start** would find every card "already seen" and stream nothing. Dropping it
*and* re-scanning, which is what this used to do, streamed every mounted card
straight back in and made Clear look like it had done nothing.

So: Clear leaves an empty list, a later Start refills it, and a card found in
between still arrives normally. There are tests for all three.

## Tabs

The panel has two top-level tabs:

| Tab | State |
|-----|-------|
| **Generate JD & Resume** | The feed, the duplicate filter, the visit queue, generation, the POST |
| **Job bid** | Shell only, no behaviour yet |

The **Settings** button on the Generate tab opens a third screen — not a
top-level tab itself — in place of the feed; **← Back** (or picking Generate
or Job bid) returns to it. Settings holds its own trio of tabs: **ChatGPT
setting** (the OpenAI API key, model, prompt and master resume), **Resume
style** (the layout picker and Style add/Remove), and **Profile** (just
**Country name** — see below).

Switching only shows and hides, at both levels. The feed keeps streaming into
the Generate pane while Job bid is in front, and an unsaved edit in the master
resume survives a trip to the Resume style tab — nothing is torn down or
re-fetched on the way back, because every pane stays in the document and is
merely not displayed.

One thing to watch if you restyle this: `.pane` sets `display: flex` so its
list can take the leftover height, and that **beats the browser's built-in
`[hidden] { display: none }`**. `.pane[hidden] { display: none }` is declared
explicitly for that reason; drop it and both panes render at once. There is a
test asserting the hidden pane really computes to `display: none`.

Arrow keys move between tabs, and each strip is its own single stop in the tab
order (roving `tabindex`) — the standard tablist pattern, wired separately per
strip so the settings pair and the top-level pair never cycle into each other.

## Light and dark mode

**Light by default.** The sun/moon button next to **Settings** on the
Generate tab switches to dark and back; it is not a `prefers-color-scheme`
follow, so the panel will not flip on you just because the OS theme changes
mid-session. The choice is saved (`chrome.storage.local`, key `theme`) and
restored the next time the panel opens — a fresh install with nothing stored
yet reads as light.

Applying a theme is nothing but a `data-theme="dark"` (or no attribute, for
light) on `<html>`. Every color in `sidepanel.css` is a custom property under
`:root`; `:root[data-theme="dark"]` overrides the same set. Nothing else in
the page touches a color directly, so a new control never needs its own
theme-awareness — it just has to use the existing tokens.

The toggle lives in the Generate tab's titlebar only, so it is one tab switch
away while Settings or Job bid is in front rather than reachable from
everywhere. That's a placement choice, not a limitation of the toggle itself.

## Stop

**Stop** halts everything in flight, not just the next thing. Clearing the
queue alone would not be enough — the job already being visited would keep
going, holding its tab open for up to 25s and still POSTing its result after
the user asked it to stop.

One `AbortController` per run covers the lot. Stop aborts it, which unblocks
every await at once:

| In flight | How Stop reaches it |
|-----------|---------------------|
| Feed observer + scroll harvest | `STOP_STREAM` to the content script |
| Waiting for a detail page to load | `waitForComplete` rejects on the signal |
| Injecting the content script | the retry loop checks the signal each pass |
| Waiting for the scrape reply | the tab is closed, so `sendMessage` rejects |
| The POST | `AbortSignal.any([timeout, signal])` |

The job interrupted mid-read is **put back at the front of the queue** rather
than stored as a half-reading, and the pending queue is kept, so pressing
**Start** again carries on where it left off. It stays in the dedupe set while
it waits, so it cannot be enqueued twice.

The button is disabled when nothing is running and enabled while *either* the
feed stream or the visit queue is active — the queue keeps draining after the
stream itself has finished, and Stop has to stay available for it. The UI flips
the moment you click, before the round trip, so the button never feels ignored.

## Posting to the collector

### 1. The duplicate filter, before the list

Every card the feed finds is a **candidate**. Before it becomes a caught item,
the collector is asked about it:

```
POST http://localhost:4500/get-item
{ "company": "Acme Corp", "job_title": "Senior Frontend Engineer" }
        │
   { code: 200, msg: "already exist" }  ─▶  dropped: not listed, not stored,
        │                                   not opened, not saved
   anything else  ─▶  listed, then opened, read, generated for, and saved
```

**Only the exact answer `{ "code": 200, "msg": "already exist" }` on an HTTP 200
drops the job.** Everything else means "not a duplicate": a different `code`, a
different `msg`, a non-200 status (your `401 / "not exist"` included), a
non-JSON body, a timeout, or the server not being up.

That last part is deliberate — **the filter fails open.** A check you could not
make must never silently cost you a job. When one got through without a working
check, the panel says so on that row rather than hiding it.

The filter only runs while **POST to localhost:4500/save-data** is ticked. With
saving off the collector holds nothing, so every candidate is new.

### One application per company per applicant

The rule is the company, not the posting: a second role at an employer is that
employer a second time, so it is dropped whatever its title or link. Four things
hold it, because no one of them can alone:

1. **The name.** "Availity, LLC" and "Availity", "Yudrio, Inc." and "Yudrio",
   "The Home Depot" and "Home Depot" are one company. A legal form at the end, a
   leading "The", a trailing "(DSS)", accents and punctuation are ignored
   (`companyKey`, once in `backend/src/db.js` and once in `background.js`, which
   must stay equal). Nothing else is, so a name kept apart on purpose
   ("Pyramid Consulting1") stays its own company.
2. **Claims, for cards in one run.** The collector only knows what has been
   saved, and a job takes minutes to get there. So the first card through claims
   its company and the others are dropped at the filter, without opening
   anything. This holds with saving off too. The claim is on the stored job, so
   it survives Chrome taking the worker, and it goes when the job fails, or on
   **Clear**.
3. **Asked again before the visit.** The answer can be old by the time a job
   reaches the front of the queue. If the collector now has the company, the row
   says **Already applied · not opened, skipped** and nothing is spent.
4. **Refused at the save.** The worker sends `unique: true` to `/save-data`,
   which makes the check and the insert one step and answers `409` with
   `duplicate: true` to a company already there. The row says **Already applied
   · not saved again**. The dashboard's CSV import does not send it: a
   spreadsheet of applications already made may hold two roles at one employer.

### Why the filter is its own queue

The two stages run at completely different speeds. A `/get-item` call is a
localhost round trip; a visit is a page load plus a generation. Running the
filter inside the work queue would fill the list one row every half-minute
instead of as fast as the feed finds cards — so the filter drains on its own,
and hands survivors to the slow queue behind it.

### 2. The resume document

A job the collector does not have is worth generating for. The description
**text** (not the markup — that would be tokens spent on chrome) goes to OpenAI
with the prompt from ChatGPT setting, and the answer is built into a full HTML
resume.

**The model returns JavaScript, not prose.** The resume template holds only
the layout; every word comes from the answer — the header, the summary, the
skills lines, every role with its bullets, the certifications and the
education. So the answer has to come back in the shape of the template's
`data.js`, plus the cover letter:

```js
const resume = {
  "CONTACT": ["Full name", "Headline title", "City, ST ZIP", "phone", "email", "https://linkedin.com/in/…"],
  "SUMMARY": "one paragraph",
  "SKILLS": ["Languages: Python, SQL"],
  "EXPERIENCE": [
    ["Company", "Job title", "Location", "Start – End", "bullet", "bullet"]
  ],
  "CERTIFICATIONS": ["Certification name"],
  "EDUCATION": [
    ["School", [["Degree", "Field of study"]], "Year"]
  ]
};
const coverletter = "the cover letter for this job, plain text";
```

`CONTACT` is the name, the headline title, then the rest of the contact line in
the order given; a URL is shown as a link (*LinkedIn* for a linkedin.com one).
`EXPERIENCE` holds one array per role — 3 to 7 is expected, and a count outside
that builds anyway with a warning. `CERTIFICATIONS` is a list of names; empty
or left out, the certification section is removed from the resume.
`EDUCATION` holds one array per school, whose middle item lists every degree
earned there as `[degree, field]`. The school is shown bold with its years
hard right, and under it one line per degree, as *Bachelor of Science (B.S.),
Business Data Analytics*. A plain `"Degree"` string there is read too. Left out, the template's own education stays, with a
warning. The `coverletter` may also be a key of the object instead of its own
`const`.

### Your prompt is sent exactly as you set it

Nothing is appended to it. The prompt goes out as the system message byte for
byte, and the job description text goes out alongside it as the user message.

That means **your prompt has to ask for the shape above itself** — otherwise the
answer cannot be built and the job saves with `resume: null` and the panel
saying so. The default prompt already asks for it.

The ChatGPT setting screen shows that shape under **What the builder reads back**, together
with the exact roles read out of your template, so you can copy what you need
into your prompt. It is reference only — displayed, never sent. A test asserts
the system message reaching the endpoint is character-for-character your prompt,
with no contract and no role list added.

The one addition is to the **user** message, and only in a plan run: an answer
that breaks the profile's quality rules is written once more with a
`=== CORRECTIONS ===` section after the job description and master resume,
listing what to fix (see *Quality rules*). The prompt is still sent unchanged.

### That code is parsed, never run

MV3 forbids `eval` and `new Function` outright, and running text a model wrote
would be a bad idea even where it is allowed. The two declarations are located
and read as literals by a small string-aware scanner.

Being a scanner rather than `JSON.parse`, it copes with what models actually
emit: bare keys, single quotes, backtick template literals with real newlines,
trailing commas, a comma dropped between two strings, `//` and `/* */`
comments, and a ```` ```js ```` fence around the whole thing. It also
survives the traps — a `{` or a `Role:` *inside* a string does not end the
object or become a key.

There is no `response_format` on the request: JSON mode would force a bare JSON
object, and the answer wanted is JavaScript source carrying two declarations.

### How the roles are laid out

The template's **first `<div class="job">` block is the pattern**. The builder
makes one copy of it per `EXPERIENCE` entry, fills its `.company`, `.role`,
`.location` and `.dates` with the first four strings and its `<ul data-exp>`
with the rest, and replaces every job block in the template with those copies.

Education and certifications work the same way. The first `.edu-item` is
copied once per `EDUCATION` entry, with `.school` and `.year` filled and its
first `.degree` line copied once per degree. The first `.cert-item` is copied once per certification — into its
`.cert-name` if it has one, otherwise into the item itself — and with no
certifications the whole `.cert-section` is removed. The employers, schools
and certifications written in the template are only there so it previews
sensibly on its own.

### Editing your resume

Edit the template for the style you use — it is the layout only, plain HTML,
no code change needed. Name, contact line, roles, certifications and education
all come from the answer, so change those in your master resume or prompt, not the template.

One caveat: the builder finds the holes with regexes over the file's text, so
it cannot tell a tag in a comment from a real one. Don't write `class="job"`,
`class="company"`, `class="role"`, `class="meta"`, `class="edu-item"`,
`class="year"`, `class="cert-item"` or `class="cert-section"` inside an HTML
comment.

### Resume styles

**Resume style**, its own tab in Settings next to **ChatGPT setting**, picks
the layout. Six ship:

| Style  | Looks like |
|--------|------------|
| `DE-1` | Teal section headings, sans-serif, skills in a tinted box |
| `SF-1` | Navy caps name and section labels, sans-serif; every section is a label-left/content-right row with dates hard right and a hairline under each row; skills flow into two bulleted columns |
| `SF-2` | Blue headline and headings, "Company \| Role" in blue italics, dates before location |
| `DA-1` | Classic serif: centred small-caps blue name under a blue rule, contact lines split by ◆, centred small-caps headings with a rule either side, "Role, dates" over "Company - Location", skills as bullets in two columns (one column in the PDF) |
| `FS-1` | Shown as **FS-style-1**. Centred black name, bold capitals title, a serif contact line with each entry labelled in bold ("**Email**: …  **Location**: …"), each section under a full-width double rule with a bold capitals heading, "Role \| Company" in dark navy over small grey dates (the location is filled but not shown), justified body, bulleted skills, one line per school |
| `FS-2` | Shown as **FS-style-2**. All serif: centred bold name over a centred "email \| location" contact line (no headline), centred bold capitals headings over a thin full-width rule, skills as bullets with a bold label, each role on one line — company in bold dark teal, a pale dash, then "Role \| dates" in bold black (the location is filled but not shown) — and education in grey with the years hard right |

They are interchangeable — every style carries the same holes and is filled
from the same answer, so switching is purely cosmetic and takes
effect on the next job generated. A style whose file has gone missing falls
back to `DE-1` rather than failing the job.

Adding another is a file, a line in `RESUME_STYLES` in `background.js`, and an
`<option>` in `sidepanel.html`. Nothing else.

#### Style add

**Style add**, under the Resume style list, adds your own template without
touching the extension's files. Pick an `.html` file and it appears in the list
as *name — added from file.html*, named after the file. Select it and press
**Save**; every resume built after that uses it and is sent to the collector as
usual.

- An extension cannot write into its own install folder, so the file's HTML is
  kept in `chrome.storage.local` under `customStyles`, not copied beside the
  built-in templates.
- The file must carry the holes the builder cannot do without —
  `<p id="summary">`, `<div id="skills">`, and a `<div class="job">` holding a
  `<ul data-exp="0">` (with `.company`, `.role`, `.location` and `.dates`
  inside it — or a single `.meta`, which then gets "location | dates"). A
  file missing any of them is refused, with the missing ones named. The header
  (`h1.name`, `.title`, `.contact`), education (`.edu-item`) and
  certifications (`.cert-item`) are filled where the file has them and left
  alone where it does not. A `.contact` line holding a `<span class="key">`
  (as `FS-1`'s does) gets every entry labelled with a copy of that span,
  named for what the entry is — Email, Phone, LinkedIn, GitHub, Website, and
  Location for anything else. A style added before job blocks existed still
  builds, keeping its own employer lines, with a warning.
- Adding a file with the same name again replaces that style, and the next job
  uses the new file. A built-in name (`DE-1`, `SF-1`) is refused.
- **Remove style** deletes the selected added style. A saved profile that
  pointed at it goes back to `DE-1`.

### The document that gets built

The template renders itself in a browser from a `resume` global loaded via
`./data.js`. What gets **stored** is the same output with the data already baked
into the markup and **every `<script>` removed** — including the template's own
renderer and the `data.js` reference.

That matters: the stored `resume` is static HTML. No JavaScript, nothing to
load, no `data.js` to ship alongside it. It prints, converts to PDF, and renders
in an email client or an iframe exactly as-is.

**Model output is HTML-escaped** on the way in. A stray `<` in a bullet would
otherwise break the markup, and a deliberate `</p><script>` would inject into a
document you are about to store and open. There are tests firing both at it.

**A malformed reply does not build.** Unparseable code, or an answer with no
`SUMMARY`, fails the generation — the job still saves with `resume: null`, and the panel shows
the raw answer so you can fix the prompt against what the model actually said.
A reply that is merely short still builds, with a warning naming each empty
role.

**Nothing is sent unless the resume builds.** A job whose generation fails —
rate limit, bad key, unparseable answer — is left unsaved rather than stored
half-done. The panel marks it `Not sent — nothing is saved without a resume`
and shows why, surfacing OpenAI's own error message rather than just a status
code.

That has a useful consequence: because the job was never saved, `/get-item`
still reports it missing, so **the next run picks it up and tries again**. There
is a test for exactly that sequence.

It has a blunt consequence too: **with no API key set, nothing is saved at
all**, since no job can get past the resume gate. The ChatGPT setting screen says so
rather than leaving you to work it out from an empty collector.

Generation gets its own 120s budget rather than the 10s the localhost calls
use, and Stop interrupts it like everything else.

### 3. The save

Then the job is POSTed as JSON to `http://localhost:4500/save-data`
(`SAVE_ENDPOINT` in `background.js`):

```json
{
  "job_url":     "https://jobright.ai/jobs/info/…",
  "job_des":     "<div id=\"overview-1\">…</div>",
  "resume":      "<!DOCTYPE html><html>…the built resume page…</html>",
  "coverletter": "<textarea>Dear hiring manager, …</textarea>",
  "company":     "Acme Corp",
  "job_title":   "Senior Frontend Engineer",
  "user":        "United States",
  "profile":     "ana",
  "unique":      true
}
```

A resume held by the quality gate also carries `"hold": true` and
`"holdReasons": ["Deloitte: 4 bullets, expected 5", …]`. The collector files a
held job as **pending**, whatever its tab's Automatic setting, and the
dashboard's review queue shows the reasons. An ordinary save sends neither
field, so it is the same request as before.

**`user` is whatever Profile's Country name field holds** — plain text, sent
as typed, so the collector knows which country tab this application belongs
on. Left blank, the job still saves; the collector just has no tab to file it
under.

**`coverletter` is wrapped in a `<textarea>`**, so it drops straight into a form
on the other side:

```html
<textarea>Dear hiring manager,

I would like to apply…</textarea>
```

The letter is HTML-escaped going in. Textarea content is RCDATA — a literal
`</textarea>` in the letter would close the element early and spill the rest as
markup — and character references are decoded on parse, so the escaping
round-trips back to the original text. A test fires
`</textarea><script>` at it and checks the element still closes exactly once.

When the model returns no cover letter, this is `null` rather than an empty
textarea.

**`job_des` is the element's `outerHTML`.** A DOM element cannot cross a
message port, so it has to be serialised; the markup was chosen over plain text
because the spec said *html element*. To send text instead, swap
`descriptionHtml` for `descriptionText` in `saveJob()` — the content script
already extracts both, and the panel previews the text either way.

The POST is made by the **service worker**, not the content script. A content
script's `fetch` runs against the page's own origin, so posting to localhost
from jobright.ai would be a cross-origin request needing CORS headers on your
server. The worker fetches as the extension, and a host permission covers it
with no CORS involvement.

The manifest grants `http://localhost/*`, **not** `http://localhost:4500/*` —
Chrome match patterns cannot carry a port, and a manifest containing one is
rejected outright. The portless form covers every port on that host.

Failures never stop the queue: the request has a 10s abort timeout, and the
outcome is reported per job in the panel (`✓ Saved to localhost:4500`, or the
error). Untick **POST to localhost:4500/save-data** to visit and read jobs
without sending anything.

### One thing to know about `data-index`

The spec for this build was "`data-index` is a number **more than 0**", so
`MIN_DATA_INDEX` in [`content.js`](content.js) is `1`.

react-window numbers its rows from zero, so the **first card on the page
carries `data-index="0"` and is skipped**. If you want it, set that constant
to `0` — it is the only place the threshold appears.

## Files

| File             | Role |
|------------------|------|
| `manifest.json`  | MV3 manifest: host permissions and content scripts for every board |
| `content-workremotely.js` | Work Remotely: its country and facet lists, read from the board's own tab |
| `content-euremotejobs.js` | EU Remote Jobs: its region-filtered search, then that region's pages |
| `content-remotery.js` | Remotery: the lists of the roles a title means, for your country and then more widely; the posting's own Apply button |
| `content-workingnomads.js` | Working Nomads: its own search index, queried for the title and the places your country can hold |
| `content-codemind.js` | CodeMind Jobs: its search pages as the server sends them, for your country and then the lists open more widely; the description under its heading |
| `country.js`     | Country only: the countries, the cities and the regions a job's place can name, and the rules the worker drops jobs anchored to another country by. Imported by `background.js`; never injected into a page |
| `workplace.js`   | Remote only: the work-type labels every board's script collects, and the rules the worker drops hybrid and on-site jobs by. Loaded first in every board's tab, and imported by `background.js` |
| `content.js`     | Selectors, extraction, MutationObserver, virtual-list scrolling |
| `content-dice.js` | The same for dice.com: cards, later pages by fetch, the job page |
| `content-glassdoor.js` | The same for glassdoor.com: cards, "Show more jobs", the job page |
| `content-builtin.js` | The same for builtin.com: cards, later pages by fetch, the job page |
| `content-jobgether.js` | The same for jobgether.com: cards, later pages by fetch, the offer page |
| `content-himalayas.js` | The same for himalayas.app: jobs and descriptions from its search API |
| `content-greenhouse.js` | Greenhouse company boards (`BOARDS`) read through the Job Board API |
| `content-eu-kit.js` | Shared by every EU board, and by Working Nomads, CodeMind Jobs and Remotery: messages, limits, title match, paging loop, description fallbacks |
| `content-bestjobs.js`, `content-devjob.js`, `content-ejobs.js`, `content-hipo.js`, `content-remjobs.js`, `content-firstengineer.js` | One EU board each: where its results and descriptions are |
| `presets/eu-master-resume.txt` | The EU master resume, with `{{…}}` placeholders for contact details |
| `presets/eu-fixed-summary.txt` | The summary every EU resume carries |
| `presets/eu-fullstack-prompt.txt`, `presets/eu-data-engineer-prompt.txt` | The prompts of the two EU templates |
| `background.js`  | Opens the tab, guarantees an injected content script, persists jobs. Work nothing waits for — an alarm's callback, the first look at what a worker inherited, a notification click — goes through `detached()`, so a rejection is reported in the worker's console rather than left on chrome://extensions |
| `automation.js`  | Bid plans, their schedule and title routing: the rules, with no `chrome.*` calls — imported by `background.js` and by the tests |
| `quality.js`     | Quality rules and the gate: reads a profile's rules, checks a parsed answer against them, words the corrections — no `chrome.*` calls |
| `icons/bidbot-128.png` | The run notifications' icon |
| `pagecheck.js`   | Loaded first in every board's tab: tells a challenge page or a sign-in wall from results, without touching the page |
| `applylink.js`   | Loaded in every board's tab: finds a posting's Apply control and what it does (on the board, a link out, an email, or something only you can do: sign in, unlock, phone) |
| `applicant.js`   | Applicant details, stored answers and application preferences on a profile: reading, checking, the values never sent to OpenAI |
| `answers.js`     | The answer engine: the question bank, and each field's answer from details, stored answers, the master resume or the form's options |
| `applying.js`    | The application queue: finding the form, filling, the final check, modes, the breaker, submitting, receipts and Needs you — imported by `background.js` |
| `content-apply-kit.js` | Loaded in every frame of an application tab: reads the form, sets and reads back each widget, uploads files, presses a step or submit when told, reports sign-ins and other situations |
| `apply-greenhouse.js`, `apply-lever.js`, `apply-ashby.js`, `apply-workable.js`, `apply-teamtailor.js`, `apply-recruitee.js` | The site adapters, loaded after the kit on each site's hosts: what only that site knows (its closed and confirmation pages; Lever's location box; Ashby's autofill box and checkbox groups; where Teamtailor's and Recruitee's forms stand; Recruitee's video questions) |
| `test/fixtures/boards/` | Pages saved from the boards' own lists (and two CodeMind postings), trimmed to the cards and the links an adapter reads. `test/boards.test.mjs` runs each adapter on them in a real browser |
| `test/`          | Tests: `node test/<name>.test.mjs`. The worker tests load the real `background.js` against a simulated Chrome (`test/harness.mjs`); the panel tests drive the real panel in headless Chrome (`test/panel.mjs`). `test/live-ats.mjs` checks the adapters on live forms, by hand, without submitting |
| `sidepanel.html` | The panel shell — tab bar and the three panes |
| `sidepanel.css`  | Panel styling, light and dark |
| `sidepanel.js`   | Live rendering |
| `resume_temples/resume-template-DE-1.html` | Your resume, style `DE-1`: fixed half, plus the holes the model fills |
| `resume_temples/resume-template-sf1.html` | The same resume, style `SF-1` |
| `resume_temples/resume-template-sf2.html` | Style `SF-2`: blue headline and headings, "Company \| Role" in blue italics, dates before location |
| `resume_temples/resume-template-da1.html` | Style `DA-1`: classic serif, centred small-caps name and headings, a rule either side of each heading |
| `resume_temples/resume-template-fs1.html` | Style `FS-1` (FS-style-1): centred header with a labelled contact line, a double rule over each capitals heading, "Role \| Company" in navy |
| `resume_temples/resume-template-fs2.html` | Style `FS-2` (FS-style-2): all serif, centred capitals headings over a thin rule, "Company – Role \| dates" with the company in teal |
| `resume_temples/resume-template-eu1.html` | Style `EU-1`: graph-paper sheet, monospace captions with a filled square, keywords in bold; the EU templates' style |

## Load it

1. `chrome://extensions` → **Developer mode** on
2. **Load unpacked** → pick this folder
3. Sign in to jobright.ai in the same Chrome profile
4. Click the toolbar icon — the side panel opens on the right
5. **Start** to run, **Stop** to halt everything in flight

Chrome 116+ (`chrome.sidePanel.open`). There is no popup: the toolbar button
opens the panel directly via `openPanelOnActionClick`.

## Two things that make this page harder than it looks

**The list is virtualized.** `data-index` is the react-window signature: only
the visible slice of the list exists in the DOM at any moment, so a single
`querySelectorAll` sees ~10 cards, not the whole feed. With **Scroll the list
to load every card** ticked, `harvest()` scrolls the container so the rest
mount, and the observer streams them as they appear; the original scroll
position is restored afterwards.

The feed tab is **focused**, not opened in the background, on purpose — a
backgrounded tab throttles timers and may not mount offscreen rows at all,
which stalls the harvest.

**The cards render after load.** A `MutationObserver` watches for them rather
than scraping once at `document_idle`, which would come up empty. It keeps
watching after the harvest, so cards that appear later still stream in.

## How "live" works

The content script broadcasts each job with `chrome.runtime.sendMessage`, which
every extension page receives. The panel is a listener, so jobs land in it
directly — no polling, no round trip through storage. The service worker
listens to the same broadcast purely to persist jobs, which is what refills the
list when you close and reopen the panel.

## "Could not establish connection. Receiving end does not exist."

That error means `chrome.tabs.sendMessage` found no content script listening in
the target tab. Four separate causes are handled:

| Cause | Fix |
|-------|-----|
| Extension reloaded or updated while the tab was already open — the old script is dead, no new one is injected | `ensureContentScript()` pings, then injects with `chrome.scripting.executeScript` |
| SPA navigation: jobright.ai is Next.js, so reaching `/jobs/recommend` from another route is a `pushState`, which never triggers injection | Match the whole site, plus the same inject-on-demand path |
| Tab reached `status === "complete"` before the script registered its listener at `document_idle` | Ping/inject retried five times with a widening gap |
| Tab was on `www.jobright.ai`, outside the match patterns | `https://*.jobright.ai/*` in both `matches` and `host_permissions` |

`content.js` is guarded by `window.__jobrightFeedLoaded`, so re-injecting a tab
that already has it is a no-op rather than a second listener streaming every
job twice.

Related: `waitForComplete()` arms its listeners *before* reading `tab.status`,
so a tab that finishes loading between those two steps does not wait out the
full 30s timeout for an event that already fired.

## The visit queue

Jobs are visited **one at a time**, with a 700ms gap between them
(`DETAIL_GAP_MS` in `background.js`). This is someone's site being opened once
per job; a burst of parallel tabs would be both rude and, in practice, slower.

Each detail tab is **switched to**, not opened in the background
(`FOCUS_DETAIL_TABS` in `background.js`). Besides being what you see, this makes
the read more reliable: a backgrounded tab can defer rendering, so a page that
is never shown may never paint the block being waited for. The cost is that the
browser visibly walks through jobs while the queue drains — set the constant to
`false` to read them out of sight instead.

Detail tabs are created as the feed tab's **child** (`openerTabId`), so closing
one hands focus back to the recommendations list rather than to whatever tab
happened to sit next to it. The opener is optional: Chrome rejects it if the
feed tab has since closed or moved to another window, and the visit proceeds
fine without it.

The tab is closed in a `finally` either way. The spec only calls for closing it
on a LinkedIn origin, but a tab opened to be read has no reason to outlive the
read.

A LinkedIn job stays visible in the panel, struck through and dimmed, rather
than disappearing — so you can see the filter working instead of watching jobs
silently vanish. Untick **Open each job** to skip the whole pass; toggling it
mid-run takes effect immediately and empties the queue.

## Behaviour notes

- Jobs are deduplicated by link URL, falling back to title + company.
- The last 500 jobs persist in `chrome.storage.local`; the badge shows the
  count. **Clear** empties the list and re-emits whatever is still mounted.
- Signed out → no cards. The panel calls that out separately from a selector
  break, so you know which one you are looking at.

## ChatGPT setting

Opened with the **Settings** button on the Generate tab, under the **ChatGPT
setting** tab (next to **Resume style**); **← Back** returns to the feed.

Three settings — **API key**, **Model**, **Prompt** — and an explicit **Save**.

Nothing is written until you press it. Because there is no save-on-blur, an
edit sitting in a field would otherwise look exactly like a saved one, so the
form tracks what changed against what is stored:

- **Save** and **Revert** are disabled until something actually differs.
- An unsaved edit shows `● Unsaved changes`.
- Editing a field *back* to its stored value disables them again — it is a
  comparison, not a flag.
- **Revert** restores the stored values without writing anything.
- A failed save keeps your edit in the field and leaves **Save** enabled to
  retry, rather than dropping what you typed.

The key is trimmed on save, and the form is refilled from what the worker
actually stored, so what you see is what is held.

### The model list

The **Model** dropdown carries a few general-purpose models rather than making
you type an id. Every one of them supports JSON mode, which the resume builder
requires.

The list is a convenience, not a limit: **Custom…** reveals a text box for any
model id — a pinned snapshot like `gpt-4o-2024-11-20`, or anything released
after this build. A stored model the list does not carry loads into Custom…
automatically, so upgrading the extension never silently changes which model
you are paying for. Saving with Custom… selected and the box empty is refused
rather than storing a blank model.

### Test connection

**Test connection**, under Model, sends one fixed message straight to OpenAI —
`Hello, GPT. can you receive this message? if you received data, reply OK or
not reply NOT` — and shows exactly what came back beneath the button.

It reads the **API key** and **Model** fields as they currently stand, not the
saved profile, so a new key can be checked before **Save** — nothing here is
written to storage. No prompt, no master resume, no job description: this is
only a "does this key and model answer at all" check, not a rehearsal of a
real generation. A bad key, a bad model id, or no response inside 20s comes
back as `Failed: …` with OpenAI's own error message where there is one.

### Quality rules

Under the fixed summary, **Quality rules** say what a good answer must look
like — every field optional, blank switching its rule off:

- **Roles, one per line**, as `Title | Company | Location | Dates`, in the
  resume's order: the answer must list exactly these, unchanged (case, spacing
  and the kind of dash do not count).
- **Bullets per role**, such as `7/5/5/5/2`.
- **Skill lines**, and **Words per bullet, at least** (tags such as
  `<strong>` are not words).
- **Words never used**, such as `Led, Architected, Collaborated`, matched as
  whole words in any case in bullets and skill lines — "architecture" is
  fine.
- **Headline**, the second item of CONTACT.

Every answer is also checked for placeholders left in it (`{{…}}`, `[X%]`,
`[Company]`) and, when the profile has a fixed summary, for that summary in
the built document. **Save** refuses rules it cannot read and says why.

The EU templates ship the rules their prompts ask for: the five fixed roles,
7/5/5/5/2 bullets, six skill lines, at least 25 words per bullet, no "Led",
"Architected" or "Collaborated" in any tense, and the headline — "Senior
Software Engineer" or "Senior Data Engineer".

**Short bullets are lengthened first.** A model cannot count words as it
writes: asked for 25, it writes about 25, and its bullets get shorter role by
role. So when **Words per bullet, at least** is set, the bullets under it go
back to the same model in one small request of their own: each role that has
one, once, with all its bullets and the short ones marked, and nothing else
from the profile or the job. It asks for five to ten words over the floor
(30–35 for 25). Each rewrite is
used only if it reaches the floor, is not a run-on (at most twice the floor),
keeps every figure and every `<strong>` keyword of the original, adds no other
markup, no word from **Words never used** and no placeholder. What is still
short gets one more request. Then the resume is built and checked again.

- Any rewrite that fails its check leaves its bullet as it was. If the
  request fails, or its answer cannot be read, every short bullet stays as it
  was, and the row says why ("short bullets not lengthened: …").
- The job's row says how many bullets were lengthened, and names any kept as
  written with the reason.
- **Answer** in the row still shows the model's first answer. The saved resume
  has the rewrites.
- The request's tokens count with the answer's.

This happens in every run, Start, Manual and plans, before the steps below.

What happens to an answer that still breaks a rule depends on who is watching:

- **A plan run** writes it once more, the broken rules listed after the job
  description and master resume. If the second answer passes it is saved as
  usual and the history counts one regeneration; if it breaks a rule again it
  is saved **held** with the reasons, and stays pending on the dashboard until
  you approve it.
- **A run you started** (Start, or Manual) saves it as usual; its row lists
  each broken rule as a warning.

## Your API key

The key from **ChatGPT setting** is held in `chrome.storage.local`, which is
**not encrypted**. Anyone who can read this Chrome profile's directory can read
the key. That is true of any extension holding a credential, but it is worth
knowing before you paste in a key with a high spend limit — a scoped,
low-limit key is the right thing to use here.

It is sent only to `api.openai.com`, and only from the service worker, so it
never enters a page's JavaScript context.

## Scope

This reads your own logged-in recommendations in your own browser. Check
Jobright's terms before pointing it at anything beyond personal use.
