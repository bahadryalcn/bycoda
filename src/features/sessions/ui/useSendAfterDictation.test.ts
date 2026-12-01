// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { holdDictationDuringComposition, insertDictatedText } from "./composerTextareaEdit";
import { dictationBox } from "./dictatedText";
import { SEND_WAIT_MS, useSendAfterDictation } from "./useSendAfterDictation";

type Result = { complete: boolean; problem?: string };
let root: Root;
let field: HTMLTextAreaElement;
let finish: (result: Result) => void;
let dictating: boolean;
let chat: string;
let intent: number;
let turn: number;
let finishing: string | null;
let waitForDictation: (queue: boolean) => boolean;
const sent = vi.fn<(text: string, queue: boolean) => void>();
const stop = vi.fn();

function Box() {
  const result = useSendAfterDictation({
    field: { current: field },
    dictation: {
      current: {
        finish: () => {
          if (!dictating) return undefined;
          stop();
          return new Promise<Result>((resolve) => {
            finish = resolve;
          });
        },
      },
    },
    identity: () => chat,
    intent: () => intent,
    turn: () => turn,
    send: (queue) => sent(field.value, queue),
  });
  ({ finishing, waitForDictation } = result);
  return null;
}

const begin = (queue = false) =>
  act(async () => {
    expect(waitForDictation(queue)).toBe(true);
  });
const end = (result: Result) => act(async () => finish(result));

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  field = document.createElement("textarea");
  dictating = true;
  chat = "shop";
  intent = 0;
  turn = 0;
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Box)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("does not wait when dictation is off", () => {
  dictating = false;
  expect(waitForDictation(false)).toBe(false);
  expect(finishing).toBeNull();
});

it("stops dictation, shows that it finishes and sends the final text exactly once", async () => {
  insertDictatedText(field, "open the", false, "one");
  await begin();
  expect(finishing).toBe("send");
  // Pressing Send again neither sends nor starts another wait.
  expect(waitForDictation(false)).toBe(true);
  expect(stop).toHaveBeenCalledOnce();
  expect(sent).not.toHaveBeenCalled();
  insertDictatedText(field, "open the shop.", true, "one", "open the shop.");
  await end({ complete: true });
  expect(sent.mock.calls).toEqual([["open the shop.", false]]);
  expect(finishing).toBeNull();
  await act(async () => vi.advanceTimersByTime(SEND_WAIT_MS * 2));
  expect(sent).toHaveBeenCalledOnce();
});

it("keeps the queue action", async () => {
  field.value = "open the shop";
  await begin(true);
  expect(finishing).toBe("queue");
  await end({ complete: true });
  expect(sent.mock.calls).toEqual([["open the shop", true]]);
});

it("keeps the draft and says why when dictation takes too long", async () => {
  insertDictatedText(field, "open the", false, "one");
  await begin();
  await act(async () => vi.advanceTimersByTime(SEND_WAIT_MS));
  expect(dictationBox(field).notice).toContain("took too long");
  expect(field.value).toBe("open the");
  expect(finishing).toBeNull();
  // Late words still reach the draft, but nothing is sent and the reason stays.
  insertDictatedText(field, "open the shop", true, "one", "open the shop");
  await end({ complete: true });
  expect(field.value).toBe("open the shop");
  expect(sent).not.toHaveBeenCalled();
  expect(dictationBox(field).notice).toContain("took too long");
});

it.each<[string, Result, string]>([
  ["recognition fails", { complete: true, problem: "Grok is offline." }, "Grok is offline."],
  ["dictation is cancelled", { complete: false }, "cancelled"],
])("sends nothing when %s", async (_name, result, reason) => {
  field.value = "open the shop";
  await begin();
  await end(result);
  expect(sent).not.toHaveBeenCalled();
  expect(field.value).toBe("open the shop");
  expect(dictationBox(field).notice).toContain(reason);
});

it("sends nothing while final text waits outside the draft", async () => {
  insertDictatedText(field, "send the male", false, "one");
  field.value = "send the post";
  await begin();
  insertDictatedText(field, "send the mail", true, "one", "send the mail");
  await end({ complete: true });
  expect(sent).not.toHaveBeenCalled();
  expect(dictationBox(field).kept).toEqual([{ id: "one", text: "send the mail" }]);
  expect(dictationBox(field).notice).toContain("Insert or dismiss it");
});

it.each<[string, () => void]>([
  ["the owner types", () => field.dispatchEvent(new Event("beforeinput"))],
  ["the owner stops the send", () => (intent += 1)],
])("sends nothing when %s during the wait", async (_name, change) => {
  field.value = "open the shop";
  await begin();
  change();
  await end({ complete: true });
  expect(sent).not.toHaveBeenCalled();
  expect(dictationBox(field).notice).toContain("The draft changed");
});

it("says that the turn ended when that stopped the send", async () => {
  field.value = "open the shop";
  await begin(true);
  intent += 1;
  turn += 1;
  await end({ complete: true });
  expect(sent).not.toHaveBeenCalled();
  expect(dictationBox(field).notice).toContain("The turn ended");
});

it("sends later words after the text the owner edited", async () => {
  insertDictatedText(field, "please delete old logs", false, "one");
  field.value = "please delete tmp logs";
  field.setSelectionRange(17, 17);
  await begin();
  const final = "please delete old logs but not the backups";
  insertDictatedText(field, final, true, "one", final);
  await end({ complete: true });
  expect(sent.mock.calls).toEqual([["please delete tmp logs but not the backups", false]]);
});

it("does not send when later words have no clear place", async () => {
  insertDictatedText(field, "delete old logs", false, "one");
  field.value = "delete old tmp";
  await begin();
  insertDictatedText(field, "delete old logs but wait", true, "one", "delete old logs but wait");
  await end({ complete: true });
  expect(sent).not.toHaveBeenCalled();
  expect(field.value).toBe("delete old tmp");
  expect(dictationBox(field).kept).toEqual([{ id: "one", text: "but wait" }]);
});

it("never sends from another chat or a closed box", async () => {
  await begin();
  chat = "other";
  await end({ complete: true });
  expect(sent).not.toHaveBeenCalled();
  expect(dictationBox(field).notice).toBe("");

  await begin();
  await act(async () => root.unmount());
  await end({ complete: true });
  expect(sent).not.toHaveBeenCalled();
});

it("also waits for text that IME input holds back", async () => {
  dictating = false;
  const release = holdDictationDuringComposition(field);
  field.dispatchEvent(new Event("compositionstart"));
  insertDictatedText(field, "open the shop", true, "one", "open the shop");
  await begin();
  expect(sent).not.toHaveBeenCalled();
  field.dispatchEvent(new Event("compositionend"));
  await act(async () => vi.advanceTimersByTime(100));
  expect(sent.mock.calls).toEqual([["open the shop", false]]);
  release();
});
