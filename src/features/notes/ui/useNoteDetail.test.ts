// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "../../../shared/i18n";
import { useNoteDetail } from "../useNoteDetail";
import * as noteOwners from "../notesInputOwners";
import {
  getNote,
  invalidateNotes,
  loadNoteSummaries,
  summarizeNote,
  type Note,
  type NoteSummary,
} from "../notes";

const request = vi.hoisted(() => vi.fn());
vi.mock("../../connections/public/localHost", () => ({ localHostRequest: request }));
const original: Note = {
  id: "detail-version",
  slug: "detail",
  title: "Detail",
  body: "Old body",
  tags: [],
  createdAt: 1,
  updatedAt: 1,
};
let root: Root;
let summary: NoteSummary;
let result: ReturnType<typeof useNoteDetail>;
function Probe() {
  result = useNoteDetail(summary);
  return null;
}
const render = () => act(async () => root.render(createElement(Probe)));
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  request.mockReset();
  invalidateNotes();
  summary = summarizeNote(original);
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("localizes the stale-note error after the fresh read is still older", async () => {
  await setLanguagePreference("tr");
  try {
    summary = { ...summary, updatedAt: 2 };
    request.mockResolvedValue(original);
    await render();
    expect(result.error).toBe("Bu not bilgisayarda değişti. Kaydetmeden önce yenileyin.");
  } finally {
    await setLanguagePreference("en");
  }
});

it("refetches an older deduplicated read when the selected summary advances", async () => {
  let resolve!: (value: Note) => void;
  const latest = { ...original, body: "Current body", updatedAt: 2 };
  request.mockImplementation(async (command: string) => {
    if (command === "notes.list") return { notes: [latest] };
    if (command === "notes.get")
      return new Promise<Note>((done) => {
        resolve = done;
      });
    throw new Error(command);
  });
  await render();
  await act(async () => {
    summary = (await loadNoteSummaries(true))[0];
  });
  await render();
  request.mockResolvedValueOnce(latest);
  await act(async () => resolve(original));
  expect(result.note?.body).toBe("Current body");
  expect(result.note?.updatedAt).toBe(2);
  expect(request.mock.calls.filter(([command]) => command === "notes.get")).toHaveLength(2);
});

it("stops after one fresh read when storage still returns an older version", async () => {
  summary = summarizeNote({ ...original, updatedAt: 2 });
  request.mockResolvedValue(original);
  await render();
  expect(request).toHaveBeenCalledTimes(2);
  expect(result.note).toBeNull();
  expect(result.loading).toBe(false);
  expect(result.error).toContain("changed on the computer");
});

it("does not bypass another selected note's cache after a prior retry", async () => {
  request.mockRejectedValueOnce(new Error("Read unavailable"));
  await render();
  expect(result.error).toBe("Read unavailable");
  request.mockResolvedValueOnce(original);
  await act(async () => result.retry());
  const other = { ...original, id: "cached-other", title: "Other" };
  request.mockResolvedValueOnce(other);
  await getNote(other.id);
  request.mockClear();
  summary = summarizeNote(other);
  await render();
  expect(result.note?.id).toBe(other.id);
  expect(request).not.toHaveBeenCalled();
});

it("allows another retry after note-read admission was refused", async () => {
  vi.spyOn(noteOwners, "beginNoteWork").mockReturnValueOnce(null).mockReturnValueOnce(null);
  request.mockResolvedValue(original);
  await render();
  await act(async () => result.retry());
  expect(result.retrying).toBe(false);
  expect(request).not.toHaveBeenCalled();
  await act(async () => result.retry());
  expect(result.note?.id).toBe(original.id);
});
