// @vitest-environment happy-dom
import { act, createElement, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { returnToComposer } from "../model/composerIntake";
import { holdDictationDuringComposition, insertDictatedText } from "./composerTextareaEdit";
import { useComposerIntake } from "./useComposerIntake";

vi.mock("../../voice/public/dictationActivity", () => ({ activeDictations: () => [] }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("refuses a returned text while the last dictated words wait for IME input to settle", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const restore = vi.fn();
  const el = document.createElement("textarea");
  function Probe() {
    const field = useRef<HTMLTextAreaElement | null>(el);
    useComposerIntake({ sessionId: "shop-tab", field, occupied: () => false, restore });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  const release = holdDictationDuringComposition(el);
  el.dispatchEvent(new Event("compositionstart"));
  insertDictatedText(el, "and the totals", true, "one");
  // The dictation and the IME input have ended, and the field is still empty.
  el.dispatchEvent(new Event("compositionend"));
  expect(el.value).toBe("");
  expect(returnToComposer("shop-tab", "Check the shop")).toBe(false);
  vi.advanceTimersByTime(60);
  expect(el.value).toBe("and the totals");
  expect(returnToComposer("shop-tab", "Check the shop")).toBe(false);
  el.value = "";
  expect(returnToComposer("shop-tab", "Check the shop")).toBe(true);
  expect(restore.mock.calls).toEqual([["Check the shop"]]);
  release();
  await act(async () => root.unmount());
});
