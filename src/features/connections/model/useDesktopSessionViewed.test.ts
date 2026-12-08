// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWindowFocused } from "../../notifications/model/notifications";
import type { HostSession } from "./protocol";
import { DESKTOP_RUNNING_ACK_MS, useDesktopSessionViewed } from "./useDesktopSessionViewed";

const session = (patch: Partial<HostSession> = {}): HostSession =>
  ({
    projectId: "project-1",
    revision: 4,
    status: "idle",
    updatedAt: 1000,
    unread: true,
    authorityGeneration: 2,
    session: { id: "session-1", title: "Review", blocks: [] },
    ...patch,
  }) as HostSession;

function Harness({
  visible,
  online = true,
  snapshot,
  request,
}: {
  visible: boolean;
  online?: boolean;
  snapshot?: HostSession;
  request: (method: string, params: Record<string, unknown>) => Promise<unknown>;
}) {
  useDesktopSessionViewed({ visible, online, snapshot, request });
  return null;
}

describe("useDesktopSessionViewed", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let request: ReturnType<
    typeof vi.fn<(method: string, params: Record<string, unknown>) => Promise<unknown>>
  >;

  const render = async (props: { visible: boolean; online?: boolean; snapshot?: HostSession }) => {
    await act(async () => {
      root.render(h(Harness, { ...props, request }));
    });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    setWindowFocused(true);
    request = vi.fn().mockResolvedValue({});
    container = document.createElement("div");
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("acknowledges unread sessions after settle when visible in the focused window", async () => {
    await render({ visible: true, snapshot: session() });
    expect(request).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("sessions.update", {
      projectId: "project-1",
      sessionId: "session-1",
      unread: false,
      expectedRevision: 4,
      authorityGeneration: 2,
    });
  });

  it("waits until the desktop window gains focus before clearing unread", async () => {
    setWindowFocused(false);
    await render({ visible: true, snapshot: session() });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(request).not.toHaveBeenCalled();

    await act(async () => {
      setWindowFocused(true);
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("preserves a manual forceUnread set while already open until reopened", async () => {
    await render({ visible: true, snapshot: session({ unread: false, revision: 4 }) });
    await render({
      visible: true,
      snapshot: session({ unread: true, forceUnread: true, revision: 5 }),
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(request).not.toHaveBeenCalled();

    await render({
      visible: false,
      snapshot: session({ unread: true, forceUnread: true, revision: 5 }),
    });
    await render({
      visible: true,
      snapshot: session({ unread: true, forceUnread: true, revision: 5 }),
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenLastCalledWith("sessions.update", {
      projectId: "project-1",
      sessionId: "session-1",
      unread: false,
      expectedRevision: 5,
      authorityGeneration: 2,
    });
  });

  it("throttles running acknowledgements and flushes when leaving the tab", async () => {
    await render({ visible: true, snapshot: session({ status: "running", revision: 4 }) });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(request).toHaveBeenCalledTimes(1);

    await render({ visible: true, snapshot: session({ status: "running", revision: 5 }) });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(request).toHaveBeenCalledTimes(1);

    await render({ visible: false, snapshot: session({ status: "running", revision: 5 }) });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith("sessions.update", {
      projectId: "project-1",
      sessionId: "session-1",
      unread: false,
      expectedRevision: 5,
      authorityGeneration: 2,
    });
    expect(DESKTOP_RUNNING_ACK_MS).toBe(30_000);
  });
});
