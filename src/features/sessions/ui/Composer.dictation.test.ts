// @vitest-environment happy-dom
import { act, createElement, useImperativeHandle, type ComponentProps, type Ref } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Result = { complete: boolean; problem?: string };
type OnText = (text: string, final: boolean, utterance: string, raw?: string) => void;
type ButtonProps = {
  title?: string;
  selected?: boolean;
  sendOnReleaseReady?: (background: boolean) => boolean;
  onSendOnRelease?: () => void;
};
const dictation = vi.hoisted(() => ({
  on: true,
  finish: vi.fn(),
  end: (_result: { complete: boolean; problem?: string }) => {},
  onText: (() => {}) as (text: string, final: boolean, utterance: string, raw?: string) => void,
  props: {} as ButtonProps,
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("../../source-control/hooks/useProjectBranches", () => ({
  useProjectBranchesState: () => ({
    branches: { current: "main", detached: false, branches: [] },
    settled: true,
  }),
}));
vi.mock("../../voice/ui/DictationButton", () => ({
  DictationButton: ({
    ref,
    onText,
    ...props
  }: { ref: Ref<unknown>; onText: OnText } & ButtonProps) => {
    dictation.onText = onText;
    dictation.props = props;
    useImperativeHandle(ref, () => ({
      finish: () => {
        if (!dictation.on) return undefined;
        dictation.finish();
        return new Promise<Result>((resolve) => {
          dictation.end = resolve;
        });
      },
    }));
    return null;
  },
}));

const paste = vi.hoisted(() => ({ stopWaitingSend: () => {} }));
vi.mock("./composerImagePaste", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./composerImagePaste")>()),
  pasteComposerText: (_paste: unknown, target: { stopWaitingSend: () => void }) => {
    paste.stopWaitingSend = target.stopWaitingSend;
  },
  pasteComposerImages: (
    _el: unknown,
    _landing: unknown,
    _paste: unknown,
    target: { stopWaitingSend: () => void },
  ) => {
    paste.stopWaitingSend = target.stopWaitingSend;
  },
}));

import { Composer } from "./Composer";

let container: HTMLDivElement;
let root: Root;
const onSubmit = vi.fn((..._args: unknown[]) => true);
const field = () => container.querySelector("textarea")!;
const say = (text: string, final: boolean, raw = text) =>
  act(async () => dictation.onText(text, final, "one", raw));
const pressEnter = () =>
  act(async () => {
    field().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
const end = (result: Result) =>
  act(async () => {
    dictation.end(result);
    await new Promise((resolve) => setTimeout(resolve));
  });

async function render(props: Partial<ComponentProps<typeof Composer>> = {}) {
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
        onFocus: () => {},
        onCwdChange: () => {},
        onModelChange: () => {},
        onRuntimeModeChange: () => {},
        onSubmit: onSubmit as never,
        ...props,
      }),
    ),
  );
}

beforeEach(() => {
  localStorage.clear();
  dictation.on = true;
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("finishes dictation and sends the final text exactly once", async () => {
  await render();
  await say("open the", false);
  await pressEnter();
  await pressEnter();
  expect(dictation.finish).toHaveBeenCalledOnce();
  expect(onSubmit).not.toHaveBeenCalled();
  expect(container.querySelector('[aria-label="Finishing…"]')).not.toBeNull();
  await say("open the shop.", true);
  await end({ complete: true });
  expect(onSubmit).toHaveBeenCalledOnce();
  expect(onSubmit.mock.calls[0][0]).toBe("open the shop.");
});

it("sends on a push-to-talk release through the normal Send that waits for the last words", async () => {
  await render({ hotkeys: true, sessionTitle: "Shop" });
  expect(dictation.props).toMatchObject({ title: "Shop", selected: true });
  expect(dictation.props.sendOnReleaseReady?.(true)).toBe(true);
  await say("open the", false);
  await act(async () => dictation.props.onSendOnRelease?.());
  expect(dictation.finish).toHaveBeenCalledOnce();
  expect(onSubmit).not.toHaveBeenCalled();
  await say("open the shop.", true);
  await end({ complete: true });
  expect(onSubmit).toHaveBeenCalledOnce();
  expect(onSubmit.mock.calls[0][0]).toBe("open the shop.");
});

it("allows a background send on release only for an empty draft of a selected, shown session", async () => {
  await render({ hotkeys: true });
  await say("draft the owner wrote", true);
  // The owner sees a focused draft, so its words may go with the dictation.
  expect(dictation.props.sendOnReleaseReady?.(false)).toBe(true);
  // Without the focus nobody sees the draft: only an empty one may go.
  expect(dictation.props.sendOnReleaseReady?.(true)).toBe(false);
  await render({ hotkeys: true, enabled: false });
  expect(dictation.props.selected).toBe(false);
  await render({ hotkeys: false });
  expect(dictation.props.selected).toBe(false);
});

it("keeps the draft and says why when the last words fail", async () => {
  await render();
  await say("open the", false);
  await pressEnter();
  await end({ complete: true, problem: "Grok is offline." });
  expect(onSubmit).not.toHaveBeenCalled();
  expect(field().value).toBe("open the");
  expect(container.textContent).toContain("Grok is offline. The message was not sent.");
});

it("does not stop dictation for a send that is blocked", async () => {
  await render({ sendHeldReason: "The shop Host is offline." });
  await say("open the", false);
  await pressEnter();
  expect(dictation.finish).not.toHaveBeenCalled();
  expect(onSubmit).not.toHaveBeenCalled();
  expect(container.textContent).toContain("The shop Host is offline.");
});

it.each([
  [
    "image",
    {
      "text/plain": "Look",
      "text/html": '<p>Look</p><img src="https://shop.example/a.png">',
    },
  ],
  ["long text", { "text/plain": "shop ".repeat(20_000) }],
])("cancels a Send that waits for dictation when a pasted %s fails", async (_name, data) => {
  await render();
  await say("open the", false);
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      getData: (type: string) => (data as Record<string, string>)[type] ?? "",
      types: Object.keys(data),
      files: [],
      items: [],
    },
  });
  await act(async () => field().dispatchEvent(event));
  await pressEnter();
  // The paste reports its failed file before the last words arrive.
  await act(async () => paste.stopWaitingSend());
  await say("open the shop", true);
  await end({ complete: true });
  expect(onSubmit).not.toHaveBeenCalled();
  expect(field().value).toContain("open the shop");
});

it("cancels a Send that waits for dictation when the message gets other context", async () => {
  await render({ machineEnvironmentId: "desk" });
  await say("open the", false);
  await pressEnter();
  await render({ machineEnvironmentId: "laptop" });
  await say("open the shop", true);
  await end({ complete: true });
  expect(onSubmit).not.toHaveBeenCalled();
  expect(container.textContent).toContain("The draft changed, so the message was not sent.");
});

it("cancels a Send that waits for dictation when a message comes back", async () => {
  await render();
  await say("Ship it", false);
  await pressEnter();
  await render({
    recalledMessage: { id: "back", value: { text: "Check the shop", attachments: [] } },
  });
  await say("Ship it", true);
  await end({ complete: true });
  expect(onSubmit).not.toHaveBeenCalled();
  expect(field().value).toContain("Check the shop");
  expect(field().value).toContain("Ship it");
  expect(container.textContent).toContain("The draft changed, so the message was not sent.");
});

it("adds a returned message only after IME input ends", async () => {
  const onRecalledMessageApplied = vi.fn();
  const recalledMessage = { id: "back", value: { text: "Check the shop", attachments: [] } };
  await render({ initialDraft: "Mine" });
  await act(async () => field().dispatchEvent(new Event("compositionstart")));
  await render({ initialDraft: "Mine", recalledMessage, onRecalledMessageApplied });
  expect(field().value).toBe("Mine");
  expect(onRecalledMessageApplied).not.toHaveBeenCalled();
  await act(async () => {
    field().value = "Mine too";
    field().dispatchEvent(new Event("compositionend"));
    field().dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  expect(field().value).toBe("Check the shop\n\nMine too");
  expect(onRecalledMessageApplied).toHaveBeenCalledExactlyOnceWith("back");
});

it("matches the recognized text after an edit instead of adding the words again", async () => {
  await render();
  await say("open the", false);
  await act(async () => {
    field().value = "close the";
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await say("open the shop", true);
  expect(field().value.match(/shop/g)).toHaveLength(1);
  expect(field().value).not.toContain("open the");
  expect(container.querySelector("[data-kept-dictation]")).toBeNull();
});
