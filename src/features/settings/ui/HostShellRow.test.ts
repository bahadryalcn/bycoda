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

it("keeps shell options inside the select without a duplicate expandable inventory", async () => {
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
        selectLabel: "Default shell",
        refreshLabel: "Look again",
        onChoose: () => {},
        onRefresh: () => {},
      }),
    ),
  );
  expect(container.querySelector('[aria-label="Available shells on This computer"]')).toBeNull();
  expect(container.querySelectorAll(".terminal-shell-item")).toHaveLength(0);
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
  await act(async () => trigger.click());
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  const bashOption = options.find((option) => option.textContent?.includes("Git Bash"))!;
  expect(bashOption.textContent).toContain("C:\\bash.exe");
  expect(bashOption.textContent).toContain("Default");
  expect(container.textContent).not.toContain("Set as default");
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("shows an unavailable choice and warning feedback when the saved shell is missing", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onChoose = vi.fn();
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
          profiles: [{ id: "pwsh", name: "PowerShell", path: "C:\\pwsh.exe", kind: "powershell" }],
        },
        chosen: "fish",
        effectiveId: "pwsh",
        missing: true,
        loading: false,
        disabled: false,
        refreshDisabled: false,
        selectLabel: "Default shell",
        refreshLabel: "Look again",
        onChoose,
        onRefresh: () => {},
      }),
    ),
  );
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
  expect(trigger.textContent).toContain("Unavailable (using PowerShell)");
  expect(trigger.textContent).not.toContain("Automatic");
  const warning = container.querySelector('[data-state="warning"]')!;
  expect(warning).not.toBeNull();
  expect(warning.textContent).toContain(
    "The shell you picked is no longer installed, so the system default is used.",
  );
  const restore = [...warning.querySelectorAll("button")].find(
    (button) => button.textContent === "Restore default",
  )!;
  await act(async () => restore.click());
  expect(onChoose).toHaveBeenCalledWith("");
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("renders the empty shell state directly in row feedback when no shells are found", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(HostShellRow, {
        name: "This computer",
        kind: "local",
        listed: { defaultId: null, profiles: [] },
        chosen: "",
        effectiveId: undefined,
        missing: false,
        loading: false,
        disabled: false,
        refreshDisabled: false,
        selectLabel: "Default shell",
        refreshLabel: "Look again",
        onChoose: () => {},
        onRefresh: () => {},
      }),
    ),
  );
  expect(container.querySelector(".terminal-host-feedback")?.textContent).toContain(
    "No shells found",
  );
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
