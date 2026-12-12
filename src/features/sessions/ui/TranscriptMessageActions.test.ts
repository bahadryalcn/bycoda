// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MESSAGE_ACTION_CONFIRM_MS, TurnOutputActions } from "./TranscriptMessageActions";

const copyMessage = vi.hoisted(() => vi.fn<(text: string) => Promise<void>>());
const playCue = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/tauri/clipboard", () => ({ copyMessage }));
vi.mock("../../settings/model/sounds", () => ({ playCue }));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  copyMessage.mockReset();
  playCue.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const render = (props: Parameters<typeof TurnOutputActions>[0]) =>
  act(() => root.render(createElement(TurnOutputActions, props)));
const button = (name: string) =>
  container.querySelector<HTMLButtonElement>(`[data-fbg-item][aria-label="${name}"]`);
const status = () => container.querySelector('[role="status"]')!.textContent;

it("shows a pending copy, confirms only after the clipboard accepted it, then returns to rest", async () => {
  let finish!: () => void;
  copyMessage.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
  render({ getText: () => "Answer" });
  const copy = button("Copy response")!;
  await act(async () => {
    copy.click();
    copy.click();
  });
  expect(copyMessage).toHaveBeenCalledExactlyOnceWith("Answer");
  expect(copy.getAttribute("aria-busy")).toBe("true");
  expect(button("Copied")).toBeNull();
  expect(playCue).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(button("Copied")).toBe(copy);
  expect(copy.getAttribute("data-button-tone")).toBe("success");
  expect(status()).toBe("Copied");
  expect(playCue).toHaveBeenCalledOnce();
  await act(async () => {
    vi.advanceTimersByTime(MESSAGE_ACTION_CONFIRM_MS + 1);
  });
  expect(button("Copy response")).toBe(copy);
  expect(status()).toBe("");
});

it("keeps a failed copy honest: reason, retry label, no confirmation sound", async () => {
  copyMessage.mockRejectedValueOnce(new Error("Clipboard unavailable"));
  render({ getText: () => "Answer" });
  await act(async () => button("Copy response")!.click());
  const alert = container.querySelector('[role="alert"]')!;
  expect(alert.textContent).toBe("Copy failed. Clipboard unavailable");
  const retry = button("Retry copy")!;
  expect(retry.getAttribute("data-button-tone")).toBe("danger");
  expect(button("Copied")).toBeNull();
  expect(status()).toBe("");
  expect(playCue).not.toHaveBeenCalled();
  // The error stays until the user retries; time does not clear it.
  await act(async () => {
    vi.advanceTimersByTime(MESSAGE_ACTION_CONFIRM_MS * 5);
  });
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  copyMessage.mockResolvedValueOnce();
  await act(async () => retry.click());
  expect(copyMessage).toHaveBeenCalledTimes(2);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(button("Copied")).toBe(retry);
});

it("saves to Notes only after persistence settles and keeps copy independent", async () => {
  let fail!: (reason: Error) => void;
  const onSave = vi.fn(() => new Promise<void>((_, reject) => (fail = reject)));
  render({ getText: () => "Answer", onSave });
  const more = button("More actions")!;
  const saveRow = () =>
    document.querySelector<HTMLButtonElement>('[role="menu"] [data-menu-id="save-note"]');
  await act(async () => more.click());
  await act(async () => saveRow()!.click());
  await act(async () => more.click());
  expect(saveRow()).toBeNull();
  expect(onSave).toHaveBeenCalledExactlyOnceWith("Answer");
  expect(more.getAttribute("aria-busy")).toBe("true");
  expect(button("Copy response")!.getAttribute("aria-busy")).toBeNull();
  await act(async () => fail(new Error("Storage unavailable")));
  expect(more.getAttribute("data-button-tone")).toBe("danger");
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Could not save note. Storage unavailable",
  );
  await act(async () => more.click());
  expect(saveRow()!.getAttribute("aria-label")).toBe("Retry save");
});

it("hands caller rows to More after Save, and their picks back to the caller", async () => {
  const onPick = vi.fn();
  const onOpenChange = vi.fn();
  render({
    getText: () => "Answer",
    onSave: vi.fn(),
    menu: {
      items: () => [{ kind: "item", id: "branch", label: "Branch from here" }],
      onPick,
      onOpenChange,
    },
  });
  await act(async () => button("More actions")!.click());
  expect(onOpenChange).toHaveBeenLastCalledWith(true);
  const rows = [...document.querySelectorAll('[role="menu"] [data-menu-id]')];
  expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
    "Save as note",
    "Branch from here",
  ]);
  await act(async () => (rows[1] as HTMLButtonElement).click());
  expect(onPick).toHaveBeenCalledExactlyOnceWith("branch");
  expect(onOpenChange).toHaveBeenLastCalledWith(false);
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it("replies in one click and keeps a refused reply visible until it succeeds", async () => {
  const onReply = vi.fn<() => boolean>().mockReturnValueOnce(false).mockReturnValueOnce(true);
  render({ getText: () => "Answer", onReply });
  const reply = button("Reply to this answer")!;
  await act(async () => reply.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Could not add this answer to your message.",
  );
  expect(reply.getAttribute("data-button-tone")).toBe("danger");
  await act(async () => reply.click());
  expect(onReply).toHaveBeenCalledTimes(2);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(status()).toBe("Answer added to your message");
});

it("offers no Reply or More without a reply target, note target or caller rows", () => {
  render({ getText: () => "Answer" });
  expect(
    [...container.querySelectorAll("[data-fbg-item]")].map((item) =>
      item.getAttribute("aria-label"),
    ),
  ).toEqual(["Copy response"]);
});

it("drops an outcome that belongs to replaced text and ignores its late result", async () => {
  let finish!: () => void;
  copyMessage.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
  render({ getText: () => "First" });
  await act(async () => button("Copy response")!.click());
  render({ getText: () => "Second" });
  await act(async () => finish());
  expect(button("Copied")).toBeNull();
  expect(button("Copy response")!.getAttribute("aria-busy")).toBeNull();
});

it("renders nothing without text or extra actions, and extra actions alone still render", () => {
  render({});
  expect(container.querySelector('[role="toolbar"]')).toBeNull();
  render({ extraItems: [{ id: "extra", label: "Turn metrics", icon: createElement("span") }] });
  expect(container.querySelectorAll("[data-fbg-item]")).toHaveLength(1);
});
