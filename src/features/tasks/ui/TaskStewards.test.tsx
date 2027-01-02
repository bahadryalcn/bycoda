// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type FormEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { RemoteMachine } from "../../connections/public/protocol";
import { FOCUS_LIMIT } from "../model/hostStewards";
import { newStewardDraft, type BoardSteward } from "../model/stewardClient";
import { StewardForm } from "./TaskStewardForm";
import { StewardRow } from "./TaskStewardRow";
import { useTaskStewards } from "./TaskStewards";
import type { TaskBoardOperations } from "./useTaskBoardOperations";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

let container: HTMLDivElement;
let root: Root;

const localMachine: RemoteMachine = {
  id: "m-local",
  name: "This computer (local sync)",
  endpoint: "http://127.0.0.1:3774",
  environmentId: "env-local",
  localHost: true,
};

const sampleSteward = (overrides: Partial<BoardSteward> = {}): BoardSteward => ({
  id: "st-1",
  projectId: "proj-1",
  enabled: true,
  harness: "claude",
  model: "claude:sonnet",
  modelSettings: {},
  runtimeMode: "auto",
  scheduleKind: "daily",
  minute: 0,
  time: "09:00",
  dayOfWeek: 1,
  focus: "Audit",
  maxProposals: 5,
  maxOpen: 10,
  autoStart: false,
  declined: [],
  nextRunAt: Date.now() + 3_600_000,
  createdAt: 1,
  updatedAt: 1,
  machineId: "m-local",
  machineName: "Work PC",
  cwd: "/work/app",
  ...overrides,
});

function render(
  node: React.ReactElement,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return act(async () => root.render(createElement(QueryClientProvider, { client }, node)));
}

function setInput(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command: string, args?: unknown) => {
      const params = args as { method?: string } | undefined;
      if (command === "remote_request" && params?.method === "automations.preview") {
        return { timeZone: "UTC", nextRunAt: Date.UTC(2027, 4, 10, 9, 0, 0) };
      }
      return [];
    });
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

describe("StewardRow regressions (9-11, 9-22)", () => {
  it("suppresses Next run when nextRunAt is 0 or steward is stale, and gives the switch a project-specific aria-label", async () => {
    await render(
      createElement(StewardRow, {
        steward: sampleSteward({
          nextRunAt: 0,
          stale: true,
          lastRunStatus: "succeeded",
          lastRunAt: Date.now() - 120_000,
        }),
        acting: null,
        now: Date.now(),
        menuOpen: false,
        onToggle: vi.fn(),
        onRunNow: vi.fn(),
        onBrowseSuggestions: vi.fn(),
        onOpenMenu: vi.fn(),
      }),
    );

    expect(container.textContent).not.toContain("Next run");
    expect(container.textContent).not.toContain("Jan 1");
    expect(container.textContent).toContain("ago");
    expect(container.textContent).not.toContain("  ago");
    const sw = container.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(sw.getAttribute("aria-label")).toBe("Pause app");
  });
});

describe("StewardForm regressions (9-9, 9-11)", () => {
  it("keeps raw numeric text while backspacing/typing, blocks duplicate projects, enforces 4000-char focus, and shows schedule preview", async () => {
    const onChange = vi.fn();
    let current = newStewardDraft("/work/app", "claude", "claude:sonnet");
    onChange.mockImplementation((next) => {
      current = next;
    });
    const renderForm = () =>
      render(
        createElement(StewardForm, {
          draft: current,
          recents: [{ path: "/work/app", openedAt: 1 }],
          existingProjectKeys: new Set(["/work/app"]),
          machine: "this computer",
          target: localMachine,
          saving: false,
          error: null,
          onChange,
          onCancel: vi.fn(),
          onSubmit: vi.fn(),
        }),
      );

    await renderForm();
    // Schedule preview with timezone appears.
    await vi.waitFor(() => {
      expect(container.textContent).toContain("UTC");
      expect(container.textContent).toContain("Next run");
    });

    // Duplicate project is blocked with a clear reason.
    expect(container.textContent).toContain("This project already has a steward.");
    const saveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.trim() === "Save",
    )!;
    expect(saveBtn.getAttribute("aria-disabled") === "true" || saveBtn.disabled).toBe(true);

    // Numeric fields do not coerce on clear/typing.
    const more = container.querySelector("summary")!;
    await act(async () => more.click());
    const maxProposalsInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Max suggestions per run"]',
    )!;
    expect(maxProposalsInput.value).toBe("5");
    await act(async () => setInput(maxProposalsInput, ""));
    expect(maxProposalsInput.value).toBe("");
    await act(async () => setInput(maxProposalsInput, "8"));
    expect(maxProposalsInput.value).toBe("8");
    expect(current.maxProposals).toBe(8);

    // Focus > FOCUS_LIMIT is rejected.
    current = { ...current, cwd: "/work/other", focus: "x".repeat(FOCUS_LIMIT + 1) };
    await renderForm();
    expect(container.textContent).toContain("characters or fewer");
  });
});

describe("useTaskStewards regressions (9-7, 9-17)", () => {
  it("prompts before discarding dirty edits and never leaks modal saveError to toolbar on cancel", async () => {
    const confirm = vi.fn(async () => false);
    const setError = vi.fn();
    const ops: TaskBoardOperations = {
      saving: false,
      setSaving: vi.fn(),
      acting: null,
      error: null,
      setError,
      refresh: vi.fn(async () => {}),
      act: vi.fn(async () => undefined),
      confirm,
      dialog: null,
    } as unknown as TaskBoardOperations;

    let ctrl!: ReturnType<typeof useTaskStewards>;
    function Probe() {
      ctrl = useTaskStewards({
        ops,
        scope: {
          cwd: "/work/taken",
          recents: [
            { path: "/work/taken", openedAt: 2 },
            { path: "/work/free", openedAt: 1 },
          ],
          lock: { lockedProjectKeys: new Set(), lockedGroupIds: new Set() } as never,
        },
        stored: [sampleSteward({ cwd: "/work/taken" })],
        capable: [localMachine],
        putSteward: vi.fn(),
        removeSteward: vi.fn(),
      });
      return null;
    }

    await render(createElement(Probe));
    await act(async () => ctrl.begin());
    // Picks the unassigned project first (9-11).
    expect(ctrl.draft?.cwd).toBe("/work/free");

    // Simulate editing the draft -> cancel asks confirm.
    await act(async () => ctrl.change({ ...ctrl.draft!, focus: "Check tests" }));
    await act(async () => ctrl.cancel());
    expect(confirm).toHaveBeenCalledTimes(1);
    // Declining confirm keeps draft open.
    expect(ctrl.draft).not.toBeNull();

    // Failing save sets modal saveError; cancelling after confirming does NOT leak into ops.setError.
    vi.mocked(invoke).mockRejectedValueOnce(new Error("Host rejected steward"));
    await act(async () => {
      await ctrl.save({ preventDefault() {} } as FormEvent, ctrl.draft!);
    });
    confirm.mockResolvedValueOnce(true);
    await act(async () => ctrl.cancel());
    expect(ctrl.draft).toBeNull();
    expect(setError).not.toHaveBeenCalledWith(expect.stringContaining("Host rejected"));
  });
});
