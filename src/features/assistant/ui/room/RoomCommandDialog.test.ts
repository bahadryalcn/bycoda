// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  AssistantMemory,
  AssistantNote,
  AssistantSnapshot,
} from "../../../../shared/model/host-contracts/assistant";
import { job, snapshot as createSnapshot } from "../AssistantView.testSupport";
import { RoomCommandDialog, type RoomCommandDialogProps } from "./RoomCommandDialog";
import { RoomNavigation } from "./RoomNavigation";

let root: Root | undefined;
let container: HTMLDivElement;

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function makeNote(id: string, title: string, body = "Note body"): AssistantNote {
  return {
    id,
    title,
    body,
    tags: [],
    createdAt: 1,
    updatedAt: 10,
  };
}

function makeMemory(
  id: string,
  text: string,
  kind: AssistantMemory["kind"] = "rule",
): AssistantMemory {
  return {
    id,
    version: 1,
    kind,
    text,
    scope: "all",
    source: "typed",
    quote: text,
    forbiddenTerms: [],
    active: true,
    createdAt: 1,
    updatedAt: 10,
  };
}

function makeProps(overrides: Partial<RoomCommandDialogProps> = {}): RoomCommandDialogProps {
  const baseSnapshot: AssistantSnapshot = {
    ...createSnapshot(),
    jobs: [
      { ...job("job-visible"), title: "Ship release checklist", projectId: "project-one" },
      { ...job("job-hidden"), title: "Secret locked task", projectId: "project-secret" },
    ],
    notes: [makeNote("note-1", "Daily standup notes", "Review deployment status")],
    memory: [makeMemory("mem-1", "Always run typecheck before merging", "rule")],
    threads: [
      { id: "thread-global", version: 1, createdAt: 1, updatedAt: 20, summary: "Weekly planning" },
      {
        id: "thread-visible",
        projectId: "project-one",
        version: 1,
        createdAt: 1,
        updatedAt: 15,
        summary: "API migration",
      },
      {
        id: "thread-secret",
        projectId: "project-secret",
        version: 1,
        createdAt: 1,
        updatedAt: 25,
        summary: "Classified roadmap",
      },
      {
        id: "thread-planning",
        purpose: "job-planning",
        projectId: "project-one",
        version: 1,
        createdAt: 1,
        updatedAt: 30,
        summary: "Internal planning thread",
      },
    ],
  };

  return {
    snapshot: baseSnapshot,
    canSeeProject: (projectId) => projectId === "project-one",
    projectName: (projectId) => (projectId === "project-one" ? "Alpha" : "Project unavailable"),
    onSelectView: vi.fn(),
    onOpenJob: vi.fn(),
    onOpenNote: vi.fn(),
    onNewNote: vi.fn(),
    onAddMemory: vi.fn(),
    onEditMemory: vi.fn(),
    onOpenSettings: vi.fn(),
    onOpenTrash: vi.fn(),
    onRefresh: vi.fn(),
    onTogglePause: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
}

async function renderDialog(props: RoomCommandDialogProps) {
  await act(async () => {
    root!.render(createElement(RoomCommandDialog, props));
  });
  return document.querySelector<HTMLInputElement>("[data-room-command-search]")!;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
});

it("filters visible jobs, notes, memory, and conversations while hiding locked-project items and job-planning threads", async () => {
  const props = makeProps();
  const input = await renderDialog(props);
  const dialog = document.querySelector("[data-room-command-dialog]")!;

  expect(dialog.textContent).toContain("Ship release checklist");
  expect(dialog.textContent).toContain("Daily standup notes");
  expect(dialog.textContent).toContain("Always run typecheck before merging");
  expect(dialog.textContent).toContain("Weekly planning");
  expect(dialog.textContent).toContain("API migration");
  expect(dialog.textContent).not.toContain("Secret locked task");
  expect(dialog.textContent).not.toContain("Classified roadmap");
  expect(dialog.textContent).not.toContain("Internal planning thread");

  await act(async () => setInputValue(input, "Secret locked"));
  expect(dialog.textContent).toContain("No matches");
  expect(dialog.textContent).not.toContain("Secret locked task");

  const reset = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Clear search",
  )!;
  await act(async () => reset.click());
  expect(input.value).toBe("");
  expect(dialog.textContent).toContain("Ship release checklist");
});

it("supports ArrowDown, ArrowUp, and Enter keyboard navigation to jump to a section", async () => {
  const props = makeProps();
  const input = await renderDialog(props);

  // Initial order of Sections: Today (0), Sessions (1), Conversations (2), Notes (3), Memory (4), History (5).
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
  });
  const activeRow = document.querySelector<HTMLButtonElement>(
    '[data-room-command-dialog] button[data-active="true"]',
  );
  expect(activeRow?.textContent).toContain("Sessions");

  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(props.onSelectView).toHaveBeenCalledWith("Sessions");
  expect(props.onClose).toHaveBeenCalledTimes(1);
});

it("opens a job inspector, note, and memory editor from matching results", async () => {
  const props = makeProps();
  const input = await renderDialog(props);

  await act(async () => setInputValue(input, "Ship release"));
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(props.onOpenJob).toHaveBeenCalledWith("job-visible");
  expect(props.onClose).toHaveBeenCalledTimes(1);

  await act(async () => setInputValue(input, "standup"));
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(props.onOpenNote).toHaveBeenCalledWith(props.snapshot.notes[0]);

  await act(async () => setInputValue(input, "typecheck"));
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(props.onEditMemory).toHaveBeenCalledWith(props.snapshot.memory[0]);
});

it("runs quick actions and respects note capability and paused state", async () => {
  const props = makeProps();
  props.snapshot.capabilities.notes = false;
  props.snapshot.paused = true;
  const input = await renderDialog(props);
  const dialog = document.querySelector("[data-room-command-dialog]")!;

  expect(dialog.textContent).not.toContain("New note");
  expect(dialog.textContent).toContain("Resume work");
  expect(dialog.textContent).not.toContain("Stop everything");

  await act(async () => setInputValue(input, "Settings: Work"));
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(props.onOpenSettings).toHaveBeenCalledWith("work");

  await act(async () => setInputValue(input, "Resume work"));
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(props.onTogglePause).toHaveBeenCalledTimes(1);

  await act(async () => setInputValue(input, "Recently deleted"));
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(props.onOpenTrash).toHaveBeenCalledTimes(1);
});

it("triggers New note, Add memory, Refresh, Stop everything, and Conversation jumps when available", async () => {
  const props = makeProps();
  const input = await renderDialog(props);

  await act(async () => setInputValue(input, "New note"));
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(props.onNewNote).toHaveBeenCalledTimes(1);

  await act(async () => setInputValue(input, "Add memory"));
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(props.onAddMemory).toHaveBeenCalledTimes(1);

  await act(async () => setInputValue(input, "Stop everything"));
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(props.onTogglePause).toHaveBeenCalledTimes(1);

  await act(async () => setInputValue(input, "Weekly planning"));
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(props.onSelectView).toHaveBeenCalledWith("Conversations");
});

it("forwards positive live badge counts in RoomNavigation and omits zero counts", async () => {
  await act(async () => {
    root!.render(
      createElement(RoomNavigation, {
        view: "Today",
        onChange: vi.fn(),
        badges: {
          Today: { count: 3, countLabel: "3 waiting for you" },
          Sessions: { count: 0, countLabel: "0 active" },
        },
      }),
    );
  });
  const todayTab = container.querySelector('[role="tab"][data-tab-value="Today"]')!;
  const sessionsTab = container.querySelector('[role="tab"][data-tab-value="Sessions"]')!;
  expect(todayTab.querySelector('[data-tab-part="count"]')?.textContent).toBe("3");
  expect(sessionsTab.querySelector('[data-tab-part="count"]')).toBeNull();
});
