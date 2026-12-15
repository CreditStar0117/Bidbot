# Spec Delta

## ADDED Requirements

### Requirement: A profile can carry quality rules
A profile SHALL be able to hold quality rules for its answers: the fixed list of roles with titles and dates, bullets per role, number of skill lines, minimum words per bullet, banned words, and a fixed headline. The EU templates SHALL ship rules matching their prompts.

#### Scenario: EU template rules
- **WHEN** "EU · Full stack" is loaded
- **THEN** its rules require five roles with unchanged titles and dates, 7/5/5/5/2 bullets, six skill lines, at least 25 words per bullet, and none of "Led", "Architected" or "Collaborated"

### Requirement: Unattended answers pass the gate before saving
In a scheduled run, every parsed answer SHALL be checked against its profile's quality rules, and SHALL also be checked for placeholders and for the fixed summary, before it is saved. An answer that passes SHALL be saved as today.

#### Scenario: Clean answer
- **WHEN** a scheduled job's answer meets every rule of its profile
- **THEN** it is saved without a hold

### Requirement: Short bullets are lengthened before the gate
When a profile sets a minimum number of words per bullet, the bullets under it SHALL be sent to the model on their own, each with its role and the role's other bullets, to be lengthened; bullets still short SHALL be sent once more. The resume SHALL then be built and checked again. This SHALL apply to scheduled and attended runs alike. If the request fails, the bullets SHALL stay as they were and the job SHALL say why.

#### Scenario: Short bullets fixed without a regeneration
- **WHEN** a scheduled job's answer has a bullet of 9 words under a 25-word minimum, and its rewrite passes its check
- **THEN** the rewrite is saved, the job is saved without a hold, and no regeneration is counted

#### Scenario: The request fails
- **WHEN** the lengthen request answers with an error
- **THEN** the answer is saved as it came, its short bullets are listed by the gate, and the job's row says the bullets were not lengthened and why

### Requirement: A rewrite replaces its bullet only when it passes its check
A rewrite SHALL replace its bullet only if it reaches the minimum, is at most twice the minimum, keeps every figure and every `<strong>` keyword of the original, and adds no other markup, no banned word and no placeholder.

#### Scenario: A rewrite drops a keyword
- **WHEN** a bullet's rewrite leaves out a `<strong>` keyword of the original
- **THEN** that bullet is sent once more, and kept as it was if the second rewrite fails its check too

### Requirement: A failing answer is regenerated once, then held
An answer failing the gate SHALL be regenerated once, with the failures listed after the job description and master resume; the prompt SHALL be sent unchanged. If the second answer also fails, the job SHALL be saved held for review with the failures as reasons, and SHALL stay pending even when its country tab is Automatic.

#### Scenario: Fails twice
- **WHEN** both answers for a job give Deloitte four bullets instead of five
- **THEN** the job is saved as pending, the dashboard shows "Deloitte: 4 bullets, expected 5", and it is not filed until approved

#### Scenario: Fixed on retry
- **WHEN** the first answer has a bullet starting with "Led" and the second answer has none
- **THEN** the second answer is saved without a hold and the history counts one regeneration

### Requirement: Attended runs show gate findings without holding
In a run started from the panel, gate failures SHALL be shown as warnings on the job and SHALL NOT trigger a regeneration or a hold.

#### Scenario: Watching a manual run
- **WHEN** a manual run's answer has a skill section of five lines where six are required
- **THEN** the job is saved as today and its row warns about the skill lines
