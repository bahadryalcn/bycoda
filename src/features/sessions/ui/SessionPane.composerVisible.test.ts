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
vi.mock("./SessionReview", async (original) => ({
  ...(await original<typeof import("./SessionReview")>()),
  SessionReview: () => null,
}));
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
  draftUnconfirmed?: boolean;
  fileEnvironmentId?: string;
  remoteFeatures?: { attachments: boolean; plan: boolean; draft: boolean; agentText: boolean };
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

it("keeps the whole chat as the file target when the first message docks the composer", async () => {
  for (const blocks of [[], BLOCKS]) {
    await mount(session(blocks), {
      remoteFeatures: { attachments: true, plan: true, draft: true, agentText: true },
    });
    const pane = field().closest<HTMLElement>("[data-session-drop]")!;
    expect(pane.dataset.externalDropOwner).toBe("chat");
    const over = new Event("dragover", { bubbles: true, cancelable: true });
    Object.defineProperty(over, "dataTransfer", { value: { types: ["Files"], files: [] } });
    pane.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    expect(pane.dataset.dropIndicator).toBe("inside");
    window.dispatchEvent(new Event("dragend"));
  }
});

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

it.each(["at once", "late"])("still holds the draft after a Send refused %s", async (when) => {
  let reject: (() => boolean | void) | undefined;
  const onSubmit = vi.fn<SubmitMessage>((_id, _text, _files, options) => {
    reject = options?.onSendRejected;
    return when === "late";
  });
  await mount(session([...BLOCKS, saved]), { onSubmit });
  await typeText("Look at this now");
  await act(async () => named("Send")!.click());
  if (when === "late") await act(async () => void reject!());
  expect(field().value).toBe("Look at this now");
  expect(container.querySelector('[data-draft="true"]')).toBeNull();
  await act(async () => named("Send")!.click());
  expect(onSubmit.mock.calls[1]?.[3]).toMatchObject({ draftBlockId: "saved" });
});

it("runs a shell command without sending the draft the box was tied to", async () => {
  const onSubmit = vi.fn<SubmitMessage>(() => true);
  const onRemoveDraft = vi.fn();
  await mount(session([...BLOCKS, saved]), { onSubmit, onRemoveDraft });
  await typeText("");
  await typeText("!ls");
  await act(async () => named("Send")!.click());
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onSubmit.mock.calls[0]?.[1]).toBe("!ls");
  expect(onSubmit.mock.calls[0]?.[3]).toMatchObject({ shell: true });
  expect(onSubmit.mock.calls[0]?.[3]).not.toHaveProperty("draftBlockId");
  // It is still saved, and nothing removes it later. An ordinary message leaves it alone too.
  await typeText("another message");
  await act(async () => named("Send")!.click());
  expect(onSubmit.mock.calls[1]?.[1]).toBe("another message");
  expect(onSubmit.mock.calls[1]?.[3]).not.toHaveProperty("draftBlockId");
  await mount(session([...BLOCKS, saved]), { onSubmit, onRemoveDraft });
  expect(onRemoveDraft).not.toHaveBeenCalled();
});

it("marks a draft's files as the Host's, which sends neither their path nor their bytes", async () => {
  const files = [
    { id: "file", name: "note.txt", kind: "file" as const, mimeType: "text/plain", size: 5 },
    // A block loaded whole has the path on the Host's computer, which must not be read here.
    {
      id: "whole",
      name: "plan.txt",
      kind: "file" as const,
      mimeType: "text/plain",
      size: 5,
      path: "/host/attachments/whole",
    },
  ];
  const onSubmit = vi.fn<SubmitMessage>(() => true);
  await mount(session([...BLOCKS, { ...saved, attachments: files }]), {
    onSubmit,
    fileEnvironmentId: "shop-host",
  });
  await act(async () => named("Send")!.click());
  expect(onSubmit.mock.calls[0]?.[2]).toMatchObject([
    { id: "file", hostEnvironmentId: "shop-host" },
    { id: "whole", hostEnvironmentId: "shop-host" },
  ]);
  expect(onSubmit.mock.calls[0]?.[2][1]).not.toHaveProperty("path");
});

const cut: Block = {
  ...saved,
  text: "The start of a long draft…",
  remoteContent: { revision: 4, bytes: 90_000 },
};

it("loads a cut draft first, and only then puts the whole one into the message box", async () => {
  const onLoadRemoteBlock = vi.fn(async () => {});
  await mount(session([...BLOCKS, cut]), { onLoadRemoteBlock });
  expect(onLoadRemoteBlock).toHaveBeenCalledWith("saved", 4);
  expect(field().value).toBe("");
  expect(text()).toContain("The start of a long draft…");
  expect(composerDraftOf(id).text).toBe("");
  const loads = onLoadRemoteBlock.mock.calls.length;
  await mount(session([...BLOCKS, { ...saved, text: "The whole long draft" }]), {
    onLoadRemoteBlock,
  });
  expect(field().value).toBe("The whole long draft");
  expect(onLoadRemoteBlock).toHaveBeenCalledTimes(loads);
});

it("keeps a cut draft in the chat when it cannot be loaded", async () => {
  const onLoadRemoteBlock = vi.fn(async () => {
    throw new Error("Host unreachable");
  });
  await mount(session([...BLOCKS, cut]), { onLoadRemoteBlock });
  expect(field().value).toBe("");
  expect(text()).toContain("The start of a long draft…");
});

it("loads a cut message in doubt before it is removed and put into the message box", async () => {
  const doubt = { ...cut, followUpDelivery: "uncertain" as const };
  const onLoadRemoteBlock = vi.fn(async () => {});
  const onRemoveDraft = vi.fn(() => true);
  await mount(session([...BLOCKS, doubt]), { onLoadRemoteBlock, onRemoveDraft });
  // The chat loads the shown message by itself; the click must still wait for its whole text.
  await act(async () => named("Put in message box")!.click());
  expect(onLoadRemoteBlock).toHaveBeenCalledWith("saved", 4);
  expect(onRemoveDraft).not.toHaveBeenCalled();
  expect(field().value).toBe("");
  await mount(
    session([...BLOCKS, { ...doubt, text: "The whole message", remoteContent: undefined }]),
    { onLoadRemoteBlock, onRemoveDraft },
  );
  expect(onRemoveDraft).toHaveBeenCalledExactlyOnceWith(id, "saved");
  expect(field().value).toBe("The whole message");
});

it("does not put a draft into the message box before the Host has it", async () => {
  await mount(session([...BLOCKS, saved]), { draftUnconfirmed: true });
  expect(field().value).toBe("");
  expect(text()).toContain("Look at this later");
  await mount(session([...BLOCKS, saved]));
  expect(field().value).toBe("Look at this later");
});

it.each(["/clear", "/operator Sort the shop"])(
  "does not name the draft with %s typed over it",
  async (command) => {
    const onSubmit = vi.fn<SubmitMessage>(() => true);
    await mount(session([...BLOCKS, saved]), { onSubmit });
    await typeText(command);
    await act(async () => named("Send")!.click());
    for (const call of onSubmit.mock.calls) expect(call[3]).not.toHaveProperty("draftBlockId");
  },
);

it("shows a draft the box no longer holds, and puts it back or removes it from there", async () => {
  const onRemoveDraft = vi.fn(() => true);
  await mount(session([...BLOCKS, saved]), { onRemoveDraft });
  await typeText("");
  expect(text()).toContain("Look at this later");
  expect(text()).not.toContain("Send draft");
  await act(async () => named("Put in message box")!.click());
  expect(field().value).toBe("Look at this later");
  expect(onRemoveDraft).not.toHaveBeenCalled();
  expect(container.querySelector('[data-draft="true"]')).toBeNull();
  await typeText("");
  await act(async () => named("Remove draft")!.click());
  expect(onRemoveDraft).toHaveBeenCalledExactlyOnceWith(id, "saved");
});

it("sends an agent's cut draft only once its whole text is here", async () => {
  const agent = { ...cut, agentText: true as const };
  const onSubmit = vi.fn<SubmitMessage>(() => true);
  const onLoadRemoteBlock = vi.fn(async () => {});
  await mount(session([...BLOCKS, agent]), { onSubmit, onLoadRemoteBlock });
  await act(async () => named("Send draft")!.click());
  expect(onLoadRemoteBlock).toHaveBeenCalledWith("saved", 4);
  expect(onSubmit).not.toHaveBeenCalled();
  await mount(
    session([...BLOCKS, { ...agent, text: "The whole agent draft", remoteContent: undefined }]),
    { onSubmit, onLoadRemoteBlock },
  );
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
    id,
    "The whole agent draft",
    [],
    expect.objectContaining({ draftBlockId: "saved" }),
  );
});

it.each(["the owner's", "an agent's"])(
  "retries %s failed turn without the draft in the box",
  async (author) => {
    const file = (id: string) => ({
      id,
      name: `${id}.txt`,
      kind: "file" as const,
      mimeType: "text/plain",
      size: 5,
    });
    const onSubmit = vi.fn<SubmitMessage>(() => true);
    const onRemoveDraft = vi.fn();
    const draft: Block = { ...saved, attachments: [file("draft")] };
    const failed: Block[] = [
      {
        id: "u1",
        role: "user",
        text: "Plan the shop",
        attachments: [file("turn")],
        ...(author === "an agent's" ? { agentText: true as const } : {}),
      },
      { id: "e1", role: "system", notice: "error", text: "The provider failed" },
    ];
    await mount(session([...failed, draft]), {
      onSubmit,
      onRemoveDraft,
      remoteFeatures: { attachments: true, plan: true, draft: true, agentText: true },
    });
    expect(field().value).toBe("Look at this later");
    await act(async () => named("Retry")!.click());
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const [, text, files, options] = onSubmit.mock.calls[0]!;
    expect(text).toBe("Plan the shop");
    expect(files.map((entry) => entry.id)).toEqual(["turn"]);
    expect(options).not.toHaveProperty("draftBlockId");
    expect("agentText" in options!).toBe(author === "an agent's");
    expect(onRemoveDraft).not.toHaveBeenCalled();
    expect(field().value).toBe("Look at this later");
    expect(composerDraftOf(id)).toMatchObject({
      sourceDraftId: "saved",
      sourceDraftDigest: expect.any(String),
      attachments: [{ id: "draft" }],
    });
  },
);

it("leaves a saved draft alone when its text goes out as a steer", async () => {
  const onSubmit = vi.fn<SubmitMessage>(() => true);
  const onRemoveDraft = vi.fn(() => true);
  await mount(session([...BLOCKS, saved]), { onSubmit, onRemoveDraft });
  expect(field().value).toBe("Look at this later");
  // Another device starts a turn, and the owner steers it with the text in the box.
  await mount(session([...BLOCKS, saved], { busy: true }), { onSubmit, onRemoveDraft });
  await act(async () => (named("Send") ?? named("Queue message"))!.click());
  expect(onSubmit.mock.calls[0]?.[1]).toBe("Look at this later");
  expect(onSubmit.mock.calls[0]?.[3]).not.toHaveProperty("draftBlockId");
  expect(onRemoveDraft).not.toHaveBeenCalled();
  await mount(session([...BLOCKS, saved]), { onSubmit, onRemoveDraft });
  expect(onRemoveDraft).not.toHaveBeenCalled();
  // The box does not offer the sent text again by itself.
  expect(field().value).toBe("");
  expect(named("Remove draft")).toBeDefined();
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
  expect(text()).not.toContain("Send draft");
  await typeText("");
  expect(field().value).toBe("Look at this later");
  expect(text()).not.toMatch(/Remove draft|Send draft/);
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
  // Each earlier page mounts after the loading state paints, two frames later.
  const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  for (let page = 0; page < 4; page++)
    await act(async () => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
      await nextFrame();
      await nextFrame();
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

it("keeps the centered empty-session workbench in a split pane", async () => {
  await mount(session([]), { inSplit: true });
  expect(container.querySelector(".bycoda-entry-workbench")).not.toBeNull();
  expect(container.querySelector(".bycoda-entry-composer [data-composer]")).not.toBeNull();
  expect(container.querySelector("[data-session-body] > [data-session-composer]")).toBeNull();
});

it("restores --transcript-dock-clearance when a hidden session becomes visible and ignores 0px hidden measurements", async () => {
  let dockHeight = 0;
  const origRect = HTMLElement.prototype.getBoundingClientRect;
  const rectSpy = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute("data-session-composer")) {
        return new DOMRect(0, 600, 720, dockHeight);
      }
      return origRect.call(this);
    });
  try {
    // Mounted while hidden (e.g. background tab): dock measures 0.
    await mount(session(BLOCKS), { visible: false });
    const scope = container.querySelector<HTMLElement>("[data-session-body] > div")!;
    expect(scope.style.getPropertyValue("--transcript-dock-clearance")).not.toBe("0px");

    // Switching to the tab: dock now has real height 168px.
    dockHeight = 168;
    await mount(session(BLOCKS), { visible: true });
    expect(scope.style.getPropertyValue("--transcript-dock-clearance")).toBe("168px");

    // Hiding the tab again (dock reports 0) must not clobber clearance to 0px.
    dockHeight = 0;
    await mount(session(BLOCKS), { visible: false });
    expect(scope.style.getPropertyValue("--transcript-dock-clearance")).toBe("168px");
  } finally {
    rectSpy.mockRestore();
  }
});
