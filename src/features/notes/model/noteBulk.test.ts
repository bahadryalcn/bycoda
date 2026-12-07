import { beforeEach, expect, it, vi } from "vitest";
import { applyBulkNoteChange } from "./noteBulk";
import { drafts, type Draft } from "../noteDrafts";
import { invalidateNotes, type Note } from "../notes";
import { editorDrafts, pendingSaves } from "./sessionNoteStore";

const request = vi.hoisted(() => vi.fn());
vi.mock("../../connections/public/localHost", () => ({ localHostRequest: request }));

let store: Map<string, Note>;
const failing = new Set<string>();
function note(id: string, extra: Partial<Note> = {}): Note {
  return {
    id,
    slug: id,
    title: `Note ${id}`,
    body: `Body ${id}`,
    tags: [],
    sourceCwd: "/work/old",
    createdAt: 1,
    updatedAt: 5,
    ...extra,
  };
}
function draftWith(base: Note, edits: Draft["edits"]["current"]): Draft {
  return {
    edits: { current: edits },
    project: { current: null },
    skipSave: { current: false },
    error: null,
    base,
  };
}

beforeEach(() => {
  drafts.clear();
  editorDrafts.clear();
  pendingSaves.clear();
  failing.clear();
  invalidateNotes();
  store = new Map(["a", "b", "c"].map((id) => [id, note(id)]));
  request
    .mockReset()
    .mockImplementation(async (command: string, args: { id?: string; note?: Note }) => {
      if (command === "notes.get") return store.get(args.id!) ?? null;
      if (command === "notes.upsert") {
        if (failing.has(args.note!.id)) throw new Error("Denied");
        const saved = { ...store.get(args.note!.id)!, ...args.note!, updatedAt: 6 };
        store.set(saved.id, saved);
        return saved;
      }
      throw new Error(`Unexpected command: ${command}`);
    });
});

it("moves every note on its stored version and keeps going after one failure", async () => {
  failing.add("b");
  const outcome = await applyBulkNoteChange(["a", "b", "c"], { move: "/work/new" });
  expect(outcome.done).toEqual(["a", "c"]);
  expect(outcome.failed).toEqual([{ id: "b", message: "Denied" }]);
  const writes = request.mock.calls.filter(([command]) => command === "notes.upsert");
  expect(writes.map(([, args]) => args.note.id)).toEqual(["a", "b", "c"]);
  expect(writes[0][1]).toMatchObject({
    expectedUpdatedAt: 5,
    note: { sourceCwd: "/work/new" },
  });
  expect(store.get("a")!.sourceCwd).toBe("/work/new");
  expect(store.get("b")!.sourceCwd).toBe("/work/old");
});

it("adds a normalized tag once and leaves notes that already have it untouched", async () => {
  store.set("b", note("b", { tags: ["idea"] }));
  const outcome = await applyBulkNoteChange(["a", "b"], { addTag: "idea" });
  expect(outcome.done).toEqual(["a", "b"]);
  const writes = request.mock.calls.filter(([command]) => command === "notes.upsert");
  expect(writes).toHaveLength(1);
  expect(writes[0][1].note).toMatchObject({ id: "a", tags: ["idea"] });
});

it("reports a note that already holds the maximum number of tags instead of counting it done", async () => {
  const full = Array.from({ length: 20 }, (_, index) => `tag${index}`);
  store.set("a", note("a", { tags: full }));
  const outcome = await applyBulkNoteChange(["a", "b"], { addTag: "release" });
  expect(outcome.done).toEqual(["b"]);
  expect(outcome.failed).toEqual([{ id: "a", message: "Up to 20 tags per note" }]);
});

it("skips a note whose editor holds unsaved edits so the draft is never overwritten", async () => {
  drafts.set("a", draftWith(store.get("a")!, { body: "Typing in the editor" }));
  const outcome = await applyBulkNoteChange(["a", "b"], { move: "/work/new" });
  expect(outcome.skipped).toEqual(["a"]);
  expect(outcome.done).toEqual(["b"]);
  expect(request.mock.calls.some(([, args]) => args?.note?.id === "a")).toBe(false);
  expect(drafts.get("a")!.edits.current).toEqual({ body: "Typing in the editor" });
});

it("skips a note the session dock holds a draft for", async () => {
  editorDrafts.set("s:a", { title: "", body: "", base: store.get("a")! });
  const outcome = await applyBulkNoteChange(["a", "b"], { move: "/work/new" });
  expect(outcome.skipped).toEqual(["a"]);
  expect(outcome.done).toEqual(["b"]);
});

it("treats a clean open editor record as safe to write", async () => {
  drafts.set("a", draftWith(store.get("a")!, {}));
  const outcome = await applyBulkNoteChange(["a"], { addTag: "todo" });
  expect(outcome.done).toEqual(["a"]);
});
