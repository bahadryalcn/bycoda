// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type {
  AssistantNote,
  AssistantSnapshot,
} from "../../../../shared/model/host-contracts/assistant";
import type { AssistantRoom } from "./assistantRoomContext";
import { NotesTab } from "./NotesTab";

const state = vi.hoisted(() => ({
  room: {} as AssistantRoom,
  closes: [] as (() => void)[],
  finishNoteDeletion: vi.fn(),
}));
vi.mock("./assistantRoomContext", () => ({ useAssistantRoom: () => state.room }));
vi.mock("../../model/assistantClient", () => ({
  assistantRequest: vi.fn(),
  finishAssistantNoteDeletion: state.finishNoteDeletion,
}));
vi.mock("../AssistantNoteEditor", () => ({
  NoteEditor: ({ onClose }: { onClose: () => void }) => {
    state.closes.push(onClose);
    return null;
  },
}));

it("does not close a different note when an earlier inline editor finishes saving", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const first = {
    id: "first",
    title: "First",
    body: "Draft A",
    updatedAt: 1,
    createdAt: 1,
    tags: ["assistant"],
  } satisfies AssistantNote;
  const second = { ...first, id: "second", title: "Second" };
  state.closes = [];
  state.room = {
    environmentId: "host-one",
    query: "",
    noteEdit: first,
    setNoteEdit: (update) => {
      state.room.noteEdit = typeof update === "function" ? update(state.room.noteEdit) : update;
    },
  } as AssistantRoom;
  const snapshot = { notes: [first, second] } as AssistantSnapshot;
  const host = document.createElement("div"),
    root = createRoot(host);
  document.body.append(host);
  try {
    await act(async () => root.render(createElement(NotesTab, { snapshot })));
    const earlierSaveFinished = state.closes.at(-1)!;
    state.room.noteEdit = second;
    await act(async () => root.render(createElement(NotesTab, { snapshot })));
    earlierSaveFinished();
    expect(state.room.noteEdit).toBe(second);
    state.closes.at(-1)!();
    expect(state.room.noteEdit).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps checked notes across search and removes only confirmed deletions", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const first = {
    id: "first",
    title: "First",
    body: "",
    tags: [],
    updatedAt: 1,
    createdAt: 1,
  } satisfies AssistantNote;
  const second = { ...first, id: "second", title: "Second" };
  let confirmation: { onConfirm: () => Promise<void> } | undefined;
  state.room = {
    environmentId: "host-one",
    view: "Notes",
    query: "",
    privacy: { key: "scope" },
    assistantRequest: vi.fn(async ({ id }: { id: string }) =>
      id === "first" ? { ok: true, trashId: "notetrash:first" } : { ok: false },
    ),
    setConfirm: (value: typeof confirmation) => {
      confirmation = value;
    },
    setUndo: vi.fn(),
    setDeletedNoteWithoutReceipt: vi.fn(),
    setNoteEdit: vi.fn(),
    errorFor: () => null,
    empty: () => null,
  } as unknown as AssistantRoom;
  // This fixture supplies only the snapshot fields read by NotesTab.
  const snapshot = {
    notes: [first, second],
    capabilities: { notes: true },
  } as unknown as AssistantSnapshot;
  const host = document.createElement("div"),
    root = createRoot(host);
  document.body.append(host);
  try {
    await act(async () => root.render(createElement(NotesTab, { snapshot })));
    const selectAll = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => selectAll.click());
    state.room.query = "Second";
    await act(async () => root.render(createElement(NotesTab, { snapshot })));
    expect(host.textContent).toContain("2 selected");
    const deleteButton = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Delete",
    )!;
    await act(async () => deleteButton.click());
    await act(async () => {
      await expect(confirmation!.onConfirm()).rejects.toThrow();
    });
    expect(state.room.assistantRequest).toHaveBeenNthCalledWith(
      1,
      { op: "notes.delete", id: first.id, expectedUpdatedAt: first.updatedAt },
      "host-one",
      { deferNoteRefresh: true },
    );
    expect(state.room.assistantRequest).toHaveBeenNthCalledWith(
      2,
      { op: "notes.delete", id: second.id, expectedUpdatedAt: second.updatedAt },
      "host-one",
      { deferNoteRefresh: true },
    );
    expect(state.finishNoteDeletion).toHaveBeenCalledExactlyOnceWith("host-one", [first]);
    expect(host.textContent).toContain("1 selected");
    expect(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]!.checked).toBe(
      true,
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("shows the kind filter only when both briefings and regular notes exist and filters rows", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const briefing = {
    id: "brief-1",
    title: "Emir · 2026-11-02",
    body: "- 09:00 UTC · Daily briefing summary",
    tags: ["assistant"],
    updatedAt: 2,
    createdAt: 2,
  } satisfies AssistantNote;
  const regular = {
    id: "note-1",
    title: "Release checklist",
    body: "Verify packaging and notes.",
    tags: ["assistant"],
    updatedAt: 1,
    createdAt: 1,
  } satisfies AssistantNote;
  const setQuery = vi.fn();
  state.room = {
    environmentId: "host-one",
    view: "Notes",
    query: "",
    setQuery,
    privacy: { key: "scope" },
    canReadBriefing: () => true,
    assistantRequest: vi.fn(),
    setConfirm: vi.fn(),
    setUndo: vi.fn(),
    setDeletedNoteWithoutReceipt: vi.fn(),
    setNoteEdit: vi.fn(),
    errorFor: () => null,
  } as unknown as AssistantRoom;
  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);
  try {
    // Single-kind list omits the kind filter to avoid noise.
    await act(async () =>
      root.render(
        createElement(NotesTab, {
          snapshot: {
            notes: [regular],
            capabilities: { notes: true },
          } as unknown as AssistantSnapshot,
        }),
      ),
    );
    expect(host.querySelector('[role="tablist"][aria-label="Note categories"]')).toBeNull();

    // Mixed briefings + regular notes renders All | Briefings | Notes.
    const mixedSnapshot = {
      notes: [briefing, regular],
      capabilities: { notes: true },
    } as unknown as AssistantSnapshot;
    await act(async () => root.render(createElement(NotesTab, { snapshot: mixedSnapshot })));
    expect(host.querySelector('[role="tablist"][aria-label="Note categories"]')).not.toBeNull();
    const list = () => host.querySelector('ul[aria-label="Notes"]');
    expect(list()?.querySelectorAll("li")).toHaveLength(2);

    const briefingsTab = host.querySelector<HTMLButtonElement>(
      '[role="tab"][data-tab-value="briefings"]',
    )!;
    await act(async () => briefingsTab.click());
    expect(list()?.querySelectorAll("li")).toHaveLength(1);
    expect(list()?.textContent).toContain("Emir · 2026-11-02");
    expect(list()?.textContent).not.toContain("Release checklist");

    const notesTab = host.querySelector<HTMLButtonElement>('[role="tab"][data-tab-value="notes"]')!;
    await act(async () => notesTab.click());
    expect(list()?.querySelectorAll("li")).toHaveLength(1);
    expect(list()?.textContent).toContain("Release checklist");
    expect(list()?.textContent).not.toContain("Emir · 2026-11-02");

    // Search + kind mismatch shows filtered empty state and resets both.
    state.room.query = "Daily briefing";
    await act(async () => root.render(createElement(NotesTab, { snapshot: mixedSnapshot })));
    expect(host.textContent).toContain("No results");
    const resetButton = [...host.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Reset filters",
    )!;
    expect(resetButton).toBeDefined();
    await act(async () => resetButton.click());
    expect(setQuery).toHaveBeenCalledWith("");
    expect(
      host.querySelector('[role="tab"][data-tab-value="all"]')?.getAttribute("aria-selected"),
    ).toBe("true");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
