// @vitest-environment happy-dom
import { EditorView } from "@codemirror/view";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HostStore } from "../../../../host/store";
import { HostNotes } from "../../../../host/notes/host-notes";
import {
  NotesListParamsSchema,
  NotesListResultSchema,
  NotesUpsertParamsSchema,
} from "../../../shared/model/host-contracts/notes";
import { resetRetainedState } from "../../../shared/hooks/useRetainedState";
import { withQueryClient } from "../../../../tests/browser/support/queryTest";
import { invalidateNotes } from "../notes";
import { drafts } from "../noteDrafts";
import { getNotePrivateRecoveries } from "../notesInputOwners";
import { NotesView as RawNotesView } from "./NotesView";
import { NoteDraftRecoveryNotice } from "./NoteDraftRecoveryNotice";

const NotesView = withQueryClient(RawNotesView);

/** The real Host store behind the app's real request path: strict params, version conflicts, previews. */
const host = vi.hoisted(() => ({ current: null as null | ((m: string, p: unknown) => unknown) }));
vi.mock("../../connections/public/localHost", async (original) => ({
  ...(await original<typeof import("../../connections/public/localHost")>()),
  localHostRequest: (method: string, params: unknown) => host.current!(method, params),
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

let root: Root;
let container: HTMLDivElement;
let store: HostStore;
let notes: HostNotes;
let upserts: { note: Record<string, unknown>; expectedUpdatedAt?: number }[];

beforeEach(async () => {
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
  store = new HostStore(":memory:");
  notes = new HostNotes(store, () => Date.now());
  upserts = [];
  host.current = async (method, raw) => {
    const params = JSON.parse(JSON.stringify(raw ?? {}));
    if (method === "notes.list") {
      const { offset } = NotesListParamsSchema.parse(params);
      return NotesListResultSchema.parse(await notes.list(undefined, undefined, offset));
    }
    if (method === "notes.get") return notes.get((params as { id: string }).id);
    if (method === "notes.search")
      return { ids: await notes.search((params as { query: string }).query) };
    if (method === "notes.upsert") {
      const parsed = NotesUpsertParamsSchema.parse(params);
      upserts.push(parsed);
      return notes.save(parsed.note, parsed.expectedUpdatedAt);
    }
    throw new Error(`Unexpected command: ${method}`);
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await store.close();
});

const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.trim() === label || item.getAttribute("aria-label") === label,
  );
const editorView = () =>
  EditorView.findFromDOM(container.querySelector<HTMLElement>("[data-note-editor] .cm-editor")!)!;
const setValue = (input: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

async function render() {
  await act(async () =>
    root.render(
      createElement(
        "div",
        null,
        createElement(NoteDraftRecoveryNotice),
        createElement(NotesView, { cwd: "/work/app", recents: [], onClose: () => {} }),
      ),
    ),
  );
}

async function openSource() {
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      .find((tab) => tab.textContent === "Source")!
      .click(),
  );
}

async function addTag(value: string) {
  const opener = button("Add tag");
  if (opener) await act(async () => opener.click());
  const input = container.querySelector<HTMLInputElement>('[aria-label="Add note tag"]')!;
  await act(async () => setValue(input, value));
}

async function selectRow(title: string) {
  const row = [...container.querySelectorAll<HTMLButtonElement>("button[data-note-id]")].find(
    (item) => item.textContent?.includes(title),
  );
  expect(row, `a row for ${title}`).toBeDefined();
  await act(async () => row!.click());
}

const realTimeout = globalThis.setTimeout;
/** The store answers in real time while the editor's timers are fake: let both move. */
async function settle(ms = 0) {
  for (let step = 0; step < 4; step++)
    await act(async () => {
      await new Promise((resolve) => realTimeout(resolve, 15));
      await vi.advanceTimersByTimeAsync(ms / 4);
    });
}

const notice = () => document.body.textContent ?? "";

/** The tester's path: a new note, an edited body and a tag, then another note. */
it.each([
  ["at once", 0],
  ["after the autosave starts", 400],
  ["after the autosave and slug finalization", 3_000],
] as const)(
  "saves a new note's body and tag quietly when the user leaves %s",
  async (_name, wait) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await notes.save({ id: "other", title: "Other note", body: "Other body", tags: [] }, 0);
    await render();
    await settle();
    await act(async () => button("New note")!.click());
    await settle();
    await openSource();
    const created = (await notes.list()).notes.find((note) => note.id !== "other")!;
    await act(async () =>
      editorView().dispatch({ changes: { from: 0, insert: "# Fresh title\n\nBody text" } }),
    );
    await addTag("idea,");
    await settle(wait);
    await selectRow("Other note");
    await settle(3_000);

    expect(getNotePrivateRecoveries()).toEqual([]);
    expect(notice()).not.toContain("Review changes");
    expect(notice()).not.toContain("Could not save note");
    expect(await notes.get(created.id)).toMatchObject({
      title: "Fresh title",
      body: "# Fresh title\n\nBody text",
      tags: ["idea"],
    });
  },
);
