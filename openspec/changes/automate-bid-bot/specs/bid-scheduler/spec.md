# Spec Delta

## Purpose

Defines bid plans — ordered steps of board, search titles, profile and whether to apply — the schedule that starts them without anyone at the panel, and the caps that bound what a plan may collect.

## ADDED Requirements

### Requirement: A bid plan is an ordered list of steps
A plan SHALL have a name, an enabled flag and an ordered list of steps. Each step SHALL name one board, one or more search titles, either one saved profile or "route by title", a cap on new jobs (at most 50), and an Apply switch (on for a new step). Plans SHALL be created, edited and deleted under Settings → Automation.

#### Scenario: One step covers a role family
- **WHEN** a step names eJobs with the titles "software engineer", "frontend engineer", "backend engineer" and "full stack engineer"
- **THEN** running the step searches eJobs for each title in turn

### Requirement: A plan is checked when it is saved
Saving a plan SHALL be refused, naming the step, when a step's board has no content script, when its profile (or any profile its routing can choose) has a different region from its board, or when a named profile does not exist.

#### Scenario: Region mismatch caught early
- **WHEN** a step pairs Dice with the profile "EU · Full stack"
- **THEN** the plan is not saved and the message names that step, the board's region and the profile's region

### Requirement: Steps run one after another through the normal run
Running a plan SHALL run each (step, title) pair in order as an ordinary run: the same duplicate filter, visits, generation and save as a run started from the panel. A pair SHALL start only when the previous pair's stream has ended and its visit queue is empty. A card already read in an earlier title of the same step SHALL NOT be read again.

#### Scenario: Same posting under two titles
- **WHEN** a posting titled "Senior Full Stack Software Engineer" is found while searching "software engineer" and again while searching "full stack engineer"
- **THEN** it is visited and generated once

### Requirement: A step can apply to the jobs it saves
When a step's Apply switch is on, each job it saves with a resume that is not held SHALL join the plan's application queue as soon as it is saved. The queue SHALL be worked one job at a time, in its own tab, while later pairs keep collecting and generating. The plan SHALL end only when both its pairs and its application queue are done.

#### Scenario: Apply on
- **WHEN** a step with Apply on saves 12 jobs, 2 of them held for review
- **THEN** the 10 others are applied to during the plan, and the 2 held jobs wait for approval

#### Scenario: Apply off
- **WHEN** a step with Apply off saves jobs
- **THEN** they are saved with resumes only, and can be applied to later from the Job bid pane

### Requirement: A plan can be started by hand
Each plan SHALL have a Run now control under Settings → Automation that runs it immediately, subject to the same one-run-at-a-time rule as a scheduled start.

#### Scenario: Trying a new plan
- **WHEN** Run now is pressed on a plan while no run is active
- **THEN** the plan runs from its first step, and its history entry is marked as started by hand

### Requirement: Plans run on a schedule
An enabled plan SHALL start at each of its configured times on its configured days, in local time, whether or not the side panel is open. The Generate pane SHALL show the next scheduled start.

#### Scenario: Panel closed
- **WHEN** the morning slot of an enabled plan arrives with Chrome open and the side panel closed
- **THEN** the plan runs and its jobs are saved as if Start had been pressed

### Requirement: Busy and missed slots are recorded, not stacked
A slot that arrives while any run is active SHALL be skipped. A slot missed because Chrome was closed or asleep SHALL run if Chrome returns within the grace window (default 2 hours) and SHALL otherwise be skipped. Every skip SHALL be recorded in the run history with its reason.

#### Scenario: Manual run in progress
- **WHEN** a scheduled slot arrives during a run started from the panel
- **THEN** the plan does not start and the history shows the slot as skipped because a run was active

#### Scenario: Laptop asleep past the window
- **WHEN** the machine wakes 3 hours after a slot
- **THEN** that slot does not run and the history shows it as missed

### Requirement: Stop ends the whole plan
Stop in the panel during a plan SHALL end the current pair and SHALL NOT start the remaining pairs of that slot. A pause switch under Settings → Automation SHALL stop all scheduled starts until it is switched back on.

#### Scenario: Stop mid-plan
- **WHEN** Stop is pressed during the second of five steps
- **THEN** the second step stops as an attended run would, steps three to five do not run, and the history shows the plan as stopped by the user

### Requirement: A plan survives the service worker being suspended
A running plan SHALL continue after Chrome suspends and restarts the service worker, from the pair that was running, without repeating finished pairs.

#### Scenario: Worker restarted mid-plan
- **WHEN** the service worker is restarted while step 3 is visiting jobs
- **THEN** step 3's remaining queue is finished and step 4 starts next; steps 1 and 2 are not run again

#### Scenario: Worker restarted during an application
- **WHEN** the service worker is restarted while a form is being filled
- **THEN** the application queue resumes, and the job being filled is checked for a submission before it is filled again
