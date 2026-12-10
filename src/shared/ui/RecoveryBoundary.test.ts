// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RecoveryBoundary } from "./RecoveryBoundary";
import { FailureState, isModuleLoadError } from "./FailureState";
import { lazySurface } from "./lazySurface";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((el) => el.textContent === label)!;

it("contains a render failure and remounts only the failed view on retry", async () => {
  let fail = true;
  function View() {
    if (fail) throw new Error("View exploded");
    return createElement("p", null, "Recovered view");
  }
  const onBack = vi.fn();
  await act(async () =>
    root.render(createElement(RecoveryBoundary, { onBack, children: createElement(View) })),
  );
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(container.textContent).not.toContain("View exploded");
  await act(async () => button("Show details").click());
  expect(container.querySelector("pre")?.textContent).toContain("View exploded");
  expect(container.querySelector("pre")?.textContent).toContain("Component stack:");
  expect(container.querySelector("pre")?.textContent).toContain("View");
  const recorded = JSON.parse(localStorage.getItem("bycoda.diagnostics.lastRenderError")!);
  expect(recorded.message).toBe("View exploded");
  expect(recorded.componentStack).toContain("View");
  expect(Date.parse(recorded.at)).not.toBeNaN();
  await act(async () => button("Back to workspace").click());
  expect(onBack).toHaveBeenCalledOnce();
  fail = false;
  await act(async () => button("Try again").click());
  expect(container.textContent).toBe("Recovered view");
});

it("offers reload instead of a local remount on the full-window root", async () => {
  function View(): never {
    throw new Error("Root exploded");
  }
  await act(async () =>
    root.render(
      createElement(RecoveryBoundary, { fullScreen: true, children: createElement(View) }),
    ),
  );
  expect(container.textContent).toContain("Reload app");
  expect(container.textContent).not.toContain("Try again");
});

it("contains a rejected optional import and offers reload instead of a cached lazy retry", async () => {
  const View = lazySurface<object>(() =>
    Promise.reject(new Error("Failed to fetch dynamically imported module: /view.js")),
  );
  await act(async () => root.render(createElement(View)));
  expect(container.textContent).toContain("Reload app");
  expect(container.textContent).not.toContain("Try again");
});

it("offers real reload recovery for a rejected loader with an unrecognized message", async () => {
  const original = new Error("Dependency initialization was interrupted");
  const load = vi.fn(() => Promise.reject(original));
  const View = lazySurface(load);
  await act(async () => root.render(createElement(View)));
  expect(container.textContent).toContain("Reload app");
  expect(container.textContent).not.toContain("Try again");
  await act(async () => button("Show details").click());
  expect(container.querySelector("pre")?.textContent).toContain(original.message);
  expect(load).toHaveBeenCalledOnce();
});

it("keeps error details selectable and reports a denied clipboard write", async () => {
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
  await act(async () =>
    root.render(
      createElement(FailureState, {
        title: "Failed",
        description: "Retry",
        error: new Error("Diagnostic"),
        onRetry: vi.fn(),
      }),
    ),
  );
  await act(async () => button("Show details").click());
  await act(async () => button("Copy details").click());
  expect(container.querySelector('[role="status"]')?.textContent).toContain("Could not copy");
  expect(container.querySelector("pre")?.tabIndex).toBe(0);
  vi.mocked(navigator.clipboard.writeText).mockResolvedValue();
  await act(async () => button("Copy details").click());
  expect(button("Copied")).toBeDefined();
});

it("never marks replacement diagnostics copied when an earlier write finishes", async () => {
  let resolveCopy!: () => void;
  const write = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveCopy = resolve;
        }),
    )
    .mockResolvedValue(undefined);
  const render = async (error: string) =>
    act(async () => root.render(createElement(FailureState, { title: "Failed", error })));
  // Stack traces stay behind Show details; a short plain reason would be shown directly instead.
  await render("First diagnostic\n    at first (a.ts:1:1)");
  await act(async () => button("Show details").click());
  await act(async () => button("Copy details").click());
  await render("New diagnostic\n    at second (b.ts:2:2)");
  await act(async () => resolveCopy());
  expect(button("Copied")).toBeUndefined();
  expect(button("Copy details").getAttribute("aria-busy")).not.toBe("true");
  await act(async () => button("Copy details").click());
  expect(write).toHaveBeenLastCalledWith("Failed\n\nNew diagnostic\n    at second (b.ts:2:2)");
  expect(button("Copied")).toBeDefined();
  await render("Third diagnostic");
  expect(button("Copied")).toBeUndefined();
});

it("settles synchronous retry failures without an unhandled rejected click", async () => {
  const onRetry = vi.fn(() => {
    throw new Error("Request already reported its failure");
  });
  await act(async () => root.render(createElement(FailureState, { title: "Failed", onRetry })));
  await act(async () => button("Try again").click());
  await act(async () => button("Try again").click());
  expect(onRetry).toHaveBeenCalledTimes(2);
  expect(button("Try again").getAttribute("aria-busy")).not.toBe("true");
});

it.each([
  "Failed to fetch dynamically imported module: /app.js",
  "Importing a module script failed.",
  "error loading dynamically imported module",
  "Loading chunk 42 failed.",
  "Outdated Optimize Dep",
])("recognizes module recovery for %s", (message) => {
  expect(isModuleLoadError(new Error(message))).toBe(true);
  expect(isModuleLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
});

it("remounts a failed view when a reset key changes and reports the error and reset", async () => {
  let fail = true;
  function View() {
    if (fail) throw new Error("Keyed failure");
    return createElement("p", null, "Recovered by key");
  }
  const onError = vi.fn();
  const onReset = vi.fn();
  const render = (key: number) =>
    act(async () =>
      root.render(
        createElement(RecoveryBoundary, {
          resetKeys: [key],
          onError,
          onReset,
          children: createElement(View),
        }),
      ),
    );
  await render(1);
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(container.querySelector("h2")?.textContent).toBe("This view could not be displayed");
  expect(onError).toHaveBeenCalledOnce();
  // The same key keeps the failed state.
  await render(1);
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  fail = false;
  await render(2);
  expect(container.textContent).toBe("Recovered by key");
  expect(onReset).toHaveBeenCalledOnce();
});

it("does not loop when a view still fails after retry or after a reset key change", async () => {
  function View(): never {
    throw new Error("Always failing");
  }
  const render = (key: number) =>
    act(async () =>
      root.render(
        createElement(RecoveryBoundary, { resetKeys: [key], children: createElement(View) }),
      ),
    );
  await render(1);
  await act(async () => button("Try again").click());
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  await render(2);
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(button("Reload app")).toBeDefined();
});
