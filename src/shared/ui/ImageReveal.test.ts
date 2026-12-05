// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ImageReveal } from "./ImageReveal";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("renders a busy grid status while loading and dissolves then unmounts once ready", () => {
  act(() =>
    root.render(
      createElement(ImageReveal, {
        loading: true,
        label: "Generating image…",
        caption: "Generating image…",
      }),
    ),
  );

  const overlay = container.querySelector<HTMLElement>("[data-image-reveal]")!;
  expect(overlay).not.toBeNull();
  expect(overlay.dataset.state).toBe("loading");
  expect(overlay.getAttribute("role")).toBe("status");
  expect(overlay.getAttribute("aria-label")).toBe("Generating image…");
  expect(overlay.querySelectorAll("[data-cell]").length).toBe(24);
  expect(overlay.textContent).toContain("Generating image…");

  act(() =>
    root.render(
      createElement(ImageReveal, {
        loading: false,
        label: "Generating image…",
        caption: "Generating image…",
      }),
    ),
  );

  const revealing = container.querySelector<HTMLElement>("[data-image-reveal]")!;
  expect(revealing).not.toBeNull();
  expect(revealing.dataset.state).toBe("revealing");
  expect(revealing.getAttribute("role")).toBeNull();
  expect(revealing.getAttribute("aria-hidden")).toBe("true");

  act(() => {
    vi.advanceTimersByTime(700);
  });

  expect(container.querySelector("[data-image-reveal]")).toBeNull();
});

it("renders nothing when mounted already loaded", () => {
  act(() => root.render(createElement(ImageReveal, { loading: false })));
  expect(container.querySelector("[data-image-reveal]")).toBeNull();
});
