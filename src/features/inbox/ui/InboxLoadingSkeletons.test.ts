// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InboxCodeSkeleton, InboxDetailSkeleton, InboxListSkeleton } from "./InboxLoadingSkeletons";

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

function render(element: ReturnType<typeof createElement>) {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(element));
  return { container, unmount: () => act(() => root.unmount()) };
}

it("shows shaped placeholders instead of a bare loading line while the Inbox loads", () => {
  const list = render(createElement(InboxListSkeleton, { label: "Loading issues…" }));
  const detail = render(createElement(InboxDetailSkeleton, { label: "Loading item" }));
  const code = render(createElement(InboxCodeSkeleton, { label: "Loading diff…" }));
  for (const view of [list, detail, code]) {
    expect(view.container.querySelector("[data-shape]")).not.toBeNull();
    expect(view.container.textContent).not.toContain("Loading…");
    view.unmount();
  }
});
