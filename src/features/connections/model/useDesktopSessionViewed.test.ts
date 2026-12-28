// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWindowFocused } from "../../notifications/model/notifications";
import { resetHostReadStateForTests, viewedRevisions } from "./hostReadState";
import type { HostSession } from "./protocol";
import { useDesktopSessionViewed } from "./useDesktopSessionViewed";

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
    resetHostReadStateForTests();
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

  it("sends nothing the Host must refuse while a turn writes, and acknowledges its end", async () => {
    await render({ visible: true, snapshot: session({ status: "running", revision: 4 }) });
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    await render({ visible: true, snapshot: session({ status: "running", revision: 5 }) });
    await render({ visible: false, snapshot: session({ status: "running", revision: 5 }) });
    expect(request).not.toHaveBeenCalled();

    await render({ visible: true, snapshot: session({ status: "running", revision: 6 }) });
    await render({ visible: true, snapshot: session({ revision: 7 }) });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[1]).toMatchObject({ unread: false, expectedRevision: 7 });
  });

  it("acknowledges a running turn that asks, which writes nothing meanwhile", async () => {
    const asking = session({ status: "running" });
    asking.session = {
      ...asking.session,
      pendingQuestion: { requestId: 1, title: "Which colour?", questions: [] },
    };
    await render({ visible: true, snapshot: asking });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("tells the newest view once the one in flight is answered, unless the session was left", async () => {
    let answer!: (value: unknown) => void;
    const hold = () =>
      request.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)) as Promise<unknown>);
    const settle = () => act(async () => void vi.advanceTimersByTime(500));
    hold();
    await render({ visible: true, snapshot: session({ revision: 4 }) });
    await settle();
    await render({ visible: true, snapshot: session({ revision: 5 }) });
    await settle();
    expect(request).toHaveBeenCalledTimes(1);
    const answerFirst = answer;
    hold();
    await act(async () => answerFirst({}));
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]?.[1]).toMatchObject({ expectedRevision: 5 });

    await render({ visible: true, snapshot: session({ revision: 6 }) });
    await settle();
    await render({ visible: false, snapshot: session({ revision: 6 }) });
    await act(async () => answer({}));
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("counts the session as viewed until the Host refuses", async () => {
    let refuse!: (reason: Error) => void;
    request.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    await render({ visible: true, snapshot: session() });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(viewedRevisions().get("session-1")).toBe(4);
    await act(async () => refuse(new Error("Session changed")));
    expect(viewedRevisions().has("session-1")).toBe(false);
  });
});
