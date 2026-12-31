// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountDevices } from "./AccountDevices";

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  revoke: vi.fn(),
  revokeOthers: vi.fn(),
  devices: [] as object[],
  isPending: false,
  isError: false,
}));
vi.mock("../../../shared/ui/ConfirmDialog", () => ({
  useConfirm: () => ({ confirm: mocks.confirm, dialog: null }),
}));
vi.mock("../hooks/useAccountData", () => ({
  useDevices: () => ({
    query: {
      data: mocks.devices,
      isPending: mocks.isPending,
      isError: mocks.isError,
      isSuccess: !mocks.isPending && !mocks.isError,
    },
    rename: { mutateAsync: vi.fn() },
    revoke: { mutateAsync: mocks.revoke, isPending: false },
    revokeOthers: { mutateAsync: mocks.revokeOthers, isPending: false },
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const device = (id: string) => ({
  id,
  name: id,
  platform: "windows",
  osVersion: "11",
  appVersion: "1",
  createdAt: "2026-11-08T10:00:00Z",
  lastSeenAt: "2026-11-08T10:00:00Z",
  revokedAt: null,
  current: false,
});
let root: Root;
let container: HTMLDivElement;
const bulk = () =>
  [...container.querySelectorAll("button")].find(
    (b) => b.textContent === "Sign out of all other devices",
  );
const onSignOutThisDevice = vi.fn();
const thisDevice = () =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === "Remove this computer");
const render = async (currentDeviceId: string | null = "a") => {
  await act(async () =>
    root.render(createElement(AccountDevices, { currentDeviceId, onSignOutThisDevice })),
  );
};

describe("AccountDevices sign out of other devices", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    mocks.confirm.mockReset();
    mocks.revoke.mockReset().mockResolvedValue(undefined);
    onSignOutThisDevice.mockReset();
    mocks.revokeOthers.mockReset().mockResolvedValue({ revoked: 1 });
    mocks.isPending = false;
    mocks.isError = false;
  });
  afterEach(() => act(() => root.unmount()));

  it.each(["pending", "error"])("does not claim an empty phone list while %s", async (state) => {
    mocks.devices = [];
    mocks.isPending = state === "pending";
    mocks.isError = state === "error";
    await render();
    expect(container.textContent).not.toContain("No phone signed in");
    if (state === "pending") {
      expect(container.querySelector("[data-shape]")).not.toBeNull();
      await vi.waitFor(() =>
        expect(
          container.querySelector('[role="status"][aria-label*="Loading devices"]'),
        ).not.toBeNull(),
      );
    } else {
      await vi.waitFor(() =>
        expect(container.textContent).toContain("Could not load your devices"),
      );
    }
  });

  it("shows the phone empty state only after a successful list", async () => {
    mocks.devices = [];
    await render();
    expect(container.textContent).toContain("No phone signed in");
  });

  it.each([
    ["its id", "a", false],
    ["the server's current flag alone", null, true],
  ])("removes this computer, known by %s, and signs it out", async (_name, currentId, current) => {
    mocks.devices = [{ ...device("a"), kind: "desktop", current }];
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValue(true);
    await render(currentId);
    await act(async () => thisDevice()!.click());
    expect(mocks.confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: "Remove this computer?" }),
    );
    expect(mocks.revoke).not.toHaveBeenCalled();

    mocks.revoke.mockRejectedValueOnce(new Error("down"));
    await act(async () => thisDevice()!.click());
    expect(onSignOutThisDevice).not.toHaveBeenCalled();

    await act(async () => thisDevice()!.click());
    expect(onSignOutThisDevice).toHaveBeenCalledTimes(1);
  });

  it("is offered only with more than one device", async () => {
    mocks.devices = [device("a")];
    await render();
    expect(bulk()).toBeUndefined();
  });

  it("revokes the others after confirmation", async () => {
    mocks.devices = [device("a"), device("b")];
    mocks.confirm.mockResolvedValue(true);
    await render();
    await act(async () => bulk()!.click());
    expect(mocks.revokeOthers).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the confirmation is declined", async () => {
    mocks.devices = [device("a"), device("b")];
    mocks.confirm.mockResolvedValue(false);
    await render();
    await act(async () => bulk()!.click());
    expect(mocks.revokeOthers).not.toHaveBeenCalled();
  });
});
