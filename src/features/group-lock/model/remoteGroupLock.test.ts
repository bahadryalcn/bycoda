// @vitest-environment happy-dom
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("./roomPrivacyProjection", () => ({
  queueRoomPrivacyProjection: vi.fn(),
  settleHeldRoomPrivacyProjection: async () => {},
  withRoomPrivacyMutation: async <T>(run: () => T) => run(),
}));

async function setup(options: { hidden?: string[]; password?: boolean } = {}) {
  vi.resetModules();
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("BroadcastChannel", undefined);
  localStorage.clear();
  const { createPasswordRecord } = await import("./passwordRecord");
  if (options.password !== false)
    localStorage.setItem(
      "bycoda.groupLock",
      JSON.stringify({
        record: await createPasswordRecord("right-password"),
        relockOnLaunch: true,
      }),
    );
  localStorage.setItem(
    "bycoda.projectGroups",
    JSON.stringify([
      { id: "private", name: "Private", lockable: true },
      { id: "plain", name: "Plain" },
      { id: "secret", name: "Secret" },
    ]),
  );
  localStorage.setItem("bycoda.projectGroupAssignments", JSON.stringify({ "/private": "private" }));
  if (options.hidden)
    localStorage.setItem("bycoda.groupLock.hiddenGroups.v1", JSON.stringify(options.hidden));
  const model = await import("./groupLock");
  const relay = await import("./remoteGroupLock");
  return { model, relay };
}

beforeEach(() => vi.useRealTimers());
afterEach(() => vi.unstubAllGlobals());

it("answers with a verdict only, and never unlocks the desktop", async () => {
  const { model, relay } = await setup();
  expect(model.getGroupLockView().lock.lockedGroupIds.has("private")).toBe(true);
  const ok = await relay.runRemoteGroupLockJob({
    id: "1",
    kind: "unlock",
    groupId: "private",
    password: "right-password",
  });
  expect(ok).toEqual({ id: "1", result: "ok" });
  expect(JSON.stringify(ok)).not.toMatch(/hash|salt|record/i);
  expect(model.getGroupLockView().lock.lockedGroupIds.has("private")).toBe(true);
  expect(model.isProjectLocked("/private")).toBe(true);
});

it("answers a wrong password and an unknown or open group identically", async () => {
  const { relay } = await setup();
  const wrong = await relay.runRemoteGroupLockJob({
    id: "a",
    kind: "unlock",
    groupId: "private",
    password: "nope",
  });
  const unknownWithRightPassword = await relay.runRemoteGroupLockJob({
    id: "a",
    kind: "unlock",
    groupId: "missing",
    password: "right-password",
  });
  const openGroup = await relay.runRemoteGroupLockJob({
    id: "a",
    kind: "unlock",
    groupId: "plain",
    password: "right-password",
  });
  expect(wrong.result).toBe("wrong");
  expect(unknownWithRightPassword).toEqual({ id: "a", result: "wrong" });
  expect(openGroup).toEqual({ id: "a", result: "wrong" });
  expect(wrong).not.toHaveProperty("error");
});

it("shares the desktop's attempt throttle", async () => {
  const { model, relay } = await setup();
  const guess = (id: string) =>
    relay.runRemoteGroupLockJob({ id, kind: "unlock", groupId: "private", password: "guess" });
  let last = await guess("0");
  for (let attempt = 1; attempt < 12 && last.result !== "throttled"; attempt += 1)
    last = await guess(String(attempt));
  expect(last.result).toBe("throttled");
  expect(last.retryAfterMs).toBeGreaterThan(0);
  // The desktop's own dialogs are blocked by the same counter, and a right password stays refused.
  expect(model.lockCooldownMs()).toBeGreaterThan(0);
  expect(
    await relay.runRemoteGroupLockJob({
      id: "z",
      kind: "unlock",
      groupId: "private",
      password: "right-password",
    }),
  ).toMatchObject({ result: "throttled" });
});

it("authorizes the hidden list with the same password, or freely when none is set", async () => {
  const { relay } = await setup();
  expect(
    await relay.runRemoteGroupLockJob({ id: "h", kind: "authorizeHidden", password: "no" }),
  ).toMatchObject({
    result: "wrong",
  });
  expect(
    await relay.runRemoteGroupLockJob({
      id: "h",
      kind: "authorizeHidden",
      password: "right-password",
    }),
  ).toEqual({ id: "h", result: "ok" });
  const open = await setup({ password: false });
  expect(
    await open.relay.runRemoteGroupLockJob({ id: "h", kind: "authorizeHidden", password: "x" }),
  ).toEqual({
    id: "h",
    result: "ok",
  });
});

it("hides and unhides a group without touching the desktop's own hidden-list state", async () => {
  const { model, relay } = await setup({ hidden: ["secret"] });
  expect(model.getGroupLockView().hiddenGroupsAuthorized).toBe(false);
  expect(
    await relay.runRemoteGroupLockJob({
      id: "u",
      kind: "setHidden",
      groupId: "secret",
      hidden: false,
    }),
  ).toEqual({
    id: "u",
    result: "ok",
  });
  expect(model.getGroupLockView().hiddenGroupIds.has("secret")).toBe(false);
  expect(model.getGroupLockView().hiddenGroupsAuthorized).toBe(false);
  expect(
    await relay.runRemoteGroupLockJob({
      id: "h",
      kind: "setHidden",
      groupId: "plain",
      hidden: true,
    }),
  ).toEqual({
    id: "h",
    result: "ok",
  });
  expect(model.getGroupLockView().hiddenGroupIds.has("plain")).toBe(true);
  expect(
    await relay.runRemoteGroupLockJob({
      id: "n",
      kind: "setHidden",
      groupId: "ghost",
      hidden: false,
    }),
  ).toEqual({
    id: "n",
    error: "failed",
  });
});

it("moves the grant epoch when the desktop locks everything or changes its password", async () => {
  const { model } = await setup();
  const before = model.getRemoteGrantEpoch();
  expect(model.getRemoteGrantEpoch()).toBe(before);
  await model.unlockGroup("private", "right-password");
  expect(model.getRemoteGrantEpoch()).toBe(before);
  await model.lockAllGroups();
  const afterLockAll = model.getRemoteGrantEpoch();
  expect(afterLockAll).not.toBe(before);
  await model.changeLockPassword("right-password", "another-password");
  expect(model.getRemoteGrantEpoch()).not.toBe(afterLockAll);
});

it("tells the phone to retry when privacy storage is unreadable instead of granting", async () => {
  vi.resetModules();
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("BroadcastChannel", undefined);
  localStorage.clear();
  localStorage.setItem("bycoda.groupLock", "{broken");
  const relay = await import("./remoteGroupLock");
  expect(
    await relay.runRemoteGroupLockJob({
      id: "s",
      kind: "unlock",
      groupId: "private",
      password: "x",
    }),
  ).toEqual({ id: "s", error: "failed" });
});

it("converges grant epochs across two windows with the real Host class across preference, password, lock and corrupt-storage changes", async () => {
  const { DesktopGroupLock } = await import("../../../../host/group-lock/desktop-group-lock");
  const channels: FakeChannel[] = [];
  class FakeChannel {
    onmessage: ((event: MessageEvent) => void) | null = null;
    constructor(readonly name: string) {
      channels.push(this);
    }
    postMessage(data: unknown) {
      for (const peer of channels) {
        if (peer !== this && peer.name === this.name) {
          peer.onmessage?.({ data } as MessageEvent);
        }
      }
    }
    close() {
      const idx = channels.indexOf(this);
      if (idx >= 0) channels.splice(idx, 1);
    }
  }

  localStorage.clear();
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("BroadcastChannel", FakeChannel);

  const winListeners: Array<Array<(event: StorageEvent) => void>> = [[], []];
  let activeWindow = 0;
  const origAdd = window.addEventListener.bind(window);
  const addSpy = vi.spyOn(window, "addEventListener").mockImplementation(((
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => {
    if (type === "storage" && typeof listener === "function") {
      winListeners[activeWindow]!.push(listener as (event: StorageEvent) => void);
    }
    return origAdd(type, listener, options);
  }) as typeof window.addEventListener);

  const fireStorageTo = (targetIndex: number, key: string | null, newValue: string | null) => {
    for (const listener of winListeners[targetIndex]!) {
      listener({ key, newValue } as StorageEvent);
    }
  };

  try {
    vi.resetModules();
    activeWindow = 0;
    const win1 = await import("./groupLock");
    await win1.setLockPassword("initial-password");

    vi.resetModules();
    activeWindow = 1;
    const win2 = await import("./groupLock");
    expect(winListeners[0]!.length).toBeGreaterThan(0);
    expect(winListeners[1]!.length).toBeGreaterThan(0);
    const win1Idx = 0;
    const win2Idx = 1;

    const LIFE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let clock = 10_000;
    const host = new DesktopGroupLock(() => clock);
    const beatBoth = () => {
      clock += 1_000;
      host.beat("win-1", { version: 1, lifetimeId: LIFE, epoch: win1.getRemoteGrantEpoch(LIFE) });
      clock += 1_000;
      host.beat("win-2", { version: 1, lifetimeId: LIFE, epoch: win2.getRemoteGrantEpoch(LIFE) });
    };
    const grantPhone = () => {
      host.grantGroup("phone", "locked");
      host.grantHidden("phone");
    };
    const expectPhoneActive = () => {
      expect(host.access("phone").groupIds.has("locked")).toBe(true);
      expect(host.access("phone").hiddenList).toBe(true);
    };
    const expectPhoneRevoked = () => {
      expect(host.access("phone")).toEqual({ groupIds: new Set(), hiddenList: false });
    };

    beatBoth();
    grantPhone();
    expectPhoneActive();

    // 1. Preference-only changes in win1 deliver a storage event to win2 only:
    // epochs must stay equal and phone grants must not be revoked over several heartbeats.
    win1.setAutoLockMinutes(15);
    fireStorageTo(win2Idx, "bycoda.groupLock", localStorage.getItem("bycoda.groupLock"));
    win1.setStartInPrivacyMode(true);
    fireStorageTo(win2Idx, "bycoda.groupLock", localStorage.getItem("bycoda.groupLock"));
    win1.setUnlockAll(true);
    fireStorageTo(win2Idx, "bycoda.groupLock", localStorage.getItem("bycoda.groupLock"));

    expect(win1.getRemoteGrantEpoch(LIFE)).toBe(win2.getRemoteGrantEpoch(LIFE));
    for (let i = 0; i < 4; i++) {
      beatBoth();
      expectPhoneActive();
    }

    // 2. Password change in win1 revokes existing grants, both windows converge on one epoch,
    // and new grants survive subsequent heartbeats from both windows.
    const changed = await win1.changeLockPassword("initial-password", "next-password");
    expect(changed.ok).toBe(true);
    fireStorageTo(win2Idx, "bycoda.groupLock", localStorage.getItem("bycoda.groupLock"));
    expect(win1.getRemoteGrantEpoch(LIFE)).toBe(win2.getRemoteGrantEpoch(LIFE));
    beatBoth();
    expectPhoneRevoked();
    grantPhone();
    for (let i = 0; i < 4; i++) {
      beatBoth();
      expectPhoneActive();
    }

    // 3. Locking all groups revokes existing grants and both windows stay converged.
    await win1.lockAllGroups();
    expect(win1.getRemoteGrantEpoch(LIFE)).toBe(win2.getRemoteGrantEpoch(LIFE));
    beatBoth();
    expectPhoneRevoked();
    grantPhone();
    for (let i = 0; i < 3; i++) {
      beatBoth();
      expectPhoneActive();
    }

    // 4. Corrupt settings storage event fails closed (revokes grants) and windows converge.
    fireStorageTo(win2Idx, "bycoda.groupLock", "{corrupt");
    expect(win1.getRemoteGrantEpoch(LIFE)).toBe(win2.getRemoteGrantEpoch(LIFE));
    beatBoth();
    expectPhoneRevoked();

    // Also verify storage event directed to win1 converges cleanly.
    const validRaw = localStorage.getItem("bycoda.groupLock");
    fireStorageTo(win2Idx, "bycoda.groupLock", validRaw);
    fireStorageTo(win1Idx, "bycoda.groupLock", validRaw);
    expect(win1.getRemoteGrantEpoch(LIFE)).toBe(win2.getRemoteGrantEpoch(LIFE));
  } finally {
    addSpy.mockRestore();
  }
});
