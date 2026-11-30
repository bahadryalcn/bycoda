import { beforeEach, expect, it, vi } from "vitest";
import {
  NotesListParamsSchema,
  NotesUpsertParamsSchema,
} from "../../shared/model/host-contracts/notes";
import {
  createNote,
  invalidateNotes,
  linkNoteToSession,
  loadNoteSummaries,
  upsertNote,
  type Note,
} from "./notes";

const request = vi.hoisted(() => vi.fn());
vi.mock("../connections/public/localHost", () => ({ localHostRequest: request }));

const note: Note = {
  id: "note",
  slug: "note",
  title: "Plan",
  body: "Text",
  tags: [],
  createdAt: 1,
  updatedAt: 7,
};

/** The saves the Host would receive. Each must match its real contract, not a mock's idea of it. */
function saves() {
  return request.mock.calls
    .filter(([method]) => method === "notes.upsert")
    .map(([, params]) => {
      const sent = JSON.parse(JSON.stringify(params));
      NotesUpsertParamsSchema.parse(sent);
      return sent as { note: Record<string, unknown>; expectedUpdatedAt?: number };
    });
}

beforeEach(() => {
  invalidateNotes();
  request
    .mockReset()
    .mockImplementation(async (method: string) => (method === "notes.get" ? note : { ...note }));
});

it("sends the version a save is based on beside the note, where the Host reads it", async () => {
  await upsertNote({ id: "note", expectedUpdatedAt: 7, title: "Plan", body: "New", tags: [] });
  await createNote({ title: "Fresh", body: "" });
  const [edited, created] = saves();
  expect(edited.expectedUpdatedAt).toBe(7);
  expect(created.expectedUpdatedAt).toBe(0);
  for (const sent of [edited, created]) expect(sent.note).not.toHaveProperty("expectedUpdatedAt");
});

it("asks the Host to link an existing note to a session", async () => {
  await linkNoteToSession("note", "session-1");
  const [linked] = saves();
  expect(linked.expectedUpdatedAt).toBe(7);
  expect(linked.note).toMatchObject({ sourceSessionId: "session-1", linkSession: true });
});

/** A Host that serves `ids()` two at a time, as `notes.list` serves 500. */
function servePages(ids: () => string[]) {
  request.mockImplementation(async (_method: string, params: unknown = {}) => {
    const { offset = 0 } = NotesListParamsSchema.parse(params);
    const all = ids();
    const page = all.slice(offset, offset + 2);
    return { notes: page.map((id) => ({ ...note, id, preview: true })), total: all.length };
  });
}

it("lists every note when the Host needs more than one reply", async () => {
  servePages(() => ["a", "b", "c", "d", "e"]);
  expect((await loadNoteSummaries(true)).map(({ id }) => id)).toEqual(["a", "b", "c", "d", "e"]);
  expect(request).toHaveBeenCalledTimes(3);
});

it("reads the list again when an edit between two replies moves a note past them", async () => {
  let reads = 0;
  // After the first reply "d" is edited and becomes the newest note.
  servePages(() => (reads++ === 0 ? ["a", "b", "c", "d"] : ["d", "a", "b", "c"]));
  expect((await loadNoteSummaries(true)).map(({ id }) => id)).toEqual(["d", "a", "b", "c"]);
});
