import { expect, it, vi } from "vitest";
import type { DesktopPresence } from "./desktop-presence";
import { DEVICE_ACTIVITY_WINDOW_MS } from "./desktop-voice-activity";
import { APP_OPEN_MS, OWNER_IDLE_MS, OWNER_READING_MS, OwnerAtComputer } from "./owner-at-computer";

function setup(reading: DesktopPresence = { supported: true, locked: false, idleMs: 0 }) {
  let now = 1_000;
  const read = vi.fn(async () => reading);
  return {
    owner: new OwnerAtComputer(read, () => now),
    read,
    set: (next: DesktopPresence) => (reading = next),
    advance: (ms: number) => (now += ms),
  };
}

it("finds the owner here from the computer's input while the app is open", async () => {
  const t = setup();
  // Closed app: nothing here would show the event, so the phone must still get it.
  expect(await t.owner.where()).toBeUndefined();
  expect(t.read).not.toHaveBeenCalled();
  t.owner.noteApp();
  expect(await t.owner.where()).toBe("here");
  await t.owner.where();
  expect(t.read).toHaveBeenCalledTimes(1);
  t.advance(APP_OPEN_MS + 1);
  expect(await t.owner.where()).toBeUndefined();
});

it.each([
  ["idle", { supported: true, locked: false, idleMs: OWNER_IDLE_MS }],
  ["locked", { supported: true, locked: true, idleMs: 0 }],
  ["unreadable", { supported: false, locked: true }],
])("counts an %s computer as away", async (_name, reading) => {
  const t = setup();
  t.owner.noteApp();
  expect(await t.owner.where()).toBe("here");
  t.set(reading);
  t.advance(OWNER_READING_MS + 1);
  expect(await t.owner.where()).toBeUndefined();
});

it("believes another computer's report for a while", async () => {
  const t = setup({ supported: true, locked: true });
  t.owner.noteApp();
  t.owner.noteElsewhere();
  expect(await t.owner.where()).toBe("elsewhere");
  t.advance(DEVICE_ACTIVITY_WINDOW_MS + 1);
  expect(await t.owner.where()).toBeUndefined();
});
