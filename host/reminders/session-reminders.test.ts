import { afterEach, describe, expect, it, vi } from "vitest";
import { HostStore } from "../store";
import { SessionReminders } from "./session-reminders";

const stores: HostStore[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) await store.close();
});

describe("SessionReminders idle polling", () => {
  it("retries a due reminder if the delivery transaction rolls back", async () => {
    const store = new HostStore(":memory:");
    stores.push(store);
    const reminders = new SessionReminders(store, () => 10_000);
    await reminders.set(["retry"], 9_000);
    await expect(
      store.transaction(async () => {
        expect((await reminders.takeDue()).due).toHaveLength(1);
        throw new Error("delivery interrupted");
      }),
    ).rejects.toThrow("delivery interrupted");
    expect((await reminders.takeDue()).due).toHaveLength(1);
    expect((await reminders.takeDue()).due).toEqual([]);
  });

  it("avoids repeated SQLite queries when idle or before next due reminder and fires on time", async () => {
    const store = new HostStore(":memory:");
    stores.push(store);
    let clock = 10_000;
    const reminders = new SessionReminders(store, () => clock);
    await reminders.ready;

    // First takeDue learns there are no unfired reminders.
    expect((await reminders.takeDue()).due).toEqual([]);
    const prepare = vi.spyOn(store.db, "prepare");
    for (let i = 0; i < 10; i++) {
      clock += 5_000;
      expect((await reminders.takeDue()).due).toEqual([]);
    }
    expect(prepare).not.toHaveBeenCalled();

    // Setting a future reminder reloads nextDueAt once, then stays silent until due.
    await reminders.set(["s-1"], clock + 60_000);
    expect((await reminders.takeDue()).due).toEqual([]);
    prepare.mockClear();
    for (let i = 0; i < 10; i++) {
      clock += 5_000;
      expect((await reminders.takeDue()).due).toEqual([]);
    }
    expect(prepare).not.toHaveBeenCalled();

    // Reaching dueAt fires the reminder and returns to zero-query idle afterwards.
    clock += 10_000;
    const fired = await reminders.takeDue();
    expect(fired.due).toEqual([{ sessionId: "s-1", dueAt: clock, firedAt: clock }]);
    prepare.mockClear();
    for (let i = 0; i < 5; i++) {
      clock += 5_000;
      expect((await reminders.takeDue()).due).toEqual([]);
    }
    expect(prepare).not.toHaveBeenCalled();
  });
});

describe("snoozes saved by older phones", () => {
  it("become reminders once, without replacing one the owner set", async () => {
    const store = new HostStore(":memory:");
    stores.push(store);
    const project = await store.addProject("/snooze", "Snooze");
    for (const [id, snoozedUntil] of [
      ["future", 9_000_000_000_000],
      ["kept", 9_000_000_000_000],
      ["past", 5],
      ["none", null],
    ] as const)
      await store.save(
        {
          projectId: project.id,
          revision: 1,
          status: "idle",
          updatedAt: 1,
          snoozedUntil,
          session: {
            id,
            cwd: project.cwd,
            title: id,
            harness: "codex",
            model: "test",
            modelSettings: {},
            runtimeMode: "auto",
            blocks: [],
          },
        },
        {},
      );
    await store.db.exec(
      "CREATE TABLE session_reminders (session_id TEXT PRIMARY KEY, due_at INTEGER NOT NULL CHECK (due_at > 0), fired_at INTEGER)",
    );
    await store.db.prepare("INSERT INTO session_reminders VALUES('kept', 8000, NULL)").run();
    const first = new SessionReminders(store, () => 1_000);
    expect((await first.list()).reminders).toEqual([
      { sessionId: "kept", dueAt: 8_000 },
      { sessionId: "future", dueAt: 9_000_000_000_000 },
    ]);
    await first.clear(["future"]);
    const restarted = new SessionReminders(store, () => 1_000);
    expect((await restarted.list()).reminders.map((item) => item.sessionId)).toEqual(["kept"]);
  });

  it("keep following an older phone, but never clear a reminder set elsewhere", async () => {
    const store = new HostStore(":memory:");
    stores.push(store);
    const reminders = new SessionReminders(store, () => 1_000);
    await reminders.followSnooze("s", 5_000, null);
    expect((await reminders.list()).reminders).toEqual([{ sessionId: "s", dueAt: 5_000 }]);
    await reminders.set(["s"], 7_000);
    await reminders.followSnooze("s", null, 5_000);
    expect((await reminders.list()).reminders).toEqual([{ sessionId: "s", dueAt: 7_000 }]);
    await reminders.followSnooze("s", null, 7_000);
    expect((await reminders.list()).reminders).toEqual([]);
  });
});
