# Labelling extraction samples

These rules produce the expected items used to score extraction. Every labeller follows the same rules so scores are comparable.

## Before labelling

- Use only synthetic transcripts written for this purpose. Never put real meeting transcripts or real people's names in Git.
- A second team member checks each label file.

## Item types

| Type        | Use when                                                |
| ----------- | ------------------------------------------------------- |
| `task`      | Someone is asked to, or says they will, do something    |
| `decision`  | The group chooses between options                       |
| `agreement` | Everyone confirms something without a choice being made |
| `problem`   | A blocker or risk is raised                             |
| `question`  | A question is left unanswered                           |
| `progress`  | Someone reports work done or in progress                |

## Fields

1. `title`: a short summary in the language of the meeting.
2. `owner`: the member named, or `null` if nobody is named.
3. `deadline`: an ISO date like `2026-12-10`, or `null`. Work out relative dates ("next Thursday", "بكرة") from `meetingDate`, using Africa/Cairo (provisional).
4. `evidenceLines`: the line numbers that support the item, at least one.
