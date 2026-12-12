// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  InboxCodeSkeleton,
  InboxCommentsSkeleton,
  InboxDetailSkeleton,
  InboxListSkeleton,
} from "./InboxLoadingSkeletons";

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

it("matches the loaded Inbox anatomy: stacked rows, body-only detail, comment cards", () => {
  const compact = render(createElement(InboxListSkeleton, { label: "Loading issues…" }));
  const comfortable = render(
    createElement(InboxListSkeleton, { label: "Loading issues…", comfortable: true }),
  );
  // Comfortable rows are taller (two-line title, labels), so fewer fill the column.
  const rows = (view: { container: HTMLElement }) =>
    view.container.querySelector(".p-1\\.5")?.children.length ?? 0;
  expect(rows(comfortable)).toBeLessThan(rows(compact));
  compact.unmount();
  comfortable.unmount();

  const withHeader = render(createElement(InboxDetailSkeleton, {}));
  const bodyOnly = render(createElement(InboxDetailSkeleton, { header: false }));
  expect(bodyOnly.container.querySelectorAll("[data-shape]").length).toBe(
    withHeader.container.querySelectorAll("[data-shape]").length - 2,
  );
  withHeader.unmount();
  bodyOnly.unmount();

  const comments = render(createElement(InboxCommentsSkeleton, { label: "Loading comments" }));
  expect(comments.container.querySelectorAll("[data-surface-frame='card']")).toHaveLength(2);
  comments.unmount();
});
