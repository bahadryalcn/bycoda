// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { McpConnectionCheck } from "./McpConnectionCheck";

afterEach(() => vi.unstubAllGlobals());

it("says it is checking while a test runs, not that nothing was checked", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const reply = Promise.withResolvers<{ checkedAt: number; toolCount: number; tools: string[] }>();
  await act(async () =>
    root.render(createElement(McpConnectionCheck, { check: () => reply.promise, disabled: false })),
  );
  expect(container.textContent).toContain("Not checked");
  await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
  expect(container.textContent).toContain("Checking…");
  expect(container.textContent).not.toContain("Not checked");
  await act(async () => reply.resolve({ checkedAt: 0, toolCount: 0, tools: [] }));
  expect(container.textContent).not.toContain("Checking…");
  await act(async () => root.unmount());
  container.remove();
});
