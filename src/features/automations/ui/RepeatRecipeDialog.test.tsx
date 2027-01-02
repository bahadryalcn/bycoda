// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as hostAutomationClient from "../model/hostAutomationClient";
import { RepeatRecipeDialog, type RepeatSource } from "./RepeatRecipeDialog";

vi.mock("../hooks/useAutomationRoutingHost", () => ({
  useAutomationRoutingHost: () => ({ machineId: "local", supported: false }),
}));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const LOCAL_MACHINE = {
  id: "local",
  name: "This computer",
  endpoint: "http://127.0.0.1:3774",
  environmentId: "env-local",
  localHost: true,
};

const sampleTask: RepeatSource = {
  id: "task-1",
  projectId: "proj-1",
  title: "Nightly audit",
  prompt: "Run the nightly audit and report issues",
  harness: "codex",
  model: "codex:default",
  modelSettings: {},
  runtimeMode: "supervised",
  status: "done",
  createdAt: 1,
  updatedAt: 2,
  machineId: "local",
  cwd: "/work/app",
} as RepeatSource;

function makeClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
}

function findButton(label: string) {
  return [...document.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === label,
  ) as HTMLButtonElement | undefined;
}

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => void (await Promise.resolve()));
  }
}

it("shows first-load discovery error with Retry, preserves edits, and restores actions on retry", async () => {
  const discover = vi
    .spyOn(hostAutomationClient, "backgroundMachines")
    .mockRejectedValueOnce(new Error("Host IPC offline"))
    .mockResolvedValueOnce([LOCAL_MACHINE]);
  const client = makeClient();

  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(RepeatRecipeDialog, { task: sampleTask, onClose: vi.fn() }),
      ),
    ),
  );
  await flush();

  await vi.waitFor(() => {
    expect(discover).toHaveBeenCalledTimes(1);
    expect(findButton("Retry")).toBeTruthy();
  });
  expect(document.body.textContent).toMatch(/Could not load (machines|computers)\./);
  expect(document.body.textContent).not.toContain("Loading…");
  expect(findButton("Save recipe")?.getAttribute("aria-disabled")).toBe("true");
  expect(findButton("Save and run")?.getAttribute("aria-disabled")).toBe("true");

  // Edit the recipe name while discovery has failed.
  const nameInput = document.querySelector<HTMLInputElement>("input")!;
  expect(nameInput).toBeTruthy();
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(nameInput, "Edited nightly audit");
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(nameInput.value).toBe("Edited nightly audit");

  // Click Retry to refetch machines.
  const retryBtn = findButton("Retry");
  expect(retryBtn).toBeTruthy();
  await act(async () => retryBtn!.click());
  await vi.waitFor(() => {
    expect(discover).toHaveBeenCalledTimes(2);
    expect(findButton("Save recipe")?.getAttribute("aria-disabled")).not.toBe("true");
  });
  expect(nameInput.value).toBe("Edited nightly audit");
  expect(findButton("Retry")).toBeUndefined();
  expect(findButton("Save and run")?.getAttribute("aria-disabled")).not.toBe("true");
});

it("keeps usable cached machine data when a background refresh fails", async () => {
  vi.spyOn(hostAutomationClient, "backgroundMachines").mockRejectedValue(
    new Error("Transient IPC error"),
  );
  const client = makeClient();
  client.setQueryData(["recipe-machines"], [LOCAL_MACHINE]);

  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(RepeatRecipeDialog, { task: sampleTask, onClose: vi.fn() }),
      ),
    ),
  );
  await act(async () => void (await client.invalidateQueries({ queryKey: ["recipe-machines"] })));
  await flush();

  expect(document.body.textContent).not.toContain("Could not load computers.");
  expect(findButton("Save recipe")?.getAttribute("aria-disabled")).not.toBe("true");
  expect(findButton("Save and run")?.getAttribute("aria-disabled")).not.toBe("true");
});

function makeSavedAutomation(id: string, name: string, updatedAt = 10) {
  const configuration = {
    id,
    projectId: "proj-1",
    name,
    prompt: "",
    harness: "codex" as const,
    model: "codex:default",
    modelSettings: {},
    runtimeMode: "supervised" as const,
    scheduleKind: "weekdays" as const,
    minute: 0,
    time: "09:00",
    dayOfWeek: 1,
    maxRunsPerDay: 0,
    enabled: false,
    nextRunAt: 0,
    createdAt: 1,
    updatedAt,
  };
  return {
    id,
    name,
    cwd: "/work/app",
    harness: "codex" as const,
    model: "codex:default",
    modelSettings: {},
    runtimeMode: "supervised" as const,
    runInBackground: true,
    enabled: false,
    prompt: "",
    triggers: [],
    triggerKind: "time" as const,
    triggerEvent: "",
    scheduleKind: "weekdays" as const,
    minute: 0,
    time: "09:00",
    dayOfWeek: 1,
    maxRunsPerDay: 0,
    nextRunAt: 0,
    createdAt: 1,
    updatedAt,
    host: {
      machineId: "local",
      machineName: "This computer",
      environmentId: "env-local",
      projectId: "proj-1",
      configuration,
    },
  };
}

it("keeps one definition when Save and run fails to start, skips repeat save when unchanged, and guards later edits", async () => {
  vi.spyOn(hostAutomationClient, "backgroundMachines").mockResolvedValue([LOCAL_MACHINE]);
  let revision = 10;
  const savedIds = new Set<string>();
  const saveSpy = vi
    .spyOn(hostAutomationClient, "saveHostAutomation")
    .mockImplementation(async (_machines, draft) => {
      const id = draft.id ?? draft.hostCreateId!;
      savedIds.add(id);
      return makeSavedAutomation(id, draft.name || "Nightly audit", ++revision) as never;
    });
  const runSpy = vi
    .spyOn(hostAutomationClient, "runHostAutomationNow")
    .mockRejectedValueOnce(new Error("Host busy"))
    .mockResolvedValueOnce(undefined);
  const runsSpy = vi.spyOn(hostAutomationClient, "listHostAutomationRuns").mockResolvedValue([]);
  const onClose = vi.fn();
  const client = makeClient();

  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(RepeatRecipeDialog, { task: sampleTask, onClose }),
      ),
    ),
  );
  await vi.waitFor(() =>
    expect(findButton("Save and run")?.getAttribute("aria-disabled")).not.toBe("true"),
  );

  // First Save and run saves once, then fails to start; dialog stays open and distinguishes start failure.
  await act(async () => findButton("Save and run")!.click());
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Recipe saved, but starting it failed."),
  );
  expect(saveSpy).toHaveBeenCalledTimes(1);
  expect(runSpy).toHaveBeenCalledTimes(1);
  expect(runsSpy).toHaveBeenCalledTimes(2);
  expect(onClose).not.toHaveBeenCalled();

  // Clicking Save and run again without edits skips repeat save and targets the exact saved automation.
  await act(async () => findButton("Save and run")!.click());
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(saveSpy).toHaveBeenCalledTimes(1);
  expect(runSpy).toHaveBeenCalledTimes(2);
  expect(savedIds.size).toBe(1);
  expect(runSpy.mock.calls[1]![0].id).toBe(runSpy.mock.calls[0]![0].id);

  // Second scenario: save succeeds, start fails, user edits name, then clicks Save recipe -> guarded edit on same ID.
  saveSpy.mockClear();
  runSpy.mockReset().mockRejectedValueOnce(new Error("Host busy"));
  runsSpy.mockResolvedValue([]);
  onClose.mockClear();
  savedIds.clear();
  act(() => root.render(null));
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: makeClient() },
        createElement(RepeatRecipeDialog, { task: sampleTask, onClose }),
      ),
    ),
  );
  await vi.waitFor(() =>
    expect(findButton("Save and run")?.getAttribute("aria-disabled")).not.toBe("true"),
  );
  await act(async () => findButton("Save and run")!.click());
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Recipe saved, but starting it failed."),
  );
  const firstId = [...savedIds][0]!;
  const nameInput = document.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(nameInput, "Renamed after save");
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => findButton("Save recipe")!.click());
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(saveSpy).toHaveBeenCalledTimes(2);
  expect(savedIds.size).toBe(1);
  expect(saveSpy.mock.calls[1]![1]).toMatchObject({
    id: firstId,
    name: "Renamed after save",
    hostConfiguration: expect.objectContaining({ id: firstId }),
  });

  // Third scenario: unchanged Save recipe after failed start closes without a second save.
  saveSpy.mockClear();
  runSpy.mockReset().mockRejectedValueOnce(new Error("Host busy"));
  onClose.mockClear();
  savedIds.clear();
  act(() => root.render(null));
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: makeClient() },
        createElement(RepeatRecipeDialog, { task: sampleTask, onClose }),
      ),
    ),
  );
  await vi.waitFor(() =>
    expect(findButton("Save and run")?.getAttribute("aria-disabled")).not.toBe("true"),
  );
  await act(async () => findButton("Save and run")!.click());
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Recipe saved, but starting it failed."),
  );
  await act(async () => findButton("Save recipe")!.click());
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(saveSpy).toHaveBeenCalledTimes(1);
  expect(savedIds.size).toBe(1);
});

it("reconciles uncertain launches before offering another start", async () => {
  vi.spyOn(hostAutomationClient, "backgroundMachines").mockResolvedValue([LOCAL_MACHINE]);
  vi.spyOn(hostAutomationClient, "saveHostAutomation").mockImplementation(
    async (_machines, draft) =>
      makeSavedAutomation(draft.id ?? draft.hostCreateId!, draft.name || "Nightly audit") as never,
  );
  const runSpy = vi
    .spyOn(hostAutomationClient, "runHostAutomationNow")
    .mockRejectedValueOnce(new Error("Connection lost"));
  const runsSpy = vi
    .spyOn(hostAutomationClient, "listHostAutomationRuns")
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error("Still offline"))
    .mockResolvedValueOnce([
      {
        id: "run-1",
        automationId: "any",
        trigger: "manual",
        scheduledFor: 100,
        createdAt: 100,
        status: "running",
      },
    ]);
  const onClose = vi.fn();

  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: makeClient() },
        createElement(RepeatRecipeDialog, { task: sampleTask, onClose }),
      ),
    ),
  );
  await vi.waitFor(() =>
    expect(findButton("Save and run")?.getAttribute("aria-disabled")).not.toBe("true"),
  );

  await act(async () => findButton("Save and run")!.click());
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain(
      "Recipe saved, but start status could not be confirmed.",
    ),
  );
  // Starting again stays blocked until status is reconciled.
  expect(findButton("Save and run")?.getAttribute("aria-disabled")).toBe("true");
  expect(runSpy).toHaveBeenCalledTimes(1);

  // Reconciling finds the manual run already started and closes without launching a duplicate.
  const checkBtn = findButton("Check status");
  expect(checkBtn).toBeTruthy();
  await act(async () => checkBtn!.click());
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(runsSpy).toHaveBeenCalledTimes(3);
  expect(runSpy).toHaveBeenCalledTimes(1);
});

it("does not treat a newly stored failed manual run or an older manual run as started", async () => {
  vi.spyOn(hostAutomationClient, "backgroundMachines").mockResolvedValue([LOCAL_MACHINE]);
  vi.spyOn(hostAutomationClient, "saveHostAutomation").mockImplementation(
    async (_machines, draft) =>
      makeSavedAutomation(draft.id ?? draft.hostCreateId!, draft.name || "Nightly audit") as never,
  );
  const oldRun = {
    id: "run-old",
    automationId: "any",
    trigger: "manual" as const,
    scheduledFor: 50,
    createdAt: 50,
    status: "succeeded" as const,
  };
  const failedRun = {
    id: "run-failed",
    automationId: "any",
    trigger: "manual" as const,
    scheduledFor: 100,
    createdAt: 100,
    status: "failed" as const,
    error: "Task service unavailable",
  };
  vi.spyOn(hostAutomationClient, "runHostAutomationNow").mockRejectedValueOnce(
    new Error("Task service unavailable"),
  );
  vi.spyOn(hostAutomationClient, "listHostAutomationRuns")
    .mockResolvedValueOnce([oldRun])
    .mockResolvedValueOnce([oldRun, failedRun]);
  const onClose = vi.fn();

  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: makeClient() },
        createElement(RepeatRecipeDialog, { task: sampleTask, onClose }),
      ),
    ),
  );
  await vi.waitFor(() =>
    expect(findButton("Save and run")?.getAttribute("aria-disabled")).not.toBe("true"),
  );

  await act(async () => findButton("Save and run")!.click());
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Recipe saved, but starting it failed."),
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(findButton("Save and run")?.getAttribute("aria-disabled")).not.toBe("true");
});

it("keeps uncertain state and blocks retry when the earlier run list could not be read", async () => {
  vi.spyOn(hostAutomationClient, "backgroundMachines").mockResolvedValue([LOCAL_MACHINE]);
  vi.spyOn(hostAutomationClient, "saveHostAutomation").mockImplementation(
    async (_machines, draft) =>
      makeSavedAutomation(draft.id ?? draft.hostCreateId!, draft.name || "Nightly audit") as never,
  );
  const runSpy = vi
    .spyOn(hostAutomationClient, "runHostAutomationNow")
    .mockRejectedValueOnce(new Error("Connection lost"));
  vi.spyOn(hostAutomationClient, "listHostAutomationRuns")
    .mockRejectedValueOnce(new Error("Could not read earlier runs"))
    .mockResolvedValue([
      {
        id: "run-ambiguous",
        automationId: "any",
        trigger: "manual",
        scheduledFor: 100,
        createdAt: 100,
        status: "running",
      },
    ]);
  const onClose = vi.fn();

  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: makeClient() },
        createElement(RepeatRecipeDialog, { task: sampleTask, onClose }),
      ),
    ),
  );
  await vi.waitFor(() =>
    expect(findButton("Save and run")?.getAttribute("aria-disabled")).not.toBe("true"),
  );

  await act(async () => findButton("Save and run")!.click());
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain(
      "Recipe saved, but start status could not be confirmed.",
    ),
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(findButton("Save and run")?.getAttribute("aria-disabled")).toBe("true");

  // Reconcile cannot tell whether the existing run is old or new, so uncertain state remains.
  await act(async () => findButton("Check status")!.click());
  await flush();
  expect(onClose).not.toHaveBeenCalled();
  expect(findButton("Save and run")?.getAttribute("aria-disabled")).toBe("true");
  expect(runSpy).toHaveBeenCalledTimes(1);
});

it("keeps uncertain state while a new manual run is still pending and never starts a second run", async () => {
  vi.spyOn(hostAutomationClient, "backgroundMachines").mockResolvedValue([LOCAL_MACHINE]);
  vi.spyOn(hostAutomationClient, "saveHostAutomation").mockImplementation(
    async (_machines, draft) =>
      makeSavedAutomation(draft.id ?? draft.hostCreateId!, draft.name || "Nightly audit") as never,
  );
  const runSpy = vi
    .spyOn(hostAutomationClient, "runHostAutomationNow")
    .mockRejectedValueOnce(new Error("Connection lost"));
  vi.spyOn(hostAutomationClient, "listHostAutomationRuns")
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([
      {
        id: "run-pending",
        automationId: "any",
        trigger: "manual",
        scheduledFor: 100,
        createdAt: 100,
        status: "pending",
      },
    ])
    .mockResolvedValueOnce([
      {
        id: "run-pending",
        automationId: "any",
        trigger: "manual",
        scheduledFor: 100,
        createdAt: 100,
        status: "running",
      },
    ]);
  const onClose = vi.fn();

  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: makeClient() },
        createElement(RepeatRecipeDialog, { task: sampleTask, onClose }),
      ),
    ),
  );
  await vi.waitFor(() =>
    expect(findButton("Save and run")?.getAttribute("aria-disabled")).not.toBe("true"),
  );

  await act(async () => findButton("Save and run")!.click());
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain(
      "Recipe saved, but start status could not be confirmed.",
    ),
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(findButton("Save and run")?.getAttribute("aria-disabled")).toBe("true");

  await act(async () => findButton("Check status")!.click());
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(runSpy).toHaveBeenCalledTimes(1);
});

it("preserves maxRunMinutes, guards synchronous double-submit, and blocks incompatible crew steps (4-14, 4-17)", async () => {
  vi.spyOn(hostAutomationClient, "backgroundMachines").mockResolvedValue([LOCAL_MACHINE]);
  let resolveSave!: (value: unknown) => void;
  const saveSpy = vi.spyOn(hostAutomationClient, "saveHostAutomation").mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveSave = resolve;
      }) as never,
  );
  const onClose = vi.fn();

  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: makeClient() },
        createElement(RepeatRecipeDialog, {
          task: { ...sampleTask, maxRunMinutes: 45 },
          onClose,
        }),
      ),
    ),
  );
  await vi.waitFor(() =>
    expect(findButton("Save recipe")?.getAttribute("aria-disabled")).not.toBe("true"),
  );

  // Synchronous double-click fires only one saveHostAutomation call.
  await act(async () => {
    const btn = findButton("Save recipe")!;
    btn.click();
    btn.click();
  });
  expect(saveSpy).toHaveBeenCalledTimes(1);
  expect(saveSpy.mock.calls[0]![1].maxRunMinutes).toBe(45);

  await act(async () => {
    resolveSave(makeSavedAutomation("saved-1", "Nightly audit"));
  });
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));

  // Incompatible crew + worktree isolation disables saving.
  act(() => root.render(null));
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: makeClient() },
        createElement(RepeatRecipeDialog, {
          task: {
            ...sampleTask,
            isolate: true,
            executor: { kind: "crew", crewDefinitionId: "crew-1" },
          },
          onClose: vi.fn(),
        }),
      ),
    ),
  );
  await flush();
  expect(findButton("Save recipe")?.getAttribute("aria-disabled")).toBe("true");
  expect(findButton("Save and run")?.getAttribute("aria-disabled")).toBe("true");
});
