import { expect, it, vi } from "vitest";
import { VoiceToolActivity, type VoiceToolActivityEntry } from "./voiceToolActivity";
import { setVoiceApprovalPort } from "./voiceRuntimeDeadline";

it("keeps a reviewed tool observable through native approval and delivers its receipt", async () => {
  vi.useFakeTimers();
  let pending = false;
  const listeners = new Set<() => void>();
  setVoiceApprovalPort({
    pending: (requestId) => requestId === "crew-save" && pending,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  try {
    let entries: readonly VoiceToolActivityEntry[] = [];
    const activity = new VoiceToolActivity((value) => {
      entries = value;
    });
    let complete!: (value: unknown) => void;
    const result = activity.run(
      { name: "crews.save", target: "Project", projectPath: "/p", requestId: "crew-save" },
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    pending = true;
    listeners.forEach((listener) => listener());
    const unrelated = activity.run(
      { name: "crews.list", target: "Project", projectPath: "/p", requestId: "crew-list" },
      () => new Promise(() => {}),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(entries[0].state).toBe("waiting-owner");
    expect(await unrelated).toMatchObject({ status: "uncertain", requestId: "crew-list" });
    pending = false;
    listeners.forEach((listener) => listener());
    expect(entries[0].state).toBe("running");
    complete({ state: "completed" });
    expect(await result).toEqual({ state: "completed" });
    expect(listeners.size).toBe(0);
  } finally {
    setVoiceApprovalPort(undefined);
    vi.useRealTimers();
  }
});
it("stops observation without claiming effect cancellation, retains original request and accepts late result", async () => {
  let entries: readonly VoiceToolActivityEntry[] = [];
  const activity = new VoiceToolActivity((value) => {
    entries = value;
  });
  let resolve!: (value: unknown) => void;
  const execute = vi.fn(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const result = activity.run(
    { name: "tasks.start", target: "Project", projectPath: "/p", requestId: "original-request" },
    execute,
  );
  await Promise.resolve();
  activity.stopWaiting(entries[0].id);
  expect(await result).toMatchObject({ status: "uncertain", requestId: "original-request" });
  expect(entries[0].state).toBe("uncertain");
  resolve({ status: "queued" });
  await vi.waitFor(() =>
    expect(entries[0]).toMatchObject({ state: "returned", outcome: "queued" }),
  );
  expect(execute).toHaveBeenCalledOnce();
});
it("bounds a hung observer and consumes late failures without replay", async () => {
  vi.useFakeTimers();
  let entries: readonly VoiceToolActivityEntry[] = [];
  const activity = new VoiceToolActivity((value) => {
    entries = value;
  });
  let reject!: (cause: unknown) => void;
  const result = activity.run(
    { name: "files.write", target: "Project", projectPath: "/p" },
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  await vi.advanceTimersByTimeAsync(35_000);
  expect(await result).toMatchObject({ status: "uncertain", observationId: entries[0].id });
  reject(new Error("connection lost"));
  await Promise.resolve();
  expect(entries[0].state).toBe("uncertain");
  vi.useRealTimers();
});
it("waits beyond the network deadline only after an explicit owner card is mounted", async () => {
  vi.useFakeTimers();
  let entries: readonly VoiceToolActivityEntry[] = [];
  const activity = new VoiceToolActivity((value) => {
    entries = value;
  });
  let finish!: (value: unknown) => void;
  const result = activity.run(
    { name: "present_choices", target: "Project", projectPath: "/p" },
    (_active, waitForOwner) => {
      waitForOwner();
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  );
  await vi.advanceTimersByTimeAsync(60_000);
  expect(entries[0].state).toBe("waiting-owner");
  finish({ status: "answered" });
  expect(await result).toEqual({ status: "answered" });
  vi.useRealTimers();
});
it.each([
  [{ state: "uncertain" }, "uncertain", "uncertain"],
  [{ state: "pending" }, "uncertain", "pending"],
  [{ status: "pending" }, "uncertain", "pending"],
  [{ state: "failed", error: "Approval required" }, "failed", "failed"],
  [{ state: "completed" }, "returned", "completed"],
  [{ error: "Action rejected" }, "failed", undefined],
  [{ tools: [], hostToolsError: "Host unavailable" }, "failed", undefined],
  [{ result: { state: "completed" } }, "returned", undefined],
  [{ status: "rejected", accepted: false }, "failed", "rejected"],
])(
  "reports receipt state without inventing operation completion from nested data: %j",
  async (result, state, outcome) => {
    let entries: readonly VoiceToolActivityEntry[] = [];
    const activity = new VoiceToolActivity((value) => {
      entries = value;
    });
    await activity.run(
      { name: "preferences.set", target: "Project", projectPath: "/p" },
      async () => result,
    );
    expect(entries[0]).toMatchObject({ state, outcome });
  },
);
it("keeps every different failure with its reason, whatever succeeds or repeats after it", async () => {
  let entries: readonly VoiceToolActivityEntry[] = [];
  const activity = new VoiceToolActivity((value) => {
    entries = value;
  });
  const call = (name: string, result: unknown) =>
    activity.run({ name, target: "Shop", projectPath: "/shop" }, async () => result);
  await call("workspace.sessions.stop", { status: "rejected", error: "  The shop is offline.  " });
  for (let index = 0; index < 30; index++) {
    await call("tasks.start", { status: "failed", error: "No model." });
    await call("tasks.list", { status: "completed" });
  }
  expect(entries[0]).toMatchObject({
    name: "workspace.sessions.stop",
    state: "failed",
    reason: "The shop is offline.",
  });
  expect(entries.filter((entry) => entry.reason === "No model.")).toHaveLength(20);
  expect(entries.filter((entry) => entry.state === "returned")).toHaveLength(5);
});
it("bounds unresolved history while returning every original request identity and releasing observer timers", async () => {
  vi.useFakeTimers();
  try {
    let entries: readonly VoiceToolActivityEntry[] = [];
    const activity = new VoiceToolActivity((value) => {
      entries = value;
    });
    const observations = Array.from({ length: 25 }, (_, index) =>
      activity.run(
        {
          name: "preferences.set",
          target: "Project",
          projectPath: "/p",
          requestId: `original-${index}`,
        },
        () => new Promise(() => undefined),
      ),
    );
    await vi.advanceTimersByTimeAsync(35_000);
    const receipts = await Promise.all(observations);
    expect(receipts.map((receipt) => (receipt as { requestId: string }).requestId)).toEqual(
      Array.from({ length: 25 }, (_, index) => `original-${index}`),
    );
    expect(entries).toHaveLength(20);
    expect(entries[0]).toMatchObject({ requestId: "original-5", state: "uncertain" });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
