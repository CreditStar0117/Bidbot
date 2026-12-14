# remote-only-jobs Specification

## Purpose
Keeps every Auto run to remote jobs: boards are searched for remote work where they allow it, and a job that its card or posting shows to be hybrid or on-site is dropped before a resume is written for it.

## Requirements

### Requirement: Boards are searched for remote jobs
Each board whose search can be limited to remote work SHALL be searched that way: Dice with `filters.workplaceTypes=Remote`, Glassdoor with `remoteWorkType=1`, Built In through `/jobs/remote`, eJobs through `/locuri-de-munca/remote/<title>`, Hipo through `/cautajobfiltre/Toate-Domeniile/Toate-Orasele/Remote/<title>`, RemJobs with `workplace=remote`, and FirstEngineer with `remote=remote`. Greenhouse SHALL keep a job only when its location says remote and names no hybrid or on-site arrangement.

#### Scenario: RemJobs results
- **WHEN** a RemJobs run reads results for "data engineer"
- **THEN** every API request carries `region=europe` and `workplace=remote`

#### Scenario: Greenhouse location
- **WHEN** a Greenhouse board lists the same matching title at "Remote - US", "Remote or Hybrid - New York" and "New York, NY"
- **THEN** only the "Remote - US" job is streamed

### Requirement: A card that says hybrid or on-site is dropped
Every streamed job SHALL carry the work-type labels its card shows. Before the duplicate check, the worker SHALL drop a job whose labels, title or location say hybrid or on-site: it is not stored, listed, checked with the collector, claimed or opened, and it is counted as not remote.

#### Scenario: Built In mixed labels
- **WHEN** Built In's remote search streams cards labelled "Remote", "Remote or Hybrid" and "In-Office or Remote"
- **THEN** only the "Remote" card is listed, and the queue line counts two not remote

#### Scenario: Title says hybrid
- **WHEN** a card titled "Data Engineer (Hybrid)" arrives with no label
- **THEN** it is dropped as hybrid

#### Scenario: Technology words are not work types
- **WHEN** a card titled "Hybrid Cloud Engineer" arrives labelled "Remote"
- **THEN** it is kept

#### Scenario: A board without a remote search
- **WHEN** DevJob's feed yields matching jobs whose workplace is "remote", "hybrid" and "office"
- **THEN** only the remote job is listed

### Requirement: A posting that says hybrid or on-site is not written for
After a job's posting is read, the worker SHALL judge it again from the posting's own work-type field, its `JobPosting` structured data and what its description requires. A job judged hybrid or on-site SHALL NOT be sent to OpenAI or saved, its company claim SHALL be released, and its row SHALL say it was skipped as not remote and what said so.

#### Scenario: Office days in the description
- **WHEN** a posting labelled remote says "This is a hybrid role: 3 days a week in the office"
- **THEN** no resume is generated, nothing is saved, and the row reads "Not remote · hybrid per the description — “3 days a week in the office” · skipped"

#### Scenario: The posting's work-type field
- **WHEN** an eJobs posting's "Mod de lucru" is "Hibrid"
- **THEN** the job is skipped as not remote

#### Scenario: Incidental mentions
- **WHEN** a remote posting mentions "hybrid cloud experience" or "occasional on-site visits"
- **THEN** the job is generated for and saved as usual

### Requirement: Offering remote beside hybrid or office is not remote
A work-type label that names hybrid or office work beside remote ("Remote or Hybrid", "In-Office or Remote") SHALL count as not remote. A place named beside remote ("Remote or New York") SHALL NOT.

#### Scenario: Dice place line
- **WHEN** a Dice card's place line reads "Remote or New York, New York"
- **THEN** the card is kept

### Requirement: A job nothing speaks for is kept
A job whose card and posting say nothing about where the work is done SHALL be kept, since it came from a remote search or a board that labels every card.

#### Scenario: No labels
- **WHEN** an eJobs card from the remote list carries no work type and its posting has no "Mod de lucru" row or office requirement
- **THEN** the job is generated for as usual
