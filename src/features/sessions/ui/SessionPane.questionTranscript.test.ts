// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discardQuestionDraft } from "../model/questionDrafts";
import { newSession, type Block, type Session } from "../model/session";
import type { UserQuestionPrompt } from "../model/userQuestion";
import { SessionPane } from "./SessionPane";

const ports = vi.hoisted(() => ({ invoke: vi.fn() }));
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

let root: Root;
let container: HTMLDivElement;
let id: string;

const BLOCKS: Block[] = [
  { id: "u1", role: "user", text: "Plan the change" },
  { id: "a1", role: "assistant", text: "Working on it" },
];

function prompt(over: Partial<UserQuestionPrompt> = {}): UserQuestionPrompt {
  return {
    requestId: 31,
    callId: "call-31",
    questions: [
      {
        id: "scope",
        prompt: "Which scope?",
        multiSelect: false,
        allowCustom: true,
        options: [
          { id: "small", label: "Small" },
          { id: "large", label: "Large" },
        ],
      },
      {
        id: "detail",
        prompt: "Anything else?",
        multiSelect: false,
        allowCustom: true,
        options: [],
      },
    ],
    ...over,
  };
}

function session(over: Partial<Session> = {}): Session {
  return {
    ...newSession("codex", "/fixture", ""),
    id,
    blocks: BLOCKS,
    busy: true,
    ...over,
  };
}

async function mount(
  current: Session,
  extra: Partial<ComponentProps<typeof SessionPane>> = {},
): Promise<void> {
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
        ...extra,
      }),
    ),
  );
}

const docks = () => [...container.querySelectorAll<HTMLElement>("[data-composer-question-dock]")];
const scroller = () => container.querySelector<HTMLElement>(".agent-transcript")!;
const composerBox = () => container.querySelector<HTMLElement>("[data-composer-box]")!;
const composerTextarea = () =>
  container.querySelector<HTMLTextAreaElement>("[data-composer] textarea")!;
const click = (el: Element) => act(() => (el as HTMLElement).click());
const choose = (dock: Element) =>
  click(dock.querySelector('input[type="radio"]')!.closest("label")!);
function typeInto(field: HTMLTextAreaElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const button = (name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === name,
  );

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
  id = `question-pane-${crypto.randomUUID()}`;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  discardQuestionDraft(id, prompt());
  container.remove();
  vi.unstubAllGlobals();
});

describe("an open question is unified inside the composer", () => {
  it("renders once inside the composer box with no duplicate card in the transcript", async () => {
    await mount(session({ pendingQuestion: prompt() }));

    expect(docks()).toHaveLength(1);
    const [dock] = docks();
    expect(composerBox().contains(dock)).toBe(true);
    expect(scroller().contains(dock)).toBe(false);
    expect(container.querySelector("[data-transcript-question]")).toBeNull();
    // Only one textarea exists: the composer itself handles notes and free-text answers.
    expect(container.querySelectorAll("textarea")).toHaveLength(1);
  });

  it("shows no dock once the answer lands, and never mounts twice across delivery updates", async () => {
    const open = session({ pendingQuestion: prompt() });
    await mount(open);
    expect(docks()).toHaveLength(1);

    await mount({ ...open, pendingQuestion: prompt({ delivery: "sending" }) });
    expect(docks()).toHaveLength(1);

    await mount({ ...open, pendingQuestion: undefined });
    expect(docks()).toHaveLength(0);
    expect(container.querySelector("[data-question-form]")).toBeNull();
  });

  it("keeps the step, choice and typed text when the transcript scrolls and across remount", async () => {
    await mount(session({ pendingQuestion: prompt() }));
    const [dock] = docks();
    choose(dock);
    click(button("Next")!);
    typeInto(composerTextarea(), "keep this text");
    expect(dock.textContent).toContain("Anything else?");

    act(() => {
      scroller().scrollTop = 0;
      scroller().dispatchEvent(new Event("scroll"));
    });

    expect(docks()[0]).toBe(dock);
    expect(dock.textContent).toContain("Anything else?");
    expect(composerTextarea().value).toBe("keep this text");

    // A forced remount (hibernated pane) restores the same step and text from the draft store.
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount(session({ pendingQuestion: prompt() }));
    expect(docks()[0].textContent).toContain("Anything else?");
    expect(composerTextarea().value).toBe("keep this text");
  });

  it("does not hand the draft of a replaced request to the new one", async () => {
    const reply = vi.fn();
    await mount(session({ pendingQuestion: prompt() }), { onQuestionReply: reply });
    choose(docks()[0]);
    expect(docks()[0].querySelectorAll('input[type="radio"]:checked')).toHaveLength(1);

    await mount(session({ pendingQuestion: prompt({ requestId: 32, callId: "call-32" }) }), {
      onQuestionReply: reply,
    });
    expect(docks()).toHaveLength(1);
    expect(docks()[0].textContent).toContain("Which scope?");
    expect(docks()[0].querySelectorAll('input[type="radio"]:checked')).toHaveLength(0);
    expect(button("Next")?.getAttribute("aria-disabled")).toBe("true");
    expect(reply).not.toHaveBeenCalled();
    discardQuestionDraft(id, prompt({ requestId: 32, callId: "call-32" }));
  });

  it("answers the exact request it belongs to across steps using the composer textarea", async () => {
    const reply = vi.fn();
    await mount(session({ pendingQuestion: prompt({ requestId: 77, callId: "call-77" }) }), {
      onQuestionReply: reply,
    });
    choose(docks()[0]);
    click(button("Next")!);
    typeInto(composerTextarea(), "done");
    click(button("Send answer")!);

    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply.mock.calls[0][0]).toBe(id);
    expect(reply.mock.calls[0][1]).toBe(77);
    expect(reply.mock.calls[0][2]).toEqual({
      kind: "answered",
      answers: { scope: ["small"] },
      custom: { detail: "done" },
    });
    discardQuestionDraft(id, prompt({ requestId: 77, callId: "call-77" }));
  });

  it("also renders inside the composer when the surface has no transcript yet", async () => {
    await mount(session({ blocks: [], busy: false, pendingQuestion: prompt() }));
    expect(docks()).toHaveLength(1);
    expect(docks()[0].closest("[data-composer-box]")).not.toBeNull();
    expect(container.querySelector(".agent-transcript")).toBeNull();
  });
});

describe("keys while the question dock is active", () => {
  const press = (target: Element, key: string) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    act(() => {
      target.dispatchEvent(event);
    });
    return event;
  };

  it("keeps digit selection in the dock and does not accidentally stop the turn on Escape", async () => {
    const stop = vi.fn();
    await mount(session({ pendingQuestion: prompt() }), { onStop: stop });
    const [dock] = docks();
    const options = [...dock.querySelectorAll<HTMLInputElement>('input[type="radio"]')];

    press(options[0], "2");
    expect(options[1].checked).toBe(true);

    press(options[0], "Escape");
    press(composerTextarea(), "Escape");
    expect(stop).not.toHaveBeenCalled();
  });
});
