// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PrHeader } from "./PrHeader";

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

it("holds the pull request header's meta lines until the detail arrives", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      createElement(PrHeader, {
        pullRequest: { repo: "acme/app", number: 7 } as never,
        url: "",
        title: "Keep drafts",
      }),
    ),
  );
  const pending = container.querySelector("[data-pr-header-pending]");
  expect(pending?.getAttribute("aria-hidden")).toBe("true");
  expect(pending?.querySelectorAll("[data-shape]").length).toBe(2);
  expect(container.querySelector("[data-pr-header-meta]")).toBeNull();
  act(() => root.unmount());
});
