// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguagePreference } from "../../../shared/i18n";
import type { BoardTask } from "../model/taskClient";
import { TaskDetail } from "./TaskDetail";
import type { TaskActionHandlers } from "./TaskCardActions";

vi.mock("../model/taskHelpers", () => ({ useTaskHelpers: () => [] }));
vi.mock("../../decision-assist/public/decisionAssist", () => ({
  buildCompletionAssistDraft: () => ({}),
  DecisionAssistTrigger: () => null,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  await setLanguagePreference("en");
});

const baseHandlers = (): TaskActionHandlers => ({
  busy: false,
  onStart: vi.fn(),
  onDelivery: vi.fn(),
  onPauseMerge: vi.fn(),
  onMove: vi.fn(),
  onReviewWorkspace: async () => {},
  onEdit: vi.fn(),
  onDelete: vi.fn(),
  onDecline: vi.fn(),
  openingWorkerSession: false,
  openingReviewSession: false,
  isOpeningSession: () => false,
  onReadNotes: vi.fn(),
  onResolveNote: vi.fn(),
  onOpenReview: vi.fn(),
  onRecheckReview: vi.fn(),
});

const baseTask = (patch: Partial<BoardTask> = {}): BoardTask =>
  ({
    id: "t1",
    projectId: "proj-1",
    machineId: "local",
    machineName: "this computer",
    cwd: "/work/app",
    title: "Editable task",
    prompt: "Initial instructions",
    harness: "claude",
    model: "claude:test",
    modelSettings: {},
    runtimeMode: "auto",
    maxRunMinutes: 0,
    status: "todo",
    createdAt: 1000,
    updatedAt: 1000,
    ...patch,
  }) as BoardTask;

const renderDetail = (task: BoardTask, extra: Partial<Parameters<typeof TaskDetail>[0]> = {}) =>
  act(async () => {
    root.render(
      createElement(TaskDetail, {
        task,
        now: 60_000,
        project: "App",
        waitingFor: [],
        onClose: vi.fn(),
        onSaveDetails: vi.fn(async () => true),
        ...baseHandlers(),
        ...extra,
      }),
    );
  });

const setInputValue = (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("TaskDetail", () => {
  it("validates >200-char titles inline and disables Save", async () => {
    const onSaveDetails = vi.fn(async () => true);
    await renderDetail(baseTask(), { onSaveDetails });
    const editBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Edit title and description"]',
    )!;
    await act(async () => editBtn.click());
    const titleInput = container.querySelector<HTMLInputElement>('input[aria-label="Title"]')!;
    await act(async () => setInputValue(titleInput, "x".repeat(205)));
    const saveBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Save",
    )!;
    expect(saveBtn.disabled).toBe(true);
    expect(container.textContent).toContain("The title must be at most 200 characters.");
    await act(async () => {
      titleInput.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(onSaveDetails).not.toHaveBeenCalled();
  });

  it("renders inline save failure errors inside the Task details panel", async () => {
    const onSaveDetails = vi.fn(async () => ({
      ok: false as const,
      error: "Configuration conflict on remote Host.",
    }));
    await renderDetail(baseTask(), { onSaveDetails: onSaveDetails as never });
    const editBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Edit title and description"]',
    )!;
    await act(async () => editBtn.click());
    const saveBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Save",
    )!;
    await act(async () => saveBtn.click());
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Configuration conflict on remote Host.");
    // Editing the title clears the stale error.
    const titleInput = container.querySelector<HTMLInputElement>('input[aria-label="Title"]')!;
    await act(async () => setInputValue(titleInput, "Updated title"));
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("prevents synchronous double-submit while an inline save is in flight", async () => {
    let resolveSave!: (value: boolean) => void;
    const onSaveDetails = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSave = resolve;
        }),
    );
    await renderDetail(baseTask(), { onSaveDetails });
    const editBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Edit title and description"]',
    )!;
    await act(async () => editBtn.click());
    const form = container.querySelector<HTMLFormElement>('form[aria-label="Edit details"]')!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(onSaveDetails).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveSave(true);
    });
  });

  it("formats the epic subtitle with a single parameterized key without stray English closing quotes", async () => {
    await act(async () => {
      await setLanguagePreference("fr");
    });
    await renderDetail(baseTask(), { epic: "Settings epic" });
    expect(container.textContent).toContain("Fait partie de l’epic « Settings epic »");
    await act(async () => {
      await setLanguagePreference("en");
    });
    await renderDetail(baseTask(), { epic: "Settings epic" });
    expect(container.textContent).toContain("Part of the epic “Settings epic”");
  });
});
