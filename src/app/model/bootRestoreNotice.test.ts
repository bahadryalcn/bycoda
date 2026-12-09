// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { showBootRestoreNotice } from "./bootRestoreNotice";

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  document.body.replaceChildren();
});

const buttons = (root: ParentNode, label: string) =>
  [...root.querySelectorAll("button")].filter((button) => button.textContent?.includes(label));

it("asks before Start fresh lets the window save over the unreadable layout", async () => {
  const startFresh = vi.fn();
  await act(async () => showBootRestoreNotice({ canRead: async () => false, startFresh }));
  expect(document.body.textContent).toContain("Could not restore your tabs");
  // The consequence is stated once, in the confirmation, not in the toast.
  expect(document.body.textContent).not.toContain("save over it");

  await act(async () => buttons(document.body, "Start fresh")[0]!.click());
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.textContent).toContain("cannot be recovered");
  expect(startFresh).not.toHaveBeenCalled();

  await act(async () => buttons(dialog, "Cancel")[0]!.click());
  expect(startFresh).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Could not restore your tabs");

  await act(async () => buttons(document.body, "Start fresh")[0]!.click());
  const again = document.querySelector<HTMLElement>('[role="dialog"]')!;
  await act(async () => buttons(again, "Start fresh")[0]!.click());
  expect(startFresh).toHaveBeenCalledTimes(1);
});

it("reloads automatically once the local Host recovers and the layout becomes readable", async () => {
  const listeners = new Set<() => void>();
  const subscribeRecovery = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const canRead = vi
    .fn<() => Promise<boolean>>()
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  const reload = vi.fn();

  let dismiss!: () => void;
  await act(async () => {
    dismiss = showBootRestoreNotice({
      canRead,
      startFresh: vi.fn(),
      subscribeRecovery,
      reload,
    });
  });

  try {
    await act(async () => {
      for (const listener of listeners) listener();
    });
    expect(canRead).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    // Background checks stay quiet instead of showing a manual-retry error.
    expect(document.body.textContent).not.toContain("still unreadable");

    await act(async () => {
      for (const listener of listeners) listener();
    });
    expect(canRead).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => dismiss());
  }
});

it("does not auto-reload while Start fresh confirmation is open or after dismissing", async () => {
  const listeners = new Set<() => void>();
  const subscribeRecovery = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const canRead = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
  const reload = vi.fn();

  await act(async () =>
    showBootRestoreNotice({
      canRead,
      startFresh: vi.fn(),
      subscribeRecovery,
      reload,
    }),
  );

  await act(async () => buttons(document.body, "Start fresh")[0]!.click());
  await act(async () => {
    for (const listener of listeners) listener();
  });
  expect(canRead).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();

  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  await act(async () => buttons(dialog, "Cancel")[0]!.click());
  const closeButton = document.querySelector<HTMLButtonElement>(
    'button[aria-label="Dismiss notice"]',
  );
  expect(closeButton).not.toBeNull();
  await act(async () => {
    closeButton!.click();
  });
  await act(async () => {
    for (const listener of listeners) listener();
  });
  expect(reload).not.toHaveBeenCalled();
});
