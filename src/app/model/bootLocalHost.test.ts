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
  let attempts = 0;
  try {
    await ensureBootLocalHost({
      isDesktop: () => true,
      connect: async () => {
        attempts += 1;
        if (attempts < 3) throw new Error("unavailable");
        return { machineId: "m1", environmentId: "e1" };
      },
      readStatus: async () => ({ state: "updating" }),
      readBundleStatus: async () => ({
        state: "installing",
        installed: "0.7.55",
        bundled: "0.7.58",
      }),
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
