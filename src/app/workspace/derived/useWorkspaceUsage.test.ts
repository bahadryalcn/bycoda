// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  newSession,
  type Session,
  type UsageLimit,
} from "../../../features/sessions/model/session";
import { resetSessionsStore, sessionsRef } from "../../../features/sessions/model/sessionsStore";

const { resume, find, show, ResumeWaitsError } = vi.hoisted(() => ({
  resume: vi.fn(),
  find: vi.fn(),
  show: vi.fn(),
  ResumeWaitsError: class extends Error {},
}));
vi.mock("../control/resumeAtReset", () => ({ resumeAtReset: resume, ResumeWaitsError }));
vi.mock("../control/resetTimes", () => ({ findResetTime: find }));
vi.mock("../../../shared/ui/ToastRegion", async (original) => ({
  ...(await original<typeof import("../../../shared/ui/ToastRegion")>()),
  toast: { show },
}));

import { useUsageLimitResume } from "./useWorkspaceUsage";

it("retains reset timers across unrelated stream updates and reacts to reset changes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const limited: Session = {
    ...newSession("codex", "/fixture"),
    usageLimit: { resetsAt: Date.now() + 60_000, resumeAtReset: true },
  };
  const ordinary = newSession("codex", "/fixture");
  const sessionsRef = { current: [limited, ordinary] };
  const deps = {
    sessionsRef,
    movingSessionIds: { current: new Set<string>() },
    windowTransferPending: false,
    windowTransferPendingRef: { current: false },
    movingWindows: new Set<string>(),
    onUsageLimitResume: vi.fn(),
  };
  const container = document.createElement("div");
  const root = createRoot(container);
  function Probe({ sessions }: { sessions: Session[] }) {
    sessionsRef.current = sessions;
    useUsageLimitResume({ ...deps, sessions });
    return null;
  }
  const clear = vi.spyOn(window, "clearTimeout");
  try {
    await act(async () => root.render(createElement(Probe, { sessions: [limited, ordinary] })));
    clear.mockClear();
    await act(async () =>
      root.render(
        createElement(Probe, {
          sessions: [
            { ...limited, blocks: [...limited.blocks] },
            { ...ordinary, title: "stream update" },
          ],
        }),
      ),
    );
    expect(clear).not.toHaveBeenCalled();
    await act(async () =>
      root.render(
        createElement(Probe, {
          sessions: [
            { ...limited, usageLimit: { ...limited.usageLimit, resetsAt: Date.now() + 90_000 } },
            ordinary,
          ],
        }),
      ),
    );
    expect(clear).toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

const MINUTE = 60_000;
const STEP = 20_000;

/** Runs the timers for one chat. `render` shows a new copy of it, as every Host snapshot does. */
async function withChat(
  usageLimit: UsageLimit,
  check: (tools: {
    chat: Session;
    render: (usageLimit: UsageLimit | undefined) => Promise<void>;
    wait: (ms: number) => Promise<void>;
  }) => Promise<void>,
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  for (const mock of [resume, find, show]) mock.mockReset();
  const chat: Session = { ...newSession("codex", "/shop"), usageLimit };
  resetSessionsStore([chat]);
  const deps = {
    sessionsRef,
    movingSessionIds: { current: new Set<string>() },
    windowTransferPending: false,
    windowTransferPendingRef: { current: false },
    movingWindows: new Set<string>(),
  };
  const root = createRoot(document.createElement("div"));
  function Probe({ sessions }: { sessions: Session[] }) {
    useUsageLimitResume({ ...deps, sessions });
    return null;
  }
  const render = async (limit: UsageLimit | undefined) => {
    resetSessionsStore([{ ...chat, usageLimit: limit }]);
    await act(async () => root.render(createElement(Probe, { sessions: sessionsRef.current })));
  };
  // React applies the updates when `act` ends, so a long wait needs many short ones.
  const wait = async (ms: number) => {
    for (let left = ms; left > 0; left -= STEP)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(Math.min(left, STEP));
      });
  };
  try {
    await check({ chat, render, wait });
  } finally {
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
}

const due = (): UsageLimit => ({ resetsAt: Date.now() - 60 * MINUTE, resumeAtReset: true });

it("limits the retries, also when the Host's copies replace the limit, and says when it stops", async () => {
  const limit = due();
  await withChat(limit, async ({ chat, render, wait }) => {
    resume.mockRejectedValue(new Error("Session is busy"));
    await render(limit);
    await wait(1_000);
    expect(resume).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: chat.id }));
    expect(show).toHaveBeenCalledOnce();
    expect(show.mock.calls[0][0]).toMatchObject({ message: "Session is busy" });
    await render({ ...limit });
    await wait(1_000);
    expect(resume).toHaveBeenCalledOnce();
    await wait(2 * MINUTE);
    expect(resume).toHaveBeenCalledTimes(2);
    expect(show).toHaveBeenCalledOnce();

    for (let hour = 0; hour < 5; hour++) {
      await render({ ...limit });
      await wait(60 * MINUTE);
    }
    expect(resume).toHaveBeenCalledTimes(7);
    expect(show).toHaveBeenCalledTimes(2);
    expect(show.mock.calls[1][0]).toMatchObject({
      message: expect.stringContaining("Automatic resume has stopped"),
      detail: "Session is busy",
      durationMs: null,
    });

    // Turning it off and on again is the owner's way to start over.
    await render({ ...limit, resumeAtReset: false });
    await render({ ...limit });
    await wait(1_000);
    expect(resume).toHaveBeenCalledTimes(8);
  });
});

it("waits without a notice or a limit while the owner's own message goes first", async () => {
  const limit = due();
  await withChat(limit, async ({ render, wait }) => {
    resume.mockRejectedValue(new ResumeWaitsError());
    await render(limit);
    await wait(15 * MINUTE);
    expect(resume.mock.calls.length).toBeGreaterThan(7);
    expect(resume.mock.calls.length).toBeLessThanOrEqual(16);
    expect(show).not.toHaveBeenCalled();
  });
});

it("keeps asking for an unknown reset time a limited number of times, and says what to do", async () => {
  await withChat({ resumeAtReset: true }, async ({ render, wait }) => {
    find.mockResolvedValue(undefined);
    await render({ resumeAtReset: true });
    await wait(1_000);
    expect(find).toHaveBeenCalledOnce();
    expect(show).not.toHaveBeenCalled();
    await wait(2 * MINUTE);
    expect(find).toHaveBeenCalledTimes(2);
    expect(show).toHaveBeenCalledOnce();
    expect(show.mock.calls[0][0]).toMatchObject({
      message: expect.stringContaining("Its reset time is unknown."),
      durationMs: null,
    });
    await wait(5 * 60 * MINUTE);
    expect(find).toHaveBeenCalledTimes(7);
    expect(show).toHaveBeenCalledOnce();
    expect(resume).not.toHaveBeenCalled();
  });
});

it("sets a found time only on the limit it looked up", async () => {
  const limit: UsageLimit = { resumeAtReset: true };
  await withChat(limit, async ({ render, wait }) => {
    const answers: ((resetsAt: number) => void)[] = [];
    find.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    await render(limit);
    const newer: UsageLimit = { resumeAtReset: true };
    await render(newer);
    expect(answers).toHaveLength(1);
    answers[0]!(5);
    await wait(1);
    expect(sessionsRef.current[0].usageLimit).toBe(newer);
    expect(answers).toHaveLength(2);
    answers[1]!(7);
    await wait(1);
    expect(sessionsRef.current[0].usageLimit).toEqual({ resumeAtReset: true, resetsAt: 7 });
  });
});

it("looks up no reset time for a limit that is not armed", async () => {
  await withChat({}, async ({ render, wait }) => {
    await render({});
    await wait(MINUTE);
    expect(find).not.toHaveBeenCalled();
  });
});
