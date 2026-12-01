import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../../connections/public/localHost", () => ({ localHostRequest: host.request }));

import { hostEditorDraftInvoke } from "./editorDraftHost";
import { createEditorDraftPersistence } from "./editorDraftPersistence";
import { createEditorDraftRecovery } from "./editorDraftRecovery";

type Stored = {
  documentId: string;
  path: string;
  text: string;
  eol: "lf";
  diskBaseline: string;
  revision: number;
};
const hash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const rows = new Map<string, Stored>();
const hidden = new Set<string>();
let refusePuts = false;

/** The Host's editor draft store, with its revision and digest rules. */
async function answer(method: string, params: Record<string, unknown> = {}) {
  const documentId = params.documentId as string;
  const row = rows.get(documentId);
  if (method === "editorDrafts.read") return structuredClone(row ?? null);
  if (method === "editorDrafts.put") {
    const { expectedRevision, ...payload } = params as Stored & { expectedRevision: number | null };
    if (refusePuts) throw new Error("The Host is not reachable.");
    if ((row?.revision ?? null) !== expectedRevision) throw new Error("conflict");
    rows.set(documentId, payload);
    return {
      documentId,
      revision: payload.revision,
      payloadDigest: hash(JSON.stringify(payload)),
      textDigest: hash(payload.text),
      serializedTextDigest: hash(payload.text),
      baselineDigest: hash(payload.diskBaseline),
    };
  }
  if (method === "editorDrafts.clear") {
    if (!row || row.revision > (params.revision as number)) return { cleared: false };
    return { cleared: rows.delete(documentId) };
  }
  if (method === "editorDrafts.hide") {
    const matches = !!row && params.payloadDigest === hash(JSON.stringify(row));
    if (matches) hidden.add(documentId);
    return { hidden: matches };
  }
  return {
    drafts: [...rows.values()]
      .filter((draft) => !hidden.has(draft.documentId))
      .map((draft) => ({
        documentId: draft.documentId,
        path: draft.path,
        revision: draft.revision,
        payloadDigest: hash(JSON.stringify(draft)),
        serializedTextDigest: hash(draft.text),
        baselineDigest: hash(draft.diskBaseline),
        bytes: 10,
        updatedAt: 1,
      })),
  };
}
const draft = (documentId: string, text: string, revision = 1): Stored => ({
  documentId,
  path: "/work/a.ts",
  text,
  eol: "lf",
  diskBaseline: "base",
  revision,
});

beforeEach(() => {
  rows.clear();
  hidden.clear();
  refusePuts = false;
  host.request.mockReset().mockImplementation(answer);
});

const recovery = () =>
  createEditorDraftRecovery({ invoke: hostEditorDraftInvoke, available: () => true });
const persistence = () =>
  createEditorDraftPersistence({
    invoke: hostEditorDraftInvoke,
    available: () => true,
    debounceMs: 0,
  });
const bind = (documentId: string) =>
  persistence().bindDocument({ documentId, path: "/work/a.ts", origin: "local-native" });
const edit = (text: string, captureId = text) => ({
  captureId,
  text,
  eol: "lf" as const,
  diskBaseline: "base",
});

it("lists which drafts differ from their file", async () => {
  rows.set("same", draft("same", "base"));
  rows.set("unsaved", draft("unsaved", "unsaved text"));
  const { records } = await recovery().listEditorDraftRecovery({ after: null, limit: 10 });
  expect(
    records.map((row) => [row.documentId, row.serializedTextDigest !== row.baselineDigest]),
  ).toEqual([
    ["same", false],
    ["unsaved", true],
  ]);
});

it("refuses to hide a draft that changed after it was listed, even at the same revision", async () => {
  rows.set("doc", draft("doc", "listed"));
  const { records } = await recovery().listEditorDraftRecovery({ after: null, limit: 10 });
  const { ownerId, documentId, revision, payloadDigest } = records[0];
  const source = { ownerId, documentId, revision, payloadDigest };
  rows.set("doc", draft("doc", "newer"));
  await expect(recovery().hideEditorDraftRecovery(source)).rejects.toThrow(
    "NATIVE_EDITOR_DRAFT_REVISION_CONFLICT",
  );
  expect(hidden.size).toBe(0);
  rows.set("doc", draft("doc", "listed"));
  await recovery().hideEditorDraftRecovery(source);
  expect([...hidden]).toEqual(["doc"]);
});

it("does not report a save of text the stored draft does not hold", async () => {
  const doc = bind("mismatch");
  await doc.ready;
  const { record } = await doc.capture(edit("draft text")).persisted;
  const saved = {
    ownerEpoch: record.ownerId,
    documentId: "mismatch",
    revision: record.revision,
    payloadDigest: record.payloadDigest,
    savedTextDigest: hash("other text"),
  };
  await expect(hostEditorDraftInvoke("native_editor_draft_clear_saved", { saved })).rejects.toThrow(
    "NATIVE_EDITOR_DRAFT_REVISION_CONFLICT",
  );
  expect(rows.get("mismatch")?.text).toBe("draft text");
});

it("does not report a save when the Host holds newer text", async () => {
  const doc = bind("newer");
  await doc.ready;
  const capture = doc.capture(edit("saved text"));
  await capture.persisted;
  rows.set("newer", draft("newer", "newer text", 5));
  await expect(doc.reportSaved(capture)).rejects.toThrow();
  expect(rows.get("newer")?.text).toBe("newer text");
});

it("reports a save whose first answer was lost", async () => {
  const doc = bind("lost-answer");
  await doc.ready;
  const capture = doc.capture(edit("saved text"));
  await capture.persisted;
  host.request.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
    const result = await answer(method, params);
    if (method !== "editorDrafts.clear") return result;
    host.request.mockImplementation(answer);
    throw new Error("The answer was lost.");
  });
  await expect(doc.reportSaved(capture)).rejects.toThrow("The answer was lost.");
  expect((await doc.reportSaved(capture)).state).toBe("save-reported");
  expect(rows.size).toBe(0);
});

it("keeps edits after a save when their first write fails", async () => {
  const doc = bind("after-save");
  await doc.ready;
  const capture = doc.capture(edit("saved text"));
  await capture.persisted;
  await doc.reportSaved(capture);
  expect(rows.size).toBe(0);
  refusePuts = true;
  await expect(doc.capture(edit("later text")).persisted).rejects.toThrow("not reachable");
  refusePuts = false;
  await doc.retry();
  expect(rows.get("after-save")?.text).toBe("later text");
});
