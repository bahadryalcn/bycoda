// @vitest-environment happy-dom
import { undo } from "@codemirror/commands";
import { replaceAll, SearchQuery, setSearchQuery } from "@codemirror/search";
import { EditorView } from "@codemirror/view";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetRetainedState } from "../../../shared/hooks/useRetainedState";
import {
  invalidateNotes,
  getNote,
  loadNotes,
  NOTES_CHANGED_EVENT,
  summarizeNote,
  type Note,
  type NoteUpsert,
} from "../notes";
import { NotesView as RawNotesView } from "./NotesView";
import { withQueryClient } from "../../../../tests/browser/support/queryTest";
const NotesView = withQueryClient(RawNotesView);
import { NoteDraftRecoveryNotice } from "./NoteDraftRecoveryNotice";
import { drafts, notifyDrafts } from "../noteDrafts";
import { NoteInputOwner } from "../notesInputOwners";
import { requestOpenNoteLibrary } from "../noteNavigation";
import { savePinnedProjects, saveProjectRailOrder } from "../../projects/model/recents";

const invoke = vi.hoisted(() => vi.fn());
const openDialog = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: openDialog }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));
// The fake answers with bare rows; the Host wraps them and cuts each body to a preview.
vi.mock("../../connections/public/localHost", async (original) => ({
  ...(await original<typeof import("../../connections/public/localHost")>()),
  localHostRequest: async (method: string, params: unknown) => {
    const result = await invoke(method, params);
    if (method === "notes.list")
      return {
        notes: (result as { body?: string; preview?: string }[]).map((row) => ({
          ...row,
          body: row.body ?? row.preview ?? "",
        })),
      };
    if (method === "notes.search") return { ids: result };
    return result;
  },
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
    onFocusChanged: async () => () => {},
    isFullscreen: async () => false,
  }),
}));

/** Project picker rows with the path each stands for. Rows show the name then the parent folder;
 *  the parent folder is the meta span, with an overflow tooltip when clipped. */
function pickerRows(scope: ParentNode = document): { button: HTMLElement; path: string }[] {
  const picker = scope.querySelector('[aria-label="Project picker"]') ?? scope;
  return [...picker.querySelectorAll<HTMLElement>('[role="option"]')].flatMap((button) => {
    const name = button.querySelector("span.truncate")?.textContent;
    const parent = button.querySelector('span[class*="meta"]')?.textContent;
    return name != null && parent != null ? [{ button, path: `${parent}/${name}` }] : [];
  });
}

let root: Root;
let container: HTMLDivElement;
let stored: Note;
let onClose: ReturnType<typeof vi.fn>;
const recents = [
  { path: "/work/Edefyn", openedAt: 2 },
  { path: "/work/portognjeeen", openedAt: 1 },
];

beforeEach(() => {
  resetRetainedState();
  drafts.clear();
  invalidateNotes();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  stored = {
    id: "note-project-test",
    slug: "plan",
    title: "Plan",
    body: "Keep this text.",
    tags: ["ideas"],
    sourceCwd: "/work/Edefyn",
    sourceSessionId: "original-session",
    createdAt: 1,
    updatedAt: 1,
  };
  invoke.mockReset();
  openDialog.mockReset().mockResolvedValue(null);
  invoke.mockImplementation(
    async (command: string, args?: { note: NoteUpsert; id?: string; query?: string }) => {
      if (command === "notes.list") return [{ ...stored }];
      if (command === "notes.get") return args?.id === stored.id ? { ...stored } : null;
      if (command === "notes.search")
        return stored.body.toLocaleLowerCase().includes(args?.query?.toLocaleLowerCase() ?? "")
          ? [stored.id]
          : [];
      if (command === "notes.upsert") {
        stored = { ...stored, ...args!.note, updatedAt: stored.updatedAt + 1 };
        return { ...stored };
      }
      throw new Error(`Unexpected command: ${command}`);
    },
  );
  onClose = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function render(projects = recents, cwd = "/work/Edefyn") {
  await act(async () =>
    root.render(
      createElement(NotesView, {
        cwd,
        recents: projects,
        onClose,
      }),
    ),
  );
}

it("loads only the selected summary's full body and ignores a late previous selection", async () => {
  const other = {
    ...stored,
    id: "summary-other",
    slug: "other",
    title: "Other note",
    body: "Other full body",
  };
  let finish!: (value: Note) => void;
  invoke.mockImplementation(async (command: string, args?: { id: string }) => {
    if (command === "notes.list") return [summarizeNote(stored), summarizeNote(other)];
    if (command === "notes.get") {
      if (args?.id === stored.id)
        return new Promise<Note>((resolve) => {
          finish = resolve;
        });
      return other;
    }
    throw new Error(command);
  });
  await render();
  await vi.waitFor(() =>
    expect(container.querySelectorAll("button[data-note-id]").length).toBeGreaterThan(0),
  );
  expect(container.querySelector('[aria-label="Note title"]')).toBeNull();
  expect(invoke.mock.calls.filter(([command]) => command === "notes.upsert")).toHaveLength(0);
  const otherCard = [...container.querySelectorAll<HTMLButtonElement>("button[data-note-id]")].find(
    (node) => node.textContent?.includes("Other note"),
  )!;
  await act(async () => otherCard.click());
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    "Other note",
  );
  expect(container.textContent).toContain(other.body);
  await act(async () => finish(stored));
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    "Other note",
  );
  expect(invoke.mock.calls.filter(([command]) => command === "notes.get")).toHaveLength(2);
});

it("keeps detail retry focused with local pending feedback and ignores duplicate requests", async () => {
  let finish!: (value: Note) => void;
  let attempts = 0;
  invoke.mockImplementation(async (command: string) => {
    if (command === "notes.list") return [summarizeNote(stored)];
    if (command === "notes.get") {
      attempts += 1;
      if (attempts === 1) throw new Error("Detail temporarily unavailable");
      return new Promise<Note>((resolve) => {
        finish = resolve;
      });
    }
    throw new Error(command);
  });
  await render();
  const retry = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Retry",
  )!;
  retry.focus();
  await act(async () => {
    retry.click();
    retry.click();
  });
  expect(attempts).toBe(2);
  expect(retry.isConnected).toBe(true);
  expect(retry.getAttribute("aria-busy")).toBe("true");
  expect(document.activeElement).toBe(retry);
  expect(container.textContent).toContain("Could not load or update notes.");
  expect(container.querySelector('[aria-label="Note title"]')).toBeNull();
  await act(async () => finish(stored));
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    stored.title,
  );
  expect(container.textContent).not.toContain("Could not load or update notes.");
});

// Renders and re-filters a 1,000-row library under jsdom; it passes alone but full-suite worker
// contention can exceed the 5s default, so the budget is explicit rather than weakening assertions.
it("bounds a thousand-note library and preserves focus and selected identity without pagination", async () => {
  const all = Array.from({ length: 1_000 }, (_, index) => ({
    ...stored,
    id: `library-${index}`,
    slug: `library-${index}`,
    title: index === 999 ? "Final library item" : `Item ${String(index).padStart(4, "0")}`,
    updatedAt: 1_000 - index,
    body: `Complete body ${index}`,
  }));
  localStorage.setItem(
    "bycoda.notes.library.v1",
    JSON.stringify({ grouping: "none", sort: "updated" }),
  );
  invoke.mockImplementation(async (command: string, args?: { id: string; query: string }) => {
    if (command === "notes.list") return all.map(summarizeNote);
    if (command === "notes.get") return all.find((note) => note.id === args?.id) ?? null;
    if (command === "notes.search") return [];
    throw new Error(command);
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute("data-index") ? 64 : 480;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  await render();
  await vi.waitFor(() =>
    expect(container.querySelectorAll("button[data-note-id]").length).toBeGreaterThan(0),
  );
  expect(container.querySelectorAll("[data-note-id]").length).toBeLessThan(64);
  const boundary = [...container.querySelectorAll<HTMLButtonElement>("button[data-note-id]")].at(
    -1,
  )!;
  await act(async () =>
    boundary.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(container.querySelectorAll("[data-note-id]").length).toBeLessThan(64);
  const nextIndex = Number(boundary.dataset.noteId?.replace("library-", "")) + 1;
  expect(container.querySelector('[aria-current="true"]')?.textContent).toContain(
    `Item ${String(nextIndex).padStart(4, "0")}`,
  );
  expect(document.activeElement).toBe(container.querySelector('[aria-current="true"]'));
  expect(container.querySelector(".note-library-pages")).toBeNull();
  const filter = container.querySelector<HTMLInputElement>('[aria-label="Filter notes"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      filter,
      "Final library item",
    );
    filter.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(container.querySelectorAll("[data-note-id]")).toHaveLength(1);
  await act(async () =>
    container.querySelector<HTMLButtonElement>("button[data-note-id]")!.click(),
  );
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    "Final library item",
  );
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filter, "");
    filter.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(container.querySelectorAll("[data-note-id]").length).toBeLessThan(64);
  expect(container.querySelector('[aria-current="true"]')?.textContent).toContain(
    "Final library item",
  );
}, 20_000);

it("finds text beyond summaries with native search and retains the full selected document", async () => {
  vi.useFakeTimers();
  stored = { ...stored, body: "Intro preview.\n" + "x".repeat(3_000) + "\nNeedle beyond preview" };
  invoke.mockImplementation(async (command: string, args?: { id: string; query: string }) => {
    if (command === "notes.list") return [{ ...summarizeNote(stored), preview: "Intro preview." }];
    if (command === "notes.get") return stored;
    if (command === "notes.search")
      return args?.query === "Needle beyond preview" ? [stored.id] : [];
    throw new Error(command);
  });
  await render();
  const filter = container.querySelector<HTMLInputElement>('[aria-label="Filter notes"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      filter,
      "Needle beyond preview",
    );
    filter.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => vi.advanceTimersByTimeAsync(150));
  expect(invoke).toHaveBeenCalledWith("notes.search", { query: "Needle beyond preview" });
  expect(container.querySelectorAll("button[data-note-id]")).toHaveLength(1);
  expect(container.textContent).toContain("Needle beyond preview");
  expect(invoke.mock.calls.filter(([command]) => command === "notes.list")).toHaveLength(1);
});

it("does not rerun native body search when a list refresh brings the same notes", async () => {
  vi.useFakeTimers();
  stored = { ...stored, body: "Needle in body" };
  invoke.mockImplementation(async (command: string, args?: { query: string }) => {
    if (command === "notes.list") return [summarizeNote(stored)];
    if (command === "notes.get") return stored;
    if (command === "notes.search") return args?.query === "Needle" ? [stored.id] : [];
    throw new Error(command);
  });
  await render();
  const filter = container.querySelector<HTMLInputElement>('[aria-label="Filter notes"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      filter,
      "Needle",
    );
    filter.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => vi.advanceTimersByTimeAsync(150));
  const searchCount = () =>
    invoke.mock.calls.filter(([command]) => command === "notes.search").length;
  const before = searchCount();
  await act(async () => window.dispatchEvent(new Event(NOTES_CHANGED_EVENT)));
  await act(async () => vi.advanceTimersByTimeAsync(150));
  expect(searchCount()).toBe(before);
  expect(container.querySelectorAll("button[data-note-id]")).toHaveLength(1);
  stored = { ...stored, updatedAt: stored.updatedAt + 1 };
  await act(async () => window.dispatchEvent(new Event(NOTES_CHANGED_EVENT)));
  expect(container.querySelectorAll("button[data-note-id]")).toHaveLength(1);
  expect(container.textContent).not.toContain("Searching note content");
  await act(async () => vi.advanceTimersByTimeAsync(150));
  expect(searchCount()).toBe(before + 1);
});

it("shows a preloaded note immediately while refreshing in the background", async () => {
  // The list only carries previews, so the selected note's body is preloaded through its detail read.
  await loadNotes();
  await getNote(stored.id);
  let finish!: (notes: Note[]) => void;
  const refresh = new Promise<Note[]>((resolve) => {
    finish = resolve;
  });
  invoke.mockReturnValue(refresh);
  await render();
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    "Plan",
  );
  expect(container.textContent).toContain("Keep this text.");
  expect(container.textContent).not.toContain("Select a note");
  expect(container.querySelector(".animate-spin")).toBeNull();

  await act(async () => finish([{ ...stored, title: "Updated plan" }]));
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    "Updated plan",
  );
});

it("refreshes an open note after an Operator write", async () => {
  await render();
  stored = {
    ...stored,
    title: "Updated by Operator",
    body: "New text",
    updatedAt: 2,
  };
  await act(async () => window.dispatchEvent(new Event(NOTES_CHANGED_EVENT)));
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    "Updated by Operator",
  );
  expect(container.textContent).toContain("New text");
});

it("keeps a note's consecutive lines on their own lines", async () => {
  stored = { ...stored, body: "> first line\n> second line\n> third line" };
  await render();

  const preview = container.querySelector<HTMLElement>("[data-note-preview] blockquote")!;
  expect(preview.querySelector("p")?.innerHTML).toBe("first line<br>second line<br>third line");
});

it("uses the searchable rail project picker when moving a note", async () => {
  const projects = [
    ...recents,
    { path: "/work/Third", openedAt: 3 },
    { path: "/work/Fourth", openedAt: 4 },
    { path: "/work/Fifth", openedAt: 5 },
    { path: "/work/Sixth", openedAt: 6 },
    { path: "/work/Seventh", openedAt: 7 },
  ];
  saveProjectRailOrder([
    "/work/Fourth",
    "/work/Third",
    "/work/Edefyn",
    "/work/portognjeeen",
    "/work/Fifth",
    "/work/Sixth",
    "/work/Seventh",
    "/work/Active",
  ]);
  savePinnedProjects(["/work/Seventh"]);
  await render(projects, "/work/Active");
  await act(async () => projectButton()!.click());
  const menu = document.querySelector('[aria-label="Project picker"]')!;
  const items = pickerRows(menu);
  expect(items.map((item) => item.path)).toEqual([
    "/work/Edefyn",
    "/work/Seventh",
    "/work/Fourth",
    "/work/Third",
    "/work/portognjeeen",
    "/work/Fifth",
    "/work/Sixth",
    "/work/Active",
  ]);
  const search = menu.querySelector<HTMLInputElement>('input[placeholder="Search projects…"]');
  expect(search).not.toBeNull();
  expect(document.activeElement).toBe(search);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      search,
      "active",
    );
    search!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const filteredItems = pickerRows(menu);
  expect(filteredItems.map((item) => item.path)).toEqual(["/work/Active"]);
  await act(async () => filteredItems[0]!.button.click());
  expect(stored.sourceCwd).toBe("/work/Active");
});

function editorView() {
  return EditorView.findFromDOM(
    container.querySelector<HTMLElement>("[data-note-editor] .cm-editor")!,
  )!;
}

function tab(label: string) {
  return [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (button) => button.textContent === label,
  )!;
}

it("keeps the desktop split preference and source undo state when a narrow pane switches views", async () => {
  let resizeDetail: ((width: number) => void) | undefined;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(node: Element) {
        if (node.classList.contains("note-detail")) {
          resizeDetail = (width) =>
            this.callback(
              [{ target: node, contentRect: { width } } as ResizeObserverEntry],
              this as unknown as ResizeObserver,
            );
        }
      }
      unobserve() {}
      disconnect() {}
    },
  );
  await render();
  // Notes open in the Document view; the desktop split is an explicit preference.
  await act(async () => tab("Split").click());
  const source = editorView();
  await act(async () =>
    source.dispatch({ changes: { from: source.state.doc.length, insert: " Draft survives." } }),
  );
  await act(async () => resizeDetail!(390));
  expect(tab("Source").getAttribute("aria-selected")).toBe("true");
  expect(tab("Split")).toBeUndefined();
  expect(container.querySelectorAll(".note-editor-pane")).toHaveLength(1);
  await act(async () => tab("Document").click());
  expect(container.querySelector("[data-note-preview]")?.textContent).toContain("Draft survives.");
  await act(async () => tab("Source").click());
  expect(editorView()).toBe(source);
  await act(async () => resizeDetail!(1100));
  expect(tab("Split").getAttribute("aria-selected")).toBe("true");
  expect(container.querySelectorAll(".note-editor-pane")).toHaveLength(2);
  await act(async () => {
    undo(source);
  });
  expect(source.state.doc.toString()).toBe("Keep this text.");
});

it("builds the Source editor only when Source is first shown, then keeps it", async () => {
  await render();
  expect(container.querySelector("[data-note-editor]")).toBeNull();
  await act(async () => tab("Source").click());
  const source = editorView();
  await act(async () => tab("Document").click());
  expect(editorView()).toBe(source);
});

it("moves focus and selection through mode tabs and associates the active panel", async () => {
  await render();
  await act(async () => tab("Source").click());
  tab("Source").focus();
  const move = async (key: string, label: string) => {
    await act(async () =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      ),
    );
    const selected = tab(label);
    expect(document.activeElement).toBe(selected);
    expect(selected.getAttribute("aria-selected")).toBe("true");
    expect(
      [
        ...selected
          .closest('[role="tablist"]')!
          .querySelectorAll<HTMLButtonElement>('[role="tab"]'),
      ].filter((entry) => entry.tabIndex === 0),
    ).toEqual([selected]);
    const panel = document.getElementById(selected.getAttribute("aria-controls")!)!;
    expect(panel.getAttribute("role")).toBe("tabpanel");
    expect(panel.getAttribute("aria-labelledby")).toBe(selected.id);
  };
  await move("ArrowRight", "Split");
  await move("ArrowRight", "Document");
  await move("ArrowLeft", "Split");
  await move("Home", "Document");
  await move("End", "Split");
});

it("restores a note's editor mode after returning to the library", async () => {
  await render();
  await act(async () => tab("Source").click());
  await act(async () => root.unmount());
  root = createRoot(container);
  await render();
  expect(tab("Source").getAttribute("aria-selected")).toBe("true");
});

it("moves focus from the note title into the body on Enter instead of dropping it", async () => {
  await render();
  await act(async () => tab("Source").click());
  const title = container.querySelector<HTMLInputElement>('[aria-label="Note title"]')!;
  const editor = container.querySelector<HTMLElement>(".cm-content");
  expect(editor).not.toBeNull();
  await act(async () => title.focus());
  const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  await act(async () => title.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(editor);
});

it("replaces regex matches with their groups in the note source", async () => {
  vi.useFakeTimers();
  stored = { ...stored, body: "item_1 and item_22\nItem_3" };
  await render();
  await act(async () => tab("Source").click());
  const view = editorView();
  await act(async () =>
    view.dispatch({
      effects: setSearchQuery.of(
        new SearchQuery({
          search: "item_(\\d+)",
          replace: "note_$1",
          regexp: true,
          caseSensitive: true,
        }),
      ),
    }),
  );
  await act(async () => {
    replaceAll(view);
  });
  expect(view.state.doc.toString()).toBe("note_1 and note_22\nItem_3");
  await act(async () => vi.advanceTimersByTime(400));
  expect(stored.body).toBe("note_1 and note_22\nItem_3");
});

it("formats the selection from the toolbar and undoes it in one step", async () => {
  stored = { ...stored, body: "make this bold" };
  await render();
  await act(async () => tab("Document").click());
  // Preview keeps only the image button; formatting needs the source.
  expect(container.querySelector('[role="toolbar"] button[aria-label^="Bold"]')).toBeNull();
  expect(
    container.querySelector('[role="toolbar"] button[aria-label="Insert image"]'),
  ).not.toBeNull();
  await act(async () => tab("Source").click());
  const view = editorView();
  // happy-dom reports the selection change synchronously, mid-update.
  view.focus = () => {};
  await act(async () => view.dispatch({ selection: { anchor: 5, head: 9 } }));
  const bold = container.querySelector<HTMLButtonElement>(
    '[role="toolbar"] button[aria-label^="Bold"]',
  )!;
  await act(async () => bold.click());
  expect(view.state.doc.toString()).toBe("make **this** bold");
  await act(async () => {
    undo(view);
  });
  expect(view.state.doc.toString()).toBe("make this bold");
});

it("keeps the formatting toolbar to one roving tab stop and keeps focus in the editor on press", async () => {
  stored = { ...stored, body: "make this bold" };
  await render();
  await act(async () => tab("Source").click());
  // Regression for #1190: arrows move through the commands, Tab reaches the toolbar once.
  const toolbar = container.querySelector<HTMLElement>(
    '[role="toolbar"][aria-label="Markdown formatting"]',
  )!;
  const buttons = [...toolbar.querySelectorAll<HTMLButtonElement>("button")];
  expect(buttons.length).toBeGreaterThan(1);
  expect(buttons.filter((button) => button.tabIndex === 0)).toHaveLength(1);
  buttons[0]!.focus();
  await act(async () => {
    buttons[0]!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
    );
  });
  expect(document.activeElement).toBe(buttons[1]);
  const bold = buttons.find((button) => button.getAttribute("aria-label")?.startsWith("Bold"))!;
  const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
  bold.dispatchEvent(press);
  expect(press.defaultPrevented).toBe(true);
});

it("keeps image picker progress local and cancellation leaves the note unchanged", async () => {
  let finish!: (value: null) => void;
  openDialog.mockImplementation(
    () =>
      new Promise<null>((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  const image = container.querySelector<HTMLButtonElement>('[aria-label="Insert image"]')!;
  image.focus();
  await act(async () => {
    image.click();
    image.click();
  });
  expect(openDialog).toHaveBeenCalledTimes(1);
  expect(image.getAttribute("aria-busy")).toBe("true");
  expect(document.activeElement).toBe(image);
  expect(container.textContent).not.toContain("Adding images…");
  expect(container.textContent).toContain(stored.body);
  await act(async () => finish(null));
  expect(image.getAttribute("aria-busy")).not.toBe("true");
  expect(invoke.mock.calls.filter(([command]) => command === "notes.upsert")).toHaveLength(0);
});

it("adds a pasted image to the note at the caret", async () => {
  const save = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command, args) => {
    if (command === "notes.images.save")
      return { name: "shot.png", markdownPath: "/note-assets/n/1-shot.png" };
    if (command === "notes.images.read") return { mimeType: "image/png", dataBase64: "aW1hZ2U=" };
    return save(command, args);
  });
  await render();
  await act(async () => tab("Source").click());
  const view = editorView();
  view.focus = () => {};
  await act(async () => view.dispatch({ selection: { anchor: 4 } }));
  const file = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", {
    type: "image/png",
  });
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: { files: [file], items: [], types: ["Files"] },
  });
  await act(async () => {
    view.contentDOM.dispatchEvent(paste);
  });
  expect(paste.defaultPrevented).toBe(true);
  await vi.waitFor(() =>
    expect(view.state.doc.toString()).toBe(
      "Keep\n\n![shot.png](/note-assets/n/1-shot.png)\n\n this text.",
    ),
  );
  expect(invoke.mock.calls.filter(([command]) => command === "notes.images.save")).toHaveLength(1);
  expect(invoke.mock.calls.filter(([command]) => command === "notes.images.read")).toHaveLength(1);
});

it("builds the Source editor on first reveal and keeps it, with its draft and undo, afterwards", async () => {
  await render();
  expect(tab("Document").getAttribute("aria-selected")).toBe("true");
  // A note that is only read never constructs CodeMirror.
  expect(container.querySelector("[data-note-editor]")).toBeNull();
  expect(container.querySelector("[data-note-preview]")?.textContent).toContain("Keep this text.");
  await act(async () => tab("Source").click());
  const source = editorView();
  expect(source.state.doc.toString()).toBe("Keep this text.");
  await act(async () =>
    source.dispatch({ changes: { from: source.state.doc.length, insert: " Draft." } }),
  );
  await act(async () => tab("Document").click());
  expect(container.querySelector("[data-note-editor]")!.closest("[hidden]")).not.toBeNull();
  await act(async () => tab("Split").click());
  expect(editorView()).toBe(source);
  expect(source.state.doc.toString()).toBe("Keep this text. Draft.");
  await act(async () => {
    undo(source);
  });
  expect(source.state.doc.toString()).toBe("Keep this text.");
});

it("updates the split preview while the source is edited", async () => {
  await render();
  await act(async () => tab("Split").click());
  const view = editorView();
  await act(async () =>
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: "# Live title" },
    }),
  );
  expect(container.querySelector("h1")?.textContent).toContain("Live title");
});

it("opens in the Document view and edits continuously in-place, preserving other Markdown", async () => {
  stored = {
    ...stored,
    body: "# Heading\n\nKeep this text.\n\n```js\nconst unchanged = true;\n```",
  };
  await render();
  expect(tab("Document").getAttribute("aria-selected")).toBe("true");
  await act(async () => tab("Document").click());
  const editor = container.querySelector<HTMLElement>(
    "[data-note-preview] [data-markdown-wysiwyg]",
  )!;
  expect(editor.getAttribute("contenteditable")).toBe("true");
  // Continuous editing in Document view never builds the Source CodeMirror editor.
  expect(container.querySelectorAll("[data-note-editor]")).toHaveLength(0);
  const paragraph = editor.querySelector("p")!;
  paragraph.innerHTML = "<strong>Keep</strong> this text.";
  await act(async () => {
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => saveShortcut());
  expect(stored.body).toBe(
    "# Heading\n\n**Keep** this text.\n\n```js\nconst unchanged = true;\n```",
  );
  expect(container.querySelector("[data-note-preview] strong")?.textContent).toBe("Keep");
});

it("starts writing inside an empty preview and saves the text", async () => {
  stored = { ...stored, body: "" };
  await render();
  await act(async () => tab("Document").click());
  const editor = container.querySelector<HTMLElement>(
    "[data-note-preview] [data-markdown-wysiwyg]",
  )!;
  editor.innerHTML = "<p>New note body</p>";
  await act(async () => {
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => saveShortcut());
  expect(stored.body).toBe("New note body");
});

it("appends a separate paragraph and syncs cleanly with source edits in Split mode", async () => {
  await render();
  const editor = container.querySelector<HTMLElement>(
    "[data-note-preview] [data-markdown-wysiwyg]",
  )!;
  const second = document.createElement("p");
  second.textContent = "Second paragraph";
  editor.appendChild(second);
  await act(async () => {
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // The first Split reveal builds the Source editor from the edited document.
  await act(async () => tab("Split").click());
  expect(editorView().state.doc.toString()).toBe("Keep this text.\n\nSecond paragraph");
  await act(async () => editorView().dispatch({ changes: { from: 0, to: 4, insert: "Changed" } }));
  expect(container.querySelector("[data-note-preview]")?.textContent).toContain(
    "Changed this text.",
  );
  await act(async () => saveShortcut());
  expect(stored.body).toBe("Changed this text.\n\nSecond paragraph");
});

it("filters and collapses project groups while retaining an edited note outside the filters", async () => {
  const other = {
    ...stored,
    id: "other-project",
    title: "Other",
    sourceCwd: "/work/portognjeeen",
    tags: ["todo"],
  };
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command, args) =>
    command === "notes.list" ? [{ ...stored }, other] : original(command, args),
  );
  await render();
  expect(container.querySelectorAll(".note-group-heading")).toHaveLength(2);
  await act(async () =>
    container.querySelector<HTMLButtonElement>(".note-group-heading h3 button")!.click(),
  );
  expect(
    container
      .querySelector<HTMLButtonElement>(".note-group-heading h3 button")!
      .getAttribute("aria-expanded"),
  ).toBe("false");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Filters and options"]')!.click(),
  );
  const project = document.querySelector<HTMLButtonElement>(
    'button[aria-label^="Filter by project:"]',
  )!;
  await act(async () => project.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((node) =>
    node.textContent?.includes("portognjeeen"),
  )!;
  await act(async () => option.click());
  expect(container.querySelectorAll("[data-note-library] [data-note-id]")).toHaveLength(1);
  expect(container.textContent).toContain("This note is outside the current filters.");
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    "Plan",
  );
});

function projectButton() {
  return container.querySelector<HTMLButtonElement>(
    'header button[aria-label^="Move note to project"]',
  );
}

async function chooseProject() {
  const button = projectButton();
  expect(button, "The note header should offer a project picker").not.toBeNull();
  await act(async () => button!.click());
  const item = pickerRows().find((row) => row.path === "/work/portognjeeen")?.button;
  expect(item).toBeDefined();
  await act(async () => item!.click());
}

it("moves the existing note and keeps its content when reopened", async () => {
  await render();
  await chooseProject();
  expect(stored).toMatchObject({
    id: "note-project-test",
    slug: "plan",
    title: "Plan",
    body: "Keep this text.",
    tags: ["ideas"],
    sourceCwd: "/work/portognjeeen",
    sourceSessionId: "original-session",
    createdAt: 1,
  });
  expect(projectButton()?.textContent).toContain("portognjeeen");
  // The library names the project once, on the group heading above the active note.
  expect(container.querySelector(".note-group-heading")?.textContent).toContain("portognjeeen");
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  root = createRoot(container);
  await render();
  expect(projectButton()?.textContent).toContain("portognjeeen");
});

it("closes the project menu with Escape without leaving Notes", async () => {
  await render();
  await act(async () => projectButton()!.click());
  expect(document.querySelector('[aria-label="Project picker"]')).not.toBeNull();
  await act(async () =>
    projectButton()!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(document.querySelector('[aria-label="Project picker"]')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});

it("serializes title edits behind an in-flight project change", async () => {
  await render();
  const save = invoke.getMockImplementation()!;
  let finishMove!: () => void;
  const moving = new Promise<void>((resolve) => {
    finishMove = resolve;
  });
  let inFlight = 0;
  let maximumInFlight = 0;
  invoke.mockImplementation(async (command, args) => {
    if (command !== "notes.upsert") return save(command, args);
    inFlight += 1;
    maximumInFlight = Math.max(maximumInFlight, inFlight);
    if (args.note.title === "Plan") await moving;
    const result = await save(command, args);
    inFlight -= 1;
    return result;
  });
  await chooseProject();
  const title = container.querySelector<HTMLInputElement>('[aria-label="Note title"]')!;
  act(() => title.focus());
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      title,
      "Updated plan",
    );
    title.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => title.blur());
  await act(async () => finishMove());
  expect(maximumInFlight).toBe(1);
  expect(stored.title).toBe("Updated plan");
  expect(stored.sourceCwd).toBe("/work/portognjeeen");
});

it("keeps newer edits after reopening a note during a project move", async () => {
  const second = {
    ...stored,
    id: "second-note",
    slug: "second",
    title: "Second",
  };
  const save = invoke.getMockImplementation()!;
  let finishMove!: () => void;
  const moving = new Promise<void>((resolve) => {
    finishMove = resolve;
  });
  let inFlight = 0;
  let maximumInFlight = 0;
  invoke.mockImplementation(async (command, args) => {
    if (command === "notes.list") return [{ ...stored }, { ...second }];
    if (command !== "notes.upsert") return save(command, args);
    inFlight += 1;
    maximumInFlight = Math.max(maximumInFlight, inFlight);
    if (args.note.sourceCwd === "/work/portognjeeen") await moving;
    const result = await save(command, args);
    inFlight -= 1;
    return result;
  });
  const selectNote = async (title: string) => {
    const button = [...container.querySelectorAll<HTMLButtonElement>("button[data-note-id]")].find(
      (item) => item.textContent?.includes(title),
    );
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };

  await render();
  await chooseProject();
  await selectNote("Second");
  await selectNote("Plan");
  const title = container.querySelector<HTMLInputElement>('[aria-label="Note title"]')!;
  act(() => title.focus());
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      title,
      "Updated after reopening",
    );
    title.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => title.blur());
  await act(async () => finishMove());

  expect(stored.title).toBe("Updated after reopening");
  expect(stored.sourceCwd).toBe("/work/portognjeeen");
  expect(maximumInFlight).toBe(1);
  await selectNote("Second");
  await selectNote("Updated after reopening");
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    "Updated after reopening",
  );
  expect(projectButton()?.textContent).toContain("portognjeeen");
});

it.each(["title", "body", "tags"] as const)(
  "preserves earlier edits when changing %s after reopening during a move",
  async (field) => {
    vi.useFakeTimers();
    const second = { ...stored, id: "second-note", title: "Second" };
    const save = invoke.getMockImplementation()!;
    let finishMove!: () => void;
    const moving = new Promise<void>((resolve) => {
      finishMove = resolve;
    });
    invoke.mockImplementation(async (command, args) => {
      if (command === "notes.list") return [{ ...stored }, { ...second }];
      if (command === "notes.upsert" && args.note.sourceCwd === "/work/portognjeeen") await moving;
      return save(command, args);
    });
    const selectNote = async (title: string) => {
      const button = [
        ...container.querySelectorAll<HTMLButtonElement>("button[data-note-id]"),
      ].find((item) => item.textContent?.includes(title));
      expect(button).toBeDefined();
      await act(async () => button!.click());
    };
    const editInput = async (label: string, value: string) => {
      // The tag input mounts only after the collapsed "Add tag" button is pressed.
      const opener = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (node) => node.textContent === "Add tag",
      );
      if (label === "Add note tag" && opener) await act(async () => opener.click());
      const input = container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    const editBody = async (value: string) => {
      const source = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (button) => button.textContent === "Source",
      )!;
      await act(async () => source.click());
      const view = editorView();
      await act(async () =>
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: value },
        }),
      );
    };

    await render();
    await selectNote("Plan");
    await editInput("Note title", "Title before moving");
    await editBody("Content before moving");
    await editInput("Add note tag", "before,");
    await chooseProject();
    await selectNote("Second");
    await selectNote("Plan");
    if (field === "title") await editInput("Note title", "Title after reopening");
    if (field === "body") await editBody("Content after reopening");
    if (field === "tags") await editInput("Add note tag", "after,");
    await act(async () => vi.advanceTimersByTime(400));
    // Cover both an open editor and saves finishing after it unmounts.
    if (field !== "title") await selectNote("Second");
    await act(async () => finishMove());

    const expected = {
      title: field === "title" ? "Title after reopening" : "Title before moving",
      body: field === "body" ? "Content after reopening" : "Content before moving",
      tags: field === "tags" ? ["ideas", "before", "after"] : ["ideas", "before"],
      sourceCwd: "/work/portognjeeen",
    };
    expect(stored).toMatchObject(expected);
    await selectNote(expected.title);
    expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
      expected.title,
    );
    expect(editorView().state.doc.toString()).toBe(expected.body);
    expect(
      [...container.querySelectorAll(".note-tags span")].map((tag) => tag.textContent),
    ).toEqual(expect.arrayContaining(expected.tags.map((tag) => `#${tag}`)));
    expect(projectButton()?.textContent).toContain("portognjeeen");
  },
);

it("lets the user retry a project change after saving fails", async () => {
  await render();
  invoke.mockRejectedValueOnce(new Error("Disk full"));
  await chooseProject();
  expect(stored.sourceCwd).toBe("/work/Edefyn");
  expect(container.textContent).toContain("Could not save note");
  const retry = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Retry",
  );
  expect(retry, "An unsaved project choice needs a retry action").toBeDefined();
  let failRetry!: (error: Error) => void;
  const retrying = new Promise<never>((_, reject) => {
    failRetry = reject;
  });
  invoke.mockImplementationOnce(() => retrying);
  retry!.focus();
  await act(async () => retry!.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Could not save note");
  expect(retry!.isConnected).toBe(true);
  expect(retry!.getAttribute("aria-busy")).toBe("true");
  expect(document.activeElement).toBe(retry);
  expect(stored.sourceCwd).toBe("/work/Edefyn");

  await act(async () => failRetry(new Error("Still no space")));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Could not save note");
  const nextRetry = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Retry",
  );
  expect(nextRetry).toBeDefined();
  await act(async () => nextRetry!.click());
  expect(stored.sourceCwd).toBe("/work/portognjeeen");
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("keeps a completed move after returning to the note while it saves", async () => {
  const second = {
    ...stored,
    id: "second-note",
    slug: "second",
    title: "Second",
  };
  const save = invoke.getMockImplementation()!;
  let finishMove!: () => void;
  const moving = new Promise<void>((resolve) => {
    finishMove = resolve;
  });
  invoke.mockImplementation(async (command, args) => {
    if (command === "notes.list") return [{ ...stored }, { ...second }];
    if (command === "notes.upsert" && args.note.sourceCwd === "/work/portognjeeen") await moving;
    return save(command, args);
  });
  const selectNote = async (title: string) => {
    const button = [...container.querySelectorAll<HTMLButtonElement>("button[data-note-id]")].find(
      (item) => item.textContent?.includes(title),
    );
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };

  await render();
  await chooseProject();
  await selectNote("Second");
  await selectNote("Plan");
  await act(async () => finishMove());
  expect(stored.sourceCwd).toBe("/work/portognjeeen");
  expect(projectButton()?.textContent).toContain("portognjeeen");
  await selectNote("Second");
  expect(stored.sourceCwd).toBe("/work/portognjeeen");
});

it("shows a short raw save error directly in the notice", async () => {
  await render();
  invoke.mockRejectedValueOnce(new Error("Disk full"));
  await chooseProject();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Disk full");
  expect(button("Details")).toBeUndefined();
});

it("clears a failed move error when the saved project is selected again", async () => {
  await render();
  invoke.mockRejectedValueOnce(new Error("Disk full"));
  await chooseProject();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Could not save note");

  await act(async () => projectButton()!.click());
  const original = pickerRows().find((row) => row.path === "/work/Edefyn")?.button;
  expect(original).toBeDefined();
  await act(async () => original!.click());

  expect(stored.sourceCwd).toBe("/work/Edefyn");
  expect(projectButton()?.textContent).toContain("Edefyn");
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

async function editTitle(value: string) {
  const input = container.querySelector<HTMLInputElement>('[aria-label="Note title"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("preserves and explains over-limit title drafts without sending truncating writes", async () => {
  vi.useFakeTimers();
  await render();
  const title = container.querySelector<HTMLInputElement>('[aria-label="Note title"]')!;
  const invalid = "a".repeat(201);
  await editTitle(invalid);
  await act(async () => {
    title.focus();
    title.blur();
  });
  await act(async () => vi.advanceTimersByTime(450));
  expect(title.value).toBe(invalid);
  expect(title.getAttribute("aria-invalid")).toBe("true");
  expect(container.textContent).toContain("at most 200 characters");
  expect(invoke.mock.calls.filter(([command]) => command === "notes.upsert")).toHaveLength(0);
  const valid = "😀".repeat(200);
  await editTitle(valid);
  await act(async () => vi.advanceTimersByTime(450));
  expect(stored.title).toBe(valid);
  expect(title.getAttribute("aria-invalid")).not.toBe("true");
});

it("keeps a conflicting draft on its original version and offers creation as a new note", async () => {
  vi.useFakeTimers();
  const original = invoke.getMockImplementation()!;
  let recoveredCopy: Note | null = null;
  invoke.mockImplementation(async (command, args) => {
    if (command === "notes.list")
      return recoveredCopy ? [recoveredCopy, { ...stored }] : [{ ...stored }];
    if (command === "notes.get") {
      if (recoveredCopy && args.id === recoveredCopy.id) return { ...recoveredCopy };
      return { ...stored };
    }
    if (
      command === "notes.upsert" &&
      args.expectedUpdatedAt !== 0 &&
      args.expectedUpdatedAt !== stored.updatedAt
    )
      return Promise.reject(new Error("This note changed elsewhere. Your draft is preserved."));
    if (command === "notes.upsert" && args.expectedUpdatedAt === 0) {
      recoveredCopy = {
        ...stored,
        ...args.note,
        slug: "my-preserved-title",
        updatedAt: 200,
        contentUpdatedAt: 200,
      };
      return { ...recoveredCopy };
    }
    return original(command, args);
  });
  await render();
  await editTitle("My preserved title");
  stored = { ...stored, body: "Other writer body", updatedAt: 90 };
  invalidateNotes();
  await act(async () => window.dispatchEvent(new Event(NOTES_CHANGED_EVENT)));
  await act(async () => vi.advanceTimersByTime(450));
  expect(stored.title).toBe("Plan");
  expect(stored.body).toBe("Other writer body");
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    "My preserved title",
  );
  expect(container.textContent).toContain("Could not save note");
  await act(async () => button("Save as new note").click());
  await act(async () => Promise.resolve());
  expect(recoveredCopy).not.toBeNull();
  expect(
    invoke.mock.calls.filter(([command]) => command === "notes.upsert").at(-1)?.[1],
  ).toMatchObject({ note: { title: "My preserved title" }, expectedUpdatedAt: 0 });
  // Selects the created copy so the user stays on their recovered text while keeping the original.
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    "My preserved title",
  );
  expect(container.textContent).toContain("Plan");
  expect(container.textContent).not.toContain("Could not save note");
});

it("keeps newer edits in place during a delayed recovery copy and offers Open for the new note", async () => {
  vi.useFakeTimers();
  const original = invoke.getMockImplementation()!;
  let recoveredCopy: Note | null = null;
  let releaseCopy!: () => void;
  const copyGate = new Promise<void>((resolve) => {
    releaseCopy = resolve;
  });
  invoke.mockImplementation(async (command, args) => {
    if (command === "notes.list")
      return recoveredCopy ? [recoveredCopy, { ...stored }] : [{ ...stored }];
    if (command === "notes.get") {
      if (recoveredCopy && args.id === recoveredCopy.id) return { ...recoveredCopy };
      return { ...stored };
    }
    if (command === "notes.upsert" && args.expectedUpdatedAt !== 0)
      return Promise.reject(new Error("This note changed elsewhere. Your draft is preserved."));
    if (command === "notes.upsert" && args.expectedUpdatedAt === 0) {
      await copyGate;
      recoveredCopy = {
        ...stored,
        ...args.note,
        slug: "first-copy",
        updatedAt: 200,
        contentUpdatedAt: 200,
      };
      return { ...recoveredCopy };
    }
    return original(command, args);
  });
  await render();
  await editTitle("First copy");
  await act(async () => vi.advanceTimersByTime(450));
  expect(container.textContent).toContain("Could not save note");

  act(() => button("Save as new note").click());
  await editTitle("Newer unsaved edit");
  await act(async () => {
    releaseCopy();
    await Promise.resolve();
    await Promise.resolve();
  });

  // Newer edits stay on screen; a confirmation banner offers Open for the created copy.
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    "Newer unsaved edit",
  );
  expect(container.textContent).toContain("Saved as new note");
  expect(container.textContent).toContain("First copy");
  await act(async () => button("Open").click());
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    "First copy",
  );
});

it("keeps a focused empty title draft until blur", async () => {
  vi.useFakeTimers();
  await render();
  const title = container.querySelector<HTMLInputElement>('[aria-label="Note title"]')!;
  await act(async () => title.focus());
  await editTitle("   ");
  await act(async () => vi.advanceTimersByTime(450));
  expect(title.value).toBe("   ");
  expect(stored.title).toBe("Plan");
  await act(async () => title.blur());
  expect(title.value.trim()).not.toBe("");
});

it("finalizes only a pending slug after title blur", async () => {
  vi.useFakeTimers();
  stored = { ...stored, slug: "untitled", slugPending: true };
  await render();
  const title = container.querySelector<HTMLInputElement>('[aria-label="Note title"]')!;
  await act(async () => title.focus());
  await editTitle("Completed report");
  await act(async () => vi.advanceTimersByTime(450));
  const saves = () => invoke.mock.calls.filter(([command]) => command === "notes.upsert");
  expect(saves().some(([, args]) => args.note.finalizeSlug)).toBe(false);
  await act(async () => title.blur());
  expect(
    saves().some(([, args]) => args.note.finalizeSlug && args.note.title === "Completed report"),
  ).toBe(true);
});
/** Ctrl/Cmd+S on the open note; the editor saves on this shortcut. */
function saveShortcut() {
  document
    .querySelector(".note-detail")!
    .dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", ctrlKey: true, metaKey: true, bubbles: true }),
    );
}

function button(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.trim() === label || item.getAttribute("aria-label") === label,
  )!;
}

it("shows list failures together with stale notes and supports retry", async () => {
  await render();
  invoke.mockRejectedValueOnce(new Error("Cannot refresh"));
  await act(async () => window.dispatchEvent(new Event(NOTES_CHANGED_EVENT)));
  expect(container.textContent).toContain("Cannot refresh");
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    "Plan",
  );
  await act(async () => button("Retry").click());
  expect(container.textContent).not.toContain("Cannot refresh");
});

it("does not describe an initial loading failure as an empty collection", async () => {
  invoke.mockRejectedValueOnce(new Error("Cannot read"));
  await render();
  expect(container.textContent).toContain("Cannot read");
  expect(container.textContent).not.toContain("No notes yet");
  await act(async () => button("Retry").click());
  expect(container.querySelector('[aria-label="Note title"]')).not.toBeNull();
});

it("recovers a failed unmount save after reopening the view", async () => {
  vi.useFakeTimers();
  await render();
  await editTitle("Retained draft");
  invoke.mockRejectedValueOnce(new Error("Disk full"));
  await act(async () => root.unmount());
  root = createRoot(container);
  await render();
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    "Retained draft",
  );
  expect(container.textContent).toContain("Could not save note");
  await act(async () => button("Retry").click());
  expect(stored.title).toBe("Retained draft");
  expect(container.textContent).not.toContain("Could not save note");
});

it("offers global retry after the notes view closes", async () => {
  await render();
  await editTitle("Global recovery");
  invoke.mockRejectedValueOnce(new Error("Offline disk"));
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(createElement(NoteDraftRecoveryNotice)));
  expect(document.body.textContent).toContain("Could not save note");
  await act(async () => button("Retry save").click());
  expect(stored.title).toBe("Global recovery");
  expect(button("Details")).toBeUndefined();
});

it("resizes the notes list from the keyboard and reports its current width", async () => {
  await render();
  const separator = container.querySelector<HTMLElement>('[role="separator"]')!;
  expect(separator.tabIndex).toBe(0);
  const before = Number(separator.getAttribute("aria-valuenow"));
  await act(async () =>
    separator.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowRight",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(Number(separator.getAttribute("aria-valuenow"))).toBe(before + 10);
  await act(async () =>
    separator.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Home",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(separator.getAttribute("aria-valuenow")).toBe(separator.getAttribute("aria-valuemin"));
});

it("restores failed edits when switching away and returning to the note", async () => {
  vi.useFakeTimers();
  const second = { ...stored, id: "other-recovery-note", title: "Other note" };
  const save = invoke.getMockImplementation()!;
  let fail = true;
  invoke.mockImplementation((command, args) => {
    if (command === "notes.list") return Promise.resolve([{ ...stored }, second]);
    if (command === "notes.upsert" && fail) return Promise.reject(new Error("Unavailable storage"));
    return save(command, args);
  });
  const select = async (title: string) => {
    const item = [...container.querySelectorAll<HTMLButtonElement>("button[data-note-id]")].find(
      (entry) => entry.textContent?.includes(title),
    )!;
    await act(async () => item.click());
  };
  await render();
  await select("Plan");
  await editTitle("Draft to recover");
  await select("Other note");
  expect(container.textContent).toContain("Could not save note");
  await act(async () => button("Recover draft").click());
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    "Draft to recover",
  );
  expect(container.textContent).toContain("Could not save note");
  fail = false;
  await act(async () => button("Retry").click());
  expect(stored.title).toBe("Draft to recover");
});

it("hides and restores the global notice when Notes opens and closes", async () => {
  drafts.set("unselected-draft", {
    base: { ...stored, id: "unselected-draft", title: "Recovery notice" },
    edits: { current: { title: "Unsaved title" } },
    project: { current: null },
    skipSave: { current: false },
    error: "Retained failure",
  });
  await act(async () => root.render(createElement(NoteDraftRecoveryNotice)));
  expect(button("Retry save")).toBeDefined();
  await act(async () =>
    root.render(
      createElement(
        "div",
        null,
        createElement(NoteDraftRecoveryNotice),
        createElement(NotesView, { cwd: "/work/Edefyn", recents, onClose }),
      ),
    ),
  );
  expect(button("Retry save")).toBeUndefined();
  await act(async () => root.render(createElement(NoteDraftRecoveryNotice)));
  expect(button("Retry save")).toBeDefined();
});

/** The close button of the notice on screen, not of an inert copy that is still fading out. */
const noticeClose = () =>
  [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Dismiss notice"]')].find(
    (item) => !item.closest("[inert]"),
  );

it("disables global Retry save while a draft has unadmitted input or an over-limit title", async () => {
  drafts.set("blocked-unadmitted", {
    base: { ...stored, id: "blocked-unadmitted", title: "Blocked note" },
    edits: { current: { title: "Blocked note" } },
    project: { current: null },
    skipSave: { current: false },
    error: "This input was not admitted.",
    unadmittedInputs: ["title"],
  });
  drafts.set("blocked-title", {
    base: { ...stored, id: "blocked-title", title: "Long title note" },
    edits: { current: { title: "a".repeat(201) } },
    project: { current: null },
    skipSave: { current: false },
    error: "Titles can be at most 200 characters.",
  });
  await act(async () => root.render(createElement(NoteDraftRecoveryNotice)));
  const retries = [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
    (item) => item.textContent?.trim() === "Retry save",
  );
  expect(retries).toHaveLength(2);
  for (const retry of retries) {
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    await act(async () => retry.click());
  }
  expect(invoke.mock.calls.some(([command]) => command === "notes.upsert")).toBe(false);
  expect(drafts.get("blocked-unadmitted")?.error).toBe("This input was not admitted.");
  expect(drafts.get("blocked-title")?.error).toBe("Titles can be at most 200 characters.");
});

it("closes only the failed save notice: the never stored draft stays and Notes still opens it", async () => {
  const base = { ...stored, id: "never-stored", title: "Untitled", body: "" };
  const draft = {
    base,
    edits: { current: { title: "Kept title", body: "Kept text" } },
    project: { current: null },
    skipSave: { current: false },
    error: "Outcome unknown",
  };
  drafts.set(base.id, draft);
  await act(async () => root.render(createElement(NoteDraftRecoveryNotice)));
  await act(async () => noticeClose()!.click());
  expect(noticeClose()).toBeUndefined();
  expect(drafts.get(base.id)).toBe(draft);
  expect(draft.edits.current).toEqual({ title: "Kept title", body: "Kept text" });
  expect(draft.error).toBe("Outcome unknown");
  expect(invoke.mock.calls.some(([command]) => command === "notes.upsert")).toBe(false);

  await render();
  await act(async () => button("Recover draft").click());
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    "Kept title",
  );
});

it("shows a closed notice again when a later save or retry fails with the same text", async () => {
  const save = invoke.getMockImplementation()!;
  await render();
  await editTitle("Still unsaved");
  invoke.mockImplementation((command, args) =>
    command === "notes.upsert" ? Promise.reject(new Error("Offline disk")) : save(command, args),
  );
  await act(async () => root.render(createElement(NoteDraftRecoveryNotice)));
  await act(async () => noticeClose()!.click());
  expect(button("Retry save")).toBeUndefined();

  // The editor opens again and its next save fails the same way.
  await render();
  await act(async () => root.render(createElement(NoteDraftRecoveryNotice)));
  expect(button("Retry save")).toBeDefined();

  // Closing during a retry hides the notice until that retry fails.
  let reject!: (error: Error) => void;
  invoke.mockImplementation((command, args) =>
    command === "notes.upsert"
      ? new Promise((_, fail) => {
          reject = fail;
        })
      : save(command, args),
  );
  await act(async () => button("Retry save").click());
  await act(async () => noticeClose()!.click());
  expect(noticeClose()).toBeUndefined();
  await act(async () => reject(new Error("Offline disk")));
  expect(button("Retry save")).toBeDefined();
  expect([...drafts.values()][0]!.edits.current.title).toBe("Still unsaved");
});

it("closes the input capacity notice until capacity runs out again", async () => {
  const capacity = vi.spyOn(NoteInputOwner.prototype, "privateCapacityUnavailable");
  const owner = new NoteInputOwner(() => ({}));
  try {
    capacity.mockReturnValue(true);
    await act(async () => root.render(createElement(NoteDraftRecoveryNotice)));
    await act(async () => noticeClose()!.click());
    expect(noticeClose()).toBeUndefined();
    capacity.mockReturnValue(false);
    await act(async () => notifyDrafts());
    capacity.mockReturnValue(true);
    await act(async () => notifyDrafts());
    expect(noticeClose()).toBeDefined();
  } finally {
    owner.retire();
    capacity.mockRestore();
  }
});

it("releases successfully saved drafts after the editor unmounts", async () => {
  await render();
  await editTitle("Save and release");
  await act(async () => root.unmount());
  expect(stored.title).toBe("Save and release");
  expect(drafts.has(stored.id)).toBe(false);
  root = createRoot(container);
});

it("opens the requested project and note from the session panel", async () => {
  const other = { ...stored, id: "requested", title: "Requested note", sourceCwd: "/work/other" };
  invoke.mockImplementation(async (command, args) => {
    if (command === "notes.list") return [summarizeNote(stored), summarizeNote(other)];
    if (command === "notes.get") return args.id === other.id ? other : stored;
    throw new Error(`Unexpected command: ${command}`);
  });
  requestOpenNoteLibrary({ id: other.id, cwd: other.sourceCwd });
  await render();
  expect(container.querySelector<HTMLInputElement>('[aria-label="Note title"]')?.value).toBe(
    other.title,
  );
  expect(container.querySelectorAll("[data-note-id]")).toHaveLength(1);
  expect(container.querySelector("[data-note-id]")?.getAttribute("data-note-id")).toBe(other.id);
});

it("keeps failed bulk deletions selected, preserves their drafts and never recreates successes", async () => {
  vi.useFakeTimers();
  let all = [
    { ...stored, id: "bulk-a", title: "Delete me" },
    { ...stored, id: "bulk-b", title: "Keep on failure" },
  ];
  const deleted = new Set<string>();
  invoke.mockImplementation(async (command, args) => {
    if (command === "notes.list") return all.map(summarizeNote);
    if (command === "notes.get") return all.find((note) => note.id === args.id) ?? null;
    if (command === "notes.delete") {
      if (args.id === "bulk-b") throw new Error("Delete denied");
      deleted.add(args.id);
      all = all.filter((note) => note.id !== args.id);
      return;
    }
    if (command === "notes.upsert") {
      if (deleted.has(args.note.id)) throw new Error("Recreated deleted document");
      const saved = {
        ...all.find((note) => note.id === args.note.id)!,
        ...args.note,
        updatedAt: 2,
      };
      all = all.map((note) => (note.id === saved.id ? saved : note));
      return saved;
    }
    throw new Error(`Unexpected command: ${command}`);
  });
  await render();
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-note-id="bulk-b"]')!.click(),
  );
  await editTitle("Unsaved before bulk delete");
  await act(async () => {
    container
      .querySelector('[data-note-id="bulk-b"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }));
  });
  await act(async () => button("Delete selected").click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Delete 2 notes permanently?",
  );
  expect(deleted.size).toBe(0);
  const confirm = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (node) => (node.getAttribute("aria-label") ?? node.textContent?.trim()) === "Confirm delete",
  );
  expect(confirm).toBeTruthy();
  expect(confirm!.disabled).toBe(false);
  await act(async () => confirm!.click());
  await act(async () => vi.advanceTimersByTimeAsync(600));
  expect([...deleted]).toEqual(["bulk-a"]);
  expect(all.map((note) => note.id)).toEqual(["bulk-b"]);
  expect(all[0].title).toBe("Unsaved before bulk delete");
  expect(document.body.textContent).toContain("Could not load or update notes.");
  expect(container.textContent).toContain("1 selected");
  expect(
    container.querySelector('[data-note-id="bulk-b"]')?.closest("[data-selected]"),
  ).not.toBeNull();
  expect(
    invoke.mock.calls.filter(
      ([command, args]) => command === "notes.upsert" && args.note.id === "bulk-a",
    ),
  ).toHaveLength(0);
});

it("keeps a failed create apart from list refreshes and retries the create itself", async () => {
  await render();
  const save = invoke.getMockImplementation()!;
  let createAttempts = 0;
  invoke.mockImplementation((command, args) => {
    if (command === "notes.upsert" && args?.expectedUpdatedAt === 0) {
      createAttempts += 1;
      if (createAttempts === 1) return Promise.reject(new Error("Create denied"));
    }
    return save(command, args);
  });
  await act(async () => button("New note").click());
  expect(container.textContent).toContain("Could not load or update notes.");
  // A successful list refresh neither hides nor "retries" the failed create.
  await act(async () => window.dispatchEvent(new Event(NOTES_CHANGED_EVENT)));
  expect(container.textContent).toContain("Could not load or update notes.");
  expect(createAttempts).toBe(1);
  await act(async () => button("Retry").click());
  expect(createAttempts).toBe(2);
  expect(container.textContent).not.toContain("Could not load or update notes.");
});

it("clears a list error when a later automatic refresh succeeds", async () => {
  await render();
  invoke.mockRejectedValueOnce(new Error("Cannot refresh"));
  await act(async () => window.dispatchEvent(new Event(NOTES_CHANGED_EVENT)));
  expect(container.textContent).toContain("Cannot refresh");
  await act(async () => window.dispatchEvent(new Event(NOTES_CHANGED_EVENT)));
  expect(container.textContent).not.toContain("Cannot refresh");
});

function libraryNotes() {
  return ["a", "b", "c", "d"].map((id, index) => ({
    ...stored,
    id,
    slug: id,
    title: `Note ${id}`,
    body: `Body ${id}`,
    updatedAt: 10 - index,
  }));
}
const row = (id: string) => container.querySelector<HTMLButtonElement>(`[data-note-id="${id}"]`)!;
const checked = (id: string) => row(id).closest("[data-selected]") !== null;
async function clickRow(id: string, modifiers: MouseEventInit = {}) {
  await act(async () =>
    row(id).dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, ...modifiers }),
    ),
  );
}
const pressOnRow = (id: string, init: KeyboardEventInit) =>
  act(async () => {
    row(id).dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
    );
  });

it("selects notes with Ctrl and Shift clicks, Ctrl+A and Escape while a plain click only opens", async () => {
  const all = libraryNotes();
  invoke.mockImplementation(async (command: string, args?: { id?: string }) => {
    if (command === "notes.list") return all.map(summarizeNote);
    if (command === "notes.get") return all.find((note) => note.id === args?.id) ?? null;
    throw new Error(`Unexpected command: ${command}`);
  });
  await render();
  await clickRow("b");
  expect(container.textContent).not.toContain("selected");
  await clickRow("d", { ctrlKey: true });
  await clickRow("a", { ctrlKey: true });
  expect(container.textContent).toContain("2 selected");
  expect([checked("a"), checked("b"), checked("d")]).toEqual([true, false, true]);
  await clickRow("d", { ctrlKey: true });
  expect(container.textContent).toContain("1 selected");
  // A plain click opens the note and drops the selection.
  await clickRow("b");
  expect(container.textContent).not.toContain("selected");
  // Shift selects the visible range from the plain-clicked anchor.
  await clickRow("d", { shiftKey: true });
  expect(container.textContent).toContain("3 selected");
  expect([checked("a"), checked("b"), checked("c")]).toEqual([false, true, true]);
  await pressOnRow("b", { key: "a", ctrlKey: true });
  expect(container.textContent).toContain("4 selected");
  await act(async () => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  expect(container.textContent).not.toContain("selected");
  expect(onClose).not.toHaveBeenCalled();
});

it("limits the selection, its count and select-all to the notes that are still visible", async () => {
  const all = libraryNotes();
  invoke.mockImplementation(async (command: string, args?: { id?: string }) => {
    if (command === "notes.list") return all.map(summarizeNote);
    if (command === "notes.get") return all.find((note) => note.id === args?.id) ?? null;
    throw new Error(`Unexpected command: ${command}`);
  });
  await render();
  await clickRow("a", { ctrlKey: true });
  await clickRow("c", { ctrlKey: true });
  expect(container.textContent).toContain("2 selected");
  const filter = container.querySelector<HTMLInputElement>('[aria-label="Filter notes"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      filter,
      "Note c",
    );
    filter.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await vi.waitFor(() => expect(container.querySelectorAll("[data-note-id]")).toHaveLength(1));
  // The hidden note left the selection with the filter: it is neither counted nor acted on.
  expect(container.textContent).toContain("1 selected");
  await pressOnRow("c", { key: "Delete" });
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Delete note permanently?",
  );
  expect(invoke.mock.calls.some(([command]) => command === "notes.delete")).toBe(false);
});

it("does not delete the selection with Backspace", async () => {
  const all = libraryNotes();
  invoke.mockImplementation(async (command: string, args?: { id?: string }) => {
    if (command === "notes.list") return all.map(summarizeNote);
    if (command === "notes.get") return all.find((note) => note.id === args?.id) ?? null;
    throw new Error(`Unexpected command: ${command}`);
  });
  await render();
  await clickRow("a", { ctrlKey: true });
  await pressOnRow("a", { key: "Backspace" });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("deletes the selection with the Delete key after confirming", async () => {
  let all = libraryNotes();
  const deleted: string[] = [];
  invoke.mockImplementation(async (command: string, args?: { id?: string }) => {
    if (command === "notes.list") return all.map(summarizeNote);
    if (command === "notes.get") return all.find((note) => note.id === args?.id) ?? null;
    if (command === "notes.delete") {
      deleted.push(args!.id!);
      all = all.filter((note) => note.id !== args!.id);
      return;
    }
    throw new Error(`Unexpected command: ${command}`);
  });
  await render();
  await clickRow("a", { ctrlKey: true });
  await clickRow("c", { ctrlKey: true });
  await pressOnRow("c", { key: "Delete" });
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Delete 2 notes permanently?",
  );
  expect(deleted).toEqual([]);
  const confirm = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (node) => (node.getAttribute("aria-label") ?? node.textContent?.trim()) === "Confirm delete",
  )!;
  await act(async () => confirm.click());
  await vi.waitFor(() => expect(deleted.sort()).toEqual(["a", "c"]));
  expect(container.textContent).not.toContain("selected");
});

it("keeps a blank note this view did not create when the user opens another one", async () => {
  const blank = {
    ...stored,
    id: "foreign-blank",
    slug: "foreign-blank",
    title: "Untitled",
    body: "",
    tags: [],
    sourceSessionId: undefined,
    updatedAt: 20,
  };
  const written = { ...stored, id: "written", slug: "written", title: "Written", body: "Words" };
  const all = [blank, written];
  invoke.mockImplementation(async (command: string, args?: { id?: string }) => {
    if (command === "notes.list") return all.map(summarizeNote);
    if (command === "notes.get") return all.find((note) => note.id === args?.id) ?? null;
    throw new Error(`Unexpected command: ${command}`);
  });
  await render();
  await clickRow("foreign-blank");
  await clickRow("written");
  await act(async () => {});
  expect(invoke.mock.calls.some(([command]) => command === "notes.delete")).toBe(false);
});

it("removes a blank note created here when the user opens another one, and keeps one with content", async () => {
  const blank = {
    ...stored,
    id: "blank",
    slug: "blank",
    title: "",
    body: "",
    tags: [],
    sourceSessionId: undefined,
    sourceCwd: undefined,
    createdAt: 30,
    updatedAt: 20,
  };
  const written = {
    ...stored,
    id: "written",
    slug: "written",
    title: "Written",
    body: "Words",
    updatedAt: 10,
  };
  let all = [written];
  vi.spyOn(crypto, "randomUUID").mockReturnValueOnce(
    "blank" as `${string}-${string}-${string}-${string}-${string}`,
  );
  invoke.mockImplementation(async (command: string, args?: { id?: string }) => {
    if (command === "notes.list") return all.map(summarizeNote);
    if (command === "notes.get") return all.find((note) => note.id === args?.id) ?? null;
    if (command === "notes.upsert") {
      all = [blank, ...all];
      return blank;
    }
    if (command === "notes.delete") {
      all = all.filter((note) => note.id !== args!.id);
      return;
    }
    throw new Error(`Unexpected command: ${command}`);
  });
  await render();
  await act(async () => button("New note").click());
  await vi.waitFor(() => expect(row("blank")).toBeTruthy());
  await clickRow("written");
  await vi.waitFor(() =>
    expect(invoke.mock.calls.filter(([command]) => command === "notes.delete")).toEqual([
      ["notes.delete", { id: "blank", expectedUpdatedAt: 20 }],
    ]),
  );
  // Leaving the note that has content never deletes it.
  all = [
    ...all,
    { ...blank, id: "other", slug: "other", title: "Other", body: "More", updatedAt: 5 },
  ];
  await act(async () => window.dispatchEvent(new Event(NOTES_CHANGED_EVENT)));
  await vi.waitFor(() => expect(row("other")).toBeTruthy());
  await clickRow("other");
  await act(async () => {});
  expect(invoke.mock.calls.filter(([command]) => command === "notes.delete")).toHaveLength(1);
});
