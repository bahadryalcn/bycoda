import { beforeEach, expect, it, vi } from "vitest";
import type { HostSession } from "../../../features/connections/model/protocol";
import { newSession, type Session } from "../../../features/sessions/model/session";

const host = vi.hoisted(() => ({ read: vi.fn(), limits: vi.fn(), remote: vi.fn() }));
vi.mock("./appRequest", () => ({ readStartedSession: host.read }));
vi.mock("../../../features/providers/model/rateLimitsCache", () => ({
  loadFreshRateLimits: host.limits,
}));
vi.mock("../../../features/connections/model/sessionMachineTarget", () => ({
  remoteSessionProject: host.remote,
}));

import { findResetTime, knownResetTime } from "./resetTimes";

const later = Date.now() + 3_600_000;
const reading = (patch: object = {}) => ({
  status: "ok",
  updatedAt: Date.now() + 1_000,
  session: { usedPercent: 100, resetsAt: later },
  ...patch,
});
let chat: Session;
const copy = (patch: Partial<Session> = {}, runId = "run-1") =>
  ({ runId, session: { ...chat, ...patch } }) as HostSession;

beforeEach(() => {
  chat = {
    ...newSession("codex", "/shop"),
    providerAccountId: "work",
    usageLimit: { resumeAtReset: true },
    blocks: [{ id: "message-1", role: "user", text: "Add filters" }],
  };
  host.read.mockReset().mockImplementation(async () => copy());
  host.limits.mockReset().mockImplementation(async () => reading());
  host.remote.mockReset().mockReturnValue(undefined);
});

it("finds the time for the Host's account, and only for that exact limit", async () => {
  // The app's own copy may be from before the owner switched the account.
  expect(await findResetTime({ ...chat, harness: "claude", providerAccountId: "old" })).toBe(later);
  expect(host.limits).toHaveBeenCalledExactlyOnceWith("codex", "work", 60_000);
  expect(knownResetTime(copy())).toBe(later);
  for (const other of [
    copy({}, "run-2"),
    copy({ providerAccountId: "home" }),
    copy({ harness: "claude" }),
    copy({ model: "codex:other" }),
    copy({ blocks: [...chat.blocks, { id: "message-2", role: "user", text: "Continue" }] }),
  ])
    expect(knownResetTime(other)).toBeUndefined();
  // A new copy of the same limit does not ask the provider again.
  expect(await findResetTime(chat)).toBe(later);
  expect(host.limits).toHaveBeenCalledOnce();
});

it("uses the Host's own time without asking the provider", async () => {
  host.read.mockResolvedValue(copy({ usageLimit: { resetsAt: 5, resumeAtReset: true } }));
  expect(await findResetTime(chat)).toBe(5);
  expect(host.limits).not.toHaveBeenCalled();
});

it("does not use this computer's account for a chat on a connected computer", async () => {
  host.remote.mockReturnValue({ environmentId: "other" });
  expect(await findResetTime(chat)).toBeUndefined();
  expect(host.limits).not.toHaveBeenCalled();
});

it("accepts a shared reading from after the limit was first seen, also in a later lookup", async () => {
  vi.useFakeTimers({ now: 1_000 });
  try {
    const old = reading({ updatedAt: 1, session: { usedPercent: 100, resetsAt: 900_000 } });
    host.limits.mockResolvedValue(old);
    expect(await findResetTime(chat)).toBeUndefined();
    vi.setSystemTime(61_000);
    // Something else read the limits between the two lookups.
    host.limits.mockResolvedValue({ ...old, updatedAt: 30_000 });
    expect(await findResetTime(chat)).toBe(900_000);
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  ["from before the limit was first seen", { updatedAt: 1 }],
  ["that failed", { status: "error" }],
  ["whose reset has passed", { session: { usedPercent: 100, resetsAt: 1 } }],
  ["without a used-up limit", { session: { usedPercent: 99, resetsAt: later } }],
])("does not trust a reading %s", async (_name, patch) => {
  host.limits.mockResolvedValue(reading(patch));
  expect(await findResetTime(chat)).toBeUndefined();
  expect(knownResetTime(copy())).toBeUndefined();
});
