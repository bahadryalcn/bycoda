// @vitest-environment happy-dom
import { act, createElement, useRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  QueueDeferredError,
  QueueNotReadyError,
  QueueRunLeaseBlockedError,
  QueueRunLeasePendingError,
} from "../../../features/connections/model/sharedQueue";
import {
  beginDeliveryProgress,
  clearDeliveryProgress,
  readDeliveryProgress,
} from "../../../features/sessions/model/deliveryProgress";
import { trackLateSettlement } from "../../../features/sessions/model/deliveryReview";
import { CONTINUE_PROMPT } from "../../../features/sessions/model/inFlight";
import type { DeliverySettlement } from "../../../shared/lib/deliveryUnknown";
import { autoSendMode, useQueuedMessageActions } from "./useQueuedMessageActions";
import {
  DELEGATION_PARENT_KEY,
  type DelegationParent,
} from "../../../shared/model/host-contracts/delegation";
import type { Submit } from "../helpers/types";
import { newSession, type Session } from "../../../features/sessions/model/session";
import { sentQueuedMessage } from "../../../features/sessions/model/messageQueue";
import {
  getSessions,
  resetSessionsStore,
  sessionsRef,
  setSessions,
  useLiveSessions,
} from "../../../features/sessions/model/sessionsStore";

const budget = vi.hoisted(() => ({ assert: vi.fn(), rules: vi.fn() }));
const shared = vi.hoisted(() => ({
  resume: vi.fn<(...args: unknown[]) => Promise<"resumed" | "pending" | "review">>(
    async () => "resumed",
  ),
}));
vi.mock("../../../features/usage/model/usageBudgetReadings", () => ({
  assertUsageBudgets: budget.assert,
  // The send gate reads the budget itself: a refusal from `assert` is a budget reached.
  createBudgetReader: () => async () => {
    try {
      return (await budget.assert()) ?? { state: "ok" };
    } catch {
      return { state: "exceeded" };
    }
  },
  blockingUsageBudgets: budget.rules,
}));
vi.mock("../../../features/connections/model/useSharedLocalQueues", () => ({
  noteLocalQueuedEdit: () => undefined,
  sharedLocalQueueReady: () => true,
  sharedLocalQueueLeaseHeld: () => false,
  settleSharedSend: async () => undefined,
  sharedLocalDeliveryUnconfirmed: async () => false,
  resumeSharedLocalQueue: (...args: unknown[]) => shared.resume(...args),
  requeueSharedLocalHead: () => false,
  sharedLocalQueueKept: () => false,
  wakeSharedLocalQueues: () => undefined,
}));

async function queueHarness(
  status: "paused" | "restored" | "active",
  busy: boolean,
  submit: Submit,
  patch: Partial<Session> = {},
  others: Session[] = [],
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const initial = {
    ...newSession("codex", "/fake"),
    busy,
    queueStatus: status,
    queuedMessages: [{ id: "head", text: "Saved task", attachments: [] }],
    ...patch,
  };
  resetSessionsStore([initial, ...others]);
  const enqueue = vi.fn();
  let actions!: ReturnType<typeof useQueuedMessageActions>;
  function Harness() {
    const sessions = useLiveSessions();
    const moves = useRef(new Set<string>());
    const retiring = useRef(new Map<string, number>());
    const pending = useRef(false);
    actions = useQueuedMessageActions({
      sessions,
      sessionsRef,
      setSessions,
      movingWindows: moves.current,
      movingSessionIds: moves,
      retiringTurns: retiring,
      windowTransferPending: false,
      windowTransferPendingRef: pending,
      onSubmit: submit,
      enqueueHarnessEvent: enqueue,
      flushHarnessEvents: vi.fn(),
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness)));
  return {
    id: initial.id,
    enqueue,
    actions,
    cleanup: async () => {
      await act(async () => root.unmount());
      resetSessionsStore([]);
      vi.unstubAllGlobals();
    },
  };
}

const steerWaitingCases = [
  ["another model", { model: "saved" }],
  ["another provider", { harness: "claude" as const, model: "saved" }],
  ["another effort", { modelSettings: { effort: "high" } }],
] as const;

it.each(steerWaitingCases)(
  "never stops the turn for a Steer on a row queued for %s: the row waits in its place",
  async (_name, change) => {
    const running = { harness: "codex" as const, model: "running", modelSettings: {} };
    const saved = { ...running, ...change };
    const submit = vi.fn<Submit>(() => true);
    const harness = await queueHarness("active", true, submit, {
      runningModelTarget: running,
      queuedMessages: [
        { id: "head", text: "Saved task", attachments: [], modelTarget: running },
        { id: "other", text: "Other model", attachments: [], modelTarget: saved },
        { id: "tail", text: "Next task", attachments: [], modelTarget: saved },
      ],
    });
    try {
      // Pressed twice: the same waiting answer, and no send, stop or reorder either time.
      for (let press = 0; press < 2; press++)
        await act(async () => {
          expect(await harness.actions.onSteerQueuedMessage(harness.id, "other")).toMatchObject({
            kind: "waiting",
            message: expect.stringContaining("waits for the turn to end"),
          });
        });
      expect(submit).not.toHaveBeenCalled();
      const session = getSessions()[0];
      // The turn is still running: nothing stopped it.
      expect(session.busy).toBe(true);
      expect(session.queueStatus).toBe("active");
      expect(session.queuedMessages?.map((message) => message.id)).toEqual([
        "head",
        "other",
        "tail",
      ]);
      expect(session.queuedMessages?.[1]).toMatchObject({ text: "Other model", attachments: [] });
    } finally {
      await harness.cleanup();
    }
  },
);

it("keeps a paused queue paused when Steer is pressed on a row for another model", async () => {
  const running = { harness: "codex" as const, model: "running", modelSettings: {} };
  const submit = vi.fn<Submit>(() => true);
  const harness = await queueHarness("paused", true, submit, {
    runningModelTarget: running,
    queuedMessages: [
      {
        id: "head",
        text: "Saved task",
        attachments: [],
        modelTarget: { ...running, model: "saved" },
      },
    ],
  });
  try {
    await act(async () => {
      expect(await harness.actions.onSteerQueuedMessage(harness.id, "head")).toMatchObject({
        kind: "waiting",
      });
    });
    expect(submit).not.toHaveBeenCalled();
    expect(getSessions()[0].busy).toBe(true);
    expect(getSessions()[0].queueStatus).toBe("paused");
    expect(getSessions()[0].queuedMessages?.map((message) => message.id)).toEqual(["head"]);
  } finally {
    await harness.cleanup();
  }
});

// Guard: this already passed before the change; it keeps a same-model Steer joining the turn.
it("sends every card of a queued row with it", async () => {
  const cards = {
    inboxCard: {
      provider: "github" as const,
      kind: "issue" as const,
      identifier: "#12",
      title: "Add filters",
      url: "https://github.com/acme/shop/issues/12",
      source: "acme/shop",
      labels: [],
      prompt: "Add filters",
    },
    noteCard: { id: "note-a", slug: "shop", title: "Shop", body: "Sizes" },
  };
  const submit = vi.fn<Submit>(consumeHead);
  const harness = await queueHarness("active", false, submit, {
    queuedMessages: [{ id: "head", text: "Saved task", attachments: [], ...cards }],
  });
  try {
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });
    expect(submit.mock.calls[0][3]).toMatchObject(cards);
  } finally {
    await harness.cleanup();
  }
});

it("steers a row queued for the running model without stopping the turn", async () => {
  const running = { harness: "codex" as const, model: "running", modelSettings: {} };
  const submit = vi.fn<Submit>(() => true);
  const harness = await queueHarness("active", true, submit, {
    runningModelTarget: running,
    queuedMessages: [{ id: "head", text: "Saved task", attachments: [], modelTarget: running }],
  });
  try {
    await act(async () => {
      expect(await harness.actions.onSteerQueuedMessage(harness.id, "head")).toBe(true);
    });
    expect(submit).toHaveBeenCalledOnce();
  } finally {
    await harness.cleanup();
  }
});

it("never auto-steers a head queued for another model or provider into a background-only turn", () => {
  const running = { harness: "codex" as const, model: "running", modelSettings: {} };
  const session = {
    ...newSession("codex", "/fake"),
    busy: true,
    backgroundTasks: ["build"],
    backgroundAgents: 0,
    runningModelTarget: running,
    queueStatus: "active" as const,
  };
  const head = (modelTarget: NonNullable<Session["runningModelTarget"]>) => ({
    ...session,
    queuedMessages: [{ id: "head", text: "x", attachments: [], modelTarget }],
  });
  expect(autoSendMode(head(running), [head(running)])).toBe("steer");
  for (const target of [
    { ...running, model: "saved" },
    { ...running, harness: "claude" as const },
  ])
    expect(autoSendMode(head(target), [head(target)])).toBeUndefined();
});

it("resumes a busy queue without submitting an extra continue turn", async () => {
  const submit = vi.fn<Submit>(() => true);
  const harness = await queueHarness("paused", true, submit);
  try {
    await act(async () => {
      expect(await harness.actions.onResumeQueue(harness.id)).toMatchObject({ kind: "waiting" });
    });
    expect(submit).not.toHaveBeenCalled();
    expect(getSessions()[0].queueStatus).toBe("active");
  } finally {
    await harness.cleanup();
  }
});

it("sends the restored head on Resume instead of a synthetic continue message", async () => {
  const submit = vi.fn<Submit>(() => false);
  const harness = await queueHarness("restored", false, submit);
  try {
    await act(async () => {
      expect(await harness.actions.onResumeQueue(harness.id)).toBe(false);
    });
    expect(submit).toHaveBeenCalledExactlyOnceWith(
      harness.id,
      "Saved task",
      [],
      expect.objectContaining({ queuedMessageId: "head" }),
    );
    expect(getSessions()[0].queueStatus).toBe("restored");
    expect(getSessions()[0].queuedMessages).toHaveLength(1);
  } finally {
    await harness.cleanup();
  }
});

it("resumes an idle paused queue by releasing it, never by sending a continue message", async () => {
  const submit = vi.fn<Submit>(() => true);
  shared.resume.mockClear();
  const harness = await queueHarness("paused", false, submit);
  try {
    let result: unknown;
    await act(async () => {
      result = await harness.actions.onResumeQueue(harness.id);
    });
    expect(result).toMatchObject({ kind: "waiting" });
    expect(shared.resume).toHaveBeenCalledOnce();
    expect(getSessions()[0].queueStatus).toBe("active");
    // The head is the only thing the dispatcher may send; Resume itself sends nothing.
    expect(submit).not.toHaveBeenCalledWith(
      harness.id,
      CONTINUE_PROMPT,
      expect.anything(),
      expect.anything(),
    );
    expect(
      submit.mock.calls.every(
        ([, text, , options]) => options?.queuedMessageId === "head" && text === "Saved task",
      ),
    ).toBe(true);
  } finally {
    await harness.cleanup();
  }
});

it("does not undo Stop while Resume is waiting for the shared release", async () => {
  let release!: (value: "resumed") => void;
  shared.resume.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const submit = vi.fn<Submit>(() => true);
  const harness = await queueHarness("paused", false, submit);
  try {
    let result!: ReturnType<typeof harness.actions.onResumeQueue>;
    await act(async () => {
      result = harness.actions.onResumeQueue(harness.id);
    });
    expect(getSessions()[0].queueStatus).toBe("resuming");
    await act(async () => setSessions((all) => all.map((s) => ({ ...s, queueStatus: "paused" }))));
    await act(async () => {
      release("resumed");
      await result;
    });
    expect(getSessions()[0].queueStatus).toBe("paused");
  } finally {
    await harness.cleanup();
  }
});

/** Consumes the head the way an accepted dispatch does, so the dispatcher does not resend it. */
const consumeHead: Submit = (sessionId, _text, _attachments, options) => {
  setSessions((all) =>
    all.map((session) =>
      session.id === sessionId ? sentQueuedMessage(session, options!.queuedMessageId!) : session,
    ),
  );
  return true;
};

it("auto-dispatches the queued head of an idle session without a follow-up behavior", async () => {
  const submit = vi.fn<Submit>(consumeHead);
  const harness = await queueHarness("active", false, submit);
  try {
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });
    expect(submit).toHaveBeenCalledExactlyOnceWith(
      harness.id,
      "Saved task",
      [],
      expect.objectContaining({ queuedMessageId: "head" }),
    );
    expect(submit.mock.calls[0][3]?.followUpBehavior).toBeUndefined();
  } finally {
    await harness.cleanup();
  }
});

it("steers the queued head into a turn held only by background commands", async () => {
  const submit = vi.fn<Submit>(consumeHead);
  const harness = await queueHarness("active", true, submit, {
    runningModelTarget: { harness: "codex" as const, model: "running", modelSettings: {} },
    backgroundTasks: ["npm run dev"],
    backgroundAgents: 0,
  });
  try {
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });
    expect(submit).toHaveBeenCalledExactlyOnceWith(
      harness.id,
      "Saved task",
      [],
      expect.objectContaining({ followUpBehavior: "steer", queuedMessageId: "head" }),
    );
  } finally {
    await harness.cleanup();
  }
});

it("does not dispatch the queued head while a busy session has no background tasks", async () => {
  const submit = vi.fn<Submit>(consumeHead);
  const harness = await queueHarness("active", true, submit);
  try {
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });
    expect(submit).not.toHaveBeenCalled();
    expect(getSessions()[0].queuedMessages?.map((message) => message.id)).toEqual(["head"]);
  } finally {
    await harness.cleanup();
  }
});

it.each([QueueNotReadyError, QueueDeferredError])(
  "keeps an active queue running and offers its head again after %s",
  async (WaitError) => {
    // Another computer changed the queue, or the host was busy, while the head was
    // being claimed. Nothing was sent: that is a wait, not "you interrupted".
    vi.useFakeTimers();
    const submit = vi
      .fn<Submit>()
      .mockRejectedValueOnce(new WaitError("The shared queue changed."))
      .mockResolvedValue(true);
    const enqueue = vi.fn();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    resetSessionsStore([
      {
        ...newSession("codex", "/fake"),
        busy: false,
        queueStatus: "active",
        queuedMessages: [{ id: "head", text: "Saved task", attachments: [] }],
      },
    ]);
    function Harness() {
      const sessions = useLiveSessions();
      const moves = useRef(new Set<string>());
      const retiring = useRef(new Map<string, number>());
      const pending = useRef(false);
      useQueuedMessageActions({
        sessions,
        sessionsRef,
        setSessions,
        movingWindows: moves.current,
        movingSessionIds: moves,
        retiringTurns: retiring,
        windowTransferPending: false,
        windowTransferPendingRef: pending,
        onSubmit: submit,
        enqueueHarnessEvent: enqueue,
        flushHarnessEvents: vi.fn(),
      });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => root.render(createElement(Harness)));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
      });
      expect(submit).toHaveBeenCalledTimes(1);
      expect(getSessions()[0].queueStatus).toBe("active");
      if (WaitError === QueueDeferredError) {
        // The first safe deferral explains the wait once; the queue is not paused.
        expect(enqueue).toHaveBeenCalledTimes(1);
        expect(enqueue).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({
            type: "status",
            text: expect.stringContaining("will be retried automatically"),
          }),
        );
      } else {
        expect(enqueue).not.toHaveBeenCalled();
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_300);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
      });
      expect(submit).toHaveBeenCalledTimes(2);
      expect(getSessions()[0].queueStatus).toBe("active");
    } finally {
      await act(async () => root.unmount());
      resetSessionsStore([]);
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  },
);

it("keeps retrying repeated safe deferrals with capped backoff without removing or replaying the head", async () => {
  vi.useFakeTimers();
  const submit = vi.fn<Submit>(() => Promise.reject(new QueueDeferredError("Turn not ready")));
  const harness = await queueHarness("active", false, submit);
  try {
    // Retry delays double from 2 s and cap at 60 s: attempts land at 0, 2, 6, 14, 30, 62, 122 s.
    for (const [index, delay] of [1, 2_001, 4_001, 8_001, 16_001, 32_001, 60_001].entries()) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(delay);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(submit).toHaveBeenCalledTimes(index + 1);
    }
    expect(getSessions()[0].queueStatus).toBe("active");
    expect(getSessions()[0].queuedMessages?.map((message) => message.id)).toEqual(["head"]);
    // The cap holds: the next attempt is 60 s after the seventh, not later and not sooner.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_500);
    });
    expect(submit).toHaveBeenCalledTimes(7);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(submit).toHaveBeenCalledTimes(8);
    expect(getSessions()[0].queueStatus).toBe("active");
    expect(getSessions()[0].queuedMessages?.map((message) => message.id)).toEqual(["head"]);
  } finally {
    await harness.cleanup();
    vi.useRealTimers();
  }
});

it("keeps one chat's backoff wake-up when another chat schedules a shorter retry", async () => {
  vi.useFakeTimers();
  const other = { ...newSession("codex", "/fake"), queueStatus: "active" as const };
  let otherCalls = 0;
  const submit = vi.fn<Submit>((sessionId) => {
    if (sessionId !== other.id) return Promise.reject(new QueueNotReadyError("Not ready"));
    otherCalls += 1;
    return otherCalls === 1 ? Promise.reject(new QueueNotReadyError("Not ready")) : true;
  });
  const harness = await queueHarness("active", false, submit, {}, [other]);
  const calls = (id: string) => submit.mock.calls.filter(([sessionId]) => sessionId === id).length;
  // A wake-up re-renders when its act ends; the dispatch it schedules runs on the next one.
  const step = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
  };
  try {
    // The first chat is deferred at 0, 2 and 6 s: its next try is due at 14 s.
    for (const delay of [10, 2_000, 4_000]) await step(delay);
    expect(calls(harness.id)).toBe(3);
    // The second chat queues a row, is deferred once (retry in 2 s), then accepted.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
      setSessions((prev) =>
        prev.map((entry) =>
          entry.id === other.id
            ? { ...entry, queuedMessages: [{ id: "b", text: "Other", attachments: [] }] }
            : entry,
        ),
      );
    });
    await step(10);
    await step(2_100);
    expect(calls(other.id)).toBe(2);
    expect(calls(harness.id)).toBe(3);
    // Nothing else changes, yet the first chat is offered again once its backoff ends.
    await step(6_000);
    expect(calls(harness.id)).toBe(4);
  } finally {
    await harness.cleanup();
    vi.useRealTimers();
  }
});

it("waits for the Host writer inline and retries the same head once the Host grants ownership", async () => {
  vi.useFakeTimers();
  const wait = new QueueRunLeasePendingError("Waiting for the previous run to finish.");
  const submit = vi.fn<Submit>().mockRejectedValueOnce(wait).mockResolvedValueOnce(true);
  const harness = await queueHarness("active", false, submit);
  try {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(readDeliveryProgress(harness.id, "head")).toMatchObject({
      stage: "waiting",
      queueOnly: true,
      detail: wait.message,
    });
    expect(getSessions()[0].queueStatus).toBe("active");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_100);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(submit.mock.calls.map(([, , , options]) => options?.queuedMessageId)).toEqual([
      "head",
      "head",
    ]);
    expect(readDeliveryProgress(harness.id, "head")).toBeUndefined();
    expect(harness.enqueue).not.toHaveBeenCalled();
  } finally {
    await harness.cleanup();
    vi.useRealTimers();
  }
});

it("holds a Steer blocked by the Host writer with one inline reason", async () => {
  const blocked = new QueueRunLeaseBlockedError(
    "Check the conversation on its Host before resuming.",
  );
  const submit = vi.fn<Submit>().mockRejectedValueOnce(blocked);
  const harness = await queueHarness("paused", false, submit);
  try {
    await act(async () => {
      expect(await harness.actions.onSteerQueuedMessage(harness.id, "head")).toEqual({
        kind: "waiting",
      });
    });
    expect(getSessions()[0].queueStatus).toBe("paused");
    expect(getSessions()[0].queuedMessages?.map((row) => row.id)).toEqual(["head"]);
    expect(readDeliveryProgress(harness.id, "head")).toMatchObject({
      stage: "rejected",
      queueOnly: true,
      detail: blocked.message,
    });
    expect(submit).toHaveBeenCalledOnce();
    expect(harness.enqueue).not.toHaveBeenCalled();
  } finally {
    await harness.cleanup();
  }
});

it("pauses only after real refusals: deferrals neither count nor reset the count", async () => {
  vi.useFakeTimers();
  // Real refusals are `false`; a deferral is a temporary hold (busy elsewhere, turn changed).
  const outcomes: (boolean | Error)[] = [
    false,
    new QueueDeferredError("Busy elsewhere"),
    false,
    false,
    false,
  ];
  const submit = vi.fn<Submit>(() => {
    const next = outcomes.shift();
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(next ?? false);
  });
  const harness = await queueHarness("active", false, submit);
  try {
    // Retry delays double from 2 s: the attempts land at 0, 2, 6, 14 and 30 s.
    for (const delay of [1, 2_001, 4_001, 8_001, 16_001]) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(delay);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
    }
    expect(submit).toHaveBeenCalledTimes(5);
    // The fourth real refusal, at 30 s, pauses the queue; the deferral does not count.
    expect(getSessions()[0].queueStatus).toBe("paused");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(submit).toHaveBeenCalledTimes(5);
    expect(getSessions()[0].queuedMessages?.map((message) => message.id)).toEqual(["head"]);
  } finally {
    await harness.cleanup();
    vi.useRealTimers();
  }
});

it("keeps a queue active through repeated busy-elsewhere holds", async () => {
  vi.useFakeTimers();
  const submit = vi.fn<Submit>(() => Promise.reject(new QueueDeferredError("Busy elsewhere")));
  const harness = await queueHarness("active", false, submit);
  try {
    for (const delay of [1, 2_001, 4_001, 8_001, 16_001, 32_001, 60_001]) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(delay);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
    }
    // Attempts at 0, 2, 6, 14, 30, 62 and 122 s: every deferral was retried.
    expect(submit).toHaveBeenCalledTimes(7);
    expect(getSessions()[0].queueStatus).toBe("active");
    expect(getSessions()[0].queuedMessages?.map((message) => message.id)).toEqual(["head"]);
  } finally {
    await harness.cleanup();
    vi.useRealTimers();
  }
});

it.each(["paused", "restored"] as const)(
  "returns waiting when a manual steer is deferred from a %s queue",
  async (status) => {
    const submit = vi.fn<Submit>(() => Promise.reject(new QueueDeferredError("Turn not ready")));
    const harness = await queueHarness(status, true, submit);
    try {
      await act(async () => {
        expect(await harness.actions.onSteerQueuedMessage(harness.id, "head")).toEqual({
          kind: "waiting",
          message: "Turn not ready",
        });
      });
      expect(getSessions()[0].queueStatus).toBe(status);
      expect(getSessions()[0].queuedMessages?.map((message) => message.id)).toEqual(["head"]);
      expect(submit).toHaveBeenCalledOnce();
    } finally {
      await harness.cleanup();
    }
  },
);

it("does not resume a queue while a given-up send may still be answered, and does after it was", async () => {
  const submit = vi.fn<Submit>(() => true);
  shared.resume.mockClear();
  const harness = await queueHarness("paused", false, submit);
  try {
    let answer!: (value: DeliverySettlement) => void;
    trackLateSettlement(
      harness.id,
      new Promise<DeliverySettlement>((resolve) => (answer = resolve)),
    );
    let result: unknown;
    await act(async () => {
      result = await harness.actions.onResumeQueue(harness.id);
    });
    expect(result).toMatchObject({
      kind: "waiting",
      message: expect.stringContaining("may still deliver this message"),
    });
    expect(shared.resume).not.toHaveBeenCalled();
    expect(getSessions()[0].queueStatus).toBe("paused");
    await act(async () => answer("rejected"));
    await act(async () => {
      result = await harness.actions.onResumeQueue(harness.id);
    });
    expect(shared.resume).toHaveBeenCalledOnce();
    expect(getSessions()[0].queueStatus).toBe("active");
  } finally {
    await harness.cleanup();
  }
});

it("removes immediately and restores the full row beside surviving neighbours with a fresh ID", async () => {
  const row = {
    id: "removed",
    text: "Retain exact text",
    attachments: [
      {
        id: "file",
        name: "note.txt",
        path: "/kept/note.txt",
        kind: "file" as const,
        mimeType: "text/plain",
        size: 4,
      },
    ],
    modelTarget: {
      harness: "claude" as const,
      model: "claude:test",
      modelSettings: { effort: "medium" },
      providerAccountId: "personal",
    },
    deliveryUnknown: true as const,
  };
  const harness = await queueHarness("paused", true, vi.fn(), {
    queuedMessages: [
      { id: "before", text: "before", attachments: [] },
      row,
      { id: "after", text: "after", attachments: [] },
    ],
  });
  try {
    let receipt!: ReturnType<typeof harness.actions.onDeleteQueuedMessage>;
    await act(async () => {
      receipt = harness.actions.onDeleteQueuedMessage(harness.id, row.id);
    });
    expect(getSessions()[0].queuedMessages?.map((entry) => entry.id)).toEqual(["before", "after"]);
    await act(async () =>
      setSessions((current) =>
        current.map((entry) => ({
          ...entry,
          queuedMessages: [...entry.queuedMessages!, { id: "new", text: "new", attachments: [] }],
        })),
      ),
    );
    if (!receipt || typeof receipt !== "object") throw new Error("Expected undo receipt");
    const undo = receipt.undo;
    await act(async () => {
      await undo();
    });
    const queue = getSessions()[0].queuedMessages!;
    expect(queue.map((entry) => entry.text)).toEqual(["before", row.text, "after", "new"]);
    expect(queue[1].id).not.toBe(row.id);
    expect(queue[1]).toEqual({ ...row, id: queue[1].id });
    expect(getSessions()[0].queueStatus).toBe("paused");
  } finally {
    await harness.cleanup();
  }
});

it("restores a removed last message without resuming its paused queue", async () => {
  const harness = await queueHarness("paused", false, vi.fn());
  try {
    let receipt!: ReturnType<typeof harness.actions.onDeleteQueuedMessage>;
    await act(async () => {
      receipt = harness.actions.onDeleteQueuedMessage(harness.id, "head");
    });
    expect(getSessions()[0].queuedMessages).toBeUndefined();
    if (!receipt || typeof receipt !== "object") throw new Error("Expected undo receipt");
    const undo = receipt.undo;
    await act(async () => {
      await undo();
    });
    expect(getSessions()[0].queuedMessages?.[0].text).toBe("Saved task");
    expect(getSessions()[0].queueStatus).toBe("paused");
  } finally {
    await harness.cleanup();
  }
});

it.each([false, true])(
  "restores several removals in original order (reverse: %s)",
  async (reverse) => {
    const harness = await queueHarness("paused", true, vi.fn(), {
      queuedMessages: ["a", "b", "c"].map((id) => ({ id, text: id, attachments: [] })),
    });
    const receipts: { undo: () => unknown; dispose?: () => void }[] = [];
    try {
      for (const id of ["a", "b", "c"])
        await act(async () => {
          const receipt = harness.actions.onDeleteQueuedMessage(harness.id, id);
          if (!receipt || typeof receipt !== "object") throw new Error("Expected receipt");
          receipts.push(receipt);
        });
      for (const receipt of reverse ? [...receipts].reverse() : receipts) {
        await act(async () => {
          await receipt.undo();
        });
        receipt.dispose?.();
      }
      expect(getSessions()[0].queuedMessages?.map((row) => row.text)).toEqual(["a", "b", "c"]);
    } finally {
      await harness.cleanup();
    }
  },
);

it("holds the queued head while a delegated subagent of the idle parent still runs", () => {
  const parent = {
    ...newSession("claude", "/repo"),
    id: "parent",
    queuedMessages: [{ id: "head", text: "Next step", attachments: [] }],
  } satisfies Session;
  const base = newSession("claude", "/repo");
  const link: DelegationParent = {
    parentSessionId: "parent",
    runId: "run-1",
    kind: "subagent",
    model: "claude:opus",
    startedAt: 1,
  };
  const child = {
    ...base,
    id: "child",
    busy: true,
    modelSettings: { ...base.modelSettings, [DELEGATION_PARENT_KEY]: JSON.stringify(link) },
  } satisfies Session;
  expect(autoSendMode(parent, [parent, child])).toBeUndefined();
  expect(autoSendMode(parent, [parent, { ...child, busy: false }])).toBe("dispatch");
  // A subagent's own notice is that work reporting back: it wakes the parent while siblings run.
  const notified = {
    ...parent,
    queuedMessages: [
      {
        id: "agent_message_1",
        text: "Subagent completion",
        attachments: [],
        author: { kind: "delegation", runId: "run-2", title: "Sibling", reason: "completion" },
      },
      ...parent.queuedMessages,
    ],
  } satisfies Session;
  expect(autoSendMode(notified, [notified, child])).toBe("dispatch");
  // Behind an owner's message the notice keeps its place: the owner chose to wait.
  const ownerFirst = { ...notified, queuedMessages: notified.queuedMessages.toReversed() };
  expect(autoSendMode(ownerFirst, [ownerFirst, child])).toBeUndefined();
});

it("holds automatic sends until history and the interrupted turn are settled", () => {
  const session = {
    ...newSession("claude", "/repo"),
    queuedMessages: [{ id: "head", text: "Next step", attachments: [] }],
  } satisfies Session;
  const loading = { ...session, historyLoading: true };
  const interrupted: Session = {
    ...session,
    blocks: [{ id: "quit", role: "system", notice: "interrupt", text: "Turn interrupted." }],
  };
  expect(autoSendMode(loading, [loading])).toBeUndefined();
  expect(autoSendMode(interrupted, [interrupted])).toBeUndefined();
  expect(autoSendMode(session, [session])).toBe("dispatch");
});

it("returns false from onEditQueuedMessage when delivery is in flight so the dialog stays open", async () => {
  const submit = vi.fn<Submit>(() => true);
  const harness = await queueHarness("paused", false, submit);
  try {
    const rowId = getSessions()[0].queuedMessages![0].id;
    await act(async () => {
      harness.actions.onQueuedMessageEditingChange(harness.id, rowId);
    });
    const progress = beginDeliveryProgress(harness.id, rowId, "claiming");
    try {
      let result: boolean | void = undefined;
      await act(async () => {
        result = harness.actions.onEditQueuedMessage(harness.id, rowId, "Updated", []);
      });
      expect(result).toBe(false);
      expect(getSessions()[0].editingQueuedMessageId).toBe(rowId);
    } finally {
      clearDeliveryProgress(harness.id, progress);
    }
  } finally {
    await harness.cleanup();
  }
});
