import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EDITOR_DRAFT_CONFLICT } from "../../src/shared/model/host-contracts/editor-drafts";
import { AssistantDraftBackups } from "../drafts/assistant-draft-backups";
import { ComposerDrafts } from "../drafts/composer-drafts";
import { EditorDrafts } from "../editor-drafts/editor-drafts";
import { OrchestrationRuns } from "../orchestration/run-state";
import { ReminderDelivery } from "../reminders/reminder-delivery";
import { SessionReminders } from "../reminders/session-reminders";
import { HostStore } from "../store";

const stores: HostStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});
function memoryStore() {
  const store = new HostStore(":memory:");
  stores.push(store);
  return store;
}

describe("assistant draft backups", () => {
  it("pages newest first, keeps each text once and never mixes conversations", async () => {
    const backups = new AssistantDraftBackups(memoryStore());
    const room = { environmentId: "room", threadId: "t1" };
    for (let index = 0; index < 34; index++)
      await backups.save({ ...room, text: `draft ${index}`, savedAt: index });
    await backups.save({ ...room, text: "draft 0", savedAt: 99 });
    const first = await backups.list(room);
    expect(first.backups).toHaveLength(32);
    expect(first.backups[0].savedAt).toBe(99);
    const rest = await backups.list({ ...room, before: first.next });
    expect(rest.backups.map((row) => row.savedAt)).toEqual([2, 1]);
    expect(rest.next).toBeUndefined();
    const other = { ...room, environmentId: "elsewhere" };
    expect((await backups.list(other)).backups).toEqual([]);
    await expect(backups.read({ ...other, hash: first.backups[0].hash })).rejects.toThrow();
    expect((await backups.read({ ...room, hash: first.backups[0].hash })).text).toBe("draft 0");
    // An import never replaces what the Host holds.
    expect(await backups.adopt({ ...room, text: "draft 0", savedAt: null })).toBe(false);
  });
});

describe("composer drafts", () => {
  it("lists newest first, replaces per conversation, clears and moves the revision", async () => {
    let clock = 100;
    const drafts = new ComposerDrafts(memoryStore(), () => clock);
    const start = drafts.revision;
    expect((await drafts.set("a", { text: "one" })).revision).toBe(start + 1);
    clock = 200;
    await drafts.set("b", { text: "two" });
    clock = 300;
    await drafts.set("a", { text: "again" });
    const listed = await drafts.list();
    expect(listed.drafts).toEqual([
      { sessionId: "a", draft: { text: "again" } },
      { sessionId: "b", draft: { text: "two" } },
    ]);
    expect(listed.revision).toBe(start + 3);
    expect((await drafts.clear("a")).revision).toBe(start + 4);
    expect((await drafts.list()).drafts.map((entry) => entry.sessionId)).toEqual(["b"]);
  });

  it("refuses an oversized draft and skips an unreadable row", async () => {
    const store = memoryStore();
    const drafts = new ComposerDrafts(store);
    await expect(drafts.set("big", { text: "x".repeat(8_000_001) })).rejects.toThrow(
      "draft is too large",
    );
    await drafts.set("ok", { text: "fine" });
    await store.db
      .prepare("INSERT INTO composer_drafts(session_id,draft_json,updated_at) VALUES('bad','{',?)")
      .run(Date.now() + 1000);
    expect((await drafts.list()).drafts.map((entry) => entry.sessionId)).toEqual(["ok"]);
  });
});

describe("editor drafts", () => {
  const payload = (revision: number, text = "body") => ({
    documentId: "doc-1",
    path: "/work/a.ts",
    text,
    eol: "lf" as const,
    diskBaseline: "base",
    revision,
  });

  it("writes with an expected revision, reads back and refuses a stale writer", async () => {
    const drafts = new EditorDrafts(memoryStore());
    const receipt = await drafts.put({ ...payload(1), expectedRevision: null });
    expect(receipt).toMatchObject({ documentId: "doc-1", revision: 1 });
    expect(await drafts.read("doc-1")).toEqual(payload(1));
    await expect(drafts.put({ ...payload(2), expectedRevision: null })).rejects.toThrow(
      EDITOR_DRAFT_CONFLICT,
    );
    await expect(drafts.put({ ...payload(1, "other"), expectedRevision: 1 })).rejects.toThrow(
      "revision must increase",
    );
    await drafts.put({ ...payload(2, "next"), expectedRevision: 1 });
    expect((await drafts.read("doc-1"))?.text).toBe("next");
  });

  it("hides a recovery offer from the inventory until the next write and clears by revision", async () => {
    const drafts = new EditorDrafts(memoryStore());
    const { payloadDigest } = await drafts.put({ ...payload(3), expectedRevision: null });
    expect((await drafts.inventory()).drafts).toHaveLength(1);
    expect(await drafts.hide("doc-1", 2, payloadDigest)).toEqual({ hidden: false });
    // The same revision number with other text is another draft.
    expect(await drafts.hide("doc-1", 3, "0".repeat(64))).toEqual({ hidden: false });
    expect(await drafts.hide("doc-1", 3, payloadDigest)).toEqual({ hidden: true });
    expect((await drafts.inventory()).drafts).toHaveLength(0);
    const saved = await drafts.put({ ...payload(4), expectedRevision: 3 });
    expect((await drafts.inventory()).drafts).toHaveLength(1);
    // A save of an older revision must not drop newer unsaved text.
    expect(await drafts.clear("doc-1", 3, payloadDigest)).toEqual({ cleared: false });
    // Nor text whose revisions started again after another window saved.
    expect(await drafts.clear("doc-1", 4, payloadDigest)).toEqual({ cleared: false });
    expect(await drafts.clear("doc-1", 5, saved.payloadDigest)).toEqual({ cleared: false });
    expect(await drafts.clear("doc-1", 4, saved.payloadDigest)).toEqual({ cleared: true });
    expect(await drafts.read("doc-1")).toBeNull();
  });

  it("lists which drafts differ from their file, and an unreadable one as unsaved", async () => {
    const store = memoryStore();
    const drafts = new EditorDrafts(store);
    const unsaved = async () =>
      (await drafts.inventory()).drafts.map(
        (row) => row.serializedTextDigest !== row.baselineDigest,
      );
    await drafts.put({ ...payload(1, "base"), expectedRevision: null });
    expect(await unsaved()).toEqual([false]);
    await drafts.put({ ...payload(2), expectedRevision: 1 });
    expect(await unsaved()).toEqual([true]);
    await store.db.prepare("UPDATE editor_drafts SET payload_json='{'").run();
    expect(await unsaved()).toEqual([true]);
  });
});

describe("reminders and their delivery timer", () => {
  it("reports a due reminder once, and setting it again re-arms it", async () => {
    let clock = 1_000;
    const reminders = new SessionReminders(memoryStore(), () => clock);
    await reminders.set(["a", "b"], 2_000);
    expect((await reminders.takeDue()).due).toEqual([]);
    clock = 2_000;
    const taken = await reminders.takeDue();
    expect(taken.due.map((entry) => entry.sessionId)).toEqual(["a", "b"]);
    expect(taken.due[0]).toMatchObject({ dueAt: 2_000, firedAt: 2_000 });
    expect((await reminders.takeDue()).due).toEqual([]);
    const before = reminders.revision;
    await reminders.set(["a"], 3_000);
    expect(reminders.revision).toBeGreaterThan(before);
    clock = 3_000;
    expect((await reminders.takeDue()).due.map((entry) => entry.sessionId)).toEqual(["a"]);
    await reminders.clear(["b"], 9);
    expect((await reminders.list()).reminders.map((entry) => entry.sessionId)).toEqual(["b", "a"]);
    await reminders.clear(["b"], 2_000);
    expect((await reminders.list()).reminders.map((entry) => entry.sessionId)).toEqual(["a"]);
  });

  it("scans beside the writer queue and begins no transaction while nothing is due", async () => {
    const root = await mkdtemp(join(tmpdir(), "reminder-scan-"));
    const store = new HostStore(join(root, "host.db"));
    try {
      let clock = 1_000;
      const reminders = new SessionReminders(store, () => clock);
      await reminders.set(["later"], 2_000);
      const exec = vi.spyOn(store.db, "exec");
      expect((await reminders.takeDue()).due).toEqual([]);
      expect(exec).not.toHaveBeenCalledWith("BEGIN IMMEDIATE");
      // The timer's idle pass must answer while another writer still holds the queue.
      let entered!: () => void;
      let release!: () => void;
      const holding = new Promise<void>((resolve) => (entered = resolve));
      const held = new Promise<void>((resolve) => (release = resolve));
      const writer = store.db.scope(async () => {
        entered();
        await held;
      });
      await holding;
      expect((await reminders.takeDue()).due).toEqual([]);
      release();
      await writer;
      clock = 2_000;
      expect((await reminders.takeDue()).due.map((entry) => entry.sessionId)).toEqual(["later"]);
      expect(exec).toHaveBeenCalledWith("BEGIN IMMEDIATE");
    } finally {
      await store.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("delivers due reminders from the timer, skips stale ones and stops on close", async () => {
    vi.useFakeTimers();
    try {
      const day = 24 * 60 * 60_000;
      let clock = 10 * day;
      const reminders = new SessionReminders(memoryStore(), () => clock);
      await reminders.set(["stale"], 1_000);
      await reminders.set(["fresh"], clock - 1_000);
      const deliver = vi.fn(async (_due: { sessionId: string }[]) => undefined);
      const delivery = new ReminderDelivery(reminders, deliver, () => clock);
      delivery.start();
      await vi.advanceTimersByTimeAsync(0);
      await delivery.tick();
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(deliver.mock.calls[0]![0].map((entry) => entry.sessionId)).toEqual(["fresh"]);
      // The stale one is fired without a push and nothing is delivered twice.
      clock += 10_000;
      await vi.advanceTimersByTimeAsync(5_000);
      await delivery.tick();
      expect(deliver).toHaveBeenCalledTimes(1);
      await reminders.set(["later"], clock);
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(2));
      await delivery.close();
      await reminders.set(["after-close"], clock);
      await vi.advanceTimersByTimeAsync(20_000);
      const left = (await reminders.list()).reminders.find(
        (entry) => entry.sessionId === "after-close",
      );
      expect(left?.firedAt).toBeUndefined();
      expect(deliver).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("orchestration runs", () => {
  it("saves and loads a run state, replaces it and answers null for an unknown run", async () => {
    const store = memoryStore();
    const runs = new OrchestrationRuns(store);
    expect(await runs.load("missing")).toBeNull();
    await runs.save("run-1", { phase: "plan", workers: [1] });
    await runs.save("run-1", { phase: "build" });
    expect(await runs.load("run-1")).toEqual({ phase: "build" });
    await store.db.prepare("UPDATE orchestration_runs SET state='[1]' WHERE run_id='run-1'").run();
    expect(await runs.load("run-1")).toBeNull();
  });
});
