// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearComposerDraft, composerDraftOf, setComposerDraft } from "../model/draftCache";
import { newSession, type Block, type Session } from "../model/session";
import { SessionPane } from "./SessionPane";

const ports = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: ports.invoke, isTauri: () => false }));
vi.mock("../../connections/public/localHost", async (original) => ({
  ...(await original<typeof import("../../connections/public/localHost")>()),
  localHostRequest: async (method: string) =>
    method === "composerDrafts.list" ? { drafts: [] } : ports.invoke("session_set_draft"),
}));
vi.mock("../data/composerDraftStore", async (original) => ({
  ...(await original<typeof import("../data/composerDraftStore")>()),
  composerDraftsLoaded: () => true,
  subscribeComposerDraftLoadState: () => () => {},
}));
vi.mock("./LatestTurnAccessory", () => ({ LatestTurnAccessory: () => null }));
// A Host-backed chat: that is every chat of the app.
vi.mock("../../connections/public/RemoteSession", () => ({
  RemoteSession: ({ render }: { render: (overrides: object) => unknown }) =>
    render({ remoteSession: true }),
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onFocusChanged: async () => () => {} }),
}));

type SubmitMessage = ComponentProps<typeof SessionPane>["onSubmit"];

let root: Root;
let container: HTMLDivElement;
let id: string;

const BLOCKS: Block[] = [
  { id: "u1", role: "user", text: "Plan the shop" },
  { id: "a1", role: "assistant", text: "Working on it" },
];
const steer: Block = {
  id: "steer",
  role: "user",
  text: "Use the blue theme",
  draft: true,
  followUpDelivery: "pending",
  continuationOf: "u1",
};
const saved: Block = { id: "saved", role: "user", text: "Look at this later", draft: true };

const session = (blocks: Block[], over: Partial<Session> = {}): Session => ({
  ...newSession("codex", "/fixture", ""),
  id,
  blocks,
  ...over,
});

/** With the state that RemoteSession adds in the app. */
type PaneProps = Partial<ComponentProps<typeof SessionPane>> & {
  remoteSessionLoading?: boolean;
  remoteHistoryLoading?: boolean;
  sendingLabel?: string;
};

async function mount(current: Session, extra: PaneProps = {}) {
  const noop = () => {};
  await act(async () =>
    root.render(
      createElement(SessionPane, {
        session: current,
        visible: true,
        focused: true,
        inSplit: false,
        composerFocused: true,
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
        ...extra,
      }),
    ),
  );
}

const field = () =>
  container.querySelector<HTMLTextAreaElement>("[data-composer-box] textarea:not([aria-hidden])")!;
const text = () => container.textContent ?? "";
const named = (name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => (button.getAttribute("aria-label") ?? button.textContent?.trim()) === name,
  );
const typeText = (value: string) =>
  act(async () => {
    const input = field();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      value,
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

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
  localStorage.clear();
  id = `composer-visible-${crypto.randomUUID()}`;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  clearComposerDraft(id);
  container.remove();
  vi.unstubAllGlobals();
});

it.each(["pending", "uncertain"] as const)(
  "keeps the message box, its text and its focus while a steer is %s",
  async (followUpDelivery) => {
    await mount(session(BLOCKS, { busy: true }));
    const input = field();
    input.focus();
    await typeText("the next message");
    await mount(session([...BLOCKS, { ...steer, followUpDelivery }], { busy: true }));
    expect(field()).toBe(input);
    expect(field().value).toBe("the next message");
    expect(document.activeElement).toBe(input);
    expect(text()).toContain("Use the blue theme");
    expect(text()).not.toMatch(/Remove draft|Send draft/);
    // Delivered: still the same box.
    await mount(
      session([...BLOCKS, { ...steer, draft: undefined, followUpDelivery: undefined }], {
        busy: true,
      }),
    );
    expect(field()).toBe(input);
  },
);

it("keeps the message box beside an agent's draft", async () => {
  await mount(session([...BLOCKS, { ...saved, agentText: true }]));
  expect(field()).not.toBeNull();
  expect(field().value).toBe("");
  expect(text()).toContain("Send draft");
});

it("puts a saved draft into the message box and sends it from there", async () => {
  const onSubmit = vi.fn<SubmitMessage>(() => true);
  await mount(session([...BLOCKS, saved]), { onSubmit });
  expect(field().value).toBe("Look at this later");
  expect(text()).not.toMatch(/Remove draft|Send draft|Edit draft/);
  expect(container.querySelector('[data-draft="true"]')).toBeNull();
  await act(async () => named("Send")!.click());
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
    id,
    "Look at this later",
    [],
    expect.objectContaining({ draftBlockId: "saved" }),
  );
});

it("puts a draft saved while the pane is open back into the mounted message box", async () => {
  await mount(session(BLOCKS));
  const input = field();
  input.blur();
  await mount(session([...BLOCKS, saved]));
  expect(field()).toBe(input);
  // The owner may be typing somewhere else.
  expect(document.activeElement).not.toBe(input);
  expect(field().value).toBe("Look at this later");
});

it("keeps newer text and the saved draft, and takes the draft once the box is empty", async () => {
  setComposerDraft(id, "newer text");
  await mount(session([...BLOCKS, saved]));
  expect(field().value).toBe("newer text");
  expect(text()).toContain("Look at this later");
  expect(text()).not.toMatch(/Remove draft|Send draft/);
  await typeText("");
  expect(field().value).toBe("Look at this later");
  expect(composerDraftOf(id).sourceDraftId).toBe("saved");
});

it("keeps the text typed after a first message that is taken back", async () => {
  await mount(session([]));
  await mount(session([{ id: "first", role: "user", text: "First" }], { busy: true }));
  await typeText("typed meanwhile");
  await mount(session([]));
  expect(field().value).toBe("typed meanwhile");
});

it("keeps the message box while the conversation loads and while earlier messages load", async () => {
  await mount(session([]), { remoteSessionLoading: true });
  expect(field()).not.toBeNull();
  await mount(session(BLOCKS, { historyLoading: true }), { remoteHistoryLoading: true });
  expect(field()).not.toBeNull();
});

it("shows the sent message when the reader was at a page of older messages", async () => {
  const turns = Array.from({ length: 100 }, (_, index): Block[] => [
    { id: `u-${index}`, role: "user", text: `Question ${index}` },
    { id: `a-${index}`, role: "assistant", text: `Answer ${index}` },
  ]).flat();
  let blocks = turns;
  const onSubmit = vi.fn<SubmitMessage>(() => {
    blocks = [...turns, { id: "sent", role: "user", text: "The newest message" }];
    return true;
  });
  await mount(session(blocks), { onSubmit });
  const scroller = container.querySelector<HTMLElement>(".agent-transcript")!;
  // Scrolling up loads older turns until the newest ones are outside the window.
  for (let page = 0; page < 4; page++)
    await act(async () => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
    });
  expect(text()).toContain("Load newer messages");
  const input = field();
  await typeText("The newest message");
  await act(async () => named("Send")!.click());
  expect(onSubmit).toHaveBeenCalledTimes(1);
  await mount(session(blocks, { busy: true }), { onSubmit });
  expect(text()).not.toContain("Load newer messages");
  expect(text()).not.toContain("Jump to latest");
  expect(container.querySelector('[data-transcript-turn="sent"]')).not.toBeNull();
  expect(field()).toBe(input);
});

it("shows a send in progress on the Send button and keeps Stop", async () => {
  await mount(session(BLOCKS, { busy: true }), { sendingLabel: "Sending…" });
  expect(named("Sending…")?.getAttribute("aria-busy")).toBe("true");
  expect(named("Stop")).toBeDefined();
});
