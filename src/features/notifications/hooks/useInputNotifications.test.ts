// @vitest-environment happy-dom
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  probeNotificationPermission,
  saveNotificationsEnabled,
  setNotificationBatchDelay,
  setWindowFocused,
} from "../model/notifications";
import { newSession, type Session } from "../../sessions/model/session";
import { resetAnnouncedRequestsForTests } from "../model/announcedRequests";
import { useInputNotifications } from "./useInputNotifications";

const invoke = vi.hoisted(() =>
  vi.fn(async (command: string) => {
    if (command === "notification_permission") return "granted";
  }),
);
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

function Notifications({
  sessions,
  activeSessionId,
}: {
  sessions: Session[];
  activeSessionId?: string;
}) {
  useInputNotifications(sessions, activeSessionId);
  return null;
}

function approval(requestId: number, text: string): Session["blocks"][number] {
  return {
    id: `approval-${requestId}`,
    role: "approval",
    text,
    approval: { requestId },
  };
}

function question(requestId: number, title: string): Session["pendingQuestion"] {
  return { requestId, title, questions: [] };
}

function banners() {
  return invoke.mock.calls
    .filter(([command]) => command === "show_notification")
    .map(([, args]) => ({ sessionId: args?.sessionId, body: args?.body }));
}

describe("input notification delivery", () => {
  let root: Root;
  let container: HTMLDivElement;
  let session: Session;

  async function render(sessions: Session[], activeSessionId?: string) {
    await act(async () =>
      root.render(
        createElement(
          StrictMode,
          null,
          createElement(Notifications, { sessions, activeSessionId }),
        ),
      ),
    );
    // The batcher delivers on a timer, even with a zero delay.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    });
    invoke.mockClear();
    resetAnnouncedRequestsForTests();
    saveNotificationsEnabled(true);
    setWindowFocused(false);
    setNotificationBatchDelay(0);
    await probeNotificationPermission();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    session = {
      ...newSession("codex", "/repo"),
      id: "first",
      blocks: [{ id: "u", role: "user", text: "go" }],
    };
    // Mount before requests arrive, matching an already-open application.
    await render([session]);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("describes a new approval while an older question is still pending", async () => {
    session = { ...session, pendingQuestion: question(1, "Which source?") };
    await render([session]);
    session = { ...session, blocks: [approval(2, "Read the changelog")] };
    await render([session]);
    expect(banners()).toEqual([
      { sessionId: "first", body: "Which source?" },
      { sessionId: "first", body: "Approve: Read the changelog" },
    ]);
    await render([{ ...session, pendingQuestion: undefined }]);
    expect(banners()).toHaveLength(2);
  });

  it("notifies the next concurrent approval after the first is resolved", async () => {
    session = {
      ...session,
      blocks: [approval(1, "First request"), approval(2, "Second request")],
    };
    await render([session]);
    expect(banners()).toHaveLength(1);
    session = { ...session, blocks: [approval(2, "Second request")] };
    await render([session]);
    expect(banners()).toEqual([
      { sessionId: "first", body: "Approve: First request" },
      { sessionId: "first", body: "Approve: Second request" },
    ]);
    await render([{ ...session, title: "Updated title" }]);
    expect(banners()).toHaveLength(2);
  });

  it("keeps concurrent questions, approvals and sessions with the same request ID distinct", async () => {
    session = {
      ...session,
      blocks: [approval(1, "Read source")],
      pendingQuestion: question(1, "Choose a source"),
    };
    const other = {
      ...session,
      id: "other",
      blocks: [],
      pendingQuestion: question(1, "Choose a branch"),
    };
    await render([session, other]);
    // Two sessions asking in the same burst leave as one coalesced banner.
    expect(banners()).toHaveLength(1);
    await render([{ ...session, blocks: [] }, other]);
    expect(banners()).toHaveLength(2);
    expect(banners()[1]).toEqual({
      sessionId: "first",
      body: "Choose a source",
    });
  });

  it("describes a new question while an approval remains pending", async () => {
    session = { ...session, blocks: [approval(1, "Read source")] };
    await render([session]);
    session = { ...session, pendingQuestion: question(2, "Which branch?") };
    await render([session]);
    expect(banners()).toEqual([
      { sessionId: "first", body: "Approve: Read source" },
      { sessionId: "first", body: "Which branch?" },
    ]);
  });

  it("forgets completed requests and does not replay pending ones on focus changes", async () => {
    session = { ...session, blocks: [approval(1, "Read source")] };
    const sessions = [session];
    await render(sessions, "first");
    await render(sessions, "other");
    expect(banners()).toHaveLength(1);
    // A transcript that is being read again is no answer.
    await render([{ ...session, blocks: [] }]);
    await render(sessions);
    expect(banners()).toHaveLength(1);
    await render([{ ...session, blocks: [{ id: "u", role: "user", text: "go" }] }]);
    await render([{ ...session, blocks: [approval(1, "Read another source")] }]);
    expect(banners()).toEqual([
      { sessionId: "first", body: "Approve: Read source" },
      { sessionId: "first", body: "Approve: Read another source" },
    ]);
  });

  it("announces the same question again after an answer that left the transcript empty", async () => {
    // Request ids restart with the agent's process, so the next one can look the same.
    const asking = { ...session, blocks: [], pendingQuestion: question(1, "Which source?") };
    await render([asking]);
    await render([{ ...asking, pendingQuestion: undefined }]);
    await render([asking]);
    expect(banners()).toHaveLength(2);
    // Read since then, an empty transcript is no answer.
    await render([{ ...session, pendingQuestion: asking.pendingQuestion }]);
    await render([{ ...asking, pendingQuestion: undefined }]);
    await render([asking]);
    expect(banners()).toHaveLength(2);
  });

  it("retains the notification setting and focused-app policy", async () => {
    setWindowFocused(true);
    session = { ...session, blocks: [approval(1, "Visible request")] };
    await render([session], "first");
    expect(banners()).toEqual([]);
    session = {
      ...session,
      pendingQuestion: question(2, "Hidden session question"),
    };
    await render([session], "other");
    expect(banners()).toEqual([]);
    setWindowFocused(false);
    session = { ...session, pendingQuestion: question(3, "Hidden session question") };
    await render([session], "other");
    expect(banners()).toEqual([{ sessionId: "first", body: "Hidden session question" }]);
    saveNotificationsEnabled(false);
    await render([{ ...session, blocks: [approval(3, "Disabled request")] }], "other");
    expect(banners()).toHaveLength(1);
  });
});
