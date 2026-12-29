// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setConnectionErrorGate } from "../../../shared/ui/connectionErrorGate";
import type { RemoteMachine } from "../../connections/public/protocol";
import { newTaskDraft } from "../model/taskClient";
import { newComposerDraft, type WorkComposerDraft } from "../model/workComposerDraft";
import { WorkComposer } from "./WorkComposer";

vi.mock("../../automations/model/machineSnapshot", () => ({
  machineCapabilities: async () => [],
}));
vi.mock("../../model-routing/public/choice", () => ({
  ModelChoiceField: (props: { fixed: unknown }) => props.fixed,
  useModelRouting: () => ({ state: undefined }),
}));
vi.mock("../../sessions/public/ModelPicker", () => ({ ModelPicker: () => null }));
vi.mock("../../sessions/public/AccessPicker", () => ({ AccessPicker: () => null }));
vi.mock("./TaskAccountPicker", () => ({ TaskAccountPicker: () => null }));
vi.mock("./TaskBudgetControls", () => ({ TaskBudgetControls: () => null }));
vi.mock("./TaskWorkspacePicker", () => ({
  useWorkspaceChecks: () => [{}, vi.fn()],
  isWorkspaceValid: () => true,
  taskWorkspaceScope: () => "host:/project",
  TaskWorkspacePicker: () => null,
}));
const crewsState = vi.hoisted(() => ({
  current: { isFetching: false, error: null } as Record<string, unknown>,
}));
vi.mock("../../crews/model/crewClient", () => ({
  useProjectCrews: () => crewsState.current,
}));
vi.mock("../../automations/public/RepeatTriggerField", () => ({
  AutomationTriggerField: () => createElement("div", { "data-trigger": "" }),
}));
vi.mock("./useTaskTargetMachine", () => ({
  useTaskTargetMachine: () => ({
    targetId: "host",
    target: machine,
    machineOptions: [],
    projectState: { state: "ready", projects: [] },
    defaultAccountFor: () => undefined,
    projectChoices: () => [],
  }),
}));
vi.mock("../../automations/model/hostAutomationClient", () => ({
  backgroundMachineFor: () => machine,
}));

const machine: RemoteMachine = {
  id: "host",
  name: "Host",
  endpoint: "http://localhost",
  environmentId: "env",
};

let root: Root;
let client: QueryClient;
let container: HTMLDivElement;
beforeEach(() => {
  crewsState.current = { isFetching: false, error: null, refetch: vi.fn() };
  setConnectionErrorGate(null);
  notifyManager.setScheduler((callback) => callback());
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  setConnectionErrorGate(null);
  act(() => root.unmount());
  container.remove();
  client.clear();
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
  vi.unstubAllGlobals();
});

function Composer({
  seed,
  onSubmit,
}: {
  seed: WorkComposerDraft;
  onSubmit: (draft: WorkComposerDraft) => void;
}) {
  const [draft, setDraft] = useState(seed);
  return createElement(WorkComposer, {
    draft,
    recents: [],
    machines: [machine],
    machine: "Host",
    offered: { plan: true, repeat: true },
    saving: false,
    onChange: setDraft,
    onCancel: vi.fn(),
    onSubmit,
  });
}

const seed = (patch: Partial<WorkComposerDraft> = {}) => ({
  ...newComposerDraft({
    ...newTaskDraft("/project", "claude", "model"),
    prompt: "Refresh the sign-in flow.",
  }),
  ...patch,
});
const render = (draft: WorkComposerDraft, onSubmit = vi.fn()) =>
  act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(Composer, { seed: draft, onSubmit }),
      ),
    ),
  );
const choose = (label: string) =>
  act(async () =>
    Array.from(container.querySelectorAll<HTMLElement>('[role="radio"]'))
      .find((node) => node.textContent?.trim() === label)!
      .click(),
  );
const primary = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!;

it("groups the title, prompt and target pickers and preserves typing across mode changes", async () => {
  await render(seed());
  const frame = container.querySelector("[data-workflow-prompt]")!;
  const editor = frame.querySelector<HTMLTextAreaElement>('textarea[aria-label="Description"]')!;
  expect(frame.querySelector("input")).toBeTruthy();
  expect(frame.querySelector("[data-prompt-toolbar] button")).toBeTruthy();
  await choose("Plan first");
  await choose("Repeat");
  expect(container.querySelector("textarea")).toBe(editor);
  expect(editor.value).toBe("Refresh the sign-in flow.");
});

it("names the one action for each choice and submits the choice", async () => {
  const submit = vi.fn();
  await render(seed(), submit);
  expect(primary().textContent).toBe("Start");
  await choose("Later");
  expect(primary().textContent).toBe("Add to To do");
  await choose("Plan first");
  expect(primary().textContent).toBe("Save plan draft");
  await choose("Now");
  expect(primary().textContent).toBe("Plan");
  await choose("Repeat");
  expect(primary().textContent).toBe("Schedule");
  const path = container.querySelector('[data-work-destination="automation"]');
  expect(path?.textContent).toContain("Automation");
  expect(path?.textContent).toContain("Plan");
  expect(path?.textContent).not.toContain("Final review");
  expect(container.querySelector("[data-trigger]")).not.toBeNull();
  await act(async () => primary().click());
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({ shape: "plan", when: "repeat", repeat: expect.any(Object) }),
  );
});

it("omits the redundant step list for direct work with no review", async () => {
  await render(seed({ executor: { kind: "auto" }, review: false }));
  expect(container.querySelector('[data-work-destination="task"] ol')).toBeNull();
});

it("shows plan options only for a plan that is not a repeat", async () => {
  await render(seed());
  const approval = () => container.querySelector('[aria-label="Review the plan before starting"]');
  expect(approval()).toBeNull();
  await choose("Plan first");
  expect(approval()).not.toBeNull();
  expect(container.textContent).not.toContain("Other projects");
  expect(
    container.querySelector('input[aria-label="Concurrent tasks in this epic"]'),
  ).not.toBeNull();
  await choose("Repeat");
  expect(approval()).toBeNull();
});

it("warns before a switch drops set fields and clears the warning on the way back (B31)", async () => {
  await render(seed({ verifyCommand: "npm test" }));
  expect(container.textContent).not.toContain("will not be saved");
  await choose("Repeat");
  expect(container.textContent).toContain(
    "These settings will not be saved with this choice: Check command.",
  );
  await choose("Now");
  expect(container.textContent).not.toContain("will not be saved");
});

it("lists a plan's other projects and blocks a check command across them", async () => {
  await render(seed({ shape: "plan", planCwds: ["/api"], verifyCommand: "npm test" }));
  expect(container.querySelector('[data-plan-project="/api"]')).not.toBeNull();
  expect(primary().getAttribute("aria-disabled") === "true" || primary().disabled).toBe(true);
  expect(container.textContent).toContain("A check command applies to one project.");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-plan-project="/api"] button')!.click(),
  );
  expect(container.querySelector('[data-plan-project="/api"]')).toBeNull();
  expect(container.textContent).not.toContain("A check command applies to one project.");
});

it("edits an epic's settings only, and holds the run limit while it plans", async () => {
  await render(seed({ id: "epic-1", title: "Sign-in", shape: "plan", epic: { planning: true } }));
  const form = container.querySelector('form[aria-label="Edit epic settings"]')!;
  expect(form).not.toBeNull();
  expect(form.querySelector("textarea")).toBeNull();
  expect(form.querySelector('[aria-label^="How:"]')).toBeNull();
  expect(form.querySelector('[role="radio"]')).toBeNull();
  expect(form.textContent).toContain("Sign-in");
  expect(form.textContent).toContain("Wait for planning to finish before changing the run limit.");
  expect(form.querySelector('input[aria-label="Concurrent tasks in this epic"]')).not.toBeNull();
  expect(form.textContent).not.toContain("Check command");
  expect(primary().textContent).toBe("Save");
});

it("keeps a repeat edit on its kind, with only the trigger editable", async () => {
  await render(seed({ id: "nightly", title: "Nightly", when: "repeat", shape: "plan" }));
  expect(container.querySelector('form[aria-label="Edit repeat"]')).not.toBeNull();
  expect(container.querySelector('[aria-label^="How:"]')).toBeNull();
  expect(container.querySelector('[role="radio"]')).toBeNull();
  expect(primary().textContent).toBe("Save");
});

it("distinguishes pending, failed, centrally suppressed, cached and deleted crews in the composer", async () => {
  const crewDraft = seed({
    continueUntilDone: false,
    executor: { kind: "crew", crewDefinitionId: "crew-1" },
  });
  const submit = vi.fn();

  // Initial loading with More options closed shows loading copy, not a replacement prompt.
  crewsState.current = { data: undefined, error: null, isFetching: true, refetch: vi.fn() };
  await render(crewDraft, submit);
  expect(container.textContent).toContain("Loading crews…");
  expect(container.textContent).not.toContain("Choose an available crew in More options.");
  expect(primary().disabled).toBe(true);

  // Failed first read with More options closed offers Retry and avoids raw text or replacement copy.
  const refetch = vi.fn().mockResolvedValue(undefined);
  const raw = "Host rejected: temporary read error";
  crewsState.current = {
    data: undefined,
    error: new Error(raw),
    visibleError: "Could not reach the host.",
    errorDetails: raw,
    pendingFailure: false,
    isFetching: false,
    refetch,
  };
  await render(crewDraft, submit);
  expect(container.textContent).toContain("Could not load the crews for this project.");
  expect(container.textContent).not.toContain(raw);
  expect(container.textContent).not.toContain("Choose an available crew in More options.");
  expect(primary().disabled).toBe(true);
  const retry = [...container.querySelectorAll("button")].find(
    (entry) => entry.textContent === "Retry",
  )!;
  expect(retry).toBeTruthy();
  await act(async () => retry.click());
  expect(refetch).toHaveBeenCalledOnce();

  // Opening More options moves the error inside the crew row without duplicating it.
  const summary = [...container.querySelectorAll("summary")].find((entry) =>
    entry.textContent?.includes("More options"),
  )!;
  await act(async () => summary.click());
  expect(
    [...container.querySelectorAll("button")].filter((entry) => entry.textContent === "Retry"),
  ).toHaveLength(1);
  expect(container.textContent).not.toContain("choose an available crew");

  // Central connection suppression hides the local error without falling through to missing-crew copy.
  setConnectionErrorGate(() => true);
  await render(crewDraft, submit);
  expect(container.textContent).not.toContain("Could not load the crews for this project.");
  expect(container.textContent).not.toContain("choose an available crew");
  expect(primary().disabled).toBe(true);
  setConnectionErrorGate(null);

  // Retry recovery resolves the saved crew ID unchanged; cached match survives a failed refresh.
  crewsState.current = {
    data: {
      machine: { id: "host" },
      taskExecutionSupported: true,
      definitions: [{ id: "crew-1", name: "Review crew" }],
    },
    error: new Error("refresh failed"),
    visibleError: "Refresh failed",
    errorDetails: "refresh failed",
    pendingFailure: false,
    isFetching: false,
    refetch,
  };
  await render(crewDraft, submit);
  expect(primary().disabled).toBe(false);
  await act(async () => primary().click());
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({ executor: { kind: "crew", crewDefinitionId: "crew-1" } }),
  );

  // Genuine deletion shows the replacement warning and blocks submission.
  crewsState.current = {
    data: { machine: { id: "host" }, taskExecutionSupported: true, definitions: [] },
    error: null,
    isFetching: false,
    refetch,
  };
  await act(async () => summary.click());
  await render(crewDraft, submit);
  expect(container.textContent).toContain("Choose an available crew in More options.");
  expect(primary().disabled).toBe(true);
});

it("does not prompt to replace the crew when a stale empty cache fails to refresh and recovers on retry", async () => {
  const crewDraft = seed({
    continueUntilDone: false,
    executor: { kind: "crew", crewDefinitionId: "crew-1" },
  });
  const submit = vi.fn();
  const refetch = vi.fn().mockResolvedValue(undefined);
  crewsState.current = {
    data: { machine: { id: "host" }, taskExecutionSupported: true, definitions: [] },
    error: new Error("Host rejected: temporary error"),
    visibleError: "Temporary error",
    errorDetails: "Host rejected: temporary error",
    pendingFailure: false,
    isFetching: false,
    refetch,
  };
  await render(crewDraft, submit);
  expect(container.textContent).toContain("Could not load the crews for this project.");
  expect(container.textContent).not.toContain("Choose an available crew in More options.");
  expect(primary().disabled).toBe(true);

  const retry = [...container.querySelectorAll("button")].find(
    (entry) => entry.textContent === "Retry",
  )!;
  expect(retry).toBeTruthy();
  await act(async () => retry.click());
  expect(refetch).toHaveBeenCalledOnce();

  crewsState.current = {
    data: {
      machine: { id: "host" },
      taskExecutionSupported: true,
      definitions: [{ id: "crew-1", name: "Review crew" }],
    },
    error: null,
    isFetching: false,
    refetch,
  };
  await render(crewDraft, submit);
  expect(primary().disabled).toBe(false);
  await act(async () => primary().click());
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({ executor: { kind: "crew", crewDefinitionId: "crew-1" } }),
  );
});
