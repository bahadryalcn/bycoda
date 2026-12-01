// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { newSession, type Session } from "../../../features/sessions/model/session";

const resume = vi.hoisted(() => vi.fn());
const show = vi.hoisted(() => vi.fn());
vi.mock("../control/resumeAtReset", () => ({ resumeAtReset: resume }));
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

it("shows why a resume failed once, and tries again after a minute", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  resume.mockReset().mockRejectedValue(new Error("Session is busy"));
  show.mockReset();
  const sessions: Session[] = [
    {
      ...newSession("codex", "/shop"),
      usageLimit: { resetsAt: Date.now() - 3_600_000, resumeAtReset: true },
    },
  ];
  const deps = {
    sessions,
    sessionsRef: { current: sessions },
    movingSessionIds: { current: new Set<string>() },
    windowTransferPending: false,
    windowTransferPendingRef: { current: false },
    movingWindows: new Set<string>(),
    onUsageLimitResume: vi.fn(),
  };
  const root = createRoot(document.createElement("div"));
  function Probe() {
    useUsageLimitResume(deps);
    return null;
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(resume).toHaveBeenCalledExactlyOnceWith(sessions[0], deps.onUsageLimitResume);
    expect(show).toHaveBeenCalledOnce();
    expect(show.mock.calls[0][0]).toMatchObject({ message: "Session is busy" });
    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(resume).toHaveBeenCalledTimes(2);
    expect(show).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
