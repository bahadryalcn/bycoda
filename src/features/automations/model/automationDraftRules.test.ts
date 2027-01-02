import { expect, it, vi } from "vitest";
import {
  automationName,
  backgroundRequired,
  backgroundTriggerReady,
  localWorkUnsupported,
  projectRequired,
  resolveRunMode,
  stepsOffered,
  withAddedTrigger,
  withHostTrigger,
  withoutTriggers,
  withTemplate,
} from "./automationDraftRules";
import {
  createAutomationTrigger,
  draftFromAutomation,
  newAutomationDraft,
  type AutomationDraft,
} from "./automations";
import { automationFromHost, hostAutomationFromDraft } from "./hostAutomationClient";

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const draft = (patch: Partial<AutomationDraft> = {}): AutomationDraft => ({
  ...newAutomationDraft("/work/project", "codex", "model"),
  ...patch,
});
const time = (event = "daily") => createAutomationTrigger("time", event);

it("requires a Host for another machine's project, no project, a Host trigger or a template", () => {
  expect(backgroundRequired(draft())).toBe(false);
  expect(backgroundRequired(draft({ cwd: "remote://other/work/project" }))).toBe(true);
  expect(backgroundRequired(draft({ cwd: "" }))).toBe(true);
  expect(
    backgroundRequired(draft({ hostTrigger: { kind: "continuous", minimumGapMinutes: 30 } })),
  ).toBe(true);
  expect(
    backgroundRequired(draft({ hostTemplate: { kind: "project-scan", sourceStewardId: "new" } })),
  ).toBe(true);
});

it("runs every draft in the background, whatever its project", () => {
  const local = draft({ triggers: [time()], runInBackground: false });
  expect(resolveRunMode(local, local).runInBackground).toBe(true);
  const remote = resolveRunMode(local, { ...local, cwd: "remote://other/work/project" });
  expect(remote.runInBackground).toBe(true);
  const back = resolveRunMode(remote, { ...remote, cwd: "/work/project" });
  expect(back.runInBackground).toBe(true);
});

it("cannot build a draft that holds anything but one time trigger or one Host event", () => {
  const github = createAutomationTrigger("github", "issue_opened");
  const mixed = draft({ triggers: [time("daily"), github, time("weekly")] });
  const background = resolveRunMode(mixed, mixed);
  expect(background.triggers).toHaveLength(1);
  expect(background.triggers[0].kind).toBe("time");
  expect(backgroundTriggerReady(background)).toBe(true);

  const onlyEvent = draft({ triggers: [github] });
  const resolved = resolveRunMode(onlyEvent, onlyEvent);
  expect(resolved.triggers).toEqual([]);
  expect(backgroundTriggerReady(resolved)).toBe(false);
});

it("swaps the single trigger of a draft instead of adding another", () => {
  const background = draft({ triggers: [time("daily")] });
  const swapped = withAddedTrigger(background, time("weekly"));
  expect(swapped.triggers).toHaveLength(1);
  expect(swapped.triggers[0].scheduleKind).toBe("weekly");
});

it("replaces the time triggers with one Host event and forces the background", () => {
  const next = withHostTrigger(draft({ triggers: [time()] }), {
    kind: "event",
    event: "task.finished",
  });
  expect(next.runInBackground).toBe(true);
  expect(next.hostTrigger).toEqual({ kind: "event", event: "task.finished" });
  expect(next.triggers).toEqual([]);
  expect(backgroundTriggerReady(next)).toBe(true);
});

it("leaves the draft to add its next trigger after the Host trigger is removed", () => {
  const hosted = withHostTrigger(draft(), { kind: "continuous", minimumGapMinutes: 30 });
  const cleared = withoutTriggers(hosted);
  expect(cleared.hostTrigger).toBeUndefined();
  expect(cleared.triggers).toEqual([]);
  expect(cleared.runInBackground).toBe(true);
  expect(backgroundTriggerReady(cleared)).toBe(false);
});

it("applies a template's instructions and trigger and keeps the owner's project and model", () => {
  const base = draft({ model: "chosen", triggers: [time("weekly")] });
  const next = withTemplate(base, {
    id: "find-critical-bugs",
    name: "Find critical bugs",
    prompt: "Look for bugs.",
    trigger: { kind: "time", event: "weekdays", scheduleKind: "weekdays", time: "09:00" },
  });
  expect(next).toMatchObject({
    name: "Find critical bugs",
    prompt: "Look for bugs.",
    cwd: "/work/project",
    model: "chosen",
    runInBackground: true,
    hostTemplate: undefined,
  });
  expect(next.triggers).toHaveLength(1);
  expect(next.triggers[0]).toMatchObject({ kind: "time", scheduleKind: "weekdays", time: "09:00" });
});

it("carries a template's event through the draft, its save and its edit", () => {
  for (const [kind, event, hostEvent] of [
    ["github", "pull_request_opened", "github.pull_request_opened"],
    ["social", "message_received", "social.message_received"],
    ["tasks", "task_completed", "task.finished"],
  ] as const) {
    const next = withTemplate(draft({ triggers: [time()] }), {
      id: "event-template",
      name: "Event",
      prompt: "Read the event.",
      trigger: { kind, event },
    });
    expect(next.hostTrigger).toEqual({ kind: "event", event: hostEvent });
    expect(next.triggers).toEqual([]);
    expect(backgroundTriggerReady(next)).toBe(true);
    const saved = hostAutomationFromDraft(
      { ...next, workspaceMode: "worktree" },
      "event-automation",
      "project",
    );
    expect(saved).toMatchObject({ trigger: { kind: "event", event: hostEvent }, isolate: true });
    const machine = { id: "m", name: "PC", environmentId: "e", endpoint: "http://pc" };
    const edited = draftFromAutomation(
      automationFromHost(machine, "/work/project", {
        ...saved,
        nextRunAt: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    expect(edited.hostTrigger).toEqual({ kind: "event", event: hostEvent });
    expect(edited.workspaceMode).toBe("worktree");
  }
});

it("needs a project for steps, an event or Project scan, and offers steps only with one", () => {
  const recipe = { version: 1, steps: [] } as unknown as AutomationDraft["workRecipe"];
  const event = { kind: "event", event: "task.finished" } as const;
  expect(projectRequired(draft({ cwd: "" }))).toBe(false);
  expect(
    projectRequired(
      draft({
        cwd: "",
        attachments: [
          { id: "brief", kind: "file", name: "brief.txt", mimeType: "text/plain", size: 1 },
        ],
      }),
    ),
  ).toBe(true);
  expect(projectRequired(draft({ cwd: "", attachments: [] }))).toBe(false);
  expect(projectRequired(draft({ workRecipe: recipe }))).toBe(true);
  expect(projectRequired(draft({ hostTrigger: event }))).toBe(true);
  expect(
    projectRequired(draft({ hostTemplate: { kind: "project-scan", sourceStewardId: "new" } })),
  ).toBe(true);
  expect(stepsOffered(draft())).toBe(true);
  expect(stepsOffered(draft({ cwd: "" }))).toBe(false);
  expect(stepsOffered(draft({ hostTrigger: event }))).toBe(false);
  // Steps already written stay visible, so they are never lost without the owner's choice.
  expect(stepsOffered(draft({ cwd: "", workRecipe: recipe }))).toBe(true);
});

it("starts the Host-only Project scan template in the background and drops it for another", () => {
  const scan = withTemplate(draft(), {
    id: "project-scan",
    name: "Project scan",
    prompt: "Scan.",
    trigger: { kind: "time", event: "weekdays", scheduleKind: "weekdays", time: "09:00" },
  });
  expect(scan.runInBackground).toBe(true);
  expect(scan.hostTemplate).toEqual({ kind: "project-scan", sourceStewardId: "new" });
  const other = withTemplate(scan, {
    id: "find-critical-bugs",
    name: "Find critical bugs",
    prompt: "Look for bugs.",
    trigger: { kind: "time", event: "weekdays", scheduleKind: "weekdays", time: "09:00" },
  });
  expect(other.hostTemplate).toBeUndefined();
  expect(other.runInBackground).toBe(true);
});

it("flags a draft that runs on this computer but carries a team, helpers or steps", () => {
  const recipe = { steps: [{ title: "a" }] } as unknown as AutomationDraft["workRecipe"];
  const executor = { kind: "crew" } as unknown as AutomationDraft["workExecutor"];
  expect(localWorkUnsupported(draft({ runInBackground: false }))).toBe(false);
  expect(localWorkUnsupported(draft({ workRecipe: recipe, runInBackground: false }))).toBe(true);
  expect(localWorkUnsupported(draft({ workExecutor: executor, runInBackground: false }))).toBe(
    true,
  );
  expect(
    localWorkUnsupported(
      draft({ workHelpers: {} as AutomationDraft["workHelpers"], runInBackground: false }),
    ),
  ).toBe(true);
  expect(localWorkUnsupported(draft({ workRecipe: recipe, runInBackground: true }))).toBe(false);
});
it("derives the stored name from the first instruction line unless one is given", () => {
  expect(automationName({ name: "  Nightly  ", prompt: "Do things" })).toBe("Nightly");
  expect(
    automationName({ name: "", prompt: "\n\nReview the open pull requests\nThen report" }),
  ).toBe("Review the open pull requests");
  expect(automationName({ name: "", prompt: "   " })).toBe("");
  expect(automationName({ name: "", prompt: "x".repeat(300) })).toHaveLength(60);
  expect(
    automationName({
      name: "",
      prompt: "Old single prompt",
      workRecipe: {
        version: 1,
        steps: [{ kind: "decision", id: "ask", title: "", question: "\n Proceed?\nExplain why." }],
      },
    }),
  ).toBe("Proceed?");
});

it("clears workRecipe when applying a template in steps mode", () => {
  const stepsDraft = draft({
    workRecipe: {
      version: 1,
      steps: [{ id: "step-1", kind: "task", title: "Step 1", request: "Do work" }],
    },
  });
  const next = withTemplate(stepsDraft, {
    id: "review-pull-requests",
    name: "Review pull requests",
    prompt: "Review open PRs.",
    trigger: { kind: "github", event: "pull_request_opened" },
  });
  expect(next.workRecipe).toBeUndefined();
  expect(next.hostTrigger).toEqual({ kind: "event", event: "github.pull_request_opened" });
});

it("validates continuous minimumGapMinutes bounds in backgroundTriggerReady", () => {
  expect(
    backgroundTriggerReady(draft({ hostTrigger: { kind: "continuous", minimumGapMinutes: 0 } })),
  ).toBe(false);
  expect(
    backgroundTriggerReady(draft({ hostTrigger: { kind: "continuous", minimumGapMinutes: 1 } })),
  ).toBe(true);
  expect(
    backgroundTriggerReady(
      draft({ hostTrigger: { kind: "continuous", minimumGapMinutes: 10_080 } }),
    ),
  ).toBe(true);
  expect(
    backgroundTriggerReady(
      draft({ hostTrigger: { kind: "continuous", minimumGapMinutes: 10_081 } }),
    ),
  ).toBe(false);
  expect(
    backgroundTriggerReady(draft({ hostTrigger: { kind: "continuous", minimumGapMinutes: 1.5 } })),
  ).toBe(false);
  expect(
    backgroundTriggerReady(
      draft({ hostTrigger: { kind: "continuous", minimumGapMinutes: Number.NaN } }),
    ),
  ).toBe(false);
});
