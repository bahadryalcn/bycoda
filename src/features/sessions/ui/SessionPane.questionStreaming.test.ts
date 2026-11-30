// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newSession, type Block, type Session } from "../model/session";
import type { UserQuestionPrompt } from "../model/userQuestion";
import { SessionPane } from "./SessionPane";

const ports = vi.hoisted(() => ({
  invoke: vi.fn(),
  renders: 0,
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
// The card itself is counted, not exercised: its own tests cover what it does.
vi.mock("./QuestionForm", () => ({
  QuestionForm: () => {
    ports.renders++;
    useEffect(() => {
      ports.mounts++;
      return () => {
        ports.unmounts++;
      };
    }, []);
    return createElement("div", { "data-question-form": "" }, "card");
  },
}));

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
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
  );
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
  ports.renders = 0;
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

it("neither remounts nor re-renders the open card while the agent streams", async () => {
  await mount(session({ blocks: blocks("Working") }));
  expect(container.querySelector(".agent-transcript [data-question-form]")).not.toBeNull();
  expect(ports.mounts).toBe(1);
  const rendersAtRest = ports.renders;

  for (const text of ["Working on", "Working on it", "Working on it now, step by step"])
    await mount(session({ blocks: blocks(text) }));

  expect(ports.mounts).toBe(1);
  expect(ports.unmounts).toBe(0);
  expect(ports.renders).toBe(rendersAtRest);
});

it("keeps the card mounted when an older page of history loads above it", async () => {
  await mount(session({ blocks: blocks("Working") }));
  const card = container.querySelector("[data-question-form]");

  await mount(session({ blocks: blocks("Working", 30) }));

  expect(container.querySelector("[data-question-form]")).toBe(card);
  expect(ports.mounts).toBe(1);
  expect(ports.unmounts).toBe(0);
});
