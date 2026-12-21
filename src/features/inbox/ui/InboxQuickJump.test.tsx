// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vitest";
import { JumpDialog } from "./InboxQuickJump";
import { isJumpShortcut } from "../model/inboxQuickJump";
it("leaves editors and composing keystrokes alone", () => {
  const editor = document.createElement("textarea");
  const check = vi.fn((event: KeyboardEvent) => isJumpShortcut(event));
  editor.addEventListener("keydown", check);
  editor.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }));
  expect(check).toHaveReturnedWith(false);
  expect(
    isJumpShortcut(new KeyboardEvent("keydown", { key: "k", metaKey: true, isComposing: true })),
  ).toBe(false);
  expect(isJumpShortcut(new KeyboardEvent("keydown", { key: "k", metaKey: true }))).toBe(true);
});
it("opens only the chosen entry after keyboard navigation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const first = vi.fn(),
    second = vi.fn();
  try {
    await act(async () =>
      root.render(
        <JumpDialog
          entries={[
            { id: "1", label: "first", open: first },
            { id: "2", label: "second", open: second },
          ]}
          close={() => {}}
        />,
      ),
    );
    const input = document.querySelector("input")!;
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
