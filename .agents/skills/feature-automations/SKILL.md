---
name: feature-automations
description: Use when changing automation schedules, missed runs and recovery. Not for task boards; see feature-tasks-epics.
---

# Automation development

Use for automation scheduling and launches. The Host owns every automation (definitions, schedule, claims, runs and the sessions they start); the desktop only edits and displays them through `automations.*` Host RPCs. Host task/epic scheduling belongs to `feature-tasks-epics`.

Model order, pools, role bindings and delegation defaults belong to [model routing](../feature-model-routing/SKILL.md) in Settings > Models > Automatic models. Feature choices resolve at run start; existing running sessions keep their concrete model.

## Source starts

- `src/features/automations/model/automations.ts`: draft types and schedule math; `model/hostAutomationClient.ts` is the Host RPC client.
- `src/features/automations/ui/AutomationEditor.tsx`: the editor page for project, recipe and General automations; `model/automationDraftRules.ts` owns the one-trigger rule and the derived name. Every draft runs on the Host (`runInBackground` is always true).
- Host repeats are created and edited in the shared work form (`src/features/tasks/ui/WorkComposer.tsx`, `when: repeat`) through `work.compose` (`host/work/compose.ts`).
- `host/automations/automations.ts`: `HostAutomations` owns persisted definitions, the due/recovery tick, occurrence claims, launch admission and run transitions in `host.db`; `host/automations/automations.test.ts` and `automations-once.test.ts` cover them.
- `src/features/automations/model/hostEvents.ts`: every Host event and the templates it serves. Producers: `host/automations/event-outbox.ts` (SQL triggers, social ingest) and `github-events.ts` (`gh`).
- `host/automations/recipe-execution.ts` and `src/features/automations/model/automationRecipe.ts`: recipe steps, versions and instance advance; `RecipeStepsEditor`, `RecipeRunSteps` and `RepeatRecipeDialog` in `ui/`.

## Workflow

1. Trace occurrence claim and launch admission before session creation.
2. Exercise overdue recovery across a Host restart.
3. Trace unknown admission replies.

## Preserve

- Host scheduling selects indexed active/recovery runs before decoding history. Keep strict cleanup booleans, legacy truthiness, local-day limits and exact pending/unknown occurrence identity; query failure cannot become empty history or idle. The Host tick is the only scheduler: no desktop window polls, claims or launches, so automations keep running while the app is closed. The persisted claim, recovery and execution admission are authoritative, including manual launches from any client.
- A tick never waits for a launch indefinitely: it stops waiting after a bounded time, and a launch it stopped waiting for is neither cancelled, failed nor started again; the launch keeps its own outcome, retry and unknown-reply handling.
- A background automation carries `executor` and `helpers`; `default` re-resolves every occurrence under the automation role and a fixed model never falls back ([work executor](../feature-tasks-epics/references/work-executor.md)).
- A recipe is an automation with `recipe` steps ([decision](references/decisions.md)); its occurrences advance only from the existing tick (`settleRecipe`) and `automations.decide`, never from a second loop. An occurrence copies its steps and run settings when it starts, so a new recipe version never changes it. A step result is written in the transaction that creates the step's task (`createWork`, request id `<run>:<index>`); a step with a result is never created again, and an unreadable step task stops the occurrence with `step_uncertain` instead of repeating. A declined decision, a stopped step task and an owner stop end it with a structured `recipe.stop` (code, step, next action); behavior never reads its message.
- A steward is only a project-scan definition: `host/stewards/stewards.ts` keeps its saved configuration, proposals and declined titles, while its schedule, run and stop belong to the bound project-scan automation (`host/automations/steward-migration.ts`). The stored steward row has no schedule: `stewards.save` passes the schedule to the automation, `stewards.list` reads it back, and a legacy row's schedule seeds the automation once and is then stripped. The steward service has no scheduler or run state.
- Trace schedule selection through occurrence claim, run admission, session creation and completion. Keep timezone, project, provider, limits and permissions.
- After an offline interval, claim only the newest overdue occurrence using the original persisted next-run value for compare-and-swap. Apply its grace period and advance to a future occurrence; never replay the complete missed interval.
- Recovery after a Host restart settles persisted runs from their saved state; it must never start active work a second time. A failed recovery step may retry on a later tick.
- Claim pending-to-running before session side effects. Reject duplicate admission without marking the original launch failed. Attach its session once and keep terminal transitions. An uncertain admission reply must not trigger a new launch.
- Failed reads and unknown outcomes are not completed work.
- Run limits count confirmed monotonic intervals. A long or divergent observation gap is unknown, not proof of sleep or elapsed limit exhaustion.

## Focused checks

Run the Host `host/automations/` suites and the schedule/editor Vitest suites with injected clocks. Cover offline intervals, claim races, recovery retry, duplicate admission and terminal protection. Runtime acceptance needs an isolated Host; unit tests alone do not prove delivery.

## References

User behavior: [assistant guide](../../../docs/guides/assistant.md). [Owner decisions](references/decisions.md): durable owner choices, without new authority. Connection outages: [remote access](../../../docs/guides/remote-access.md).
