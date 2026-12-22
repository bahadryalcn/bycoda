// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openErrorDetails } from "../../features/sessions/ui/errorDetails.fixture";
import type { UpdaterSnapshot } from "../model/updater";
import { SidebarUpdateFooter } from "./SidebarUpdate";

const mocks = vi.hoisted(() => ({
  snapshot: {} as UpdaterSnapshot,
  snooze: vi.fn(),
  install: vi.fn(),
}));
vi.mock("../model/useAppUpdater", () => ({
  claimStartupUpdatePrompt: () => false,
  installAppUpdate: mocks.install,
  useAppUpdater: () => ({ snapshot: mocks.snapshot, setSnapshot: vi.fn() }),
}));
vi.mock("../model/updatePrompt", () => ({ snoozeUpdatePrompt: mocks.snooze }));
vi.mock("./GithubStarPrompt", () => ({ GithubStarPrompt: () => null }));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // The Details popover measures its anchor; jsdom has no ResizeObserver.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  mocks.snooze.mockClear();
  mocks.install.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function openPrompt(snapshot: UpdaterSnapshot) {
  mocks.snapshot = snapshot;
  await act(async () => root.render(createElement(SidebarUpdateFooter)));
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]');
  expect(trigger).not.toBeNull();
  await act(async () => trigger?.click());
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog).not.toBeNull();
  return dialog!;
}

function dialogButton(dialog: HTMLElement, label: string) {
  const button = Array.from(dialog.querySelectorAll("button")).find(
    (element) =>
      element.getAttribute("aria-label") === label || element.textContent?.trim() === label,
  );
  expect(button).toBeDefined();
  return button!;
}

it("snoozes an available update only when the reminder action is selected", async () => {
  const snapshot = {
    phase: "available",
    currentVersion: "1.0.0",
    availableVersion: "1.0.1",
  } satisfies UpdaterSnapshot;

  const firstDialog = await openPrompt(snapshot);
  await act(async () => dialogButton(firstDialog, "Close").click());
  expect(mocks.snooze).not.toHaveBeenCalled();

  const secondDialog = await openPrompt(snapshot);
  await act(async () => dialogButton(secondDialog, "Remind me tomorrow").click());
  expect(mocks.snooze).toHaveBeenCalledOnce();
});

it("shows a versionless failure and lets the user close it without snoozing", async () => {
  const dialog = await openPrompt({
    phase: "error",
    currentVersion: "1.0.0",
    error: "Update service unavailable",
  });

  expect(dialog.querySelector("h2")?.textContent).toBe("Update failed");
  expect(dialog.textContent).toContain("Could not update the app");
  expect(openErrorDetails(dialog)).toContain("Update service unavailable");
  expect(dialog.textContent).not.toContain("Remind me tomorrow");
  const close = Array.from(dialog.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === "Close",
  );
  expect(close).toBeDefined();
  await act(async () => close?.click());
  expect(mocks.snooze).not.toHaveBeenCalled();
});

it("installs directly without a second confirmation from the update dialog", async () => {
  const dialog = await openPrompt({
    phase: "available",
    currentVersion: "1.0.0",
    availableVersion: "1.0.1",
  });

  await act(async () => dialogButton(dialog, "Update to 1.0.1").click());
  expect(mocks.install).toHaveBeenCalledWith(expect.any(Function), { confirmed: true });
});

it("shows a running install as updating, with progress and no reminder", async () => {
  const dialog = await openPrompt({
    phase: "downloading",
    currentVersion: "1.0.0",
    availableVersion: "1.0.1",
    progress: 42,
  });

  expect(dialog.querySelector("h2")?.textContent).toBe("Updating bycoda…");
  expect(dialog.textContent).not.toContain("Remind me tomorrow");
  expect(dialog.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("42");
  // The title and the bar say it: no busy button, and no second dismiss control.
  expect(dialog.querySelector('button[aria-busy="true"]')).toBeNull();
  expect(dialog.querySelector("[data-github-star-prompt]")).toBeNull();
  // Closing only hides the dialog: the download is neither cancelled nor snoozed.
  const close = Array.from(dialog.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === "Close",
  )!;
  await act(async () => close.click());
  expect(mocks.snooze).not.toHaveBeenCalled();
  expect(mocks.install).not.toHaveBeenCalled();
});
