# Spec Delta

## ADDED Requirements

### Requirement: Routing rules choose a profile by job title
A region SHALL have an ordered list of routing rules, each a set of title words and a saved profile, plus a fallback profile. In a "route by title" step, each job SHALL use the profile of the first rule whose words match its title by the board title rule, else the fallback.

#### Scenario: Data title routed
- **WHEN** a step routes by title and a job is titled "Senior Big Data Engineer"
- **THEN** its resume is generated with "EU · Data engineer"

#### Scenario: No rule matches
- **WHEN** a job titled "Backend Developer (Go)" matches no rule
- **THEN** its resume is generated with the fallback profile

### Requirement: A routed job is handled entirely by its profile
For a routed job, the duplicate check's applicant, the prompt, master resume, fixed summary and resume style used to generate, the country tab it is saved under, and the applicant details, stored answers and application preferences used to apply SHALL all come from the routed profile. The history SHALL show which profile each job used.

#### Scenario: Country tab follows the route
- **WHEN** a job is routed to a profile whose country is "Romania"
- **THEN** it is saved under the Romania tab, checked for duplicates against that profile's applicant, and applied to with that profile's details and answers

### Requirement: Routing stays within one region
A routing rule SHALL only name profiles of its own region, and saving a rule that names a profile of the other region SHALL be refused.

#### Scenario: Cross-region rule
- **WHEN** an EU routing rule is set to a US profile
- **THEN** the rule is not saved and the message names both regions

### Requirement: The EU templates ship default routing
Loading an EU template SHALL offer default EU rules: "data engineer", "big data", "etl", "data platform" and "analytics engineer" route to "EU · Data engineer", and the fallback is "EU · Full stack". This SHALL apply only once both profiles are saved under those names.

#### Scenario: Defaults after saving both templates
- **WHEN** both EU templates have been saved as profiles and EU routing is opened
- **THEN** the default rules are listed and can be edited or removed
