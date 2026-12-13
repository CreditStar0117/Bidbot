# resume-composition Specification

## Purpose
Covers how a generated answer becomes the stored resume beyond the existing template filling: a summary the profile pins word for word, refusing to generate from unfilled placeholders, and rendering the model's bold emphasis safely.

## Requirements

### Requirement: A fixed summary replaces the model's summary
When the active profile has a non-blank fixed summary, the built resume SHALL show it exactly as stored, whatever summary the model returned. With it blank, the model's summary SHALL be used as before.

#### Scenario: Fixed summary set
- **WHEN** the profile's fixed summary is "Choose a job you love…" and the model returns a different SUMMARY
- **THEN** the resume's summary paragraph reads "Choose a job you love…" and the panel's Summary field shows the same text

#### Scenario: Fixed summary blank
- **WHEN** the profile has no fixed summary
- **THEN** the model's SUMMARY is used

### Requirement: Unfilled placeholders block generation
Generation SHALL be refused before any OpenAI request when the master resume or the fixed summary contains a `{{NAME}}`-style placeholder (two braces, capitals, digits or underscores), with an error naming the placeholders found. Nothing SHALL be saved for that job.

#### Scenario: Template loaded but not filled in
- **WHEN** the master resume still contains `{{FULL_NAME}}` and a job reaches generation
- **THEN** no request goes to OpenAI and the job row reads "No resume: the master resume still has {{FULL_NAME}} …" and "Not sent"

### Requirement: Bold emphasis renders as bold
In bullets and the summary, `<strong>…</strong>`, `<b>…</b>` and `**…**` from the model SHALL render as bold text. Unclosed emphasis SHALL be closed at the end of its text, and a closing tag with nothing open SHALL stay as visible text. Every other tag or `<`/`>` SHALL stay escaped as text.

#### Scenario: Highlighted keyword
- **WHEN** a bullet reads `Built <strong>Kafka</strong> consumers`
- **THEN** the stored resume holds `Built <strong>Kafka</strong> consumers` with "Kafka" bold

#### Scenario: Anything else stays escaped
- **WHEN** a bullet reads `<strong onclick="x">a</strong><script>b</script>`
- **THEN** none of it becomes markup: the stored text shows the tags literally

#### Scenario: Markdown skill label
- **WHEN** a SKILLS line reads `**Languages & Frameworks:** Java, Kotlin`
- **THEN** the label is "Languages & Frameworks" without asterisks

### Requirement: EU-1 prints emphasis bold
The EU-1 template SHALL style `strong` and `b` bold so emphasis is bold both in the browser and in the backend's PDF.

#### Scenario: PDF of an EU-1 resume
- **WHEN** an EU-1 resume with `<strong>` in a bullet is rendered to PDF by the backend
- **THEN** the emphasised words are set in the bold face

### Requirement: Generated-content rules do not style the element
The backend's PDF and .docx renderers SHALL ignore stylesheet rules whose selector targets a pseudo-element (`::before`, `::after`, `::marker`, or the legacy single-colon `:before`, `:after`, `:first-line`, `:first-letter`), so that such a rule's declarations are never applied to the element it hangs off.

#### Scenario: EU-1 section caption
- **WHEN** an EU-1 resume, whose `h2.section::before` draws a filled square, is rendered to PDF
- **THEN** the caption text is drawn in its own colour on no background

#### Scenario: Bullet marker styling
- **WHEN** a template sets `color` or `background` on `ul li::before`
- **THEN** the bullet text keeps the `li`'s own colour and no background, and the renderer's bullet glyph is still drawn
