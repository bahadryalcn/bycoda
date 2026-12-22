// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { McpProjectCredentials } from "./McpProjectCredentials";

vi.mock("../../../shared/model/appConfirm", () => ({ confirmInApp: async () => true }));

afterEach(() => vi.unstubAllGlobals());

it("shows progress on Remove, not on Save, while credentials are removed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const reply = Promise.withResolvers<{ configured: boolean; kind: "http" | "stdio" }>();
  const request = vi.fn(() => reply.promise);
  const onClose = vi.fn();
  await act(async () =>
    root.render(
      createElement(McpProjectCredentials, {
        name: "docs",
        machineName: "This computer",
        kind: "http",
        configured: true,
        request,
        onClose,
      }),
    ),
  );
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === label,
    )!;
  await act(async () => button("Remove credentials").click());
  expect(request).toHaveBeenCalledWith("clear", "docs", undefined);
  expect(button("Remove credentials").getAttribute("aria-busy")).toBe("true");
  expect(button("Save credentials").getAttribute("aria-busy")).not.toBe("true");
  await act(async () => reply.resolve({ configured: false, kind: "http" }));
  expect(onClose).toHaveBeenCalled();
  await act(async () => root.unmount());
  container.remove();
});
