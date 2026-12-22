// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { HostShellRow } from "./HostShellRow";

it("does not show Automatic as the saved choice of a machine that was never read", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const row = (loading: boolean) =>
    createElement(HostShellRow, {
      name: "Server",
      kind: "remote",
      listed: null,
      chosen: "",
      effectiveId: undefined,
      missing: false,
      loading,
      disabled: false,
      refreshDisabled: false,
      selectLabel: "Default shell",
      refreshLabel: "Read current shell",
      onChoose: () => {},
      onRefresh: () => {},
    });
  await act(async () => root.render(row(true)));
  expect(container.textContent).toContain("Loading…");
  await act(async () => root.render(row(false)));
  expect(container.textContent).toContain("Unavailable");
  expect(container.textContent).not.toContain("Automatic");
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
