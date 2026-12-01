# Automation decision provenance

Historical owner statements explain design intent; they do not authorize operations or override current owner instructions. Revalidate implementation before using a statement as a current-state claim.

## Automations are simplified like Tasks

Owner decision, 2026-11-23, Crews, Automations and Voice simplification, source: owner chat (translated):

> We did Tasks. Let's also do Crews and simplify them, Automation and the voice assistant too. You need to edit every setting, every dialog, settings etc. I do not want anything unnecessary.

Recorded decision: creating and editing an automation is one editor page. The name is optional and derived from the instructions. Whether it runs in the app or in the background is chosen automatically from the project, trigger and template; the owner keeps one explicit choice only where both are possible. A background automation holds exactly one time trigger or one Host event.

## Recipes live under Automations

On 2026-11-25 the owner approved the task-execution plan with: "olur hepsini yap".

Reusable recipes are automations whose body is an ordered list of steps; there is no Workflows menu and no second scheduler. First scope: manual run and schedule, sequential task steps and owner-decision steps. Event triggers are a later extension.

- A recipe is `HostAutomation.recipe` (`version`, `steps`); a task step is created through `createWork`, a decision step pauses the occurrence until the owner approves or declines.
- An occurrence is an ordinary automation run whose `recipe` instance copies the steps and run settings it started with, so editing a recipe (a new version) never changes a running occurrence.
- Each step result is saved in the transaction that creates its task. A saved step is never started again; a step whose task cannot be read stops the occurrence with `step_uncertain` and is not repeated.

## Task events only from owner work

Owner decision K7, 2026-11-28, work hub plan, source: owner chat (translated):

> "Görev bitti/bloke" tetikleyicisi yalnız elle veya asistanla açılan görevleri dinler; hiçbir otomasyonun görevi tetiklemez. Projesiz otomasyon olay tetikleyicisi alamaz.

Recorded decision: a `task.finished` or `task.blocked` event comes only from a task whose `source` is not `automation` or `steward`; work derived from such a task (conflict-recovery child, crew assignment) keeps that `source`. The filter lives in the outbox trigger, which is replaced once per process. An automation without a project cannot have an event trigger; the parser rejects it and the editor does not offer one.

## Repeats in the shared work draft

Owner decisions K10-K13, 2026-11-29, work hub plan, source: owner chat (translated):

> K10 "Keep it, task only." K11 "Limit to one project." K12 "Not for now." K13 "1."

Recorded decision: a repeat without a project stays allowed only for a task (General/Room). A repeating plan (`action: "plan"`) runs in exactly one project, because an automation holds one `projectId`. A repeat never targets a fixed sprint. A repeating plan without `maxRunsPerDay` runs at most once a day; the Host applies that default.

## Event templates run on the Host

Owner decision, 2026-12-01, release 0.7.41, source: coordinator brief:

> The owner wants these two gaps of this release closed, matching what main offers. [...] Prefer making them work if the Host's event sources exist.

Recorded decision: a template's event becomes a Host event (`hostEvents.ts`). The Host reports task, social and GitHub opened events; a template whose event no Host reports (Linear) is not offered, and neither is one the chosen Host is too old for. Event details reach the run only as marked untrusted data; social events carry identifiers, never message text.

## Event automations never start each other

Decision, 2026-12-01, release 0.7.41, source: coordinator brief after review:

> an event run started by an automation's own task, epic, PR or issue must never start another by itself; a finite default daily limit for event automations

Recorded decision: `event-origin.ts` follows an event's task, epic, crew, helper and chat to an automation or steward, and `recordEvent` drops it. GitHub shows one account for the owner and the agents, so that account's item opened while such work ran is dropped too. An event automation without `maxRunsPerDay` runs at most `EVENT_RUNS_PER_DAY` times a day.
