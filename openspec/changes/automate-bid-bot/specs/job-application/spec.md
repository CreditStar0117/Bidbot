# Spec Delta

## Purpose

Applies to a saved job end to end: finds the application form, fills every field from the profile and its answer sources, uploads the job's documents, submits according to the site's mode, hands the steps a machine must not take to the person, and records every application with a receipt.

## ADDED Requirements

### Requirement: Saved jobs are applied to in the same pipeline
A job SHALL be applied to after its resume is saved: by a plan step with applying on, or by Apply in the Job bid pane. Applications SHALL run one at a time, with the profile the job was generated with. A resume held for review SHALL NOT be applied with until it is approved.

#### Scenario: Scheduled step with applying on
- **WHEN** a plan step with applying on saves a job whose resume passed the quality gate
- **THEN** BidBot opens that job's application and applies to it without anyone pressing a button

#### Scenario: Held resume
- **WHEN** a job's resume was saved held for review
- **THEN** it is not applied to, and becomes eligible once it is approved in the dashboard

### Requirement: The application form is found from the posting
BidBot SHALL reach the application form from the job's posting: the board's own Apply, an external employer or ATS page, including links that open a new tab or redirect, and forms embedded in a frame. A posting whose only way to apply is by email SHALL go to Needs you with the address and the documents ready.

#### Scenario: Board links to an ATS
- **WHEN** a RemJobs posting's Apply leads to a Greenhouse form in a new tab
- **THEN** BidBot continues in that tab with the Greenhouse adapter

#### Scenario: Posting closed
- **WHEN** the posting says it no longer accepts applications
- **THEN** nothing is filled, and the record's application is marked cancelled with the reason "closed"

#### Scenario: Apply by email
- **WHEN** a Hipo posting says to send the CV to an email address
- **THEN** the job is listed under Needs you with the address, a drafted message and the resume and cover letter

### Requirement: A profile holds applicant details, stored answers and application preferences
A profile SHALL hold:
- applicant details: name parts, email, phone with country code, address, LinkedIn, GitHub, portfolio, work authorisation and sponsorship per country, notice period, earliest start, salary expectation with currency, relocation, work-mode preference, languages with levels, and diversity answers (default: decline);
- stored answers;
- application preferences.

#### Scenario: Region-specific authorisation
- **WHEN** an EU profile says "authorised to work in the EU: yes" and a US profile says "requires sponsorship in the US: yes"
- **THEN** each answers its own region's forms from its own values

### Requirement: Applicant details stay local
Applicant details and stored answers SHALL NOT be sent to OpenAI. They SHALL be sent only to the application form being filled and, as part of that application's receipt, to the local backend.

#### Scenario: Generating an open answer
- **WHEN** BidBot generates an answer to an open question
- **THEN** the request carries the question, the job description and the tailored resume, and none of the applicant details or stored answers

### Requirement: Every field type is filled the way the page expects
BidBot SHALL fill text and textarea fields, native and custom selects and comboboxes, radio groups, checkboxes, date fields, phone fields with country pickers, and location autocompletes, raising the events the page listens for. It SHALL read each field back and treat a value the page did not keep as unfilled.

#### Scenario: Custom dropdown
- **WHEN** a form asks "Years of experience" in a searchable dropdown with options "0-2", "3-5", "6-10", "10+"
- **THEN** BidBot opens it, chooses "10+" for twelve years of experience, and the page shows "10+" as selected

### Requirement: Multi-step forms are walked through
On a multi-step form BidBot SHALL fill each step, check it shows no validation error, and press that step's Next or Continue control, until the final review or submit step. A site's "fill from resume" step SHALL run before BidBot's own filling, so it cannot overwrite what BidBot entered.

#### Scenario: Wizard with a resume-parse step
- **WHEN** a form's first step uploads the resume and pre-fills later steps from it
- **THEN** BidBot uploads the resume first, then corrects every pre-filled field from the profile on each following step

### Requirement: Answers come from a fixed order of sources
Each question SHALL be answered from the first source that can answer it, in this order: applicant details, stored answers, facts derived from the master resume, matching to the form's own options, and for open questions only, a generated answer. Questions SHALL be recognised in English, Romanian and the form's language.

#### Scenario: Derived fact
- **WHEN** a form asks "How many years have you worked with Apache Kafka?" and no stored answer exists
- **THEN** the answer is derived from the master resume's roles that list Kafka

#### Scenario: Romanian question
- **WHEN** a form asks "Aveți drept de muncă în UE?"
- **THEN** it is recognised as work authorisation in the EU and answered from the profile

### Requirement: Eligibility, legal and diversity questions are never generated
Questions about work authorisation, sponsorship, criminal record, non-compete, age, diversity or disability SHALL be answered only from applicant details or stored answers, never generated or guessed. An attestation that the application is true SHALL be ticked only when the profile allows it.

#### Scenario: Unanswered eligibility question
- **WHEN** a required question asks about security clearance and the profile has no answer for it
- **THEN** BidBot does not guess, and the job goes to Needs you with that question

### Requirement: Open questions get grounded generated answers
An open question such as "Why do you want to join us?" SHALL be answered from the job description, the tailored resume and the master resume, within the field's length limit. The answer SHALL be marked generated in the receipt, and SHALL be used in automatic mode only when the profile allows generated answers.

#### Scenario: Character limit
- **WHEN** an open question allows 500 characters
- **THEN** the generated answer is at most 500 characters and states nothing that is not in the resumes or the job description

### Requirement: The job's documents are uploaded
BidBot SHALL upload the record's resume, and its cover letter where the form takes one, as files: PDF, or Word where only Word is accepted. A cover letter asked for as a text field SHALL be pasted as text. Uploads through drop zones SHALL be supported, and an upload the page does not accept SHALL count as unfilled.

#### Scenario: Cover letter as text
- **WHEN** a form has a "Cover letter" textarea and no file field for it
- **THEN** the record's cover letter text is pasted into the textarea

### Requirement: Each site has a submit mode
Each application site SHALL have one mode: automatic (BidBot submits when every check passes), supervised (BidBot fills; the person presses Approve in the panel and BidBot submits), or assist (BidBot fills and stops). A site with a new adapter SHALL start in automatic; a host with no adapter SHALL be filled by the generic engine in supervised. The person SHALL be able to change any site's mode.

#### Scenario: Supervised site
- **WHEN** a form on a supervised site is completely filled
- **THEN** it waits in the Job bid pane with Approve, and is submitted only when Approve is pressed

### Requirement: Automatic submission only when every check passes
In automatic mode, BidBot SHALL submit only when every required field holds an answer from an allowed source, the page shows no validation error or challenge, the resume is not held, the job has not been applied to, and the daily cap is not reached. Otherwise the job SHALL go to Needs you with each failed check.

#### Scenario: One required field unanswered
- **WHEN** everything is filled except a required "Expected start date" the profile has no value for
- **THEN** the form is not submitted and the job is listed under Needs you with that field named

### Requirement: Steps a machine must not take go to the person
A sign-in or account creation, a CAPTCHA or bot check, a verification code, a persisting validation error, an unknown required question, an assessment or video step, or a posting where no application form is found SHALL put the job under Needs you with its reason and the tab kept open. After a sign-in, BidBot SHALL continue that job and reuse the session for that site.

#### Scenario: Workday sign-in
- **WHEN** a Workday application asks to sign in
- **THEN** the job is listed under Needs you as "sign-in required"; once the person has signed in and pressed Continue, BidBot fills and submits, and later jobs on that tenant use the same session

### Requirement: Challenges, accounts and codes are never automated
BidBot SHALL NOT solve, bypass or hand off to a third party any CAPTCHA or bot check, SHALL NOT create accounts, and SHALL NOT read email or SMS verification codes.

#### Scenario: CAPTCHA before submit
- **WHEN** a CAPTCHA appears on pressing submit
- **THEN** BidBot stops, and the job waits under Needs you with the tab open for the person to complete it

### Requirement: A job is never applied to twice
Before starting, BidBot SHALL check that the job's record has no application. A site message that the person has already applied SHALL mark the record applied without submitting. One record SHALL never be submitted twice, even across worker restarts.

#### Scenario: Applied by hand earlier
- **WHEN** a Lever form says "You have already applied to this position"
- **THEN** nothing is submitted and the record is marked applied, by the person

### Requirement: Every submitted application is confirmed and recorded
After submitting, BidBot SHALL wait for the site's confirmation. On confirmation it SHALL mark the record applied by BidBot and store a receipt: site, URL, time, mode, every field with its answer and source, files sent, and a screenshot. Without confirmation, the job SHALL go to Needs you as "not confirmed".

#### Scenario: Confirmation page
- **WHEN** the site shows "Thank you for applying" after submit
- **THEN** the record shows applied by BidBot, with its receipt viewable in the dashboard

### Requirement: A failing site drops to supervised
After three consecutive applications on one site fail for the engine's own reasons (a value the page did not keep, a validation error that would not clear, no submit control found, or no confirmation), that site SHALL change from automatic to supervised, and the person SHALL be notified. Sign-ins, challenges and unanswered questions SHALL NOT count.

#### Scenario: Site markup changed
- **WHEN** three Teamtailor applications in a row cannot find the submit button
- **THEN** Teamtailor switches to supervised and a notification says so

### Requirement: Applications are capped and paced
Applications SHALL stop for an applicant at a daily cap (default 40, editable), run one at a time, and wait at least one minute between submissions. Consent checkboxes required to process an application SHALL be ticked; optional marketing or talent-pool consents SHALL be left unticked unless the profile allows them.

#### Scenario: Cap reached
- **WHEN** the 40th application of the day is submitted
- **THEN** later saved jobs wait for the next day, and the run history says the application cap was reached
