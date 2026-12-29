// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createAutomationTrigger,
  newAutomationDraft,
  type Automation,
  type AutomationRun,
} from "../model/automations";
import * as hostAutomationClient from "../model/hostAutomationClient";
import { AutomationsView as RawAutomationsView } from "./AutomationsView";
import { AutomationInspector } from "./AutomationInspector";
import { EventTriggerSentence } from "./TriggerEditor";
import { TRIGGER_EVENTS } from "../model/automationTriggerCatalog";
import { withQueryClient } from "../../../../tests/browser/support/queryTest";
import { resetRetainedState } from "../../../shared/hooks/useRetainedState";
import { focusManager } from "@tanstack/react-query";
const AutomationsView = withQueryClient(RawAutomationsView);

const LOCAL_HOST = {
  machineId: "local",
  machineName: "This computer",
  environmentId: "env-local",
  projectId: "project",
};
const LOCAL_MACHINE = {
  id: "local",
  name: "This computer",
  endpoint: "http://127.0.0.1:3774",
  environmentId: "env-local",
  localHost: true,
};

/**
 * An automation this computer's Host runs. It holds a recipe, because recipes keep the inline
 * automation editor; other saved project automations open in the work composer.
 */
function hostRow(overrides: Partial<Automation> = {}): Automation {
  return {
    ...newAutomationDraft("/work/controls", "codex", "model"),
    id: "controls-automation",
    name: "Controls review",
    prompt: "Review changes",
    nextRunAt: 0,
    createdAt: 1,
    updatedAt: 1,
    // A Host automation holds exactly one time trigger.
    triggers: [createAutomationTrigger("time", "daily")],
    workRecipe: {
      version: 1,
      steps: [{ id: "step-1", kind: "task", title: "Review", request: "Review changes" }],
    },
    host: { ...LOCAL_HOST },
    ...overrides,
  };
}

/** The fake Host's state: what it lists and what each run read answers. */
const fake = { rows: [] as Automation[], runs: [] as unknown[], runsError: undefined as unknown };

/** Stands in for this computer's Host: lists `rows`, answers run history and accepts writes. */
function installFakeHost(rows: Automation[]) {
  fake.rows = rows;
  fake.runs = [];
  fake.runsError = undefined;
  vi.spyOn(hostAutomationClient, "probeMachines").mockResolvedValue({
    capable: [LOCAL_MACHINE],
    outdated: [],
    unreachable: [],
    unreachableMachines: [],
    unreachableErrors: {},
  });
  vi.spyOn(hostAutomationClient, "listHostAutomationResults").mockImplementation(async () => [
    {
      machineId: LOCAL_HOST.machineId,
      machineName: LOCAL_HOST.machineName,
      status: "ok" as const,
      stale: false,
      data: fake.rows,
    },
  ]);
  vi.spyOn(hostAutomationClient, "listHostAutomationRuns").mockImplementation(async () => {
    if (fake.runsError) throw fake.runsError;
    return fake.runs as AutomationRun[];
  });
  return {
    save: vi
      .spyOn(hostAutomationClient, "saveHostAutomation")
      .mockImplementation(async (_machines, draft) => {
        const saved = {
          ...hostRow(),
          ...draft,
          id: draft.id || "created-automation",
          createdAt: 1,
          updatedAt: 2,
          host: { ...LOCAL_HOST },
        } as Automation;
        fake.rows = [...fake.rows.filter((row) => row.id !== saved.id), saved];
        return saved;
      }),
    enable: vi.spyOn(hostAutomationClient, "setHostAutomationEnabled").mockResolvedValue(undefined),
    run: vi.spyOn(hostAutomationClient, "runHostAutomationNow").mockResolvedValue(undefined),
    remove: vi.spyOn(hostAutomationClient, "deleteHostAutomation").mockResolvedValue(undefined),
  };
}
let fakeHost: ReturnType<typeof installFakeHost>;

const props = (cwd?: string) => ({
  cwd,
  recents: [],
  onOpenSession: vi.fn(),
  onOpenBackgroundSession: vi.fn(),
});

it("keeps an unfocused assistant reveal paused, then opens its exact Host row when normal focus loading resumes", async () => {
  const row: Automation = {
    ...newAutomationDraft("/work/controls", "codex", "model"),
    id: "requested",
    name: "Focused canonical automation",
    prompt: "Do not run",
    createdAt: 1,
    updatedAt: 2,
    nextRunAt: 0,
    host: {
      machineId: "machine",
      machineName: "Host",
      environmentId: "original",
      projectId: "project",
    },
  };
  const lists = vi
    .spyOn(hostAutomationClient, "listHostAutomationResults")
    .mockResolvedValue([
      { machineId: "machine", machineName: "Host", status: "ok", stale: false, data: [row] },
    ]);
  const history = vi.spyOn(hostAutomationClient, "listHostAutomationRuns").mockResolvedValue([]);
  focusManager.setFocused(false);
  const props = {
    recents: [{ path: row.cwd }] as any,
    onLaunch: vi.fn(),
    onOpenSession: vi.fn(),
    onOpenBackgroundSession: vi.fn(),
    revealAutomation: {
      id: row.id,
      projectId: "project",
      environmentId: "original",
      machineId: "machine",
      token: 10,
    },
  };
  try {
    await act(async () => root.render(createElement(AutomationsView, props)));
    expect(container.textContent).toContain("Focus this window to load automations.");
    expect(container.textContent).not.toContain("Create your first automation");
    expect(lists).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    await act(async () => focusManager.setFocused(true));
    await vi.waitFor(() => expect(shownName()).toBe(row.name));
    expect(props.onLaunch).not.toHaveBeenCalled();
    expect(fakeHost.save).not.toHaveBeenCalled();
    expect(fakeHost.run).not.toHaveBeenCalled();
  } finally {
    lists.mockRestore();
    history.mockRestore();
  }
});

it("retries the same reveal after refreshed rows arrive without selecting a same-id automation on another Host", async () => {
  const row: Automation = {
    ...newAutomationDraft("/work/controls", "codex", "model"),
    id: "requested",
    name: "Late canonical automation",
    prompt: "Do not run",
    createdAt: 1,
    updatedAt: 2,
    nextRunAt: 0,
    host: {
      machineId: "machine",
      machineName: "Host",
      environmentId: "original",
      projectId: "project",
    },
  };
  let finish!: (value: any) => void;
  const late = new Promise<any>((resolve) => (finish = resolve));
  const lists = vi
    .spyOn(hostAutomationClient, "listHostAutomationResults")
    .mockResolvedValueOnce([])
    .mockReturnValueOnce(late);
  const history = vi.spyOn(hostAutomationClient, "listHostAutomationRuns").mockResolvedValue([]);
  const props = {
    recents: [{ path: row.cwd }] as any,
    onLaunch: vi.fn(),
    onOpenSession: vi.fn(),
    onOpenBackgroundSession: vi.fn(),
    revealAutomation: {
      id: row.id,
      projectId: "project",
      environmentId: "original",
      machineId: "machine",
      token: 11,
    },
  };
  try {
    await act(async () => root.render(createElement(AutomationsView, props)));
    await vi.waitFor(() => expect(lists).toHaveBeenCalledTimes(2));
    expect(container.textContent).toContain("unavailable on its original computer");
    const decoy = {
      ...row,
      name: "Wrong Host",
      host: { ...row.host!, machineId: "other", environmentId: "other" },
    };
    await act(async () =>
      finish([
        {
          machineId: "machine",
          machineName: "Host",
          status: "ok",
          stale: false,
          data: [decoy, row],
        },
      ]),
    );
    expect(shownName()).toBe(row.name);
    expect(lists).toHaveBeenCalledTimes(2);
    expect(props.onLaunch).not.toHaveBeenCalled();
  } finally {
    lists.mockRestore();
    history.mockRestore();
  }
});

it("keeps creation available when one remote machine is offline and retries without losing a draft", async () => {
  const probe = vi.spyOn(hostAutomationClient, "probeMachines").mockResolvedValue({
    capable: [],
    outdated: [],
    unreachable: ["tailm"],
    unreachableMachines: [],
  });
  const lists = vi
    .spyOn(hostAutomationClient, "listHostAutomationResults")
    .mockResolvedValue([
      { machineId: "offline", machineName: "tailm", status: "error", stale: false, data: [] },
    ]);
  try {
    await act(async () =>
      root.render(
        createElement(AutomationsView, {
          cwd: "/work/project",
          recents: [],
          onLaunch: vi.fn(),
          onOpenSession: vi.fn(),
          onOpenBackgroundSession: vi.fn(),
        }),
      ),
    );
    await vi.waitFor(() => expect(container.textContent).toContain("tailm"));
    expect(container.textContent).not.toContain("Automations unavailable");
    expect(container.textContent).not.toContain("Create your first automation");
    const create = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) =>
        (button.getAttribute("aria-label") ?? button.textContent?.trim()) === "New automation",
    )!;
    expect(create).toBeDefined();
    // The editor opens directly: no template page in between.
    await act(async () => create.click());
    const name = document.querySelector<HTMLInputElement>(
      '[role="dialog"] [aria-label="Automation name"]',
    )!;
    await changeInput(name, "Offline-safe draft");
    lists.mockResolvedValue([]);
    const retry = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ).find((button) => button.textContent === "Retry")!;
    await act(async () => retry.click());
    await vi.waitFor(() => expect(document.body.textContent).not.toContain("tailm"));
    expect(probe).toHaveBeenLastCalledWith("automations", true);
    expect(name.value).toBe("Offline-safe draft");
    expect(fakeHost.save).not.toHaveBeenCalled();
    expect(fakeHost.run).not.toHaveBeenCalled();
  } finally {
    probe.mockRestore();
    lists.mockRestore();
  }
});

it("shows an initial Host-read failure instead of claiming there are no automations", async () => {
  vi.spyOn(hostAutomationClient, "probeMachines").mockRejectedValue(
    new Error("Host read failed\n    at probeMachines (host.ts:12:3)"),
  );
  await act(async () => root.render(createElement(AutomationsView, props())));
  await vi.waitFor(() => expect(container.textContent).toContain("Automations unavailable"));
  // The raw Host text sits behind the shared Details view.
  await act(async () =>
    Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.trim() === "Show details")!
      .click(),
  );
  expect(container.textContent).toContain("Host read failed");
  expect(container.textContent).not.toContain("Create your first automation");
});

it("parks assistant navigation behind an unsaved draft and owner filters, then reveals the exact fresh Host row without saving or running", async () => {
  const hostRow: Automation = {
    ...newAutomationDraft("/work/controls", "codex", "model"),
    id: "requested",
    name: "Requested Host automation",
    prompt: "Historical prompt",
    createdAt: 1,
    updatedAt: 2,
    nextRunAt: 0,
    host: {
      machineId: "machine",
      machineName: "Host",
      environmentId: "original",
      projectId: "project",
    },
  };
  // The fresh Host list adds the requested row once the owner's view asks for it.
  const props = {
    cwd: "/work/controls",
    recents: [{ path: "/work/controls" }] as any,
    onLaunch: vi.fn(),
    onOpenSession: vi.fn(),
    onOpenBackgroundSession: vi.fn(),
  };
  const target = {
    id: hostRow.id,
    projectId: "project",
    environmentId: "original",
    machineId: "machine",
    token: 1,
  };
  {
    await renderControlEditor({}, 7);
    fake.rows = [hostRow, ...fake.rows];
    const name = container.querySelector<HTMLInputElement>('[aria-label="Automation name"]')!;
    await changeInput(name, "Owner unsaved draft");
    await act(async () =>
      root.render(createElement(AutomationsView, { ...props, revealAutomation: target })),
    );
    expect(name.value).toBe("Owner unsaved draft");
    expect(container.textContent).toContain("Keep or close your current automation draft");
    const retry = () =>
      Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
        (button) => button.textContent?.trim() === "Retry",
      )!;
    // A gate with a reason stays focusable and reports itself as aria-disabled.
    expect(retry().getAttribute("aria-disabled")).toBe("true");
    await act(async () =>
      Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
        .find((button) => button.textContent?.trim() === "Reset")!
        .click(),
    );
    await act(async () => retry().click());
    // A saved Host automation shows its detail; editing opens the work composer.
    expect(shownName()).toBe("Requested Host automation");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Filter automations"]')!.click(),
    );
    const search = document.querySelector<HTMLInputElement>(
      '[role="dialog"][aria-label="Filter automations"] input',
    )!;
    await changeInput(search, "owner-filter-kept");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Filter automations"]')!.click(),
    );
    await act(async () =>
      root.render(
        createElement(AutomationsView, { ...props, revealAutomation: { ...target, token: 2 } }),
      ),
    );
    expect(container.textContent).toContain("requested automation is hidden by your filters");
    expect(shownName()).toBe("Requested Host automation");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Filter automations"]')!.click(),
    );
    expect(
      document.querySelector<HTMLInputElement>(
        '[role="dialog"][aria-label="Filter automations"] input',
      )?.value,
    ).toBe("owner-filter-kept");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Filter automations"]')!.click(),
    );
    await act(async () =>
      Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
        .find(
          (button) =>
            button.getAttribute("aria-label") === "Reset filters" ||
            button.textContent?.trim() === "Reset filters",
        )!
        .click(),
    );
    expect(container.textContent).not.toContain("requested automation is hidden by your filters");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Filter automations"]')!.click(),
    );
    await changeInput(
      document.querySelector<HTMLInputElement>(
        '[role="dialog"][aria-label="Filter automations"] input',
      )!,
      "exclude newly scheduled work",
    );
    await act(async () =>
      root.render(
        createElement(AutomationsView, {
          ...props,
          revealAutomation: { ...target, token: 3, resetFilters: true },
        }),
      ),
    );
    expect(container.textContent).not.toContain("requested automation is hidden by your filters");
    expect(container.querySelector('[aria-label="Open Requested Host automation"]')).not.toBeNull();
    expect(fakeHost.save).not.toHaveBeenCalled();
    expect(fakeHost.run).not.toHaveBeenCalled();
    expect(props.onLaunch).not.toHaveBeenCalled();
  }
});

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
    onFocusChanged: async () => () => {},
    isFullscreen: async () => false,
  }),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetRetainedState();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = vi.fn();
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  fakeHost = installFakeHost([]);
  invoke.mockReset();
  // Provider connection reads still go through native commands; none is connected here.
  invoke.mockImplementation(async (command: string) =>
    command.endsWith("_status") ? { connected: false } : [],
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("reports an unreadable automation list as unavailable with a retry instead of first use", async () => {
  const probe = vi
    .spyOn(hostAutomationClient, "probeMachines")
    .mockRejectedValue(new Error("Host list is locked"));
  await act(async () => root.render(createElement(AutomationsView, props("/work/project"))));
  await vi.waitFor(() => expect(container.textContent).toContain("Automations unavailable"));
  expect(container.textContent).not.toContain("Create your first automation");
  // A short reason is visible once, without a duplicate generic sentence or disclosure.
  expect(container.textContent).not.toContain("Automations could not be read.");
  expect(container.textContent).not.toContain("Show details");
  expect(container.textContent?.match(/Host list is locked/g)).toHaveLength(1);
  probe.mockResolvedValue({
    capable: [LOCAL_MACHINE],
    outdated: [],
    unreachable: [],
    unreachableMachines: [],
    unreachableErrors: {},
  });
  const retry = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
    (node) => node.textContent?.trim() === "Try again",
  )!;
  await act(async () => retry.click());
  await vi.waitFor(() => expect(container.querySelector('[data-kind="unavailable"]')).toBeNull());
  expect(container.querySelectorAll('[aria-label="New automation"]')).toHaveLength(1);
  expect(container.querySelector('[data-work-start="repeat"] svg')).not.toBeNull();
});

it("keeps an edited automation draft and saves the edited values", async () => {
  await renderControlEditor();
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Automation name"]')!;
  await changeInput(input, "Edited daily review");
  expect(input.value).toBe("Edited daily review");
  const save = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Save",
  )!;
  expect(save.disabled).toBe(false);
  await act(async () => save.click());
  expect(fakeHost.save).toHaveBeenCalledWith(
    expect.any(Array),
    expect.objectContaining({
      id: "controls-automation",
      name: "Edited daily review",
      prompt: "Review changes",
    }),
  );
  expect(container.querySelector('[aria-label="Open Edited daily review"]')).not.toBeNull();
});

/** Opens a recipe automation on the fake Host so its inline page shows the run history. */
async function openHistory(name: string, runs: unknown[] = [], runsError?: unknown) {
  const automation = hostRow({ id: "history-automation", name, cwd: "/work/history-project" });
  fakeHost = installFakeHost([automation]);
  fake.runs = runs;
  fake.runsError = runsError;
  await act(async () => root.render(createElement(AutomationsView, props(automation.cwd))));
  await act(async () =>
    container.querySelector<HTMLButtonElement>(`[aria-label="Open ${name}"]`)!.click(),
  );
}

it("shows run-history read failures with retry instead of claiming the automation never ran", async () => {
  await openHistory("History review", [], new Error("History is unavailable"));
  // The runs are a section of the same page, not another tab.
  expect(container.querySelector('[role="tab"]')).toBeNull();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not load recent runs.",
  );
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="Details: Could not load recent runs."]')!
      .click(),
  );
  expect(document.body.textContent).toContain("History is unavailable");
  expect(container.textContent).not.toContain("This automation has not run yet.");
  fake.runsError = undefined;
  const retry = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent === "Try again",
  )!;
  await act(async () => retry.click());
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain("This automation has not run yet.");
});

it("offers every inbox event under its own label", () => {
  for (const offered of Object.values(TRIGGER_EVENTS)) {
    const labels = offered.map((event) => event.label);
    expect(labels.every((label) => label.trim())).toBe(true);
    expect(new Set(labels).size).toBe(labels.length);
  }
});

it("names the GitHub state-change triggers for what happened", () => {
  const labels = Object.fromEntries(
    TRIGGER_EVENTS.github.map((event) => [event.value, event.label]),
  );
  expect(labels).toMatchObject({
    issue_reopened: "Issue reopened",
    issue_closed: "Issue closed",
    pull_request_reopened: "Pull request reopened",
    pull_request_closed: "Pull request closed",
    pull_request_merged: "Pull request merged",
    pull_request_ready_for_review: "Pull request ready for review",
    issue_labeled: "Issue labeled",
    pull_request_labeled: "Pull request labeled",
  });
});

async function renderSentence(
  trigger: ReturnType<typeof createAutomationTrigger>,
  onChange = vi.fn(),
) {
  await act(async () =>
    root.render(
      createElement(EventTriggerSentence, {
        trigger,
        branchOptions: [],
        projectChosen: true,
        onChange,
      }),
    ),
  );
  return onChange;
}

it("lets a label-added trigger name the label it waits for", async () => {
  const trigger = createAutomationTrigger("github", "issue_labeled");
  const onChange = await renderSentence(trigger);
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Label"]');
  expect(input).not.toBeNull();
  expect(input!.value).toBe("");
  expect(input!.placeholder).toBe("any label");
  expect(container.textContent).toContain("added to issue");

  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(input, "auto-fix");
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(onChange).toHaveBeenCalledWith({ ...trigger, label: "auto-fix" });
});

it("shows the saved label and words the sentence for pull requests", async () => {
  await renderSentence(
    createAutomationTrigger("github", "pull_request_labeled", {
      label: "needs-review",
    }),
  );
  expect(container.querySelector<HTMLInputElement>('input[aria-label="Label"]')?.value).toBe(
    "needs-review",
  );
  expect(container.textContent).toContain("added to pull request");
});

it("has no label field on triggers that are not about labels", async () => {
  await renderSentence(createAutomationTrigger("github", "issue_reopened"));
  expect(container.querySelector('input[aria-label="Label"]')).toBeNull();
  expect(container.textContent).toContain("Issue reopened");
});

/** `fillers` adds that many other local automations to the collection. */
async function renderControlEditor(overrides: Partial<Automation> = {}, fillers = 0) {
  const automation = hostRow(overrides);
  const others: Automation[] = Array.from({ length: fillers }, (_, index) => ({
    ...automation,
    id: `filler-${index}`,
    name: `Filler ${index}`,
  }));
  fakeHost = installFakeHost([automation, ...others]);
  await act(async () => root.render(createElement(AutomationsView, props(automation.cwd))));
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Open Controls review"]')!.click(),
  );
  return automation;
}

/** The selected automation's name: the editor's field, or a saved Host repeat's detail title. */
function shownName() {
  return (
    container.querySelector<HTMLInputElement>('[aria-label="Automation name"]')?.value ??
    container.querySelector(".automation-detail-summary h2")?.textContent ??
    undefined
  );
}

async function changeInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("offers filters and all four status choices for one automation", async () => {
  await renderControlEditor();
  expect(container.querySelector('[aria-label="Filter automations"]')).not.toBeNull();
  expect(container.querySelectorAll("[data-automation-overview] [role=radio]")).toHaveLength(4);
});

it("opens the collection before a detail on a narrow pane", async () => {
  const automation = hostRow();
  installFakeHost([automation]);
  await act(async () => root.render(createElement(AutomationsView, props(automation.cwd))));
  await vi.waitFor(() => expect(shownName()).toBe(automation.name));
  expect(container.querySelector(".automation-layout")?.hasAttribute("data-list-open")).toBe(true);

  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Open Controls review"]')!.click(),
  );
  expect(container.querySelector(".automation-layout")?.hasAttribute("data-list-open")).toBe(false);
});

it("shows Host next runs and project-scan origin in the collection", async () => {
  await renderControlEditor({
    hostTemplate: { kind: "project-scan", sourceStewardId: "steward" },
    nextRunAt: new Date(2030, 4, 8, 9).getTime(),
  });
  const row = container.querySelector('[aria-label="Open Controls review"]');
  expect(row?.textContent).toContain("Project scan");
  expect(row?.textContent).toContain("Next:");
});

it("keeps edited drafts while the compact filter popover changes and resets the collection", async () => {
  await renderControlEditor({}, 7);
  const name = container.querySelector<HTMLInputElement>('[aria-label="Automation name"]')!;
  await changeInput(name, "Retained draft");
  const filter = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Filter automations"]',
  )!;
  await act(async () => filter.click());
  const search = document.querySelector<HTMLInputElement>(
    '[role="dialog"][aria-label="Filter automations"] input',
  )!;
  await changeInput(search, "no-match");
  expect(filter.hasAttribute("data-button-selected")).toBe(true);
  expect(filter.textContent?.trim()).toBe("1");
  expect(filter.closest("[data-filter-trigger]")?.hasAttribute("data-filter-active")).toBe(true);
  expect(container.querySelector('[aria-label="Open Controls review"]')).toBeNull();
  expect(name.value).toBe("Retained draft");
  // The trigger's own reset is the only one.
  expect(
    Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[role="dialog"][aria-label="Filter automations"] button',
      ),
    ).some((node) => node.textContent?.trim() === "Reset"),
  ).toBe(false);
  const reset = container.querySelector<HTMLButtonElement>('button[aria-label="Reset filters"]')!;
  await act(async () => reset.click());
  expect(container.querySelector('[aria-label="Open Controls review"]')).not.toBeNull();
  expect(filter.hasAttribute("data-button-selected")).toBe(false);
  expect(name.value).toBe("Retained draft");
});

it("restores unsaved automation work after returning to the tool without sharing it with another host", async () => {
  await renderControlEditor();
  await changeInput(
    container.querySelector<HTMLInputElement>('[aria-label="Automation name"]')!,
    "Unsaved owner draft",
  );
  await act(async () => root.unmount());
  root = createRoot(container);
  const show = async (cwd: string) => {
    await act(async () =>
      root.render(
        createElement(AutomationsView, {
          cwd,
          recents: [],
          onLaunch: vi.fn(),
          onOpenSession: vi.fn(),
          onOpenBackgroundSession: vi.fn(),
        }),
      ),
    );
  };
  await show("/work/controls");
  expect(container.querySelector<HTMLInputElement>('[aria-label="Automation name"]')?.value).toBe(
    "Unsaved owner draft",
  );
  await act(async () => root.unmount());
  root = createRoot(container);
  await show("remote://other-machine/work/controls");
  // The default view is the selected automation's detail; the other scope's draft stays out of it.
  expect(
    container.querySelector<HTMLInputElement>('[aria-label="Automation name"]')?.value,
  ).not.toBe("Unsaved owner draft");
  expect(fakeHost.save).not.toHaveBeenCalled();
});

it("searches trigger events by name and saves the added schedule", async () => {
  await renderControlEditor({ triggers: [] });
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label^="Add trigger:"]')!;
  const before = container.querySelectorAll('[aria-label="Remove trigger"]').length;
  await act(async () => trigger.click());
  const search = document.querySelector<HTMLInputElement>('input[placeholder="Search triggers"]')!;
  // Provider events cannot wake a Host automation, so searching one finds nothing to add.
  await changeInput(search, "GitHub");
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(0);
  expect(container.querySelectorAll('[aria-label="Remove trigger"]')).toHaveLength(before);
  await changeInput(search, "Daily");
  const daily = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(
    (node) => !node.disabled && node.textContent?.includes("Daily"),
  )!;
  await act(async () => daily.click());
  expect(container.querySelectorAll('[aria-label="Remove trigger"]')).toHaveLength(before + 1);
  const save = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
    (node) => node.textContent?.trim() === "Save",
  )!;
  await act(async () => save.click());
  const saved = fakeHost.save.mock.calls[0]![1];
  expect(saved.triggers).toHaveLength(1);
  expect(saved.triggers[0]).toEqual(
    expect.objectContaining({ kind: "time", scheduleKind: "daily" }),
  );
});

it("deletes directly from the editor and keeps the confirmation gate", async () => {
  await renderControlEditor();
  expect(container.querySelector('[aria-label="Automation actions"]')).toBeNull();
  const remove = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
    (entry) => entry.textContent?.trim() === "Delete",
  )!;
  await act(async () => remove.click());
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.textContent).toContain("and its run history?");
  await act(async () =>
    Array.from(dialog.querySelectorAll("button"))
      .find((entry) => entry.textContent?.trim() === "Cancel")!
      .click(),
  );
  expect(fakeHost.remove).not.toHaveBeenCalled();
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("blocks duplicate run actions and deletion while a manual run is pending", async () => {
  await renderControlEditor();
  let finish!: () => void;
  fakeHost.run.mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  const run = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
    (node) => node.textContent?.trim() === "Run now",
  )!;
  await act(async () => run.click());
  expect(run.getAttribute("aria-busy")).toBe("true");
  expect(run.getAttribute("aria-disabled")).toBe("true");
  await act(async () => run.click());
  expect(fakeHost.run).toHaveBeenCalledOnce();
  const remove = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
    (entry) => entry.textContent?.trim() === "Delete",
  )!;
  expect(remove.disabled || remove.getAttribute("aria-disabled") === "true").toBe(true);
  await act(async () => finish());
  expect(run.disabled).toBe(false);
});

it("runs directly from the list and keeps progress on the initiating button", async () => {
  await renderControlEditor();
  const run = container.querySelector<HTMLButtonElement>(
    '.automation-list button[aria-label^="Run "]',
  )!;
  expect(run).toBeTruthy();
  let finish!: () => void;
  fakeHost.run.mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => run.click());
  expect(run.getAttribute("aria-busy")).toBe("true");
  await act(async () => run.click());
  expect(fakeHost.run).toHaveBeenCalledOnce();
  await act(async () => finish());
  expect(run.getAttribute("aria-busy")).toBeNull();
});

it("keeps toggle progress on its automation and allows retry after a failed change", async () => {
  await renderControlEditor();
  let fail!: (reason: Error) => void;
  fakeHost.enable.mockReturnValueOnce(
    new Promise<void>((_resolve, reject) => {
      fail = reject;
    }),
  );
  const toggle = container.querySelector<HTMLButtonElement>(
    '[role="switch"][aria-label="Pause Controls review"]',
  )!;
  toggle.focus();
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-busy")).toBe("true");
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(toggle);
  await act(async () => toggle.click());
  expect(fakeHost.enable).toHaveBeenCalledOnce();
  await act(async () => fail(new Error("Automation unavailable")));
  expect(toggle.hasAttribute("aria-busy")).toBe(false);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  // A short readable reason is shown as written under the title, not behind Details.
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Automation unavailable",
  );
  await act(async () => toggle.click());
  expect(fakeHost.enable).toHaveBeenCalledTimes(2);
});

it("offers no second trigger once a Host automation holds its one trigger", async () => {
  await renderControlEditor();
  expect(container.querySelector('button[aria-label^="Add trigger:"]')).toBeNull();
  expect(container.querySelectorAll('[aria-label="Remove trigger"]')).toHaveLength(1);
});

it("locks editable fields while keeping save feedback focusable", async () => {
  await renderControlEditor();
  let rejectSave!: (reason: Error) => void;
  fakeHost.save.mockReturnValue(
    new Promise<Automation>((_resolve, reject) => {
      rejectSave = reject;
    }),
  );
  const name = container.querySelector<HTMLInputElement>('[aria-label="Automation name"]')!;
  await changeInput(name, "Submitted review");
  const form = name.closest("form")!;
  const save = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  save.focus();
  await act(async () =>
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(form.hasAttribute("inert")).toBe(false);
  expect(form.querySelector(".automation-scroll")?.hasAttribute("inert")).toBe(true);
  expect(save.closest("[inert]")).toBeNull();
  expect(save.getAttribute("aria-busy")).toBe("true");
  expect(document.activeElement).toBe(save);
  expect(form.getAttribute("aria-busy")).toBe("true");
  expect(name.disabled).toBe(true);
  const reset = Array.from(form.querySelectorAll<HTMLButtonElement>("button")).find(
    (node) => node.textContent?.trim() === "Reset",
  )!;
  await act(async () => reset.click());
  // A second submit while the first is pending is ignored.
  await act(async () =>
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(fakeHost.save).toHaveBeenCalledOnce();
  await act(async () => rejectSave(new Error("Save unavailable")));
  expect(form.hasAttribute("inert")).toBe(false);
  expect(form.getAttribute("aria-busy")).toBe("false");
  expect(name.disabled).toBe(false);
  expect(name.value).toBe("Submitted review");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Save unavailable");
  await changeInput(name, "Retry review");
  expect(name.value).toBe("Retry review");
});

it("locks new automation creation until its submitted snapshot finishes saving", async () => {
  await renderControlEditor();
  const findButton = (text: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (node) => node.textContent?.trim() === text,
    )!;
  await act(async () => findButton("New automation").click());
  // The editor opens at once, and its footer offers the templates.
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label^="Template"]')!.click(),
  );
  const template = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (option) => option.textContent?.includes("Find critical bugs"),
  )!;
  await act(async () => template.click());
  const name = document.querySelector<HTMLInputElement>(
    '[role="dialog"] [aria-label="Automation name"]',
  )!;
  await changeInput(name, "Created review");
  const settle = fakeHost.save.getMockImplementation()!;
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  fakeHost.save.mockImplementation(async (machines, draft) => {
    await gate;
    return settle(machines, draft);
  });
  await act(async () => findButton("Create").click());
  const form = name.closest("form")!;
  expect(form.hasAttribute("inert")).toBe(false);
  expect(findButton("Create").getAttribute("aria-busy")).toBe("true");
  expect(findButton("Create").closest("[inert]")).toBeNull();
  expect(name.disabled).toBe(true);
  // A new draft is already the editor, so there is no second New automation to start over with.
  expect(findButton("New automation")).toBeUndefined();
  await act(async () => findButton("Cancel").click());
  expect(document.querySelector('[role="dialog"] [aria-label="Automation name"]')).toBe(name);
  expect(fakeHost.save).toHaveBeenCalledOnce();
  await act(async () => finish());
  const savedName = container.querySelector<HTMLInputElement>('[aria-label="Automation name"]')!;
  expect(savedName.value).toBe("Created review");
  expect(savedName.disabled).toBe(false);
  expect(savedName.closest("form")!.hasAttribute("inert")).toBe(false);
});

it("keeps same-ID local and host automations independent and preserves the host project during edits", async () => {
  const base: Automation = {
    ...newAutomationDraft("/work/controls", "codex", "model"),
    id: "controls-automation",
    name: "Host A review",
    prompt: "Review changes",
    nextRunAt: 0,
    createdAt: 1,
    updatedAt: 1,
    // A background automation holds exactly one time trigger.
    triggers: [createAutomationTrigger("time", "daily")],
    host: { machineId: "host-a", machineName: "Host A", projectId: "project-a" },
  };
  const other: Automation = {
    ...base,
    name: "Host B review",
    cwd: "remote://host-b/work/controls",
    host: { machineId: "host-b", machineName: "Host B", projectId: "project-b" },
  };
  let hosts = [hostRow(), base, other];
  const lists = vi
    .spyOn(hostAutomationClient, "listHostAutomationResults")
    .mockImplementation(async () =>
      hosts.map((automation) => ({
        machineId: automation.host!.machineId,
        machineName: automation.host!.machineName,
        data: [automation],
        status: "ok" as const,
        stale: false,
      })),
    );
  const history = vi.spyOn(hostAutomationClient, "listHostAutomationRuns").mockResolvedValue([]);
  const save = vi
    .spyOn(hostAutomationClient, "saveHostAutomation")
    .mockImplementation(async (_machines, draft) => {
      const saved = { ...base, ...draft };
      hosts = [hosts[0]!, saved, other];
      return saved;
    });
  const run = vi.spyOn(hostAutomationClient, "runHostAutomationNow").mockResolvedValue(undefined);
  const remove = vi
    .spyOn(hostAutomationClient, "deleteHostAutomation")
    .mockResolvedValue(undefined);
  // Host A is this computer's Host, connected, so the composer can save to it.
  const probe = vi.spyOn(hostAutomationClient, "probeMachines").mockResolvedValue({
    capable: [
      {
        id: "host-a",
        name: "Host A",
        endpoint: "http://127.0.0.1:3774",
        environmentId: "env-a",
        localHost: true,
      },
    ],
    outdated: [],
    unreachable: [],
    unreachableMachines: [],
    unreachableErrors: {},
  });
  try {
    await act(async () => root.render(createElement(AutomationsView, props("/work/controls"))));
    const open = async (name: string) =>
      act(async () =>
        container.querySelector<HTMLButtonElement>(`[aria-label="Open ${name}"]`)!.click(),
      );
    await open("Host A review");
    expect(shownName()).toBe("Host A review");
    const detailButton = (label: string) =>
      Array.from(
        container.querySelectorAll<HTMLButtonElement>(".automation-workspace button"),
      ).find((button) => button.textContent?.trim() === label)!;
    // A saved Host automation is edited in the work composer.
    await act(async () => detailButton("Edit").click());
    const composer = document.querySelector<HTMLFormElement>(
      '[role="dialog"] form[aria-label="Edit repeat"]',
    )!;
    expect(composer).not.toBeNull();
    // It keeps its project: the chip is text, not a picker.
    expect(composer.querySelector('button[aria-label^="Project"]')).toBeNull();
    await changeInput(
      composer.querySelector<HTMLInputElement>('input[aria-label="Title"]')!,
      "Edited host A",
    );
    await act(async () =>
      composer.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );

    expect(save).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({
        id: base.id,
        cwd: base.cwd,
        name: "Edited host A",
        // The edit sends what each run makes and whether it is reviewed.
        hostReview: true,
        hostAction: undefined,
      }),
    );
    expect(document.querySelector('[role="dialog"] form[aria-label="Edit repeat"]')).toBeNull();
    expect(container.querySelector('[aria-label="Open Host B review"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Open Controls review"]')).not.toBeNull();
    await open("Host B review");
    expect(shownName()).toBe("Host B review");
    expect(history).toHaveBeenLastCalledWith(expect.objectContaining({ host: other.host }));
    expect(container.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
    await act(async () => detailButton("Run now").click());
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ host: other.host }));
    await act(async () => detailButton("Delete").click());
    await act(async () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
        .find((entry) => entry.textContent?.trim() === "Delete")!
        .click(),
    );
    expect(remove).toHaveBeenCalledWith(expect.objectContaining({ host: other.host }));
    expect(container.querySelector('[aria-label="Open Host B review"]')).toBeNull();
    expect(container.querySelector('[aria-label="Open Edited host A"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Open Controls review"]')).not.toBeNull();
  } finally {
    lists.mockRestore();
    history.mockRestore();
    save.mockRestore();
    run.mockRestore();
    remove.mockRestore();
    probe.mockRestore();
  }
});

it("keeps event runs distinct from the current time schedule without event metadata", async () => {
  await openHistory("Event history", [
    {
      id: "event-run",
      automationId: "history-automation",
      trigger: "event",
      scheduledFor: 1,
      createdAt: 1,
      status: "succeeded",
    },
  ]);
  const row = container.querySelector('[data-run-status="succeeded"]');
  expect(row?.textContent).toContain("Event");
  expect(row?.textContent).not.toContain("Scheduled");
});

it("keeps inspector errors behind Details and distinguishes empty history", async () => {
  const Inspector = withQueryClient(AutomationInspector);
  const automation = hostRow();
  const renderHistory = async (selectedRuns: AutomationRun[], selectedRunsError?: string) =>
    act(async () =>
      root.render(
        createElement(Inspector, {
          automation,
          projectLabel: "Project",
          isSelected: true,
          selectedRuns,
          selectedRunsError,
          queryVisible: true,
          running: false,
          disabled: false,
          hasDraft: false,
          onClose: vi.fn(),
          onRun: vi.fn(),
          onEdit: vi.fn(),
        }),
      ),
    );
  await renderHistory([]);
  expect(document.body.textContent).toContain("This automation has not run yet.");
  await renderHistory([], "History unavailable");
  expect(document.body.textContent).toContain("Could not load recent runs.");
  expect(document.body.textContent).not.toContain("This automation has not run yet.");
  await renderHistory([
    {
      id: "failed",
      automationId: automation.id,
      trigger: "scheduled",
      scheduledFor: 1000,
      createdAt: 1000,
      status: "failed",
      error: "Transport failure",
    },
  ]);
  expect(document.body.textContent).not.toContain("Transport failure");
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label="Details: Failed"]')!.click(),
  );
  expect(document.body.textContent).toContain("Transport failure");
});

it("explains exhausted model skips before technical details in both history and inspector, including legacy errors", async () => {
  const explanation =
    "No eligible model was available. Check your model limits and connected accounts in Settings.";
  const structuredRun: AutomationRun = {
    id: "skipped-structured",
    automationId: "history-automation",
    trigger: "scheduled",
    scheduledFor: 1000,
    createdAt: 1000,
    status: "skipped",
    reason: "no_eligible_model",
    error: "Skipped: no eligible automation model (first: belowLimit).",
  };
  const legacyRun: AutomationRun = {
    id: "skipped-legacy",
    automationId: "history-automation",
    trigger: "scheduled",
    scheduledFor: 2000,
    createdAt: 2000,
    status: "skipped",
    error: "Skipped: no eligible automation model (legacy: belowLimit).",
  };
  const noDiagRun: AutomationRun = {
    id: "skipped-reason-only",
    automationId: "history-automation",
    trigger: "scheduled",
    scheduledFor: 3000,
    createdAt: 3000,
    status: "skipped",
    reason: "no_eligible_model",
  };

  await openHistory("Skipped history", [structuredRun, legacyRun, noDiagRun]);
  const rows = container.querySelectorAll('[data-run-status="skipped"]');
  expect(rows).toHaveLength(3);
  for (const row of rows) expect(row.textContent).toContain(explanation);
  expect(container.textContent).not.toContain("first: belowLimit");
  expect(container.textContent).not.toContain("legacy: belowLimit");
  // Diagnostics remain optional: 2 runs have error details, 1 has reason only.
  const detailButtons = container.querySelectorAll<HTMLButtonElement>(
    '[aria-label^="Details: Skipped"]',
  );
  expect(detailButtons).toHaveLength(2);
  await act(async () => detailButtons[0]!.click());
  expect(document.body.textContent).toContain("first: belowLimit");

  // Inspector shows the same actionable explanation before technical details.
  act(() => root.render(null));
  const Inspector = withQueryClient(AutomationInspector);
  const automation = hostRow({ id: "history-automation" });
  await act(async () =>
    root.render(
      createElement(Inspector, {
        automation,
        projectLabel: "Project",
        isSelected: true,
        selectedRuns: [structuredRun, legacyRun],
        queryVisible: true,
        running: false,
        disabled: false,
        hasDraft: false,
        onClose: vi.fn(),
        onRun: vi.fn(),
        onEdit: vi.fn(),
      }),
    ),
  );
  expect(document.body.textContent).toContain(explanation);
  expect(document.body.textContent).not.toContain("first: belowLimit");
  expect(document.body.textContent).not.toContain("legacy: belowLimit");
  const inspectorDetails = document.querySelectorAll<HTMLButtonElement>(
    '[aria-label="Details: Skipped"]',
  );
  expect(inspectorDetails).toHaveLength(2);
  // Timeline sorts newest first: legacyRun (2000) precedes structuredRun (1000).
  await act(async () => inspectorDetails[0]!.click());
  expect(document.body.textContent).toContain("legacy: belowLimit");
  await act(async () => inspectorDetails[1]!.click());
  expect(document.body.textContent).toContain("first: belowLimit");
});

it("opens epic-only plan runs in history and inspector for the run's specific machine without false session reasons", async () => {
  const remoteMachine = {
    id: "remote-mac",
    name: "Mac Studio",
    endpoint: "https://mac.example",
    environmentId: "env-remote",
  };
  const planConfig = (id: string, name: string, projectId: string) => ({
    id,
    name,
    prompt: "Review changes",
    projectId,
    harness: "codex" as const,
    model: "model",
    modelSettings: {},
    runtimeMode: "supervised" as const,
    scheduleKind: "daily" as const,
    minute: 0,
    time: "09:00",
    dayOfWeek: 1,
    maxRunMinutes: 20,
    maxRunsPerDay: 4,
    enabled: true,
    action: "plan" as const,
    nextRunAt: 0,
    createdAt: 1,
    updatedAt: 1,
  });
  const primaryPlan = hostRow({
    id: "plan-local",
    name: "Local nightly plan",
    workRecipe: undefined,
    host: {
      ...LOCAL_HOST,
      configuration: planConfig("plan-local", "Local nightly plan", LOCAL_HOST.projectId),
    },
  });
  const remotePlan = hostRow({
    id: "plan-remote",
    name: "Remote weekly plan",
    cwd: "remote://env-remote/work/app",
    workRecipe: undefined,
    host: {
      machineId: remoteMachine.id,
      machineName: remoteMachine.name,
      environmentId: remoteMachine.environmentId,
      projectId: "proj-remote",
      configuration: planConfig("plan-remote", "Remote weekly plan", "proj-remote"),
    },
  });
  const runsByAutomation: Record<string, AutomationRun[]> = {
    "plan-local": [
      {
        id: "epic-running",
        automationId: "plan-local",
        trigger: "scheduled",
        scheduledFor: 1000,
        createdAt: 1000,
        status: "running",
        epicId: "epic-1",
      },
      {
        id: "epic-done",
        automationId: "plan-local",
        trigger: "scheduled",
        scheduledFor: 2000,
        createdAt: 2000,
        status: "succeeded",
        epicId: "epic-2",
      },
      {
        id: "epic-skipped",
        automationId: "plan-local",
        trigger: "scheduled",
        scheduledFor: 3000,
        createdAt: 3000,
        status: "skipped",
        reason: "no_eligible_model",
      },
    ],
    "plan-remote": [
      {
        id: "remote-epic-done",
        automationId: "plan-remote",
        trigger: "manual",
        scheduledFor: 4000,
        createdAt: 4000,
        status: "succeeded",
        epicId: "epic-remote-9",
      },
    ],
  };

  installFakeHost([primaryPlan, remotePlan]);
  vi.spyOn(hostAutomationClient, "probeMachines").mockResolvedValue({
    capable: [LOCAL_MACHINE, remoteMachine],
    outdated: [],
    unreachable: [],
    unreachableMachines: [],
    unreachableErrors: {},
  });
  vi.spyOn(hostAutomationClient, "listHostAutomationRuns").mockImplementation(
    async (automation) => runsByAutomation[automation.id] ?? [],
  );

  const onOpenEpic = vi.fn();
  await act(async () =>
    root.render(
      createElement(AutomationsView, {
        ...props(),
        onOpenEpic,
      }),
    ),
  );
  await act(async () => void (await Promise.resolve()));
  await act(async () => void (await Promise.resolve()));

  // Select local plan automation and check its history rows in HostRepeatDetail.
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Open Local nightly plan"]')!.click(),
  );
  await act(async () => void (await Promise.resolve()));

  const runningRow = container.querySelector(
    '[data-run-status="running"] button',
  ) as HTMLButtonElement;
  const doneRow = container.querySelector(
    '[data-run-status="succeeded"] button',
  ) as HTMLButtonElement;
  const skippedRow = container.querySelector(
    '[data-run-status="skipped"] button',
  ) as HTMLButtonElement;
  expect(runningRow.getAttribute("aria-disabled")).not.toBe("true");
  expect(doneRow.getAttribute("aria-disabled")).not.toBe("true");
  expect(skippedRow.getAttribute("aria-disabled")).toBe("true");
  expect(container.textContent).not.toContain("This run has no session yet");

  await act(async () => runningRow.click());
  expect(onOpenEpic).toHaveBeenLastCalledWith({
    machineId: LOCAL_HOST.machineId,
    environmentId: LOCAL_HOST.environmentId,
    projectId: LOCAL_HOST.projectId,
    cwd: primaryPlan.cwd,
    epicId: "epic-1",
  });
  await act(async () => doneRow.click());
  expect(onOpenEpic).toHaveBeenLastCalledWith({
    machineId: LOCAL_HOST.machineId,
    environmentId: LOCAL_HOST.environmentId,
    projectId: LOCAL_HOST.projectId,
    cwd: primaryPlan.cwd,
    epicId: "epic-2",
  });

  // Open inspector for the remote automation, then select the local automation so the inspector
  // displays another automation's run and must still navigate to the remote machine and epic.
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Open Remote weekly plan"]')!.click(),
  );
  await act(async () => void (await Promise.resolve()));
  const inspectRemote = container.querySelector<HTMLButtonElement>(
    '[aria-label="Inspect Remote weekly plan"]',
  );
  expect(inspectRemote).not.toBeNull();
  await act(async () => inspectRemote!.click());
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Open Local nightly plan"]')!.click(),
  );
  await act(async () => void (await Promise.resolve()));
  await act(async () => void (await Promise.resolve()));

  const openEpicBtn = [...document.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === "Open epic",
  );
  expect(openEpicBtn).toBeTruthy();
  await act(async () => openEpicBtn!.click());
  expect(onOpenEpic).toHaveBeenLastCalledWith({
    machineId: remoteMachine.id,
    environmentId: remoteMachine.environmentId,
    projectId: "proj-remote",
    cwd: remotePlan.cwd,
    epicId: "epic-remote-9",
  });
});

it("keeps a failed run's full error outside its disabled session button", async () => {
  const error = "Complete failure detail. ".repeat(80);
  await openHistory("Failed history", [
    {
      id: "failed-run",
      automationId: "history-automation",
      trigger: "manual",
      scheduledFor: 1,
      createdAt: 1,
      status: "failed",
      error,
    },
  ]);
  const details = container.querySelector<HTMLButtonElement>('[aria-label^="Details: Failed"]')!;
  expect(container.textContent).not.toContain("Automation run failed or was skipped.");
  expect(details.closest("li")?.querySelector('button[aria-disabled="true"]')).not.toBeNull();
  await act(async () => details.click());
  expect(document.body.textContent).toContain(error);
});

it.each([
  [100, true],
  [2, false],
])(
  "shows the run-history limit note only when the bounded read is full (%i runs)",
  async (count, limited) => {
    const runs = Array.from({ length: count }, (_, index) => ({
      id: `limited-run-${index}`,
      automationId: "history-automation",
      trigger: "manual",
      scheduledFor: index + 1,
      createdAt: index + 1,
      status: "succeeded",
    }));
    await openHistory("Limited history", runs);
    const note = "Showing the latest 100 runs. Older runs may not be shown.";
    expect(container.textContent.includes(note)).toBe(limited);
  },
);

it("leaves running again to Run now: a failed row has no second Retry", async () => {
  await renderControlEditor({ lastRunStatus: "failed" });
  const row = container.querySelector('[aria-label="Open Controls review"]')!.closest("li")!;
  expect(
    Array.from(row.querySelectorAll("button")).some((node) => node.textContent?.trim() === "Retry"),
  ).toBe(false);
  expect(row.textContent).toContain("Failed");
});

it("jumps to a matching automation from the command dialog", async () => {
  await renderControlEditor({}, 1);
  await act(async () => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, cancelable: true }),
    );
  });
  const search = document.querySelector<HTMLInputElement>(
    "[data-automation-command-dialog] input",
  )!;
  await changeInput(search, "Filler 0");
  await act(async () => {
    search.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  expect(document.querySelector("[data-automation-command-dialog]")).toBeNull();
  expect(shownName()).toBe("Filler 0");
});
