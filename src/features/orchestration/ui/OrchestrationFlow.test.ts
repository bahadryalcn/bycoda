import { OrchestrationPreview } from "./OrchestrationPreview";
// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => []),
  isTauri: () => false,
  convertFileSrc: (path: string) => path,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onFocusChanged: async () => () => {} }),
}));
vi.mock("../../../integrations/harness/core/availability", () => ({
  getHarnessAvailabilitySnapshot: () => 0,
  hasProbedHarnessAvailability: () => true,
  isHarnessAvailable: () => true,
  harnessUnavailableHint: () => "",
  probeHarnessAvailability: async () => {},
  subscribeHarnessAvailability: () => () => {},
}));
vi.mock("../../../integrations/harness/core/registry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../integrations/harness/core/registry")>()),
  refreshHarnessCatalogs: async () => {},
  isLiveHarness: () => true,
}));
vi.mock("../../sessions/ui/ModelPicker", () => ({ ModelPicker: () => null }));
// Every session now renders through its Host binding; this test only exercises the pane layout.
vi.mock("../../connections/public/RemoteSession", () => ({
  RemoteSession: ({ render }: { render: (overrides: object) => unknown }) => render({}),
}));
vi.mock("../../sessions/ui/SessionReview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../sessions/ui/SessionReview")>()),
  SessionReview: ({ undoLockReason }: { undoLockReason?: "session" | "orchestration" }) =>
    createElement("div", { "data-review-undo-locked": String(undoLockReason ?? "none") }),
}));
vi.mock("../model/orchestration", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/orchestration")>()),
  orchestrator: {
    subscribe: () => () => {},
    snapshot: () => emptyRuns,
    hydrate: async () => {},
    show: async () => {},
    waitingFor: () => undefined,
    resumeBlocker: vi.fn(() => undefined),
    resumeLeadBusy: vi.fn(() => false),
    start: vi.fn(async () => {}),
    cancelTask: vi.fn(async () => {}),
  },
}));

import { Composer } from "../../sessions/ui/Composer";
import { AgentTranscript } from "../../sessions/ui/AgentTranscript";
import { SessionPane } from "../../sessions/ui/SessionPane";
import { OrchestrationActions, OrchestrationWorkers } from "./OrchestrationActions";
import { newSession } from "../../sessions/model/session";
import { setComposerWorkMode } from "../../sessions/model/draftCache";
import {
  orchestrator,
  type OrchestrationRun,
  type OrchestrationTask,
} from "../model/orchestration";
import type { OrchestrationSummary } from "../model/orchestrationSummary";
import { OrchestrationSidebarAgents } from "./OrchestrationSidebarAgents";
import {
  modelsFor,
  setHarnessModels,
  resetHarnessModelOverlays,
} from "../../sessions/model/models";
import type { OrchestrationProposal } from "../model/orchestrationPlan";
import { invoke } from "@tauri-apps/api/core";

const emptyRuns: OrchestrationRun[] = [];
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  // A rejected send keeps the picked mode for its session; start each test without one.
  setComposerWorkMode("lead", undefined);
  vi.mocked(orchestrator.resumeBlocker).mockReturnValue(undefined);
  vi.mocked(orchestrator.resumeLeadBusy).mockReturnValue(false);
  setHarnessModels("codex", [
    {
      id: "codex:one",
      harness: "codex",
      name: "Worker One",
      settings: [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          kind: "select",
          value: "high",
          options: [
            { value: "xhigh", label: "Extra High" },
            { value: "high", label: "High" },
          ],
        },
      ],
    },
    { id: "codex:two", harness: "codex", name: "Worker Two" },
  ]);
  setHarnessModels("claude", [
    {
      id: "claude:two",
      harness: "claude",
      name: "Worker Two",
      settings: [
        {
          id: "effort",
          label: "Effort",
          kind: "select",
          value: "high",
          options: [
            { value: "xhigh", label: "Extra High" },
            { value: "high", label: "High" },
          ],
        },
      ],
    },
  ]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetHarnessModelOverlays();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  emptyRuns.length = 0;
});
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((element) => element.textContent?.includes(text))!;
async function click(element: Element) {
  expect(element).toBeTruthy();
  await act(async () => {
    (element as HTMLElement).click();
  });
}
async function press(element: Element, key: string) {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}
async function hover(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    element.dispatchEvent(new Event("pointermove", { bubbles: true }));
  });
}
async function input(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("orchestration composer and card", () => {
  it("reveals full task and model identities in expanded worker details without another workspace", async () => {
    const title = "Uzun görev / مساحة العمل 👩🏽‍💻 " + "long-task-name".repeat(12);
    const modelName = "Detailed model " + "long-model-name".repeat(16);
    setHarnessModels("codex", [{ id: "codex:long", name: modelName, harness: "codex" }]);
    const summary: OrchestrationSummary = {
      status: "active",
      live: true,
      tasks: [
        {
          sessionId: "long-worker",
          title,
          harness: "codex",
          model: "codex:long",
          status: "running",
        },
      ],
    };
    await act(async () =>
      root.render(createElement(OrchestrationSidebarAgents, { leadId: "lead", summary })),
    );
    const trigger = container.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!;
    await click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(
      [...trigger.querySelectorAll('[data-wrap="anywhere"]')].some(
        (node) => node.textContent === title,
      ),
    ).toBe(true);
    const fullModel = [...container.querySelectorAll('[data-wrap="anywhere"]')].find(
      (node) => node.textContent === modelName,
    );
    expect(fullModel).toBeDefined();
    expect(fullModel?.getAttribute("data-truncate")).not.toBe("true");
    // The harness is the row icon alone; the details no longer repeat its name as text.
    expect(container.textContent).not.toContain("Codex");
  });

  it("keeps readonly proposal and task identities readable after assignment editing ends", async () => {
    const title = "Uzun onaylanmış görev / مساحة العمل " + "long-title".repeat(18);
    const name = "Approved model " + "long-model".repeat(18);
    const choice = { harness: "codex" as const, model: "codex:long", name };
    const proposal: OrchestrationProposal = {
      version: 1,
      leadId: "lead",
      cwd: "/repo",
      request: "Build",
      author: choice,
      settings: { choices: [choice], maxWorkers: 2 },
      status: "approved",
      title,
      summary: "",
      tasks: [
        {
          id: "long",
          title,
          prompt: "Preserved instructions",
          harness: "codex",
          model: "codex:long",
          files: [],
          dependsOn: [],
        },
      ],
    };
    await act(async () =>
      root.render(
        createElement(OrchestrationPreview, {
          block: { id: "long-proposal", role: "plan", text: "", orchestration: proposal },
        }),
      ),
    );
    await click(container.querySelector('[aria-expanded="false"]')!);
    expect(
      [...container.querySelectorAll('[data-wrap="anywhere"]')].filter(
        (node) => node.textContent === title,
      ),
    ).toHaveLength(2);
    expect(
      [...container.querySelectorAll('[data-wrap="anywhere"]')].some(
        (node) => node.textContent === name,
      ),
    ).toBe(true);
    expect(container.textContent).toContain("Preserved instructions");
    expect(container.textContent).toContain("2 parallel workers");
    expect(container.textContent).not.toContain("Shared project folder");
    expect(container.querySelector("input")).toBeNull();
  });
  it("toggles a badge through the plus menu and submits without a team setup or execution", async () => {
    const model = modelsFor("codex")[0];
    const submit = vi.fn();
    await act(async () =>
      root.render(
        createElement(Composer, {
          focused: false,
          harness: "codex",
          model: model.id,
          runtimeMode: "supervised",
          cwd: "/repo",
          executionCwd: "/repo",
          sessionId: "lead",
          initialDraft: "Build settings",
          hideProjectPicker: true,
          hideBranchPicker: true,
          onFocus: () => {},
          onCwdChange: () => {},
          onModelChange: () => {},
          onRuntimeModeChange: () => {},
          onSubmit: submit,
        }),
      ),
    );
    await click(document.querySelector('button[aria-label="Mode"]')!);
    expect(button("Plan mode")).toBeTruthy();
    await click(button("Orchestrator"));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector('[aria-label="Turn off Orchestrator mode"]')).not.toBeNull();
    await click(document.querySelector('[aria-label="Turn off Orchestrator mode"]')!);
    expect(document.querySelector('[aria-label="Turn off Orchestrator mode"]')).toBeNull();
    await click(document.querySelector('button[aria-label="Mode"]')!);
    await click(button("Plan mode"));
    expect(document.querySelector('[aria-label="Turn off Plan mode"]')).not.toBeNull();
    await click(document.querySelector('button[aria-label="Mode"]')!);
    await click(button("Orchestrator"));
    expect(document.querySelector('[aria-label="Turn off Plan mode"]')).toBeNull();
    const textarea = container.querySelector("textarea")!;
    await act(async () =>
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(submit).toHaveBeenCalledWith(
      "Build settings",
      [],
      expect.objectContaining({ intent: "orchestrate" }),
    );
    expect(document.querySelector('[aria-label="Turn off Orchestrator mode"]')).toBeNull();
    expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "control_enable")).toBe(
      false,
    );
  });
  it("preserves the draft and selected mode when the app rejects submission", async () => {
    const model = modelsFor("codex")[0];
    const submit = vi.fn(() => false);
    await act(async () =>
      root.render(
        createElement(Composer, {
          focused: false,
          harness: "codex",
          model: model.id,
          runtimeMode: "supervised",
          cwd: "/repo",
          executionCwd: "/repo",
          sessionId: "lead",
          initialDraft: "Do not lose this message",
          hideProjectPicker: true,
          hideBranchPicker: true,
          onFocus: () => {},
          onCwdChange: () => {},
          onModelChange: () => {},
          onRuntimeModeChange: () => {},
          onSubmit: submit,
        }),
      ),
    );
    await click(document.querySelector('button[aria-label="Mode"]')!);
    await click(button("Orchestrator"));
    const textarea = container.querySelector("textarea")!;
    await press(textarea, "Enter");

    expect(submit).toHaveBeenCalled();
    expect(textarea.value).toBe("Do not lose this message");
    expect(document.querySelector('[aria-label="Turn off Orchestrator mode"]')).not.toBeNull();
  });
  it("lets the user change an assignment's model and waits for explicit confirmation", async () => {
    const choices = [
      { harness: "codex" as const, model: "codex:one", name: "Worker One" },
      { harness: "claude" as const, model: "claude:two", name: "Worker Two" },
    ];
    const initial: OrchestrationProposal = {
      version: 1,
      leadId: "lead",
      cwd: "/repo",
      request: "Build",
      author: choices[0],
      settings: { choices, maxWorkers: 2 },
      status: "ready",
      title: "Build settings",
      summary: "Split UI and persistence",
      tasks: [
        {
          id: "ui",
          title: "Settings UI",
          prompt: "Build the form",
          harness: "codex",
          model: "codex:one",
          files: ["src/settings"],
          dependsOn: [],
        },
      ],
    };
    const confirm = vi.fn(async (_proposal: OrchestrationProposal) => {});
    function Card() {
      const [proposal, setProposal] = useState(initial);
      return createElement(
        OrchestrationActions.Provider,
        {
          value: {
            update: (_id, _block, edited) => setProposal(edited),
            confirm: async () => confirm(proposal),
            retry: () => {},
            open: () => {},
          },
        },
        createElement(AgentTranscript, {
          blocks: [
            {
              id: "card",
              role: "plan",
              text: "Readable plan",
              orchestration: proposal,
            },
          ],
        }),
      );
    }
    await act(async () => root.render(createElement(Card)));
    expect(container.textContent).toContain("Settings UI");
    expect(container.querySelector("[data-orchestration-review]")).not.toBeNull();
    expect(container.textContent).not.toContain("Readable plan");
    // The lead's summary stays out of the card; the task rows carry the plan.
    expect(container.textContent).not.toContain("Split UI and persistence");
    expect(confirm).not.toHaveBeenCalled();
    await click(document.querySelector('[aria-label="Model for Settings UI"]')!);
    expect(document.activeElement).toBe(
      document.querySelector('[aria-label="Search assignment models"]'),
    );
    const modelSearch = document.querySelector<HTMLInputElement>(
      '[aria-label="Search assignment models"]',
    )!;
    expect(modelSearch.getAttribute("role")).toBe("combobox");
    expect(document.getElementById(modelSearch.getAttribute("aria-controls")!)).not.toBeNull();
    const activeModel = () =>
      document.getElementById(modelSearch.getAttribute("aria-activedescendant") ?? "");
    expect(activeModel()?.getAttribute("role")).toBe("menuitemradio");
    await input(modelSearch, "No such model");
    expect(modelSearch.hasAttribute("aria-activedescendant")).toBe(false);
    // Marks the surface as a picker, which is what keeps the composer from
    // pulling focus straight back out of the search field.
    expect(
      document
        .querySelector('[aria-label="Search assignment models"]')
        ?.closest("[data-model-picker]"),
    ).not.toBeNull();
    await input(document.querySelector('[aria-label="Search assignment models"]')!, "Claude");
    expect(document.querySelector("[data-popover-side]")?.textContent).not.toContain("Worker One");
    // Arrows walk the list, then Enter opens and chooses its effort.
    await input(document.querySelector('[aria-label="Search assignment models"]')!, "Worker");
    await act(async () =>
      document
        .querySelector('[aria-label="Search assignment models"]')!
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }),
        ),
    );
    expect(document.querySelector('[role="menu"][aria-label="Worker One effort"]')).toBeNull();
    await press(document.querySelector('[aria-label="Search assignment models"]')!, "ArrowDown");
    expect(activeModel()?.textContent).toContain("Worker Two");
    await press(document.querySelector('[aria-label="Search assignment models"]')!, "Enter");
    expect(document.querySelector('[role="menu"][aria-label="Worker Two effort"]')).not.toBeNull();
    expect(document.activeElement?.getAttribute("role")).toBe("menuitemradio");
    await press(document.activeElement!, "Escape");
    expect(document.activeElement).toBe(modelSearch);
    expect(document.querySelector('[role="menu"][aria-label="Worker Two effort"]')).toBeNull();
    await press(modelSearch, "ArrowRight");
    expect(document.activeElement?.getAttribute("role")).toBe("menuitemradio");
    await press(document.activeElement!, "ArrowUp");
    expect(document.activeElement?.textContent).toBe("Extra High");
    // A focused button turns Enter into a click in the browser; happy-dom does not.
    await click(document.activeElement!);
    expect(container.textContent).toContain("Worker Two · Extra High");
    // The pointer reaches the same rows.
    await click(document.querySelector('[aria-label="Model for Settings UI"]')!);
    const workerTwo = [...document.querySelectorAll('[role="menuitemradio"]')].find((row) =>
      row.textContent?.includes("Worker Two"),
    )!;
    await hover(workerTwo);
    const effortMenu = document.querySelector('[role="menu"][aria-label="Worker Two effort"]')!;
    expect(effortMenu).toBeTruthy();
    await click(
      [...effortMenu.querySelectorAll('[role="menuitemradio"]')].find(
        (option) => option.textContent === "High",
      )!,
    );
    expect(container.textContent).toContain("Worker Two · High");
    expect(container.querySelector("textarea")).toBeNull();
    await click(document.querySelector('[aria-label="Details for Settings UI"]')!);
    await input(
      document.querySelector("textarea")!,
      "Build the accessible form and check keyboard navigation",
    );
    await click(
      [...document.querySelectorAll('[aria-label="Parallel workers"] button')].find(
        (option) => option.textContent === "1",
      )!,
    );
    expect(confirm).not.toHaveBeenCalled();
    await click(button("Confirm & start"));
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({ maxWorkers: 1 }),
        tasks: [
          expect.objectContaining({
            harness: "claude",
            model: "claude:two",
            modelSettings: {
              effort: "high",
              subagentModel: "default",
              subagentPolicy: "fallback",
              autoCompact: "default",
              autoCompactWindow: "default",
            },
            prompt: "Build the accessible form and check keyboard navigation",
          }),
        ],
      }),
    );
  });
  it("keeps keyboard parallel budget and instruction drafts through rejected confirmation and blocks duplicate start", async () => {
    const choices = [{ harness: "codex" as const, model: "codex:one", name: "Worker One" }];
    const initial: OrchestrationProposal = {
      version: 1,
      leadId: "lead",
      cwd: "/repo",
      request: "Build",
      author: choices[0],
      settings: { choices, maxWorkers: 2 },
      status: "ready",
      title: "Review the proposal",
      summary: "",
      tasks: [
        {
          id: "ui",
          title: "UI task",
          prompt: "Original instruction",
          harness: "codex",
          model: "codex:one",
          files: [],
          dependsOn: [],
        },
      ],
    };
    let fail!: (reason: Error) => void;
    const confirm = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    let latest = initial;
    function Card() {
      const [proposal, setProposal] = useState(initial);
      latest = proposal;
      return createElement(
        OrchestrationActions.Provider,
        {
          value: {
            update: (_lead, _block, next) => setProposal(next),
            confirm,
            retry: () => {},
            open: () => {},
          },
        },
        createElement(OrchestrationPreview, {
          block: { id: "card", role: "plan", text: "", orchestration: proposal },
        }),
      );
    }
    await act(async () => root.render(createElement(Card)));
    const selected = container.querySelector<HTMLElement>(
      '[aria-label="Parallel workers"] [role="radio"][aria-checked="true"]',
    )!;
    await press(selected, "ArrowRight");
    expect(latest.settings.maxWorkers).toBe(3);
    expect(confirm).not.toHaveBeenCalled();
    await click(container.querySelector('[aria-label="Details for UI task"]')!);
    await input(
      container.querySelector<HTMLTextAreaElement>("textarea")!,
      "Retained instructions\n".repeat(20),
    );
    const start = button("Confirm & start");
    await act(async () => {
      start.click();
      start.click();
    });
    expect(confirm).toHaveBeenCalledOnce();
    expect(start.getAttribute("aria-disabled")).toBe("true");
    expect(start.getAttribute("aria-busy")).toBe("true");
    await act(async () => fail(new Error("Approval unavailable")));
    // A translated title leads; a short plain Host reason reads under it, not behind Details.
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Could not start orchestration");
    expect(alert?.textContent).toContain("Approval unavailable");
    expect(alert?.textContent).not.toContain("Details");
    expect(container.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe(
      "Retained instructions\n".repeat(20),
    );
    expect(latest.settings.maxWorkers).toBe(3);
    expect(button("Confirm & start").disabled).toBe(false);
  });
  it("never offers confirmation for a proposal that is still being generated", async () => {
    const proposal: OrchestrationProposal = {
      version: 1,
      leadId: "lead",
      cwd: "/repo",
      request: "Build",
      author: { harness: "codex", model: "test", name: "Lead" },
      settings: { choices: [], maxWorkers: 2 },
      status: "planning",
      title: "Planning",
      summary: "",
      tasks: [],
    };
    await act(async () =>
      root.render(
        createElement(AgentTranscript, {
          busy: true,
          blocks: [
            {
              id: "draft",
              role: "plan",
              text: "",
              orchestration: proposal,
            },
          ],
        }),
      ),
    );
    expect(container.querySelector("[data-orchestration-review]")).toBeNull();
    expect(container.textContent).not.toContain("Confirm & start");
    await act(async () =>
      root.render(
        createElement(OrchestrationPreview, {
          block: { id: "draft", role: "plan", text: "", orchestration: proposal },
        }),
      ),
    );
    expect(container.textContent).toContain("Planning assignments…");
    expect(container.textContent).not.toContain("Checking available harnesses and models…");
  });
  it("opens worker panes from View agents instead of the sidebar", async () => {
    const open = vi.fn();
    const openAgents = vi.fn();
    const task: OrchestrationTask = {
      id: "engine",
      sessionId: "worker-a",
      title: "Audit engine",
      harness: "codex",
      model: "codex:two",
      prompt: "Review the engine",
      files: [],
      scopes: [],
      dependsOn: [],
      status: "cancelled",
      accepted: false,
      delivered: false,
      result: "",
    };
    emptyRuns.push({
      version: 1,
      leadId: "lead",
      cwd: "/repo",
      status: "stopped",
      allowedHarnesses: ["codex", "cursor"],
      proposalId: "card",
      maxWorkers: 2,
      cli: "bycoda",
      tasks: [
        task,
        {
          ...task,
          id: "ui",
          sessionId: "worker-b",
          title: "Audit UI",
          harness: "cursor",
          model: "cursor:composer-2.5",
          status: "completed",
        },
      ],
      continuations: 0,
      requests: {},
    });
    await act(async () =>
      root.render(
        createElement(
          OrchestrationActions.Provider,
          {
            value: {
              update: () => {},
              confirm: async () => {},
              retry: () => {},
              open,
              openAgents,
            },
          },
          createElement(AgentTranscript, {
            blocks: [
              {
                id: "card",
                role: "plan",
                text: "",
                orchestration: {
                  version: 1,
                  leadId: "lead",
                  cwd: "/repo",
                  request: "Review",
                  author: {
                    harness: "codex",
                    model: "codex:one",
                    name: "Lead",
                  },
                  settings: { choices: [], maxWorkers: 2 },
                  status: "approved",
                  title: "Review local-agent orchestration branch",
                  summary: "",
                  tasks: [
                    {
                      id: "engine",
                      title: "Audit engine",
                      prompt: "Review the engine",
                      harness: "codex",
                      model: "codex:two",
                      files: [],
                      dependsOn: [],
                    },
                    {
                      id: "ui",
                      title: "Audit UI",
                      prompt: "Review the UI",
                      harness: "cursor",
                      model: "cursor:composer-2.5",
                      files: [],
                      dependsOn: [],
                    },
                  ],
                },
              },
            ],
          }),
        ),
      ),
    );
    await click(button("View agents"));
    expect(open).not.toHaveBeenCalled();
    expect(openAgents).toHaveBeenCalledWith([
      {
        sessionId: "worker-a",
        leadId: "lead",
        title: "Audit engine",
        harness: "codex",
      },
      {
        sessionId: "worker-b",
        leadId: "lead",
        title: "Audit UI",
        harness: "cursor",
      },
    ]);
  });
  it("gives the lead's transcript and composer the whole pane", async () => {
    const lead = {
      ...newSession("codex", "/repo", "codex:one"),
      id: "lead",
      blocks: [
        { id: "user", role: "user" as const, text: "Build the feature" },
        {
          id: "answer",
          role: "assistant" as const,
          text: "I am coordinating the work.",
        },
      ],
    };
    const task: OrchestrationTask = {
      id: "task",
      sessionId: "worker",
      title: "UI worker",
      harness: "codex",
      model: "codex:two",
      prompt: "Build UI",
      files: ["ui"],
      scopes: ["/repo/ui"],
      dependsOn: [],
      status: "running",
      accepted: false,
      delivered: false,
      result: "",
    };
    emptyRuns.push({
      version: 1,
      leadId: lead.id,
      cwd: lead.cwd,
      status: "active",
      allowedHarnesses: ["codex"],
      maxWorkers: 2,
      cli: "bycoda",
      tasks: [
        task,
        {
          ...task,
          id: "second-task",
          sessionId: "second",
          title: "Check worker",
        },
      ],
      continuations: 0,
      requests: {},
    });
    const submit = vi.fn();
    const approve = vi.fn();
    const reply = vi.fn();
    const open = vi.fn();
    const noop = () => {};
    function LeadPane({ id = lead.id, undoLocked = false } = {}) {
      const [selectedId, inspect] = useState<string | null>(null);
      return createElement(
        OrchestrationActions.Provider,
        { value: { update: noop, confirm: async () => {}, retry: noop, open } },
        createElement(
          OrchestrationWorkers.Provider,
          { value: { selectedId, inspect } },
          createElement(SessionPane, {
            session: { ...lead, id },
            reviewUndoLocked: undoLocked,
            visible: true,
            focused: true,
            inSplit: false,
            composerFocused: true,
            recents: [],
            onFocus: noop,
            onClose: noop,
            onCwdChange: noop,
            onBranchChange: noop,
            onModelChange: noop,
            onModelSettingsChange: noop,
            onRuntimeModeChange: noop,
            onSubmit: submit,
            onStop: noop,
            onCompactContext: () => false,
            onPlaceSessionInFolder: noop,
            onDeleteQueuedMessage: noop,
            onEditQueuedMessage: noop,
            onQueuedMessageEditingChange: noop,
            onSteerQueuedMessage: noop,
            onResumeQueue: noop,
            onApproval: approve,
            onQuestionReply: reply,
            onOpenFile: noop,
            onOpenDiff: noop,
            onOpenPlan: noop,
            onBuildPlan: noop,
            onNewTerminal: noop,
          }),
        ),
      );
    }
    await act(async () => root.render(createElement(LeadPane)));
    // Agents live on the sidebar card now; nothing narrows the lead's pane.
    expect(container.querySelector("[data-orchestration-agents]")).toBeNull();
    expect(container.textContent).toContain("I am coordinating the work.");
    expect(container.textContent).not.toContain("UI worker");
    expect(open).not.toHaveBeenCalled();
    const composer = container.querySelector("textarea")!;
    await input(composer, "Ask the UI worker to check keyboard navigation.");
    await act(async () => {
      composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(submit).toHaveBeenCalledWith(
      "lead",
      "Ask the UI worker to check keyboard navigation.",
      [],
      expect.objectContaining({ intent: "default" }),
    );
    for (const status of ["active", "paused", "finished", "stopped"] as const) {
      emptyRuns[0] = { ...emptyRuns[0], status };
      for (const id of ["lead", "worker", "unrelated"]) {
        await act(async () => root.render(createElement(LeadPane, { id })));
        expect(
          container
            .querySelector("[data-review-undo-locked]")
            ?.getAttribute("data-review-undo-locked"),
        ).toBe(
          id !== "unrelated" && (status === "active" || status === "paused")
            ? "orchestration"
            : "none",
        );
      }
    }
    await act(async () => root.render(createElement(LeadPane, { undoLocked: true })));
    expect(
      container.querySelector("[data-review-undo-locked]")?.getAttribute("data-review-undo-locked"),
    ).toBe("session");
  });

  it("shows a blocked agent as the lead's to answer, not the user's", async () => {
    const summary: OrchestrationSummary = {
      status: "active",
      live: true,
      tasks: [
        {
          sessionId: "worker",
          title: "UI worker",
          harness: "codex",
          model: "codex:two",
          status: "running",
          needsInput: true,
        },
        {
          sessionId: "second",
          title: "Check worker",
          harness: "codex",
          model: "codex:two",
          status: "running",
          needsInput: true,
        },
      ],
    };
    function Card() {
      const [selectedId, inspect] = useState<string | null>(null);
      return createElement(
        OrchestrationWorkers.Provider,
        { value: { selectedId, inspect } },
        createElement(OrchestrationSidebarAgents, { leadId: "lead", summary }),
      );
    }
    await act(async () => root.render(createElement(Card)));
    expect(container.textContent).toContain("UI worker");
    // A blocked agent expands itself so its model is visible, but the
    // approval still belongs to the lead, not to this card.
    expect(
      container.querySelector('[data-orchestration-agent="worker"] [aria-expanded="true"]'),
    ).not.toBeNull();
    expect(container.textContent).toContain("Worker Two");
    expect(button("Allow")).toBeUndefined();
    expect(button("Deny")).toBeUndefined();
    expect(container.textContent).not.toContain("Which check should I run?");
  });

  it("inspects an agent without taking the card's click or its tab", async () => {
    const summary: OrchestrationSummary = {
      status: "active",
      live: true,
      tasks: [
        {
          sessionId: "worker",
          title: "UI worker",
          harness: "codex",
          model: "codex:two",
          status: "running",
        },
      ],
    };
    const selectCard = vi.fn();
    const openDetails = vi.fn();
    function Card() {
      const [selectedId, inspect] = useState<string | null>(null);
      return createElement(
        "div",
        { onClick: selectCard },
        createElement(
          OrchestrationWorkers.Provider,
          { value: { selectedId, inspect, openDetails } },
          createElement(OrchestrationSidebarAgents, {
            leadId: "lead",
            summary,
          }),
        ),
      );
    }
    await act(async () => root.render(createElement(Card)));
    await click(container.querySelector('[aria-label="Agent details: UI worker"]')!);
    // Expanding a row is not a request to open the lead's tab.
    expect(selectCard).not.toHaveBeenCalled();
    await click(button("See details"));
    expect(openDetails).toHaveBeenCalledWith({
      sessionId: "worker",
      leadId: "lead",
      title: "UI worker",
      harness: "codex",
    });
    expect(selectCard).not.toHaveBeenCalled();
  });

  it("expands any number of agents at once", async () => {
    const summary: OrchestrationSummary = {
      status: "active",
      live: true,
      tasks: ["one", "two", "three"].map((id) => ({
        sessionId: id,
        title: `Agent ${id}`,
        harness: "codex" as const,
        model: "codex:two",
        status: "running" as const,
      })),
    };
    function Card() {
      const [selectedId, inspect] = useState<string | null>(null);
      return createElement(
        OrchestrationWorkers.Provider,
        { value: { selectedId, inspect } },
        createElement(OrchestrationSidebarAgents, { leadId: "lead", summary }),
      );
    }
    await act(async () => root.render(createElement(Card)));
    const row = (id: string) =>
      container.querySelector<HTMLElement>(`[data-orchestration-agent="${id}"] button`)!;
    const openIds = () =>
      [...container.querySelectorAll("[data-orchestration-agent]")]
        .filter((entry) => entry.querySelector("[aria-expanded=true]"))
        .map((entry) => entry.getAttribute("data-orchestration-agent"));
    await click(row("one"));
    await click(row("three"));
    expect(openIds()).toEqual(["one", "three"]);
    // Collapsing one leaves the other where it was.
    await click(row("one"));
    expect(openIds()).toEqual(["three"]);
  });

  it("explains paused recovery and opens the conversation blocking Resume", async () => {
    const task: OrchestrationTask = {
      id: "task",
      sessionId: "worker",
      title: "Interrupted worker",
      harness: "codex",
      model: "codex:two",
      prompt: "Implement",
      files: ["src"],
      scopes: ["/repo/src"],
      dependsOn: [],
      status: "cancelled",
      accepted: false,
      delivered: false,
      result: "",
    };
    emptyRuns.push({
      version: 1,
      leadId: "lead",
      cwd: "/repo",
      status: "paused",
      allowedHarnesses: ["codex"],
      maxWorkers: 2,
      cli: "bycoda",
      tasks: [task],
      continuations: 0,
      requests: {},
    });
    vi.mocked(orchestrator.resumeBlocker).mockReturnValue({
      ...newSession("codex", "/repo"),
      id: "investigation",
      title: "Investigating the failure",
      busy: true,
    });
    const open = vi.fn();
    const summary: OrchestrationSummary = {
      status: "paused",
      live: true,
      tasks: [
        {
          sessionId: task.sessionId,
          title: task.title,
          harness: task.harness,
          model: task.model,
          status: task.status,
        },
      ],
    };

    await act(async () =>
      root.render(
        createElement(
          OrchestrationActions.Provider,
          {
            value: {
              update: () => {},
              confirm: async () => {},
              retry: () => {},
              open,
            },
          },
          createElement(OrchestrationSidebarAgents, {
            leadId: "lead",
            summary,
          }),
        ),
      ),
    );

    // The paragraph below already names the blocker, so Resume carries no second hint.
    expect(button("Resume").hasAttribute("data-tooltip-owner")).toBe(false);
    expect(container.textContent).toContain(
      "Investigating the failure is still running in this project.",
    );
    expect(button("Resume").hasAttribute("disabled")).toBe(true);
    await click(button("Open blocker"));
    expect(open).toHaveBeenCalledWith("investigation");
  });
});
