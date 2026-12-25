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

it("keeps shell selection on the select instead of duplicating Set as default buttons in the inventory", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(HostShellRow, {
        name: "This computer",
        kind: "local",
        listed: {
          defaultId: "pwsh",
          profiles: [
            { id: "pwsh", name: "PowerShell", path: "C:\\pwsh.exe", kind: "powershell" },
            { id: "bash", name: "Git Bash", path: "C:\\bash.exe", kind: "bash" },
          ],
        },
        chosen: "bash",
        effectiveId: "bash",
        missing: false,
        loading: false,
        disabled: false,
        refreshDisabled: false,
        selectLabel: "Default terminal profile",
        refreshLabel: "Look again",
        onChoose: () => {},
        onRefresh: () => {},
      }),
    ),
  );
  const toggle = container.querySelector<HTMLButtonElement>(
    '[aria-label="Available shells on This computer"]',
  )!;
  await act(async () => toggle.click());
  const items = [...container.querySelectorAll(".terminal-shell-item")];
  expect(items).toHaveLength(2);
  expect(items[0].textContent).toContain("PowerShell");
  expect(items[0].textContent).not.toContain("Set as default");
  expect(items[1].textContent).toContain("Git Bash");
  expect(items[1].querySelector('[data-status="done"]')?.textContent).toBe("Default");
  expect(container.textContent).not.toContain("Set as default");
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
