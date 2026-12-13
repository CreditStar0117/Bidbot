# bid-profiles Specification

## Purpose
Defines the applicant setup a run bids with — its region, the named profiles it can be saved as and loaded from, the built-in EU templates — and the check that keeps a profile from bidding on another region's board.

## Requirements

### Requirement: A profile has a region
The active profile SHALL have a region, `US` or `EU`, editable under Settings → Profile. A profile stored before regions existed SHALL read as `US`.

#### Scenario: Existing profile after upgrade
- **WHEN** the extension is updated and a profile saved by the previous version is loaded
- **THEN** its region is `US` and every other field is unchanged

### Requirement: Start refuses a board from another region
Start SHALL refuse to run when the picked board's region differs from the active profile's region, naming both and how to fix it, and SHALL open no tab. Manual mode SHALL NOT be checked.

#### Scenario: US profile on an EU board
- **WHEN** the active profile's region is `US` and Start is pressed with eJobs picked
- **THEN** no tab opens and the status reads an error naming the US profile, the EU board, and Settings → Profile

#### Scenario: Matching region
- **WHEN** the active profile's region is `EU` and Start is pressed with Hipo picked
- **THEN** the run starts

### Requirement: Profiles can be saved under a name
Settings → Profile SHALL let the user save the current form as a named profile. Saving SHALL also make it the active profile. A name already saved SHALL be replaced. The OpenAI API key SHALL NOT be stored in a named profile.

#### Scenario: Save as
- **WHEN** the user types "EU · Full stack – Andrei" and presses Save as
- **THEN** the name appears under Your profiles, the form is saved as the active profile, and the stored named profile holds no API key

### Requirement: Saved profiles and templates can be loaded
Loading a saved profile or a built-in template SHALL fill every Settings field it holds, keep the API key that is already typed, and leave the change unsaved until Save is pressed, so Revert can undo it.

#### Scenario: Load a template
- **WHEN** the user picks the template "EU · Data engineer" and presses Load
- **THEN** the prompt, master resume, fixed summary, style EU-1, region EU and country Romania are filled in, the API key field is unchanged, and the status says the changes are unsaved

### Requirement: Saved profiles can be deleted
The user SHALL be able to delete a saved profile; built-in templates SHALL NOT be deletable. Deleting SHALL NOT change the active profile.

#### Scenario: Delete
- **WHEN** the user deletes a saved profile
- **THEN** it disappears from the list and the active profile is unchanged

#### Scenario: Template cannot be deleted
- **WHEN** a template is selected
- **THEN** Delete is disabled

### Requirement: Built-in EU templates
The extension SHALL ship two templates, "EU · Full stack" (software, frontend, backend and full-stack roles) and "EU · Data engineer", each with region `EU`, country `Romania`, style `EU-1`, its own prompt, the shared EU master resume and the EU fixed summary. Their prompts SHALL ask for the answer shape the builder reads, and the master resume SHALL hold `{{FULL_NAME}}`, `{{EMAIL}}`, `{{PHONE}}` and `{{LINKEDIN_URL}}` placeholders for the applicant's contact details.

#### Scenario: Template answer shape
- **WHEN** either template's prompt is sent
- **THEN** it asks for `const resume = {CONTACT, SUMMARY, SKILLS, EXPERIENCE, CERTIFICATIONS, EDUCATION}` and `const coverletter`
