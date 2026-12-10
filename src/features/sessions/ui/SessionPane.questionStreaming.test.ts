// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newSession, type Block, type Session } from "../model/session";
import type { UserQuestionPrompt } from "../model/userQuestion";
import { SessionPane } from "./SessionPane";

const ports = vi.hoisted(() => ({
  invoke: vi.fn(),
  mounts: 0,
  unmounts: 0,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: ports.invoke, isTauri: () => false }));
vi.mock("../../connections/public/localHost", async (original) => ({
  ...(await original<typeof import("../../connections/public/localHost")>()),
  localHostRequest: async (method: string) =>
    method === "composerDrafts.list" ? { drafts: [] } : ports.invoke("session_set_draft"),
}));
vi.mock("../../connections/public/RemoteSession", () => ({
  RemoteSession: ({ render }: { render: (overrides: object) => unknown }) => render({}),
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onFocusChanged: async () => () => {} }),
}));
vi.mock("./ComposerQuestionDock", async (original) => {
  const actual = await original<typeof import("./ComposerQuestionDock")>();
  return {
    ...actual,
    ComposerQuestionDock: (props: Parameters<typeof actual.ComposerQuestionDock>[0]) => {
      useEffect(() => {
        ports.mounts++;
        return () => {
          ports.unmounts++;
        };
      }, []);
      return actual.ComposerQuestionDock(props);
    },
  };
});

let root: Root;
let container: HTMLDivElement;
let id: string;

const question: UserQuestionPrompt = {
  requestId: 5,
  questions: [
    {
      id: "q",
      prompt: "Pick",
      multiSelect: false,
      allowCustom: false,
      options: [{ id: "a", label: "A" }],
    },
  ],
};
const blocks = (assistant: string, older = 0): Block[] => [
  ...Array.from({ length: older }, (_, index): Block => ({
    id: `old-${index}`,
    role: "assistant",
    text: `older ${index}`,
  })),
  { id: "u1", role: "user", text: "Go" },
  { id: "a1", role: "assistant", text: assistant },
];

async function mount(current: Session) {
  const noop = () => {};
  await act(async () =>
    root.render(
      createElement(SessionPane, {
        session: current,
        visible: true,
        focused: false,
        inSplit: false,
        composerFocused: false,
        recents: [],
        onFocus: noop,
        onClose: noop,
        onCwdChange: noop,
        onBranchChange: noop,
        onModelChange: noop,
        onModelSettingsChange: noop,
        onRuntimeModeChange: noop,
        onWorkspaceModeChange: noop,
        onWorktreeBaseChange: noop,
        onSubmit: noop,
        onSaveDraft: noop,
        onRemoveDraft: noop,
        onStop: noop,
        onCompactContext: () => false,
        onPlaceSessionInFolder: noop,
        onDeleteQueuedMessage: noop,
        onEditQueuedMessage: noop,
        onQueuedMessageEditingChange: noop,
        onSteerQueuedMessage: noop,
        onResumeQueue: noop,
        onUsageLimitResumeAtReset: noop,
        onUsageLimitDismiss: noop,
        onApproval: noop,
        onQuestionReply: noop,
        onOpenFile: noop,
        onOpenDiff: noop,
        onOpenPlan: noop,
        onBuildPlan: noop,
        onNewTerminal: noop,
      }),
    ),
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
  ports.invoke.mockReset().mockResolvedValue([]);
  ports.mounts = 0;
  ports.unmounts = 0;
  localStorage.clear();
  id = `question-stream-${crypto.randomUUID()}`;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const session = (over: Partial<Session>): Session => ({
  ...newSession("codex", "/fixture", ""),
  id,
  busy: true,
  pendingQuestion: question,
  ...over,
});

it("keeps the docked question mounted while the agent streams", async () => {
  await mount(session({ blocks: blocks("Working") }));
  expect(
    container.querySelector("[data-composer-box] [data-composer-question-dock]"),
  ).not.toBeNull();
  expect(ports.mounts).toBe(1);

  for (const text of ["Working on", "Working on it", "Working on it now, step by step"])
    await mount(session({ blocks: blocks(text) }));

  expect(ports.mounts).toBe(1);
  expect(ports.unmounts).toBe(0);
});

it("keeps the docked question mounted when an older page of history loads above it", async () => {
  await mount(session({ blocks: blocks("Working") }));
  const dock = container.querySelector("[data-composer-question-dock]");

  await mount(session({ blocks: blocks("Working", 30) }));

  expect(container.querySelector("[data-composer-question-dock]")).toBe(dock);
  expect(ports.mounts).toBe(1);
  expect(ports.unmounts).toBe(0);
});
