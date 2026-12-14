# eu-job-boards Specification

## Purpose
Lets an Auto run collect jobs from European job boards so the applicant can bid on EU roles with the same duplicate filter, visit, generation and save pipeline used for US boards.

## Requirements

### Requirement: EU boards are selectable in Auto mode
The job board picker SHALL offer BestJobs, DevJob, eJobs, Hipo, RemJobs and FirstEngineer as fetchable boards, grouped under a Europe heading, with the existing boards grouped under a United States heading. Each EU board SHALL show the search title field.

#### Scenario: Picking an EU board
- **WHEN** the user picks "eJobs" in the job board picker
- **THEN** Start is enabled and the search title field is shown

#### Scenario: Boards are grouped by region
- **WHEN** the user opens the job board picker
- **THEN** the six EU boards appear under "Europe" and Jobright, Dice, Glassdoor, Built In, Jobgether, Himalayas, Greenhouse and Monster appear under "United States"

### Requirement: Each EU board opens its own search for the typed title
Start SHALL open (or reuse and redirect) a tab on the board's search for the typed title, limited to remote jobs where the board's search allows it; a blank title SHALL fall back to the default search title.

#### Scenario: Search URLs
- **WHEN** a run starts with title "full stack developer"
- **THEN** the opened tab is, per board: BestJobs `https://www.bestjobs.eu/en/jobs-in-romania?keyword=full+stack+developer`; DevJob `https://devjob.ro/`; eJobs `https://www.ejobs.ro/locuri-de-munca/remote/full-stack-developer`; Hipo `https://www.hipo.ro/locuri-de-munca/cautajobfiltre/Toate-Domeniile/Toate-Orasele/Remote/full-stack-developer`; RemJobs `https://www.remjobs.works/?q=full+stack+developer&region=europe&workplace=remote`; FirstEngineer `https://firstengineer.work/jobs?q=full+stack+developer&remote=remote`

### Requirement: Only titles matching the search are kept
An EU board SHALL stream a card only when its title holds the search words in order, each a whole word, with at most one other word between two of them, the last allowed to run on — the rule the Greenhouse and Himalayas boards already use.

#### Scenario: Loose site results are filtered
- **WHEN** the search is "data engineer" and the board lists "Senior Data Engineer", "Data Engineering Lead" and "Data Center Technician"
- **THEN** the first two are streamed and "Data Center Technician" is not

### Requirement: EU boards page until the run is full
An EU board SHALL keep reading further result pages until 50 jobs have been accepted by the duplicate filter, the results end, a page brings nothing new, 400 candidates have been seen, or 20 pages have been read. With "Scroll the list to load every card" off it SHALL read only the first page.

#### Scenario: More pages are read while short
- **WHEN** the first page yields 10 accepted jobs and a next page exists
- **THEN** the next page is read and its matching cards are streamed

#### Scenario: Auto-scroll off
- **WHEN** a run starts with auto-scroll unticked
- **THEN** only the first results page is read

### Requirement: Streamed EU jobs carry their board and region
Every job an EU board streams SHALL carry its board key as `source`, its region `EU`, the title, the company (or none), and an absolute link to the posting on that board.

#### Scenario: A streamed card
- **WHEN** Hipo streams a card
- **THEN** the job has `source: "hipo"`, `region: "EU"` and an `https://www.hipo.ro/...` link

### Requirement: An EU posting's description is read from its page
When a job is visited, the board's script SHALL read the description from the posting's own description block; failing that, from the page's `JobPosting` structured data or embedded page data; failing that, from the page's densest text block. A description found by a fallback SHALL be flagged as such.

#### Scenario: Primary block present
- **WHEN** an eJobs posting page has its description block
- **THEN** that block's text is the description and no drift is flagged

#### Scenario: Primary block missing
- **WHEN** a FirstEngineer page has no description block but has `JobPosting` structured data
- **THEN** the structured description is used and the panel flags the drift

#### Scenario: Nothing readable
- **WHEN** no fallback finds at least 200 characters of text
- **THEN** the reading reports no description and the job is not generated for

### Requirement: EU board failures do not stop the run
A results page or API that cannot be read SHALL end that board's paging, keeping what was already streamed, rather than failing the run.

#### Scenario: A page request fails
- **WHEN** page 3 of a Hipo search returns an error
- **THEN** jobs from pages 1 and 2 stay in the list and the run continues with the visit queue
