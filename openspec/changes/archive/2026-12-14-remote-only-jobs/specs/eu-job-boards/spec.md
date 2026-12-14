# Spec Delta

## MODIFIED Requirements

### Requirement: Each EU board opens its own search for the typed title
Start SHALL open (or reuse and redirect) a tab on the board's search for the typed title, limited to remote jobs where the board's search allows it; a blank title SHALL fall back to the default search title.

#### Scenario: Search URLs
- **WHEN** a run starts with title "full stack developer"
- **THEN** the opened tab is, per board: BestJobs `https://www.bestjobs.eu/en/jobs-in-romania?keyword=full+stack+developer`; DevJob `https://devjob.ro/`; eJobs `https://www.ejobs.ro/locuri-de-munca/remote/full-stack-developer`; Hipo `https://www.hipo.ro/locuri-de-munca/cautajobfiltre/Toate-Domeniile/Toate-Orasele/Remote/full-stack-developer`; RemJobs `https://www.remjobs.works/?q=full+stack+developer&region=europe&workplace=remote`; FirstEngineer `https://firstengineer.work/jobs?q=full+stack+developer&remote=remote`
