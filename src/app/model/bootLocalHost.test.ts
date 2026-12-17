import { afterEach, expect, it, vi } from "vitest";
import {
  continueWithoutBootLocalHost,
  ensureBootLocalHost,
  readBootHostWait,
  resetBootHostWaitForTests,
  retryBootLocalHost,
  subscribeBootHostWait,
  type BootHostWaitSnapshot,
} from "./bootLocalHost";

afterEach(() => {
  resetBootHostWaitForTests();
});

it("passes straight through when the local Host already answers or is absent", async () => {
  const seen: BootHostWaitSnapshot[] = [];
  const stop = subscribeBootHostWait(() => seen.push(readBootHostWait()));
  try {
    await ensureBootLocalHost({
      isDesktop: () => true,
      connect: async () => ({ machineId: "m1", environmentId: "e1" }),
      readStatus: async () => ({ state: "running" }),
      readBundleStatus: async () => null,
      start: async () => {},
      now: () => 0,
      sleep: async () => {},
    });
    expect(seen).toEqual([]);
    expect(readBootHostWait()).toEqual({ phase: "idle" });

    await ensureBootLocalHost({
      isDesktop: () => true,
      connect: async () => {
        throw new Error("unavailable");
      },
      readStatus: async () => ({ state: "absent" }),
      readBundleStatus: async () => null,
      start: async () => {},
      now: () => 0,
      sleep: async () => {},
    });
    expect(seen).toEqual([]);
  } finally {
    stop();
  }
});

it("starts a stopped Host and publishes starting progress until it answers", async () => {
  const phases: string[] = [];
  const stop = subscribeBootHostWait(() => phases.push(readBootHostWait().phase));
  let started = false;
  let connectCalls = 0;
  const start = vi.fn(async () => {
    started = true;
  });
  try {
    await ensureBootLocalHost({
      isDesktop: () => true,
      connect: async () => {
        connectCalls += 1;
        if (!started || connectCalls < 3) throw new Error("unavailable");
        return { machineId: "m1", environmentId: "e1" };
      },
      readStatus: async () => ({ state: started ? "starting" : "stopped" }),
      readBundleStatus: async () => null,
      start,
      now: () => 0,
      sleep: async () => {},
    });
    expect(start).toHaveBeenCalledOnce();
    expect(phases).toEqual(["starting", "idle"]);
  } finally {
    stop();
  }
});

it("distinguishes an actual Host update from a same-version service restart", async () => {
  const phases: string[] = [];
  const stop = subscribeBootHostWait(() => phases.push(readBootHostWait().phase));
  let polls = 0;
  let attempts = 0;
  try {
    await ensureBootLocalHost({
      isDesktop: () => true,
      connect: async () => {
        attempts += 1;
        if (attempts < 2) throw new Error("unavailable");
        return { machineId: "m1", environmentId: "e1" };
      },
      readStatus: async () => ({ state: "updating" }),
      readBundleStatus: async () => {
        polls += 1;
        return polls < 3
          ? { state: "installing", installed: "0.7.55", bundled: "0.7.58" }
          : { state: "upgraded", installed: "0.7.58", bundled: "0.7.58" };
      },
      start: async () => {},
      now: () => 0,
      sleep: async () => {},
    });
    expect(phases).toEqual(["updating", "idle"]);

    phases.length = 0;
    attempts = 0;
    await ensureBootLocalHost({
      isDesktop: () => true,
      connect: async () => {
        attempts += 1;
        if (attempts < 3) throw new Error("unavailable");
        return { machineId: "m1", environmentId: "e1" };
      },
      readStatus: async () => ({ state: "updating" }),
      readBundleStatus: async () => ({
        state: "current",
        installed: "0.7.58",
        bundled: "0.7.58",
      }),
      start: async () => {},
      now: () => 0,
      sleep: async () => {},
    });
    expect(phases).toEqual(["starting", "idle"]);
  } finally {
    stop();
  }
});

it("surfaces a failed Host start and lets the owner retry or continue", async () => {
  let healthy = false;
  let failStart = true;
  const waiting = ensureBootLocalHost({
    isDesktop: () => true,
    connect: async () => {
      if (!healthy) throw new Error("unavailable");
      return { machineId: "m1", environmentId: "e1" };
    },
    readStatus: async () => ({ state: "stopped" }),
    readBundleStatus: async () => null,
    start: async () => {
      if (failStart) throw new Error("Port 3776 is already in use.");
      healthy = true;
    },
    now: () => 0,
    sleep: async () => {},
  });

  await vi.waitFor(() =>
    expect(readBootHostWait()).toEqual({
      phase: "failed",
      error: "Port 3776 is already in use.",
    }),
  );

  failStart = false;
  retryBootLocalHost();
  await waiting;
  expect(readBootHostWait()).toEqual({ phase: "idle" });

  // Owner chooses Continue when the Host stays broken.
  const stuck = ensureBootLocalHost({
    isDesktop: () => true,
    connect: async () => {
      throw new Error("unavailable");
    },
    readStatus: async () => ({ state: "stopped" }),
    readBundleStatus: async () => null,
    start: async () => {
      throw new Error("Host binary missing.");
    },
    now: () => 0,
    sleep: async () => {},
  });
  await vi.waitFor(() => expect(readBootHostWait().phase).toBe("failed"));
  continueWithoutBootLocalHost();
  await stuck;
  expect(readBootHostWait()).toEqual({ phase: "idle" });
});

it("waits for an active bundled upgrade instead of connecting to the retiring Host", async () => {
  const phases: string[] = [];
  const stop = subscribeBootHostWait(() => phases.push(readBootHostWait().phase));
  const connect = vi.fn(async () => ({ machineId: "m1", environmentId: "e1" }));
  let bundlePolls = 0;
  try {
    await ensureBootLocalHost({
      isDesktop: () => true,
      connect,
      readStatus: async () => ({ state: bundlePolls < 3 ? "running" : "running" }),
      readBundleStatus: async () => {
        bundlePolls += 1;
        if (bundlePolls === 1) {
          return { state: "checking", installed: "0.7.76", bundled: "0.7.78" };
        }
        if (bundlePolls < 4) {
          return { state: "installing", installed: "0.7.76", bundled: "0.7.78" };
        }
        return { state: "upgraded", installed: "0.7.78", bundled: "0.7.78" };
      },
      start: async () => {},
      now: () => 0,
      sleep: async () => {},
    });
    expect(connect).toHaveBeenCalledOnce();
    expect(bundlePolls).toBe(4);
    expect(phases).toEqual(["updating", "idle"]);
  } finally {
    stop();
  }
});

it("connects immediately when a bundled upgrade is deferred for busy sessions", async () => {
  const connect = vi.fn(async () => ({ machineId: "m1", environmentId: "e1" }));
  let bundlePolls = 0;
  await ensureBootLocalHost({
    isDesktop: () => true,
    connect,
    readStatus: async () => ({ state: "running" }),
    readBundleStatus: async () => {
      bundlePolls += 1;
      return bundlePolls === 1
        ? { state: "checking", installed: "0.7.76", bundled: "0.7.78" }
        : {
            state: "deferred",
            reason: "waiting-for-sessions",
            installed: "0.7.76",
            bundled: "0.7.78",
          };
    },
    start: async () => {},
    now: () => 0,
    sleep: async () => {},
  });
  expect(connect).toHaveBeenCalledOnce();
  expect(readBootHostWait()).toEqual({ phase: "idle" });
});

it("falls back to the running Host if a bundled upgrade fails and bounds stalled upgrades", async () => {
  const connect = vi.fn(async () => ({ machineId: "m1", environmentId: "e1" }));
  let polls = 0;
  await ensureBootLocalHost({
    isDesktop: () => true,
    connect,
    readStatus: async () => ({ state: "running" }),
    readBundleStatus: async () => {
      polls += 1;
      return polls === 1
        ? { state: "installing", installed: "0.7.76", bundled: "0.7.78" }
        : { state: "failed", installed: "0.7.76", bundled: "0.7.78", message: "checksum failed" };
    },
    start: async () => {},
    now: () => 0,
    sleep: async () => {},
  });
  expect(connect).toHaveBeenCalledOnce();
  expect(readBootHostWait()).toEqual({ phase: "idle" });

  let clock = 0;
  const stalled = ensureBootLocalHost({
    isDesktop: () => true,
    connect: vi.fn(async () => ({ machineId: "m1", environmentId: "e1" })),
    readStatus: async () => ({ state: "updating" }),
    readBundleStatus: async () => ({ state: "installing", installed: "0.7.76", bundled: "0.7.78" }),
    start: async () => {},
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    pollMs: 500,
    timeoutMs: 1_500,
  });
  await vi.waitFor(() => expect(readBootHostWait().phase).toBe("failed"));
  continueWithoutBootLocalHost();
  await stalled;
  expect(readBootHostWait()).toEqual({ phase: "idle" });
});
