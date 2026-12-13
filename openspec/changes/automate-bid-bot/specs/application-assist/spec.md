# Spec Delta

## Purpose

Helps a person apply to a job BidBot has saved: it fills the application form from the profile's applicant details and stored answers, attaches that job's resume and cover letter, and records the application. The person always submits.

## ADDED Requirements

### Requirement: The Job bid pane lists jobs to apply to
The Job bid pane SHALL list the saved jobs whose application status is "none", newest first, each with company, title, country tab and an Apply button.

#### Scenario: After a morning run
- **WHEN** the morning plan saved 31 jobs and none has been applied to
- **THEN** the pane lists those 31 jobs

### Requirement: A profile holds applicant details and stored answers
A profile SHALL hold applicant details (name, email, phone, LinkedIn, location, work authorisation, notice period, salary expectation, relocation) and stored answers (question text and answer). These SHALL stay in the extension and SHALL NOT be sent to OpenAI or the backend.

#### Scenario: Answer remembered
- **WHEN** the user answers a required question the filler did not know and chooses to remember it
- **THEN** the next form asking the same question is filled with that answer

### Requirement: Apply fills recognised fields and attaches the documents
Apply SHALL open the job's application page. On an application host BidBot supports, it SHALL fill every field it recognises by label or name from the job's profile, and SHALL attach that job's resume and cover-letter PDFs. It SHALL list every required field left empty.

#### Scenario: Supported host
- **WHEN** Apply is pressed for a job whose application form is on a supported host
- **THEN** name, email, phone and LinkedIn are filled, the resume and cover letter are attached, and the pane lists the required questions still empty

#### Scenario: Unsupported host
- **WHEN** the application page is on a host BidBot has no filler for
- **THEN** the page is opened, nothing is filled, and the pane offers the resume and cover-letter files to attach by hand

### Requirement: BidBot never submits an application
BidBot SHALL NOT press a form's submit control, and SHALL NOT complete a CAPTCHA or bot check on an application page. Submitting SHALL always be done by the person.

#### Scenario: Form fully filled
- **WHEN** every field of a form is filled and both files are attached
- **THEN** the form is left unsubmitted, with the pane saying it is ready to review and submit

### Requirement: An application is recorded
After the person submits, the job SHALL be marked applied, either from Mark applied in the pane or when the filler sees the host's confirmation page. This SHALL set the record's application status to "applied" so every dashboard shows it.

#### Scenario: Confirmation seen
- **WHEN** the host shows its application-received page after the person submits
- **THEN** the job leaves the pane's list and the dashboard shows it as applied
