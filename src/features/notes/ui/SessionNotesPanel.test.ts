// @vitest-environment happy-dom
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetRetainedState } from "../../../shared/hooks/useRetainedState";
import {
  ADD_NOTE_TO_CHAT_EVENT,
  invalidateNotes,
  loadNotes,
  type Note,
  type NoteUpsert,
} from "../notes";
import { EditorView } from "@codemirror/view";
import { SessionNotesPanel } from "./SessionNotesPanel";

const invoke = vi.hoisted(() => vi.fn());
// One fake serves every Host RPC the panel makes; linking a note is a get plus an upsert.
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => false }));
vi.mock("../../connections/public/localHost", () => ({ localHostRequest: invoke }));
/** A note row in the switch-note dropdown, found by its visible title (the title is a shared
 *  tooltip now, not a native title attribute). */
function noteRow(title: string): HTMLButtonElement | null {
  return (
    [...document.querySelectorAll<HTMLButtonElement>("[data-collection-key] button")].find(
      (button) => button.querySelector("span[data-truncate]")?.textContent === title,
    ) ?? null
  );
}

let root: Root;
let container: HTMLDivElement;
let stored: Note[];
let sequence = 0;
let sessionId: string;
const projectNote: Note = {
  id: "project-note",
  slug: "project-plan",
  title: "Project plan",
  body: "Project text",
  sourceCwd: "/work/app",
  tags: [],
  createdAt: 1,
  updatedAt: 1,
};

beforeEach(() => {
  resetRetainedState();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  invalidateNotes();
  stored = [{ ...projectNote }];
  sessionId = `session-${++sequence}`;
  invoke.mockReset();
  invoke.mockImplementation(
    async (
      command: string,
      args?: { note: NoteUpsert; expectedUpdatedAt?: number; id: string; sessionId: string },
    ) => {
      if (command === "notes.list") return { notes: stored.map((note) => ({ ...note })) };
      if (command === "notes.get") return stored.find((note) => note.id === args?.id) ?? null;
      if (command === "notes.upsert") {
        const input = args!.note;
        const existing = stored.find((note) => note.id === input.id);
        const saved: Note = {
          slug: "new-note",
          createdAt: 2,
          updatedAt: 2,
          ...existing,
          ...input,
          title: input.title || "Untitled",
          slugPending: existing?.slugPending ?? !input.title,
        };
        stored = [saved, ...stored.filter((note) => note.id !== saved.id)];
        return saved;
      }
      if (command === "notes.delete") {
        stored = stored.filter((note) => note.id !== args!.id);
        return;
      }
      throw new Error(`Unexpected command: ${command}`);
    },
  );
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

it("persists inline title edits and restores the saved title after a rejected rename", async () => {
  await render();
  const titleButton = () =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="Note title:"]')!;
  await act(async () => titleButton().click());
  await input(
    container.querySelector<HTMLInputElement>('input[aria-label="Note title"]')!,
    "Inline title",
  );
  await act(async () =>
    container
      .querySelector<HTMLInputElement>('input[aria-label="Note title"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(stored.find((note) => note.sourceSessionId === sessionId)?.title).toBe("Inline title");
  const save = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, args) =>
    command === "notes.upsert" ? Promise.reject(new Error("Write failed")) : save(command, args),
  );
  await act(async () => titleButton().click());
  await input(
    container.querySelector<HTMLInputElement>('input[aria-label="Note title"]')!,
    "Rejected title",
  );
  await act(async () =>
    container
      .querySelector<HTMLInputElement>('input[aria-label="Note title"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(titleButton().getAttribute("aria-label")).toBe("Note title: Inline title");
  expect(container.textContent).toContain("Try again");
  expect(stored.find((note) => note.sourceSessionId === sessionId)?.title).toBe("Inline title");
});

async function render(id = sessionId, strict = false, create = true) {
  await act(async () => {
    const panel = createElement(SessionNotesPanel, {
      sessionId: id,
      cwd: "/work/app",
    });
    root.render(strict ? createElement(StrictMode, null, panel) : panel);
  });
  if (create && !body() && !container.querySelector('[role="alert"]')) {
    await click("New note");
  }
}
function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (item) => item.getAttribute("aria-label") === label || item.textContent === label,
  );
  expect(found, label).toBeTruthy();
  return found!;
}
async function openDeleteMenu() {
  await click("Delete note");
}
async function click(label: string) {
  await act(async () => button(label).click());
}
async function input(
  field: HTMLInputElement | HTMLTextAreaElement | ReturnType<typeof body>,
  value: string,
) {
  if ("editor" in field) {
    const { editor } = field;
    await act(async () =>
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value } }),
    );
    return;
  }
  await act(async () => {
    const prototype =
      field instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
/** The dock's Source editor, wrapped like the old textarea so tests read and drive it the same way. */
function body() {
  const view = container.querySelector<HTMLElement>("[data-note-editor] .cm-editor");
  const editor = view ? EditorView.findFromDOM(view) : null;
  if (!editor) return null as never;
  return {
    editor,
    get value() {
      return editor.state.doc.toString();
    },
    focus: () => editor.focus(),
    blur: () => editor.contentDOM.dispatchEvent(new FocusEvent("focusout", { bubbles: true })),
  };
}

it("autosaves after the delay and keeps routine status quiet", async () => {
  await render();
  expect(container.querySelector(".note-save-status")).toBeNull();
  vi.useFakeTimers();
  await input(body(), "Save this note now");
  expect(container.querySelector(".note-save-status")).toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(stored.find((note) => note.sourceSessionId === sessionId)?.body).toBe(
    "Save this note now",
  );
  expect(container.querySelector(".note-save-status")).toBeNull();
});

it("keeps autosaving the draft after deletion fails", async () => {
  await render();
  vi.useFakeTimers();
  await input(body(), "Keep this draft");
  await openDeleteMenu();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  invoke.mockRejectedValueOnce(new Error("Delete unavailable"));
  await click("Confirm delete");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(600);
  });
  expect(container.textContent).toContain("Could not load or update notes.");
  await input(body(), "Keep this draft and the next edit");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(stored.find((note) => note.sourceSessionId === sessionId)?.body).toBe(
    "Keep this draft and the next edit",
  );
  expect(button("Retry").disabled).toBe(false);
});

it("creates no blank documents on open or StrictMode remount until explicitly requested", async () => {
  await render(sessionId, true, false);
  expect(body()).toBeNull();
  expect(stored.filter((note) => note.sourceSessionId === sessionId)).toHaveLength(0);
  await act(async () => root.render(null));
  await render(sessionId, false, false);
  expect(stored.filter((note) => note.sourceSessionId === sessionId)).toHaveLength(0);
  await click("New note");
  expect(body().value).toBe("");
  expect(stored.filter((note) => note.sourceSessionId === sessionId)).toHaveLength(1);
});

it("opens this session's document and resets selection when the session changes", async () => {
  stored.push({
    ...projectNote,
    id: "own",
    body: "Session text",
    sourceSessionId: sessionId,
  });
  await render();
  expect(body().value).toBe("Session text");
  await render(`${sessionId}-other`);
  expect(body().value).toBe("");
  expect(stored.some((note) => note.sourceSessionId === `${sessionId}-other`)).toBe(true);
});

it("links a chosen project note and remembers it after reopening", async () => {
  await render();
  await click("Switch note");
  await act(async () => noteRow("Project plan")!.click());
  expect(body().value).toBe("Project text");
  await click("Link to this session");
  expect(stored.find((note) => note.id === projectNote.id)?.sourceSessionId).toBe(sessionId);
  await act(async () => root.render(null));
  await render();
  expect(body().value).toBe("Project text");
});

it("remembers an explicitly chosen project note without linking it or creating a blank note", async () => {
  await render(sessionId, false, false);
  await click("Switch note");
  await act(async () => noteRow("Project plan")!.click());
  await act(async () => root.render(null));
  await render(sessionId, false, false);
  expect(body().value).toBe("Project text");
  expect(stored).toHaveLength(1);
  expect(stored[0].sourceSessionId).toBeUndefined();
});

it("sends the current unsaved note as a composer card", async () => {
  await render();
  await input(body(), "Use the current draft");
  const onCard = vi.fn();
  window.addEventListener(ADD_NOTE_TO_CHAT_EVENT, onCard);
  try {
    await click("Add to chat");
    expect(onCard).toHaveBeenCalledOnce();
    expect((onCard.mock.calls[0][0] as CustomEvent).detail).toMatchObject({
      body: "Use the current draft",
      id: stored[0].id,
    });
  } finally {
    window.removeEventListener(ADD_NOTE_TO_CHAT_EVENT, onCard);
  }
});

it("confirms copying the current draft only after clipboard success and permits retry after rejection", async () => {
  await render();
  await input(body(), "Current clipboard draft");
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const write = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockRejectedValueOnce(new Error("Clipboard unavailable"))
    .mockImplementationOnce(() => pending);
  const copyButton = () =>
    container.querySelector<HTMLButtonElement>(
      'button[data-copy-state], button[aria-label="Copy note"]',
    )!;
  try {
    await click("Copy note");
    expect(copyButton().getAttribute("data-copy-state")).toBe("failed");
    expect(copyButton().getAttribute("aria-label")).toBe("Copy failed. Try again.");
    await act(async () => {
      copyButton().click();
      copyButton().click();
    });
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith("Current clipboard draft");
    expect(copyButton().getAttribute("aria-busy")).toBe("true");
    expect(container.querySelector('button[aria-label="Copied"]')).toBeNull();
    await act(async () => finish());
    expect(container.querySelector('button[aria-label="Copied"]')).not.toBeNull();
  } finally {
    write.mockRestore();
  }
});

it("opens the dropdown without waiting for a pending save or fetching the list again", async () => {
  await render();
  let finish!: (note: Note) => void;
  const pending = new Promise<Note>((resolve) => {
    finish = resolve;
  });
  invoke.mockImplementationOnce(() => pending);
  await input(body(), "Pending draft");
  await act(async () => {
    body().focus();
    body().blur();
  });
  const listCalls = invoke.mock.calls.filter(([command]) => command === "notes.list").length;
  await click("Switch note");
  expect(button("Switch note").getAttribute("aria-expanded")).toBe("true");
  expect(noteRow("Project plan")).not.toBeNull();
  expect(invoke.mock.calls.filter(([command]) => command === "notes.list")).toHaveLength(listCalls);
  await act(async () => finish({ ...stored[0], body: "Pending draft" }));
});

it("bounds dropdown rendering and finds notes beyond the initial window", async () => {
  stored = Array.from({ length: 250 }, (_, index) => ({
    ...projectNote,
    id: `project-${index}`,
    title: `Plan ${index}`,
    updatedAt: index,
  }));
  await loadNotes(true);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute("data-index") ? 38 : 480;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  await render();
  await click("Switch note");
  expect(
    document.querySelectorAll(".session-note-picker-list [data-collection-key]").length,
  ).toBeLessThan(64);
  expect(
    [...document.querySelectorAll("button")].some((item) => item.textContent === "Show more"),
  ).toBe(false);
  await input(
    document.querySelector<HTMLInputElement>('input[aria-label="Search notes"]')!,
    "Plan 0",
  );
  expect(document.querySelectorAll(".session-note-picker-list [data-collection-key]")).toHaveLength(
    2,
  );
  expect(noteRow("Plan 0")).not.toBeNull();
});

it("shows a load error without creating an empty document on failed reads", async () => {
  invoke.mockRejectedValueOnce(new Error("Disk unavailable"));
  await render();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not load or update notes.",
  );
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Disk unavailable");
  expect(invoke.mock.calls.some(([command]) => command === "notes.upsert")).toBe(false);
  await click("Retry");
  await click("New note");
  expect(body().value).toBe("");
});
it("preserves an unsaved body across close and reopen after persistent write failure", async () => {
  await render();
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, args) =>
    command === "notes.upsert" ? Promise.reject(new Error("Disk full")) : original(command, args),
  );
  await input(body(), "Irreplaceable draft");
  await act(async () => {
    body().focus();
    body().blur();
  });
  expect(container.textContent).toContain("Could not save note");
  await act(async () => root.render(null));
  invoke.mockImplementation(original);
  await render();
  expect(body().value).toBe("Irreplaceable draft");
  await act(async () => {
    body().focus();
    body().blur();
  });
  expect(stored.find((note) => note.sourceSessionId === sessionId)?.body).toBe(
    "Irreplaceable draft",
  );
});

it("continues editing and deleting the recovered copy while the original still exists", async () => {
  await render();
  const own = stored.find((note) => note.sourceSessionId === sessionId)!;
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, args) =>
    command === "notes.upsert" && args.note.id === own.id
      ? Promise.reject(new Error("Original write failed"))
      : original(command, args),
  );
  await input(body(), "Recovered draft");
  await act(async () => {
    body().focus();
    body().blur();
  });
  await click("Save as new note");
  const recovered = stored.find((note) => note.id !== own.id && note.body === "Recovered draft")!;
  expect(recovered).toBeDefined();
  await input(body(), "Editing the recovered copy");
  await act(async () => {
    body().focus();
    body().blur();
  });
  expect(stored.find((note) => note.id === recovered.id)?.body).toBe("Editing the recovered copy");
  expect(stored.find((note) => note.id === own.id)?.body).toBe(own.body);
  vi.useFakeTimers();
  await openDeleteMenu();
  await act(async () => vi.advanceTimersByTimeAsync(300));
  await click("Confirm delete");
  expect(stored.some((note) => note.id === recovered.id)).toBe(false);
  expect(stored.some((note) => note.id === own.id)).toBe(true);
});

it.each([false, true])(
  "preserves newer edits while recovery is pending (remount: %s)",
  async (remount) => {
    await render();
    const own = stored.find((note) => note.sourceSessionId === sessionId)!;
    const original = invoke.getMockImplementation()!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    invoke.mockImplementation(async (command, args) => {
      if (command === "notes.upsert") {
        if (args.note.id === own.id)
          throw new Error(
            args.note.body === "Newer unsaved draft"
              ? "Newer write failed"
              : "Original write failed",
          );
        if (args.expectedUpdatedAt === 0) await pending;
      }
      return original(command, args);
    });
    await input(body(), "Recovery snapshot");
    await act(async () => {
      body().focus();
      body().blur();
    });
    await click("Save as new note");
    if (remount) {
      await act(async () => root.render(null));
      await render();
    }
    await input(body(), "Newer unsaved draft");
    if (!remount) {
      await act(async () => {
        body().focus();
        body().blur();
      });
      expect(container.textContent).toContain("Could not save note");
    }
    if (remount) await act(async () => root.render(null));
    await act(async () => release());
    if (remount) await render();
    expect(stored.some((note) => note.id !== own.id && note.body === "Recovery snapshot")).toBe(
      true,
    );
    expect(body().value).toBe("Newer unsaved draft");
    if (!remount) expect(container.textContent).toContain("Could not save note");
    await act(async () => root.render(null));
    await render();
    expect(body().value).toBe("Newer unsaved draft");
  },
);
it("refreshes a clean editor when the same note changes externally", async () => {
  await render();
  const own = stored.find((note) => note.sourceSessionId === sessionId)!;
  stored = stored.map((note) =>
    note.id === own.id
      ? { ...note, title: "Updated title", body: "Updated in another window", updatedAt: 900 }
      : note,
  );
  invalidateNotes();
  await act(async () => {
    window.dispatchEvent(new Event("bycoda:notes-changed"));
  });
  expect(body().value).toBe("Updated in another window");
  expect(container.querySelector('button[aria-label="Note title: Updated title"]')).not.toBeNull();
});

it.each(["copy", "create"])(
  "preserves the draft after a recovery %s failure and retries as a distinct note",
  async (failure) => {
    await render();
    const own = stored.find((note) => note.sourceSessionId === sessionId)!;
    const original = invoke.getMockImplementation()!;
    let failRecovery = true;
    invoke.mockImplementation((command, args) => {
      if (command === "notes.images.read")
        return Promise.resolve({ mimeType: "image/png", dataBase64: "aW1hZ2U=" });
      if (command === "notes.images.save") {
        if (failRecovery && failure === "copy")
          return Promise.reject(new Error("Image copy failed"));
        return Promise.resolve({
          name: "image.png",
          markdownPath: `/note-assets/${args.noteId}/copy.png`,
        });
      }
      if (
        command === "notes.upsert" &&
        args.expectedUpdatedAt === 0 &&
        failRecovery &&
        failure === "create"
      )
        return Promise.reject(new Error("Recovery creation failed"));
      if (
        command === "notes.upsert" &&
        args.expectedUpdatedAt !== 0 &&
        !stored.some((note) => note.id === args.note.id)
      )
        return Promise.reject(new Error("This note was deleted. Your draft is preserved."));
      return original(command, args);
    });
    stored = stored.filter((note) => note.id !== own.id);
    const draft = "Deleted note draft\n\n![image](/note-assets/original/image.png)";
    await input(body(), draft);
    await act(async () => {
      body().focus();
      body().blur();
    });
    expect(stored.some((note) => note.id === own.id)).toBe(false);
    expect(body().value).toBe(draft);
    expect(container.textContent).toContain("Could not save note");
    await click("Save as new note");
    expect(body().value).toBe(draft);
    expect(stored.some((note) => note.sourceSessionId === sessionId)).toBe(false);
    expect(container.textContent).toContain("Could not save note");
    expect(container.textContent).toContain(
      failure === "copy" ? "Image copy failed" : "Recovery creation failed",
    );
    failRecovery = false;
    await click("Save as new note");
    const recovered = stored.find((note) => note.body.startsWith("Deleted note draft"));
    expect(recovered?.id).not.toBe(own.id);
    expect(recovered?.sourceSessionId).toBe(sessionId);
    expect(recovered?.body).toBe(
      `Deleted note draft\n\n![image](/note-assets/${recovered?.id}/copy.png)`,
    );
  },
);

it.each([false, true])(
  "retains metadata-only refreshes before saving a %s dirty draft",
  async (dirty) => {
    await render();
    const own = stored.find((note) => note.sourceSessionId === sessionId)!;
    if (dirty) await input(body(), "Local draft");
    stored = stored.map((note) =>
      note.id === own.id ? { ...note, tags: ["new"], updatedAt: 901 } : note,
    );
    invalidateNotes();
    await act(async () => window.dispatchEvent(new Event("bycoda:notes-changed")));
    if (!dirty) await input(body(), "Local draft");
    expect(body().value).toBe("Local draft");
    await act(async () => {
      body().focus();
      body().blur();
    });
    expect(stored.find((note) => note.id === own.id)?.tags).toEqual(["new"]);
    const calls = invoke.mock.calls.filter(
      ([command, args]) => command === "notes.upsert" && args.note.id === own.id,
    );
    expect(calls.at(-1)?.[1]).toMatchObject({ note: { tags: ["new"] }, expectedUpdatedAt: 901 });
  },
);

it("retains metadata received while a previous save response is pending", async () => {
  await render();
  const own = stored.find((note) => note.sourceSessionId === sessionId)!;
  const original = invoke.getMockImplementation()!;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = false;
  invoke.mockImplementation(async (command, args) => {
    const result = await original(command, args);
    if (command === "notes.upsert" && args.note.id === own.id && !started) {
      started = true;
      await pending;
    }
    return result;
  });
  await input(body(), "First draft");
  await act(async () => {
    body().focus();
    body().blur();
  });
  expect(started).toBe(true);
  stored = stored.map((note) =>
    note.id === own.id ? { ...note, tags: ["new"], updatedAt: 902 } : note,
  );
  invalidateNotes();
  await act(async () => {
    window.dispatchEvent(new Event("bycoda:notes-changed"));
    release();
  });
  await input(body(), "Second draft");
  await act(async () => {
    body().focus();
    body().blur();
  });
  expect(stored.find((note) => note.id === own.id)).toMatchObject({
    body: "Second draft",
    tags: ["new"],
  });
  expect(
    invoke.mock.calls.filter(([command]) => command === "notes.upsert").at(-1)?.[1]
      .expectedUpdatedAt,
  ).toBe(902);
});

it("preserves a dirty draft and requires explicit resolution of external updates", async () => {
  await render();
  await input(body(), "Local unsaved draft");
  const own = stored.find((note) => note.sourceSessionId === sessionId)!;
  stored = stored.map((note) =>
    note.id === own.id
      ? { ...note, title: "External title", body: "External body", updatedAt: 901 }
      : note,
  );
  invalidateNotes();
  await act(async () => {
    window.dispatchEvent(new Event("bycoda:notes-changed"));
  });
  expect(body().value).toBe("Local unsaved draft");
  expect(container.textContent).toContain("Your draft is preserved");
  await act(async () => {
    body().focus();
    body().blur();
  });
  expect(stored.find((note) => note.id === own.id)?.body).toBe("External body");
  await act(async () => root.render(null));
  await render();
  expect(body().value).toBe("Local unsaved draft");
  await click("Use saved version");
  expect(body().value).toBe("External body");
  expect(container.querySelector('button[aria-label="Note title: External title"]')).not.toBeNull();
});

it("isolates failed drafts across conversations", async () => {
  await render();
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, args) =>
    command === "notes.upsert" &&
    args?.note?.id === stored.find((note) => note.sourceSessionId === sessionId)?.id
      ? Promise.reject(new Error("Disk full"))
      : original(command, args),
  );
  await input(body(), "Only the first session");
  await render(`${sessionId}-second`);
  expect(body().value).toBe("");
  await render();
  expect(body().value).toBe("Only the first session");
});

it("saves a preserved draft only after choosing Keep my draft", async () => {
  await render();
  await input(body(), "Keep this local body");
  const own = stored.find((note) => note.sourceSessionId === sessionId)!;
  stored = stored.map((note) =>
    note.id === own.id ? { ...note, body: "External body", updatedAt: 902 } : note,
  );
  invalidateNotes();
  await act(async () => {
    window.dispatchEvent(new Event("bycoda:notes-changed"));
  });
  expect(stored.find((note) => note.id === own.id)?.body).toBe("External body");
  await click("Keep my draft");
  expect(stored.find((note) => note.id === own.id)?.body).toBe("Keep this local body");
  await act(async () => root.render(null));
  await render();
  expect(body().value).toBe("Keep this local body");
  expect(container.textContent).not.toContain("Your draft is preserved");
});

it("shows the library's Document editor with tabs, tags and word count", async () => {
  await render();
  expect(container.querySelector('[role="tablist"][aria-label="Note sections"]')).toBeTruthy();
  expect(container.querySelector('input[aria-label="Add note tag"]')).toBeNull();
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find((node) => node.textContent === "Add tag")!
      .click(),
  );
  expect(container.querySelector('input[aria-label="Add note tag"]')).toBeTruthy();
  expect(container.textContent).toContain("0 words");
  await input(body(), "Hello ![x.png](/note-assets/x.png)");
  expect(container.querySelector("[data-note-preview] img")).toBeTruthy();
  expect(container.querySelector("[data-note-preview]")?.textContent).not.toContain("![x.png]");
});

it("forces a fresh notes.list on list Retry even when summaries are already cached", async () => {
  await render();
  const listCalls = () => invoke.mock.calls.filter(([command]) => command === "notes.list").length;
  const before = listCalls();
  const original = invoke.getMockImplementation()!;
  let remainingFailures = 2;
  invoke.mockImplementation((command, args) => {
    if (command === "notes.list" && remainingFailures > 0) {
      remainingFailures -= 1;
      return Promise.reject(new Error(`List failure #${2 - remainingFailures}`));
    }
    return original(command, args);
  });

  // Trigger a change-event refresh while the summary cache is still warm.
  await act(async () => {
    window.dispatchEvent(new Event("bycoda:notes-changed"));
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(listCalls()).toBe(before + 1);
  expect(container.textContent).toContain("Could not load or update notes.");
  expect(container.textContent).toContain("List failure #1");

  // First retry must issue a new notes.list and retain the failure banner on rejection.
  await click("Retry");
  expect(listCalls()).toBe(before + 2);
  expect(container.textContent).toContain("Could not load or update notes.");
  expect(container.textContent).toContain("List failure #2");

  // Second retry succeeds with updated summaries and refreshes the picker.
  stored = [
    ...stored,
    {
      id: "fresh-project-note",
      slug: "fresh-project-note",
      title: "Fresh project note",
      body: "Updated content",
      sourceCwd: "/work/app",
      tags: [],
      createdAt: 10,
      updatedAt: 10,
    },
  ];
  await click("Retry");
  expect(listCalls()).toBe(before + 3);
  expect(container.textContent).not.toContain("Could not load or update notes.");
  await act(async () => {
    container.querySelector<HTMLButtonElement>('button[aria-label="Switch note"]')?.click();
  });
  expect(noteRow("Fresh project note")).not.toBeNull();
});

it("disables Retry with a conflict reason when an external change arrives after a failed save", async () => {
  await render();
  const own = stored.find((note) => note.sourceSessionId === sessionId)!;
  const original = invoke.getMockImplementation()!;
  let failSave = true;
  invoke.mockImplementation((command, args) =>
    command === "notes.upsert" && failSave
      ? Promise.reject(new Error("Disk full"))
      : original(command, args),
  );
  await input(body(), "Unsaved draft");
  await act(async () => {
    body().focus();
    body().blur();
  });
  expect(container.textContent).toContain("Could not save note");
  const retryButton = () =>
    [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent?.trim() === "Retry",
    )!;
  expect(retryButton().getAttribute("aria-disabled")).toBeNull();

  // An external change triggers conflict while the save error banner is still shown.
  stored = stored.map((note) =>
    note.id === own.id ? { ...note, body: "External body", updatedAt: 950 } : note,
  );
  invalidateNotes();
  await act(async () => {
    window.dispatchEvent(new Event("bycoda:notes-changed"));
  });
  expect(container.textContent).toContain("Your draft is preserved");
  expect(retryButton().getAttribute("aria-disabled")).toBe("true");
  expect(retryButton().getAttribute("aria-description")).toBe(
    "Resolve the conflict before retrying.",
  );

  // Clicking disabled Retry does not issue another upsert.
  const upsertsBefore = invoke.mock.calls.filter(([command]) => command === "notes.upsert").length;
  await act(async () => {
    retryButton().click();
  });
  expect(invoke.mock.calls.filter(([command]) => command === "notes.upsert").length).toBe(
    upsertsBefore,
  );

  // Resolving the conflict with Keep my draft re-enables Retry if saving still fails, then succeeds once storage recovers.
  await click("Keep my draft");
  expect(container.textContent).not.toContain("Your draft is preserved");
  expect(retryButton().getAttribute("aria-disabled")).toBeNull();
  failSave = false;
  await click("Retry");
  expect(stored.find((note) => note.id === own.id)?.body).toBe("Unsaved draft");
  expect(container.textContent).not.toContain("Could not save note");
});
