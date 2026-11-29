// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatSearchResults } from "./ChatSearchResults";
import { chatEntries, type ChatProjectGroup } from "../model/chatSearch";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const session = (id: string) => ({
  id,
  sessionId: id,
  title: `title ${id}`,
  titleRanges: [],
  harness: "cursor" as const,
  updatedAt: 1,
  archived: false,
  hitCount: 0,
  hits: [],
});

it("moves the highlight only on real pointer movement, not on rows scrolled under the pointer", async () => {
  const groups: ChatProjectGroup[] = [
    { key: "/repo", cwd: "/repo", name: "repo", sessions: [session("a"), session("b")] },
  ];
  const onActive = vi.fn();
  await act(async () =>
    root.render(
      createElement(ChatSearchResults, {
        listId: "chat",
        groups,
        entries: chatEntries(groups),
        active: 0,
        onActive,
        onOpen: vi.fn(),
      }),
    ),
  );
  const rows = [...host.querySelectorAll<HTMLElement>('[role="option"]')];
  const move = (row: HTMLElement, clientY: number) => {
    row.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 10, clientY }));
    row.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 10, clientY }));
  };
  await act(async () => move(rows[0], 20));
  // A wheel scroll slides the next row under the resting pointer.
  await act(async () => {
    rows[0].dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 40 }));
    rows[1].dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    move(rows[1], 20);
  });
  expect(onActive).not.toHaveBeenCalled();
  await act(async () => move(rows[1], 24));
  expect(onActive).toHaveBeenCalledWith(1);
});
