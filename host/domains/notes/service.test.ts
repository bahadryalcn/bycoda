import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostNotes } from "../../notes/host-notes";
import { HostStore } from "../../store";
import { createHostNotesService } from "./service";

const resources: Array<{ root: string; notes: HostNotes; store: HostStore }> = [];
afterEach(async () => {
  for (const resource of resources.splice(0)) {
    await resource.notes.close();
    await resource.store.close();
    rmSync(resource.root, { recursive: true, force: true });
  }
});
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "bycoda-notes-domain-"));
  const store = new HostStore(join(root, "host.db"));
  await store.ready;
  const notes = new HostNotes(store);
  resources.push({ root, notes, store });
  const context = { authorized: vi.fn(async () => true) };
  const ports = {
    notes,
    project: vi.fn(async () => ({ cwd: "/project" })),
    session: vi.fn(async (id: string) => ({ projectId: "project", session: { id } })),
  };
  return { notes, context, ports, service: createHostNotesService(ports) };
}
const input = {
  id: "note",
  title: "Fixture",
  body: "body",
  tags: ["work"],
  sourceCwd: "/project",
  sourceSessionId: "session",
};
it("preserves a committed deletion when its worker notification fails", async () => {
  const f = await fixture();
  const saved = await f.service.upsert({ note: input, expectedUpdatedAt: 0 }, f.context);
  f.notes.onDelete = () => {
    throw new Error("private callback diagnostic");
  };
  const error = await f.service
    .delete({ id: input.id, expectedUpdatedAt: saved.updatedAt }, f.context)
    .catch((cause) => cause);
  expect(error).toMatchObject({ name: "HostDomainOutcomeError", delivery: "accepted" });
  expect(error.message).toContain("note was deleted");
  expect(error.message).not.toContain("private");
  expect(await f.notes.get(input.id)).toBeNull();
  expect((await f.service.list({}, f.context)).total).toBe(0);
});

it("delegates full storage CAS and preview scoped reads", async () => {
  const f = await fixture();
  const saved = await f.service.upsert({ note: input, expectedUpdatedAt: 0 }, f.context);
  const updated = await f.service.upsert(
    { note: { ...input, body: "next" }, expectedUpdatedAt: saved.updatedAt },
    f.context,
  );
  await expect(
    f.service.upsert({ note: input, expectedUpdatedAt: saved.updatedAt }, f.context),
  ).rejects.toThrow();
  expect(await f.service.list({ projectId: "project" }, f.context)).toMatchObject({
    total: 1,
    notes: [{ body: "next", preview: true }],
  });
  expect(await f.service.get({ id: "note", projectId: "unrelated" }, f.context)).toEqual(updated); // Existing paired global get.
  expect(
    await f.service.delete({ id: "note", expectedUpdatedAt: updated.updatedAt }, f.context),
  ).toEqual({ deleted: true });
});
it("does not replace the RPC's missing CAS token with embedded note metadata", async () => {
  const f = await fixture();
  const misplaced = { note: { ...input, expectedUpdatedAt: 0 } };
  // A strict caller is told about the misplaced field; a lenient one never has it read.
  await expect(f.service.upsert(misplaced, f.context)).rejects.toThrow(/expectedUpdatedAt/);
  await expect(f.service.upsert(misplaced, f.context, { legacy: true })).rejects.toThrow(/deleted/);
  expect(await f.notes.get(input.id)).toBeNull();
});
it("preserves session/project and note/source-session boundaries", async () => {
  const f = await fixture();
  await f.service.upsert({ note: input, expectedUpdatedAt: 0 }, f.context);
  await expect(
    f.service.list({ sessionId: "session", projectId: "other" }, f.context),
  ).rejects.toThrow("another project");
  await expect(f.service.get({ id: "note", sessionId: "other" }, f.context)).rejects.toThrow(
    "another session",
  );
  expect((await f.service.list({ sessionId: "other" }, f.context)).total).toBe(0);
  expect(f.ports.project).not.toHaveBeenCalled();
});
it("rejects a revoked queued worker write before the storage commit", async () => {
  const f = await fixture();
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  const waiting = new Promise<void>((done) => {
    entered = done;
  });
  const blocker = f.notes.save({ ...input, id: "blocker" }, 0, undefined, async () => {
    entered();
    await gate;
    return true;
  });
  await waiting;
  const queued = f.service.upsert({ note: input, expectedUpdatedAt: 0 }, f.context);
  await vi.waitFor(() => expect(f.context.authorized).toHaveBeenCalled());
  f.context.authorized.mockResolvedValue(false);
  release();
  await blocker;
  await expect(queued).rejects.toThrow("revoked");
  expect(await f.notes.get("note")).toBeNull();
});
it("suppresses delayed disclosure and keeps strict WS versus legacy extension tolerance", async () => {
  const f = await fixture();
  await f.service.upsert({ note: input, expectedUpdatedAt: 0 }, f.context);
  await expect(f.service.get({ id: "note", extension: true }, f.context)).rejects.toThrow();
  expect(
    await f.service.get({ id: "note", extension: true }, f.context, { legacy: true }),
  ).toMatchObject({ id: "note" });
  const get = f.notes.get.bind(f.notes);
  vi.spyOn(f.notes, "get").mockImplementation(async (...args) => {
    const value = await get(...args);
    f.context.authorized.mockResolvedValue(false);
    return value;
  });
  await expect(f.service.get({ id: "note" }, f.context)).rejects.toThrow("revoked");
});
