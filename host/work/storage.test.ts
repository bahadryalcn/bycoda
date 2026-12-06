import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../store";
import { WorkStorage } from "./storage";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

it("lists the pending and reserved queue beside the writer", async () => {
  const directory = mkdtempSync(join(tmpdir(), "work-storage-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const storage = new WorkStorage(store, Date.now);
  await storage.ready;
  const read = vi.spyOn(store.db, "readScope");
  const write = vi.spyOn(store.db, "storeScope");
  expect(await storage.listPending()).toEqual([]);
  expect(await storage.listReserved()).toEqual([]);
  expect(read).toHaveBeenCalledTimes(2);
  expect(write).not.toHaveBeenCalled();
  // Inside a writer scope the same read runs on the writer.
  expect(await store.db.storeScope(() => storage.listPending())).toEqual([]);
});

it("finds Work by occurrence, source id and receipt without listing the whole history", async () => {
  const directory = mkdtempSync(join(tmpdir(), "work-storage-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  let now = 1_000;
  const storage = new WorkStorage(store, () => now);
  await storage.ready;
  const submit = (id: string, occurrence: string) =>
    storage.submit({ source: { kind: "task.worker", id, occurrence }, payload: {} });
  const archived = await submit("task", "one");
  const live = await submit("task", "two");
  const other = await submit("other", "one");
  const receipt = { sessionId: "session", runId: "run" };
  await storage.save({
    ...archived,
    state: "completed",
    receipt,
    outcome: { status: "succeeded" },
  });
  // The completed occurrence moves to work_history after its retention.
  now += 31 * 24 * 60 * 60 * 1000;
  await storage.archiveCompleted();
  expect(await store.db.prepare("SELECT id FROM work_history").all()).toEqual([
    { id: archived.id },
  ]);

  const list = vi.spyOn(storage, "list");
  expect((await storage.findBySource(archived.source))?.id).toBe(archived.id);
  expect((await storage.findBySource(live.source))?.id).toBe(live.id);
  expect(await storage.findBySource({ ...live.source, occurrence: "three" })).toBeUndefined();
  expect((await storage.listBySourceId("task")).map((work) => work.id)).toEqual([
    archived.id,
    live.id,
  ]);
  expect((await storage.listBySourceId("other")).map((work) => work.id)).toEqual([other.id]);
  expect((await storage.findByReceipt("session", "run"))?.id).toBe(archived.id);
  expect(await storage.findByReceipt("session", "other-run")).toBeUndefined();
  expect(list).not.toHaveBeenCalled();
  // The receipt lookup is indexed in both tables, not a scan of every record.
  for (const table of ["work_queue", "work_history"]) {
    const plan = await store.db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT value FROM ${table} WHERE json_extract(value,'$.receipt.sessionId') = ? AND json_extract(value,'$.receipt.runId') = ?`,
      )
      .all("session", "run");
    expect(plan.map((row) => String(row.detail)).join("\n")).toContain(`${table}_receipt`);
  }
});
