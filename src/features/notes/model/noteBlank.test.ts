// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { discardBlankNote, isBlankNote, markCreatedInLibrary } from "./noteBlank";
import { drafts, noteSaveQueues, type Draft } from "../noteDrafts";
import { invalidateNotes, summarizeNote, type Note } from "../notes";
import { editorDrafts, pendingSaves } from "./sessionNoteStore";

const request = vi.hoisted(() => vi.fn());
vi.mock("../../connections/public/localHost", () => ({ localHostRequest: request }));

function note(extra: Partial<Note> = {}): Note {
  return {
    id: "n1",
    slug: "untitled",
    title: "Untitled",
    body: "",
    tags: [],
    createdAt: 1,
    updatedAt: 4,
    ...extra,
  };
}
let stored: Note | null;
const left = () => true;
const discard = (id = "n1", summary = summarizeNote(note()), stillLeft = left) =>
  discardBlankNote(id, summary, stillLeft);

beforeEach(() => {
  drafts.clear();
  noteSaveQueues.clear();
  editorDrafts.clear();
  pendingSaves.clear();
  invalidateNotes();
  stored = note();
  markCreatedInLibrary("n1");
  request.mockReset().mockImplementation(async (command: string) => {
    if (command === "notes.get") return stored;
    if (command === "notes.delete") {
      stored = null;
      return;
    }
    throw new Error(`Unexpected command: ${command}`);
  });
});

const deletes = () => request.mock.calls.filter(([command]) => command === "notes.delete");

function draftOf(extra: Partial<Draft> = {}): Draft {
  return {
    edits: { current: {} },
    project: { current: null },
    skipSave: { current: false },
    error: null,
    base: note(),
    ...extra,
  };
}

it("recognizes a blank note and every kind of content", () => {
  expect(isBlankNote(note())).toBe(true);
  expect(isBlankNote(note({ title: "", body: " \n\t" }))).toBe(true);
  expect(isBlankNote(note({ title: "Plan" }))).toBe(false);
  expect(isBlankNote(note({ body: "text" }))).toBe(false);
  expect(isBlankNote(note({ body: "![x](/note-assets/x.png)" }))).toBe(false);
  expect(isBlankNote(note({ tags: ["idea"] }))).toBe(false);
  expect(isBlankNote(note({ sourceSessionId: "session" }))).toBe(false);
});

it("deletes a blank note created in the library silently on its stored version", async () => {
  expect(await discard()).toBe(true);
  expect(deletes()).toEqual([["notes.delete", { id: "n1", expectedUpdatedAt: 4 }, true]]);
});

it("never deletes a note this view did not create", async () => {
  stored = note({ id: "other" });
  expect(await discard("other", summarizeNote(stored))).toBe(false);
  expect(deletes()).toHaveLength(0);
});

it("keeps notes with content, a heading-only body or a session link", async () => {
  for (const kept of [
    note({ body: "# Heading only" }),
    note({ title: "Plan" }),
    note({ tags: ["idea"] }),
    note({ sourceSessionId: "session" }),
  ]) {
    stored = kept;
    expect(await discard("n1", summarizeNote(kept))).toBe(false);
  }
  expect(deletes()).toHaveLength(0);
});

it("keeps a blank note that still has an unsaved draft or an unsaved project choice", async () => {
  const draft = draftOf({ edits: { current: { body: "typing" } } });
  drafts.set("n1", draft);
  expect(await discard()).toBe(false);
  draft.edits.current = {};
  draft.project.current = { path: "/work/x" };
  expect(await discard()).toBe(false);
  expect(deletes()).toHaveLength(0);
});

it("keeps a note while an image insertion is still running", async () => {
  const owner = { hasUnappliedPrivateInputs: () => false, hasPendingWork: () => true };
  drafts.set("n1", draftOf({ inputOwner: owner as unknown as Draft["inputOwner"] }));
  expect(await discard()).toBe(false);
  expect(deletes()).toHaveLength(0);
});

it("keeps a note the session dock holds a draft or a pending save for", async () => {
  editorDrafts.set("session:n1", { title: "", body: "", base: note() });
  expect(await discard()).toBe(false);
  editorDrafts.clear();
  pendingSaves.set("n1", new Promise(() => {}));
  expect(await discard()).toBe(false);
  expect(deletes()).toHaveLength(0);
});

it("does not delete a note that was selected again before the delete ran", async () => {
  let selectedAgain = false;
  const pending = discard("n1", summarizeNote(note()), () => !selectedAgain);
  selectedAgain = true;
  expect(await pending).toBe(false);
  expect(deletes()).toHaveLength(0);
});

it("judges a note emptied by a queued save by what was stored", async () => {
  const before = note({ title: "Plan", body: "text" });
  drafts.set("n1", draftOf({ edits: { current: { body: "" } }, base: before }));
  const queue = {
    // A real save crosses IPC, so it settles well after the editor handed it over.
    pending: new Promise<void>((resolve) => setTimeout(resolve, 5)).then(() => {
      drafts.get("n1")!.edits.current = {};
      stored = note();
    }),
  };
  noteSaveQueues.set("n1", queue);
  void queue.pending.finally(() => noteSaveQueues.delete("n1"));
  expect(await discard("n1", summarizeNote(before))).toBe(true);
});

it("leaves a note that cannot be read or deleted", async () => {
  request.mockRejectedValue(new Error("offline"));
  expect(await discard()).toBe(false);
});
