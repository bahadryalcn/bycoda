import { beforeEach, expect, it, vi } from "vitest";
import {
  applyNotesToTurn,
  getNote,
  invalidateNotes,
  loadNoteSummaries,
  peekNoteDetail,
  peekNoteSummaries,
  upsertNote,
  type Note,
  type NoteSummary,
} from "./notes";

const request = vi.hoisted(() => vi.fn());
vi.mock("../connections/public/localHost", () => ({ localHostRequest: request }));
const summary: NoteSummary = {
  id: "one",
  slug: "plan",
  title: "Plan",
  preview: "Short preview",
  tags: ["ideas"],
  createdAt: 1,
  updatedAt: 1,
};
const note: Note = { ...summary, body: "Full text beyond the preview" };
/** The Host list cuts each body to its preview. */
const listing = (...rows: NoteSummary[]) => ({
  notes: rows.map(({ preview, ...row }) => ({ ...row, body: preview })),
});

beforeEach(() => {
  request.mockReset();
  invalidateNotes();
});

it("deduplicates summary requests without fetching bodies and keeps mutation results bounded", async () => {
  request.mockResolvedValueOnce(listing(summary));
  expect(await Promise.all([loadNoteSummaries(), loadNoteSummaries()])).toEqual([
    [summary],
    [summary],
  ]);
  expect(request).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledWith("notes.list");
  expect(peekNoteDetail(summary.id, summary.updatedAt)).toBeNull();
  const saved = { ...note, body: "x".repeat(20_000), updatedAt: 2 };
  request.mockResolvedValueOnce(saved);
  await upsertNote(saved);
  expect(peekNoteSummaries()?.[0]).not.toHaveProperty("body");
  expect(peekNoteSummaries()?.[0].preview.length).toBeLessThanOrEqual(120);
  expect(peekNoteDetail(saved.id, saved.updatedAt)?.body).toBe(saved.body);
});

it("supersedes a late summary read and preserves the newest failure", async () => {
  let finish!: (values: { notes: NoteSummary[] }) => void;
  request
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce(listing({ ...summary, title: "Latest" }));
  const old = loadNoteSummaries(true);
  await loadNoteSummaries(true);
  finish(listing(summary) as never);
  expect((await old)[0].title).toBe("Latest");
  request.mockRejectedValueOnce(new Error("Read unavailable"));
  await expect(loadNoteSummaries(true)).rejects.toThrow("Read unavailable");
  expect(peekNoteSummaries()?.[0].title).toBe("Latest");
});

it("deduplicates selected-body reads and does not cache late bodies after invalidation", async () => {
  let finish!: (value: Note) => void;
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const reads = [getNote(note.id), getNote(note.id)];
  expect(request).toHaveBeenCalledOnce();
  invalidateNotes();
  finish(note);
  expect(await Promise.all(reads)).toEqual([note, note]);
  expect(peekNoteDetail(note.id, note.updatedAt)).toBeNull();
});

it("resolves mention bodies only for referenced notes, preserving the complete prompt", async () => {
  request.mockImplementation(async (command: string, params?: { id: string }) => {
    if (command === "notes.list")
      return listing(summary, { ...summary, id: "two", slug: "unused" });
    if (command === "notes.get") return params?.id === note.id ? note : null;
    throw new Error(command);
  });
  const prompt = await applyNotesToTurn("Review @notes:plan and @note/plan.");
  expect(prompt).toContain(note.body);
  expect(prompt).not.toContain(summary.preview);
  expect(request.mock.calls.filter(([command]) => command === "notes.get")).toEqual([
    ["notes.get", { id: "one" }],
  ]);
  expect(request.mock.calls.filter(([command]) => command === "notes.list")).toHaveLength(1);
});
