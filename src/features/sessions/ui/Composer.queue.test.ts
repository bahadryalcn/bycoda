// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const original = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return {
    ...original,
    invoke: (command: string, args?: unknown) =>
      command === "write_attachment"
        ? Promise.resolve(`/attachments/${(args as { name: string }).name}`)
        : original.invoke(command, args),
  };
});

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("../../source-control/hooks/useProjectBranches", () => ({
  useProjectBranchesState: () => ({
    branches: { current: "main", detached: false, branches: [] },
    settled: true,
  }),
}));

import { saveProviderAccount } from "../../providers/model/providerAccounts";
import { Composer, ComposerAction } from "./Composer";
import { setHarnessModeLimits, type ComposerTurnOptions } from "../model/session";
import { submitAfterProjectSync } from "../../../app/model/submissionAcceptance";
import { savePromptTemplates, type PromptTemplate } from "../model/promptTemplates";
import {
  beginDeliveryProgress,
  clearDeliveryProgress,
  updateDeliveryProgress,
} from "../model/deliveryProgress";

/** Hovers a control until the shared tooltip opens and returns its text (key caps included). */
async function tooltipText(element: HTMLElement): Promise<string> {
  await act(async () => {
    element.dispatchEvent(new Event("pointerover", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 520));
  });
  const text = document.querySelector('[role="tooltip"]')?.textContent ?? "";
  await act(async () => {
    element.dispatchEvent(new Event("pointerout", { bubbles: true }));
  });
  return text;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setHarnessModeLimits("antigravity", undefined);
  vi.unstubAllGlobals();
});

async function renderComposer(
  props: Partial<ComponentProps<typeof Composer>>,
  onSubmit: (...args: unknown[]) => boolean | void,
) {
  await act(async () =>
    root.render(
      createElement(Composer, {
        focused: true,
        harness: props.harness ?? "claude",
        model: "m",
        runtimeMode: "supervised",
        executionCwd: "/repo",
        sessionId: "s1",
        busy: props.busy,
        backgroundOnly: props.backgroundOnly,
        hideProjectPicker: true,
        hideBranchPicker: true,
        onFocus: () => {},
        onCwdChange: () => {},
        onModelChange: () => {},
        onRuntimeModeChange: () => {},
        onSubmit: onSubmit as never,
        ...props,
      }),
    ),
  );
  return container.querySelector("textarea")!;
}

describe("retained queue-row actions", () => {
  it("shows one polite ownership status alongside the retained row", async () => {
    const row = { id: "writer-wait", text: "Review this", attachments: [] };
    const waiting = "Waiting for the previous run to finish.";
    const blocked = "Check the conversation on its Host before resuming.";
    const progress = beginDeliveryProgress("s1", row.id, "preparing");
    updateDeliveryProgress("s1", progress, "waiting", waiting, false, true);
    try {
      await renderComposer({ queuedMessages: [row], queueStatus: "active" }, vi.fn());
      const queue = container.querySelector("[data-message-queue-card]")!;
      const countStatus = (text: string) =>
        [...queue.querySelectorAll('[role="status"]')].filter((item) => item.textContent === text)
          .length;
      expect(countStatus(waiting)).toBe(1);
      await act(async () =>
        updateDeliveryProgress("s1", progress, "rejected", blocked, false, true),
      );
      await renderComposer({ queuedMessages: [row], queueStatus: "paused" }, vi.fn());
      expect(countStatus(waiting)).toBe(0);
      expect(countStatus(blocked)).toBe(1);
      expect(queue.querySelector('[role="alert"]')).toBeNull();
      expect(queue.textContent).toContain(row.text);
    } finally {
      await act(async () => clearDeliveryProgress("s1", progress));
    }
  });
  it.each([
    { harness: "antigravity" as const, intent: "default" as const },
    { harness: "claude" as const, intent: "plan" as const },
  ])(
    "disables unsupported or plan steering while busy ($harness/$intent)",
    async ({ harness, intent }) => {
      const onSteerQueuedMessage = vi.fn();
      await renderComposer(
        {
          harness,
          busy: true,
          onSteerQueuedMessage,
          queuedMessages: [{ id: "held", text: "review this", attachments: [], intent }],
          queueStatus: "active",
        },
        vi.fn(),
      );
      const steer = container.querySelector<HTMLButtonElement>('button[aria-label="Steer"]')!;
      // A disabled control that explains itself stays focusable (aria-disabled, presses swallowed).
      expect(steer.getAttribute("aria-disabled")).toBe("true");
      await act(async () => {
        steer.click();
        steer.click();
      });
      expect(onSteerQueuedMessage).not.toHaveBeenCalled();
    },
  );
});

describe("local asynchronous submission recovery", () => {
  it("retains a queued provider switch even when the running Claude query cannot steer", async () => {
    const onSteerQueuedMessage = vi.fn();
    await renderComposer(
      {
        harness: "claude",
        busy: true,
        onSteerQueuedMessage,
        queuedMessages: [
          {
            id: "switch",
            text: "continue on Codex",
            attachments: [],
            modelTarget: { harness: "codex", model: "codex:test", modelSettings: {} },
          },
        ],
      },
      vi.fn(),
    );
    const steer = container.querySelector<HTMLButtonElement>('button[aria-label="Steer"]')!;
    expect(steer.disabled).toBe(false);
  });

  it("restores the prompt, pasted attachment and plan selection after failed project preparation", async () => {
    let failSync!: (error: Error) => void;
    const sync = new Promise<never>((_resolve, reject) => {
      failSync = reject;
    });
    const onSubmit = vi.fn((_text: string, _files: unknown[], options?: ComposerTurnOptions) => {
      void submitAfterProjectSync({
        cwd: "/repo",
        sync,
        applyLocationChange: vi.fn(),
        submit: () => true,
        onError: vi.fn(),
        onRejected: () => {
          options?.onSendRejected?.();
        },
      });
      return true;
    });
    const textarea = await renderComposer({}, onSubmit as never);
    await type(textarea, "/plan inspect this image");
    const file = new File(["image"], "review.png", { type: "image/png" });
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: {
        getData: () => "",
        files: [file],
        items: [{ kind: "file", type: file.type, getAsFile: () => file }],
      },
    });
    await act(async () => {
      textarea.dispatchEvent(paste);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.click();
    });
    expect(textarea.value).toBe("");
    expect(container.querySelector('[data-attachment-name="review.png"]')).toBeNull();
    await act(async () => {
      failSync(new Error("project unavailable"));
    });
    expect(textarea.value).toContain("inspect this image");
    expect(container.querySelector('[data-attachment-name="review.png"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Turn off Plan mode"]')).not.toBeNull();
  });

  it("lets the app retain the failed submission when the composer contains newer text", async () => {
    let rejectSend: ComposerTurnOptions["onSendRejected"];
    const textarea = await renderComposer({}, ((
      _text: string,
      _files: unknown[],
      options?: ComposerTurnOptions,
    ) => {
      rejectSend = options?.onSendRejected;
      return true;
    }) as never);
    await type(textarea, "original prompt");
    press(textarea, { key: "Enter", code: "Enter" });
    await act(async () => {});
    await type(textarea, "newer prompt");
    let restored: boolean | undefined;
    await act(async () => {
      restored = rejectSend?.();
    });
    expect(restored).toBe(false);
    expect(textarea.value).toBe("newer prompt");
  });

  async function sendOnce(pick?: string) {
    let reject: ComposerTurnOptions["onSendRejected"];
    const textarea = await renderComposer({ sessionId: crypto.randomUUID() }, ((
      _text: string,
      _files: unknown[],
      options?: ComposerTurnOptions,
    ) => {
      reject = options?.onSendRejected;
      return true;
    }) as never);
    if (pick) await pickMode(pick);
    await type(textarea, "Sort the shop");
    press(textarea, { key: "Enter", code: "Enter" });
    await act(async () => {});
    expect(textarea.value).toBe("");
    return {
      textarea,
      reject: async () => {
        let restored: boolean | undefined;
        await act(async () => {
          restored = reject?.();
        });
        return restored;
      },
    };
  }

  async function pickMode(label: string) {
    await act(async () =>
      container.querySelector<HTMLButtonElement>("button[data-composer-mode-trigger]")!.click(),
    );
    const option = [
      ...document.querySelectorAll<HTMLButtonElement>("[data-composer-mode-menu] button"),
    ].find((button) => button.textContent?.includes(label))!;
    await act(async () => option.click());
  }

  it.each([
    ["Plan mode", "Turn off Plan mode"],
    ["Operator", "Turn off Operator"],
    ["Orchestrator", "Turn off Orchestrator mode"],
  ])("keeps %s, picked after a send, when that send comes back", async (mode, pill) => {
    const sent = await sendOnce();
    await pickMode(mode);
    expect(await sent.reject()).toBe(false);
    expect(sent.textarea.value).toBe("");
    expect(container.querySelector(`[aria-label="${pill}"]`)).not.toBeNull();
  });

  it("returns a refused Operator message, because Operator stays on after a send", async () => {
    const sent = await sendOnce("Operator");
    expect(await sent.reject()).toBe(true);
    expect(sent.textarea.value).toBe("Sort the shop");
    expect(container.querySelector('[aria-label="Turn off Operator"]')).not.toBeNull();
  });
});

async function type(textarea: HTMLTextAreaElement, text: string) {
  await act(async () => {
    textarea.value = text;
    textarea.setSelectionRange(text.length, text.length);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(textarea: HTMLTextAreaElement, init: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    textarea.dispatchEvent(event);
  });
  return event;
}

describe("an attached card while its send is still starting", () => {
  const inboxCard = {
    provider: "jira",
    kind: "issue",
    identifier: "ENG-1",
    title: "Filters",
    url: "https://example.test/ENG-1",
    source: "ENG",
    labels: [],
    prompt: "Work on this Jira issue: ENG-1",
  } as NonNullable<ComponentProps<typeof Composer>["inboxCard"]>;
  const pressEnter = (textarea: HTMLTextAreaElement) =>
    act(async () => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });

  it("does not send the card again on a second Enter", async () => {
    const onSubmit = vi.fn(() => true);
    const textarea = await renderComposer({ inboxCard: { ...inboxCard } }, onSubmit);
    await pressEnter(textarea);
    await pressEnter(textarea);
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it.each([
    ["!ls", {}, true],
    [
      "!see the note",
      { noteCard: { id: "n", slug: "n", title: "Shop", body: "Totals" } },
      undefined,
    ],
    ["!check the item", { inboxCard: { ...inboxCard } }, undefined],
    ["![shop](shop.png)", {}, undefined],
    ["/plan !ls", {}, undefined],
    ["Run !ls", {}, undefined],
    [String.raw`\!ls`, {}, undefined],
  ])("marks %j as a shell line only when it is one", async (text, props, shell) => {
    const onSubmit = vi.fn(
      (_text: string, _files: unknown[], _options?: ComposerTurnOptions) => true,
    );
    const textarea = await renderComposer(
      { sessionId: crypto.randomUUID(), ...props },
      onSubmit as never,
    );
    await type(textarea, text);
    await pressEnter(textarea);
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSubmit.mock.calls[0][2]?.shell).toBe(shell);
    // The mark belongs to that one send.
    await type(textarea, "Next message");
    await pressEnter(textarea);
    expect(onSubmit.mock.calls[1][2]).not.toHaveProperty("shell");
  });

  it("hands the cards over with the message and detaches them", async () => {
    const noteCard = { id: "n", slug: "n", title: "Review", body: "Check the totals" };
    const onInboxCardDismiss = vi.fn();
    const onNoteCardDismiss = vi.fn();
    const onSubmit = vi.fn(
      (_text: string, _files: unknown[], _options?: ComposerTurnOptions) => true,
    );
    const textarea = await renderComposer(
      { inboxCard: { ...inboxCard }, noteCard, onInboxCardDismiss, onNoteCardDismiss },
      onSubmit as never,
    );
    await pressEnter(textarea);
    expect(onSubmit.mock.calls[0][0]).toBe("");
    expect(onSubmit.mock.calls[0][2]).toMatchObject({ inboxCard, noteCard });
    expect(onInboxCardDismiss).toHaveBeenCalledOnce();
    expect(onNoteCardDismiss).toHaveBeenCalledOnce();
  });

  it("never puts the inbox item in the typed text, also when the message comes back", async () => {
    const onSubmit = vi.fn(
      (_text: string, _files: unknown[], _options?: ComposerTurnOptions) => false,
    );
    const textarea = await renderComposer({ inboxCard: { ...inboxCard } }, onSubmit as never);
    await type(textarea, "Check the filters");
    await pressEnter(textarea);
    expect(onSubmit.mock.calls[0][0]).toBe("Check the filters");
    expect(onSubmit.mock.calls[0][2]).toMatchObject({ inboxCard });
    expect(textarea.value).toBe("Check the filters");

    onSubmit.mockReturnValue(true);
    await pressEnter(textarea);
    expect(textarea.value).toBe("");
    await act(async () => {
      expect(onSubmit.mock.calls.at(-1)![2]?.onSendRejected?.()).toBe(true);
    });
    expect(textarea.value).toBe("Check the filters");
    await pressEnter(textarea);
    expect(onSubmit.mock.calls.at(-1)![2]).toMatchObject({ inboxCard });
  });

  it("keeps the cards attached when the message is refused or is a command", async () => {
    const noteCard = { id: "n", slug: "n", title: "Review", body: "Check the totals" };
    const onInboxCardDismiss = vi.fn();
    const onNoteCardDismiss = vi.fn();
    const onSubmit = vi.fn(
      (_text: string, _files: unknown[], _options?: ComposerTurnOptions) => false,
    );
    const textarea = await renderComposer(
      { inboxCard: { ...inboxCard }, noteCard, onInboxCardDismiss, onNoteCardDismiss },
      onSubmit as never,
    );
    await type(textarea, "look at this");
    await pressEnter(textarea);
    expect(onSubmit.mock.calls[0][2]?.noteCard).toBe(noteCard);
    onSubmit.mockReturnValue(true);
    await type(textarea, "/goal finish the review");
    await pressEnter(textarea);
    expect(onSubmit.mock.calls.at(-1)![0]).toBe("/goal finish the review");
    expect(onSubmit.mock.calls.at(-1)![2]).toMatchObject({ noteCard: undefined });
    await type(textarea, "/task Fix the filters");
    await pressEnter(textarea);
    expect(onSubmit.mock.calls.at(-1)![0]).toBe("/task Fix the filters");
    expect(onSubmit.mock.calls.at(-1)![2]).toMatchObject({
      inboxCard: undefined,
      noteCard: undefined,
    });
    expect(onInboxCardDismiss).not.toHaveBeenCalled();
    expect(onNoteCardDismiss).not.toHaveBeenCalled();
  });

  it("hands a handoff over once and keeps it when refused or for a command", async () => {
    const handoffCard = { from: "claude" as const, to: "codex" as const, brief: "Finish search" };
    const onHandoffCardDismiss = vi.fn();
    const onSubmit = vi.fn(
      (_text: string, _files: unknown[], _options?: ComposerTurnOptions) => false,
    );
    const textarea = await renderComposer({ handoffCard, onHandoffCardDismiss }, onSubmit as never);
    await pressEnter(textarea);
    expect(onSubmit.mock.calls[0][2]?.handoffCard).toBe(handoffCard);
    onSubmit.mockReturnValue(true);
    await type(textarea, "/task Fix the filters");
    await pressEnter(textarea);
    expect(onSubmit.mock.calls.at(-1)![2]).toMatchObject({ handoffCard: undefined });
    expect(onHandoffCardDismiss).not.toHaveBeenCalled();
    await type(textarea, "Continue");
    await pressEnter(textarea);
    expect(onSubmit.mock.calls.at(-1)![2]?.handoffCard).toBe(handoffCard);
    expect(onHandoffCardDismiss).toHaveBeenCalledOnce();
  });

  it("sends a typed follow-up without repeating the card", async () => {
    const onSubmit = vi.fn((_text: string) => true);
    const textarea = await renderComposer({ inboxCard: { ...inboxCard } }, onSubmit as never);
    await pressEnter(textarea);
    await type(textarea, "also check sorting");
    await pressEnter(textarea);
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(onSubmit.mock.calls[1][0]).toBe("also check sorting");
  });

  it("can send the card again after the first send is rejected", async () => {
    const onSubmit = vi.fn(() => false);
    const textarea = await renderComposer({ inboxCard: { ...inboxCard } }, onSubmit);
    await pressEnter(textarea);
    await act(async () => {
      textarea.value = "";
    });
    await pressEnter(textarea);
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });
});

describe("Shift+Tab queues while a turn runs", () => {
  const shiftTab = { key: "Tab", code: "Tab", shiftKey: true };

  it("queues the typed message regardless of the follow-up setting", async () => {
    localStorage.setItem("bycoda.followUpBehavior", "steer");
    const onSubmit = vi.fn(() => true);
    const textarea = await renderComposer({ busy: true }, onSubmit);
    await type(textarea, "then add tests");

    const event = press(textarea, shiftTab);
    await act(async () => {});

    expect(event.defaultPrevented).toBe(true);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(
      "then add tests",
      [],
      expect.objectContaining({ followUpBehavior: "queue" }),
    );
  });

  it.each(["shortcut", "button"])("queues background-only work through the %s", async (action) => {
    const onSubmit = vi.fn(() => true);
    const textarea = await renderComposer({ busy: true, backgroundOnly: true }, onSubmit);
    await type(textarea, "after the tests, update the rules");
    const button = container.querySelector<HTMLButtonElement>('[data-usage-guide="queue-button"]');
    expect(button).not.toBeNull();
    await act(async () => {
      if (action === "shortcut") press(textarea, shiftTab);
      else button!.click();
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(
      "after the tests, update the rules",
      [],
      expect.objectContaining({ followUpBehavior: "queue" }),
    );
  });

  it.each(["shortcut", "button"])(
    "queues behind running subagents after the turn through the %s",
    async (action) => {
      const onSubmit = vi.fn(() => true);
      const textarea = await renderComposer({ busy: false, subagentsRunning: true }, onSubmit);
      await type(textarea, "extend the todo list");
      const button = container.querySelector<HTMLButtonElement>(
        '[data-usage-guide="queue-button"]',
      );
      expect(button).not.toBeNull();
      expect(container.querySelector('[aria-label="Stop"]')).toBeNull();
      await act(async () => {
        if (action === "shortcut") press(textarea, shiftTab);
        else button!.click();
      });
      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(onSubmit).toHaveBeenCalledWith(
        "extend the todo list",
        [],
        expect.objectContaining({ followUpBehavior: "queue" }),
      );
    },
  );

  it("lets Shift+Tab leave the composer without sending when idle or empty (#1244)", async () => {
    const onSubmit = vi.fn(() => true);
    const idle = await renderComposer({ busy: false }, onSubmit);
    await type(idle, "hello");
    expect(press(idle, shiftTab).defaultPrevented).toBe(false);

    const empty = await renderComposer({ busy: true }, onSubmit);
    await type(empty, "");
    expect(press(empty, shiftTab).defaultPrevented).toBe(false);

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "steers despite the queue preference (remote=%s)",
    async (remoteSession) => {
      localStorage.setItem("bycoda.followUpBehavior", "queue");
      const onSubmit = vi.fn(() => true);
      const textarea = await renderComposer(
        {
          busy: true,
          remoteSession,
          remoteFeatures: { attachments: true, plan: true, draft: true, steer: true },
          adoptedSteerSupported: true,
        },
        onSubmit,
      );
      await type(textarea, "go on");
      press(textarea, { key: "Enter", code: "Enter" });
      await act(async () => {});
      expect(onSubmit).toHaveBeenCalledWith(
        "go on",
        [],
        expect.objectContaining({ followUpBehavior: "steer" }),
      );
    },
  );

  it("separates Send, Queue and Stop clicks while retaining a draft on Stop", async () => {
    localStorage.setItem("bycoda.followUpBehavior", "queue");
    const onSubmit = vi.fn(() => true);
    const onStop = vi.fn();
    const textarea = await renderComposer(
      { busy: true, onStop, adoptedSteerSupported: true },
      onSubmit,
    );
    await type(textarea, "send now");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.click(),
    );
    expect(onSubmit).toHaveBeenLastCalledWith(
      "send now",
      [],
      expect.objectContaining({ followUpBehavior: "steer" }),
    );
    await type(textarea, "send later");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Queue message"]')!.click(),
    );
    expect(onSubmit).toHaveBeenLastCalledWith(
      "send later",
      [],
      expect.objectContaining({ followUpBehavior: "queue" }),
    );
    await type(textarea, "keep this draft");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!.click(),
    );
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(textarea.value).toBe("keep this draft");
  });
});

describe("ComposerAction queue entry", () => {
  const render = (onQueue?: () => void) =>
    renderToStaticMarkup(
      createElement(ComposerAction, {
        busy: true,
        hasValue: true,
        onSend: vi.fn(),
        onQueue,
        queueShortcut: "Shift+Tab",
        onStop: vi.fn(),
      }),
    );

  it("offers Queue with its shortcut next to Send while busy", () => {
    const html = render(vi.fn());
    expect(html).toContain('aria-label="Queue message"');
    // The shortcut hint lives in the shared tooltip, which static markup cannot open.
    expect(html).not.toContain(" title=");
    expect(html).toContain('aria-label="Send"');
    expect(html).toContain('aria-label="Stop"');
  });

  it("omits Queue when queueing does not apply", () => {
    expect(render(undefined)).not.toContain("Queue message");
  });

  it("keeps Stop available when sending is disabled during a turn", () => {
    const html = renderToStaticMarkup(
      createElement(ComposerAction, {
        busy: true,
        disabled: true,
        hasValue: true,
        allowBusySubmit: true,
        onSend: vi.fn(),
        onQueue: vi.fn(),
        onStop: vi.fn(),
        stopShortcut: "Ctrl+.",
      }),
    );
    expect(html).toContain('aria-label="Stop"');
    expect(html).not.toContain(" title=");
    expect(html).not.toContain('aria-label="Send"');
    expect(html).not.toContain('aria-label="Queue message"');
    expect(html).not.toContain("disabled");
  });
});

describe("typed /plan on a transport that cannot plan", () => {
  it("shows the Plan button's reason and starts no turn", async () => {
    setHarnessModeLimits("antigravity", { plan: "stream-json cannot plan" });
    const onSubmit = vi.fn(() => true);
    const textarea = await renderComposer({ harness: "antigravity" }, onSubmit);
    await type(textarea, "/plan refactor the parser");
    press(textarea, { key: "Enter", code: "Enter" });
    await act(async () => {});

    expect(onSubmit).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "stream-json cannot plan",
    );
    expect(textarea.value).toBe("/plan refactor the parser");
  });

  it("still plans where the transport can", async () => {
    const onSubmit = vi.fn(() => true);
    const textarea = await renderComposer({}, onSubmit);
    await type(textarea, "/plan refactor the parser");
    press(textarea, { key: "Enter", code: "Enter" });
    await act(async () => {});
    expect(onSubmit).toHaveBeenCalledWith(
      "refactor the parser",
      [],
      expect.objectContaining({ intent: "plan" }),
    );
  });
});

describe("prompt templates in the composer", () => {
  const template: PromptTemplate = {
    id: "t1",
    name: "Review",
    body: "Review {{cursor}} for bugs",
    trigger: "rev",
  };

  it("expands ;trigger on space and parks the caret on {{cursor}}", async () => {
    savePromptTemplates([template]);
    const textarea = await renderComposer({}, vi.fn());
    await type(textarea, "please ;rev");
    const event = press(textarea, { key: " ", code: "Space" });

    expect(event.defaultPrevented).toBe(true);
    expect(textarea.value).toBe("please Review  for bugs");
    expect(textarea.selectionStart).toBe("please Review ".length);
  });

  it("leaves a space alone when the word is not a trigger", async () => {
    savePromptTemplates([template]);
    const textarea = await renderComposer({}, vi.fn());
    await type(textarea, "please ;nope");
    expect(press(textarea, { key: " ", code: "Space" }).defaultPrevented).toBe(false);
  });
});

describe("a queue restored after a restart", () => {
  async function renderQueue(
    queuedMessages: { id: string; text: string; attachments: unknown[] }[],
    onSteer = vi.fn(),
    onResume?: ComponentProps<typeof Composer>["onResumeQueue"],
    overrides: Partial<ComponentProps<typeof Composer>> = {},
  ) {
    await act(async () =>
      root.render(
        createElement(Composer, {
          focused: true,
          harness: "claude",
          model: "m",
          runtimeMode: "supervised",
          executionCwd: "/repo",
          sessionId: "s1",
          hideProjectPicker: true,
          hideBranchPicker: true,
          queuedMessages: queuedMessages as never,
          queueStatus: "restored",
          onSteerQueuedMessage: onSteer,
          onResumeQueue: onResume,
          onFocus: () => {},
          onCwdChange: () => {},
          onModelChange: () => {},
          onRuntimeModeChange: () => {},
          onSubmit: () => true,
          ...overrides,
        }),
      ),
    );
    return onSteer;
  }

  it("says how many came back and sends the next one on request", async () => {
    const onSteer = await renderQueue([
      { id: "q1", text: "first", attachments: [] },
      { id: "q2", text: "second", attachments: [] },
    ]);
    const card = container.querySelector("[data-message-queue-card]")!;
    expect(card.textContent).toContain("2 queued messages restored");
    const send = [...card.querySelectorAll("button")].find((b) => b.textContent === "Send next")!;
    act(() => send.click());
    expect(onSteer).toHaveBeenCalledWith("q1");
  });

  it("shows pending acceptance, blocks duplicate actions and exposes rejection for retry", async () => {
    let finish!: (accepted: boolean) => void;
    const steer = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    await renderQueue([{ id: "q1", text: "first", attachments: [] }], steer);
    const send = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Send next",
    )!;
    act(() => {
      send.click();
      send.click();
    });
    expect(steer).toHaveBeenCalledOnce();
    expect(send.disabled).toBe(false);
    expect(send.getAttribute("aria-disabled")).toBe("true");
    act(() => send.click());
    expect(steer).toHaveBeenCalledOnce();
    expect(send.getAttribute("aria-disabled")).toBe("true");
    expect(container.querySelector("[data-queue-feedback]")).toBeNull();
    await act(async () => finish(false));
    // A refused send keeps the message queued without an extra notice line.
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain("first");
    expect(send.disabled).toBe(false);
  });

  it("allows a busy paused queue to resume and reports that it is waiting for the turn", async () => {
    let finish!: (value: { kind: "waiting"; message: string }) => void;
    const resume = vi.fn(
      () =>
        new Promise<{ kind: "waiting"; message: string }>((resolve) => {
          finish = resolve;
        }),
    );
    await renderQueue([{ id: "q1", text: "first", attachments: [] }], vi.fn(), resume, {
      busy: true,
      queueStatus: "paused",
    });
    const button = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Resume",
    )!;
    expect(button.disabled).toBe(false);
    act(() => button.click());
    expect(button.textContent).toContain("Resuming");
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    act(() => button.click());
    expect(resume).toHaveBeenCalledOnce();
    await act(async () =>
      finish({
        kind: "waiting",
        message: "Queue resumed. Messages will send when this turn finishes.",
      }),
    );
    expect(container.querySelector("[data-queue-feedback]")).toBeNull();
    expect(container.querySelector("[data-delivery-accepted]")).toBeNull();
  });

  it("does not infer acceptance from a successful action or row removal", async () => {
    await renderQueue(
      [{ id: "q1", text: "first", attachments: [] }],
      vi.fn(async () => true),
    );
    const button = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Send next",
    )!;
    await act(async () => button.click());
    await renderQueue([]);
    expect(container.querySelector("[data-delivery-accepted]")).toBeNull();
  });

  it("holds a message whose attachment is gone", async () => {
    const onSteer = await renderQueue([
      {
        id: "q1",
        text: "see [file1]",
        attachments: [
          { id: "f", name: "a", mimeType: "text/plain", kind: "file", size: 1, missing: true },
        ],
      },
    ]);
    const card = container.querySelector("[data-message-queue-card]")!;
    expect(card.textContent).toContain("Attachment missing");
    // The recovery step is visible text, not a hover-only tooltip.
    expect(card.querySelector("[data-queue-attachment-missing]")?.textContent).toContain(
      "Edit to drop it, or remove the message.",
    );
    const send = [...card.querySelectorAll("button")].find((b) => b.textContent === "Send next")!;
    expect(send.getAttribute("aria-disabled")).toBe("true");
    act(() => send.click());
    expect(onSteer).not.toHaveBeenCalled();
  });

  it("resumes normal queue dispatch from the recovery header instead of steering a row", async () => {
    const onSteer = vi.fn();
    const onResume = vi.fn();
    await renderQueue([{ id: "q1", text: "first", attachments: [] }], onSteer, onResume);
    const send = [
      ...container.querySelectorAll<HTMLButtonElement>("[data-message-queue-card] button"),
    ].find((button) => button.textContent === "Send next")!;
    act(() => send.click());
    expect(onResume).toHaveBeenCalledOnce();
    expect(onSteer).not.toHaveBeenCalled();
  });
});

it("shows the queued model, the account it will run on and effort in order", async () => {
  saveProviderAccount({ id: "personal", provider: "codex", label: "Personal" });
  saveProviderAccount({ id: "work", provider: "claude", label: "Work" });
  const row = (id: string, harness: "claude" | "codex") => ({
    id,
    text: id,
    attachments: [],
    modelTarget: {
      harness,
      model: `${harness}:test`,
      providerAccountId: "personal",
      modelSettings: {},
    },
  });
  await renderComposer(
    // The owner switched this Claude conversation to "work" after queueing.
    { providerAccountId: "work", queuedMessages: [row("q1", "claude"), row("q2", "codex")] },
    vi.fn(),
  );
  const [same, other] = [...container.querySelectorAll("[data-queue-target]")].map(
    (node) => node.textContent!,
  );
  expect(same).toContain(" · Work");
  expect(same).not.toContain("Claude Code");
  // A row for another provider starts on the account it was queued with.
  expect(other).toContain(" · Personal");
  const remove = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Remove queued message"]',
  )!;
  expect(remove).not.toBeNull();
  expect(remove.getAttribute("data-button-variant")).toBe("ghost");
});

describe("reordering queued messages", () => {
  async function renderReorder(onReorder = vi.fn(), count = 3) {
    const queuedMessages = ["q1", "q2", "q3"]
      .slice(0, count)
      .map((id) => ({ id, text: id, attachments: [] }));
    await act(async () =>
      root.render(
        createElement(Composer, {
          focused: true,
          harness: "claude",
          model: "m",
          runtimeMode: "supervised",
          executionCwd: "/repo",
          sessionId: "s1",
          hideProjectPicker: true,
          hideBranchPicker: true,
          queuedMessages: queuedMessages as never,
          queueStatus: "restored",
          onReorderQueuedMessages: onReorder,
          onFocus: () => {},
          onCwdChange: () => {},
          onModelChange: () => {},
          onRuntimeModeChange: () => {},
          onSubmit: () => true,
        }),
      ),
    );
    return onReorder;
  }
  const handle = (id: string) =>
    container.querySelector<HTMLElement>(`[data-queue-handle="${id}"]`)!;
  const key = (id: string, init: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    act(() => {
      handle(id).dispatchEvent(event);
    });
    return event;
  };

  it("labels the handle and moves a row with Alt+Arrow", async () => {
    const onReorder = await renderReorder();
    expect(handle("q2").getAttribute("aria-label")).toBe("Reorder queued message");
    expect(await tooltipText(handle("q2"))).toBe("Drag to reorderAlt↑/Alt↓");

    expect(key("q2", { key: "ArrowUp", altKey: true }).defaultPrevented).toBe(true);
    expect(onReorder).toHaveBeenLastCalledWith(["q2", "q1", "q3"]);
    key("q2", { key: "ArrowDown", altKey: true });
    expect(onReorder).toHaveBeenLastCalledWith(["q1", "q3", "q2"]);
  });

  it("stops at the ends and ignores plain arrows", async () => {
    const onReorder = await renderReorder();
    key("q1", { key: "ArrowUp", altKey: true });
    key("q3", { key: "ArrowDown", altKey: true });
    key("q2", { key: "ArrowUp" });
    expect(onReorder).not.toHaveBeenCalled();
  });

  it("keeps the same disabled handle for a single message", async () => {
    const onReorder = await renderReorder(vi.fn(), 1);
    expect(handle("q1")).not.toBeNull();
    expect((handle("q1") as HTMLButtonElement).disabled).toBe(true);
    key("q1", { key: "ArrowDown", altKey: true });
    expect(onReorder).not.toHaveBeenCalled();
  });
});
