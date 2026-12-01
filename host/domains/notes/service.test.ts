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
it("applies phone visibility before note pagination and refuses changing a hidden note", async () => {
  const f = await fixture();
  const hidden = await f.notes.save(
    { ...input, id: "hidden", sourceCwd: "D:/Private", sourceSessionId: undefined },
    0,
  );
  await f.notes.save(
    { ...input, id: "visible", sourceCwd: "C:\\Public\\", sourceSessionId: undefined },
    0,
  );
  await f.notes.save(
    { ...input, id: "unscoped", sourceCwd: undefined, sourceSessionId: undefined },
    0,
  );
  const service = createHostNotesService({
    ...f.ports,
    visibility: async () => ({ projectIds: new Set(["project"]), folders: new Set(["c:/public"]) }),
  });
  const list = await service.list({}, f.context);
  expect(list.total).toBe(2);
  expect(list.notes.map(({ id }) => id).sort()).toEqual(["unscoped", "visible"]);
  expect((await service.list({ offset: 1 }, f.context)).notes).toHaveLength(1);
  expect(await service.get({ id: "hidden" }, f.context)).toBeNull();
  await expect(
    service.upsert(
      {
        note: { ...input, id: "hidden", sourceCwd: "C:/Public", sourceSessionId: undefined },
        expectedUpdatedAt: hidden.updatedAt,
      },
      f.context,
    ),
  ).rejects.toMatchObject({ delivery: "not-sent" });
  await expect(
    service.delete({ id: "hidden", expectedUpdatedAt: hidden.updatedAt }, f.context),
  ).rejects.toMatchObject({ delivery: "not-sent" });
  expect(await f.notes.get("hidden")).toEqual(hidden);
});
it("keeps notes of deleted and projectless chats on phones, and hides unplaceable ones", async () => {
  const f = await fixture();
  const { store, root } = resources.at(-1)!;
  const project = await store.addProject(root, "Hidden");
  await store.db
    .prepare("INSERT OR IGNORE INTO projects(id,cwd,name) VALUES(?,?,?)")
    .run("bycoda-projectless-sessions", "bycoda-projectless://sessions", "~");
  const insert = async (id: string, projectId: string, cwd: string) => {
    await store.db
      .prepare("INSERT INTO sessions(id,project_id,snapshot) VALUES(?,?,?)")
      .run(id, projectId, JSON.stringify({ projectId, session: { harness: "claude", cwd } }));
    await store.db
      .prepare(
        "INSERT INTO session_state(id,project_id,harness,session_cwd) VALUES(?,?,'claude',?) ON CONFLICT(id) DO UPDATE SET harness='claude',session_cwd=excluded.session_cwd",
      )
      .run(id, projectId, cwd);
  };
  await insert("loose", "bycoda-projectless-sessions", "/scratch/loose");
  await insert("locked", project.id, project.cwd);
  const rows: Array<[string, string | undefined, string]> = [
    ["deleted-visible", "/public", "gone"],
    ["deleted-hidden", "/private", "gone"],
    ["deleted-bare", undefined, "gone"],
    ["loose-bare", undefined, "loose"],
    ["loose-scratch", "/scratch/loose", "loose"],
    ["loose-scope", "bycoda-projectless://sessions", "loose"],
    ["loose-hidden", "/private", "loose"],
    ["locked-chat", "/public", "locked"],
  ];
  for (const [id, sourceCwd, sourceSessionId] of rows)
    await f.notes.save({ ...input, id, sourceCwd, sourceSessionId }, 0);
  const service = createHostNotesService({
    ...f.ports,
    visibility: async () => ({ projectIds: new Set(["p"]), folders: new Set(["/public"]) }),
  });
  const shown = ["deleted-visible", "loose-bare", "loose-scope", "loose-scratch"];
  const list = await service.list({}, f.context);
  expect(list.notes.map(({ id }) => id).sort()).toEqual(shown);
  expect(list.total).toBe(shown.length);
  for (const [id] of rows)
    expect([id, !!(await service.get({ id }, f.context))]).toEqual([id, shown.includes(id)]);
});
it("lets an admitted note write through a missing directory but not its own exclusion", async () => {
  const f = await fixture();
  const visible = { projectIds: new Set(["p"]), folders: new Set(["/project"]) };
  const gone = { projectIds: new Set<string>(), folders: new Set<string>() };
  type Scope = typeof visible & { unavailable?: true };
  let scope: Scope = visible;
  let next: Scope = { ...gone, unavailable: true };
  const save = f.notes.save.bind(f.notes);
  vi.spyOn(f.notes, "save").mockImplementation((...args) => {
    scope = next;
    return save(...args);
  });
  const service = createHostNotesService({ ...f.ports, visibility: async () => scope });
  const note = { ...input, sourceSessionId: undefined };
  await service.upsert({ note, expectedUpdatedAt: 0 }, f.context);
  scope = visible;
  next = gone;
  await expect(
    service.upsert({ note: { ...note, id: "two" }, expectedUpdatedAt: 0 }, f.context),
  ).rejects.toMatchObject({ delivery: "not-sent" });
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
