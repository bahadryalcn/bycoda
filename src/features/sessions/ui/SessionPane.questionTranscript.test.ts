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

/** Records every observer so a test can say what the transcript's scroller shows. */
const observed: FakeIntersectionObserver[] = [];
class FakeIntersectionObserver {
  readonly targets = new Set<Element>();
  constructor(readonly callback: IntersectionObserverCallback) {
    observed.push(this);
  }
  observe(target: Element) {
    this.targets.add(target);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
  }
  takeRecords() {
    return [];
  }
  /** Reports whether the observed question card is inside the scroller's view. */
  report(isIntersecting: boolean) {
    this.callback(
      [...this.targets].map((target) => ({ target, isIntersecting }) as IntersectionObserverEntry),
      this as unknown as IntersectionObserver,
    );
  }
}

let root: Root;
let container: HTMLDivElement;
let id: string;

/** The newest observer: the one the mounted card created. */
const lastObserver = () => observed[observed.length - 1]!;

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

const cards = () => [...container.querySelectorAll<HTMLElement>("[data-question-form]")];
const scroller = () => container.querySelector<HTMLElement>(".agent-transcript")!;
const click = (el: Element) => act(() => (el as HTMLElement).click());
/** Picks the first option the way a reader does: through its label. */
const choose = (card: Element) =>
  click(card.querySelector('input[type="radio"]')!.closest("label")!);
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
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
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
  observed.length = 0;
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

describe("an open question lives in the chat", () => {
  it("renders inside the transcript's scroller, in the latest turn, and not in the composer", async () => {
    await mount(session({ pendingQuestion: prompt() }));

    expect(cards()).toHaveLength(1);
    const [card] = cards();
    expect(scroller().contains(card)).toBe(true);
    expect(card.closest("[data-transcript-turn]")).not.toBeNull();
    expect(card.closest("[data-composer]")).toBeNull();
    // The composer stays usable below the card.
    expect(
      container.querySelector("[data-composer] textarea, [data-composer] [contenteditable]"),
    ).not.toBeNull();
  });

  it("shows no card and no extra scroller once the answer lands, and never twice", async () => {
    const open = session({ pendingQuestion: prompt() });
    await mount(open);
    expect(cards()).toHaveLength(1);

    // A sending update replaces the prompt object but is still the same request.
    await mount({ ...open, pendingQuestion: prompt({ delivery: "sending" }) });
    expect(cards()).toHaveLength(1);

    await mount({ ...open, pendingQuestion: undefined });
    expect(cards()).toHaveLength(0);
    expect(container.querySelector("[data-transcript-question]")).toBeNull();
  });

  it("keeps the step, the choice and the typed text while the card is scrolled out and back", async () => {
    await mount(session({ pendingQuestion: prompt() }));
    const [card] = cards();
    choose(card);
    act(() =>
      card
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    typeInto(card.querySelector("textarea")!, "keep this text");
    expect(card.textContent).toContain("Anything else?");

    // The reader scrolls away and back; the card is never a virtual row, so it is the same node.
    const view = lastObserver();
    act(() => view.report(false));
    act(() => {
      scroller().scrollTop = 0;
      scroller().dispatchEvent(new Event("scroll"));
    });
    act(() => view.report(true));

    expect(cards()[0]).toBe(card);
    expect(card.textContent).toContain("Anything else?");
    expect(card.querySelector("textarea")!.value).toBe("keep this text");

    // A forced remount (hibernated pane) restores the same step and text from the draft store.
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount(session({ pendingQuestion: prompt() }));
    expect(cards()[0].textContent).toContain("Anything else?");
    expect(cards()[0].querySelector("textarea")!.value).toBe("keep this text");
  });

  it("does not hand the draft of a replaced request to the new one", async () => {
    const reply = vi.fn();
    await mount(session({ pendingQuestion: prompt() }), { onQuestionReply: reply });
    choose(cards()[0]);
    expect(cards()[0].querySelectorAll('input[type="radio"]:checked')).toHaveLength(1);

    await mount(session({ pendingQuestion: prompt({ requestId: 32, callId: "call-32" }) }), {
      onQuestionReply: reply,
    });
    expect(cards()).toHaveLength(1);
    // The new request starts empty: the first step, nothing chosen.
    expect(cards()[0].textContent).toContain("Which scope?");
    expect(cards()[0].querySelectorAll('input[type="radio"]:checked')).toHaveLength(0);
    expect(button("Next")?.disabled).toBe(true);
    expect(reply).not.toHaveBeenCalled();
    discardQuestionDraft(id, prompt({ requestId: 32, callId: "call-32" }));
  });

  it("answers the exact request it belongs to", async () => {
    const reply = vi.fn();
    await mount(session({ pendingQuestion: prompt({ requestId: 77, callId: "call-77" }) }), {
      onQuestionReply: reply,
    });
    const [card] = cards();
    choose(card);
    act(() =>
      card
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    typeInto(card.querySelector("textarea")!, "done");
    act(() =>
      card
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply.mock.calls[0][0]).toBe(id);
    expect(reply.mock.calls[0][1]).toBe(77);
    discardQuestionDraft(id, prompt({ requestId: 77, callId: "call-77" }));
  });

  it("falls back to the composer when the surface has no transcript", async () => {
    await mount(session({ blocks: [], busy: false, pendingQuestion: prompt() }));
    expect(cards()).toHaveLength(1);
    expect(cards()[0].closest("[data-composer]")).not.toBeNull();
    expect(container.querySelector(".agent-transcript")).toBeNull();
  });
});

describe("the way back to an open question", () => {
  it("relabels the jump button only while the card is out of view and answerable", async () => {
    await mount(session({ pendingQuestion: prompt() }));
    const view = lastObserver();
    const jump = () => container.querySelector<HTMLElement>("[data-jump-to-bottom]");

    // The reader scrolled up: the shared jump pill shows, and the card is out of view.
    act(() => {
      scroller().dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    });
    act(() => view.report(false));
    expect(jump()?.textContent).toBe("Go to question");

    act(() => view.report(true));
    expect(jump()?.textContent).toBe("Jump to latest");

    // Once the answer is on its way there is nothing left to answer.
    act(() => view.report(false));
    expect(jump()?.textContent).toBe("Go to question");
    await mount(session({ pendingQuestion: prompt({ delivery: "sending" }) }));
    act(() => lastObserver().report(false));
    expect(jump()?.textContent).toBe("Jump to latest");
  });

  it("scrolls to the start of the card and puts the keys in it", async () => {
    await mount(session({ pendingQuestion: prompt() }));
    const view = lastObserver();
    const el = scroller();
    const card = container.querySelector<HTMLElement>("[data-transcript-question]")!;
    vi.spyOn(el, "scrollHeight", "get").mockReturnValue(2000);
    vi.spyOn(el, "clientHeight", "get").mockReturnValue(400);
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue({ top: 0 } as DOMRect);
    vi.spyOn(card, "getBoundingClientRect").mockReturnValue({ top: 1200 } as DOMRect);
    act(() => {
      el.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    });
    act(() => view.report(false));

    click(container.querySelector("[data-jump-to-bottom]")!);

    expect(el.scrollTop).toBeGreaterThan(1100);
    expect(el.scrollTop).toBeLessThanOrEqual(1200);
    expect(card.contains(document.activeElement)).toBe(true);
  });
});

describe("keys while the card is in the chat", () => {
  const press = (target: Element, key: string) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    act(() => {
      target.dispatchEvent(event);
    });
    return event;
  };

  it("keeps the digit and Enter choices of the card", async () => {
    await mount(session({ pendingQuestion: prompt() }));
    const [card] = cards();
    const options = [...card.querySelectorAll<HTMLInputElement>('input[type="radio"]')];

    press(options[0], "2");
    expect(options[1].checked).toBe(true);
    press(options[0], "Enter");
    expect(options[0].checked).toBe(true);
  });

  it("does not stop the turn on Esc inside the card, and still does in the composer", async () => {
    const stop = vi.fn();
    await mount(session({ pendingQuestion: prompt() }), { onStop: stop });
    const [card] = cards();

    const inCard = press(card.querySelector('input[type="radio"]')!, "Escape");
    expect(inCard.defaultPrevented).toBe(false);
    expect(stop).not.toHaveBeenCalled();

    press(container.querySelector("[data-composer] textarea")!, "Escape");
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
