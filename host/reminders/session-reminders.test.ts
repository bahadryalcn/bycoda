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
