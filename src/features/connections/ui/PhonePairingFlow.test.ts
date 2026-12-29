// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "../../../shared/i18n";
import { copyText } from "../../../platform/tauri/clipboard";
import { PhonePairingFlow } from "./PhonePairingFlow";
import type { MobileAccessStatus } from "../../../integrations/mobile-access";
import type { PhonePairingFlowProps, PhonePairingState } from "../model/phonePairingTypes";
import type { RemoteMachine } from "../model/protocol";

vi.mock("../../../platform/tauri/clipboard", () => ({ copyText: vi.fn(async () => undefined) }));
vi.mock("../../account", () => ({ watchPairingView: () => () => undefined }));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const machine: RemoteMachine = {
  id: "local",
  name: "This computer",
  environmentId: "env",
  endpoint: "http://127.0.0.1:3774",
};
const lan: MobileAccessStatus = { state: "ready", mode: "lan", endpoint: "http://192.168.1.5:1" };
const tailscale: MobileAccessStatus = {
  state: "ready",
  mode: "tailscale",
  endpoint: "http://100.64.1.5:1",
};
const onShowCode = vi.fn();
const onRefresh = vi.fn();
const noop = () => undefined;
const render = (state: PhonePairingState) =>
  act(async () =>
    root.render(
      createElement(PhonePairingFlow, {
        machines: [machine],
        state: state as PhonePairingFlowProps["state"],
        onSelect: noop,
        onClose: noop,
        onRefresh,
        onShowCode,
      }),
    ),
  );
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((entry) => entry.textContent?.includes(label));

it("offers one action before the code, with no network to choose", async () => {
  await render({
    stage: "access",
    machine,
    access: { lan: { state: "setup-required" }, tailscale: { state: "unavailable" } },
  });
  expect(container.querySelectorAll("button")).toHaveLength(1);
  expect(container.textContent).not.toMatch(/Tailscale|Public|Local network/);
  await act(async () => button("Show QR code")!.click());
  expect(onShowCode).toHaveBeenCalledExactlyOnceWith();
});

it("says why no code can be shown and offers the one next step", async () => {
  await render({
    stage: "access",
    machine,
    access: { lan: { state: "unavailable", addresses: [] }, tailscale: { state: "unavailable" } },
  });
  expect(container.textContent).toContain("Connect it to Wi-Fi, then check again.");
  expect(button("Show QR code")).toBeUndefined();
  await act(async () => button("Check again")!.click());
  expect(onRefresh).toHaveBeenCalledOnce();

  onShowCode.mockClear();
  await render({
    stage: "access",
    machine,
    access: {
      lan: { state: "unavailable", reason: "The port is taken.", addresses: ["10.0.0.4"] },
    },
  });
  expect(container.textContent).toContain("The port is taken.");
  await act(async () => button("Try again")!.click());
  expect(onShowCode).toHaveBeenCalledExactlyOnceWith("10.0.0.4");
});

it("says where the code works and the one thing that widens it", async () => {
  const session = { pairingId: "p1", code: {}, endsAt: 0 };
  const shown = (access: object) =>
    render({
      stage: "qr",
      machine,
      access,
      session,
      remainingSeconds: 90,
    } as unknown as PhonePairingState);
  await shown({ lan, tailscale });
  expect(container.textContent).toContain("Works at home and away");
  expect(button("Get Tailscale")).toBeUndefined();
  await shown({ lan, tailscale: { state: "unavailable", addresses: [] } });
  expect(container.textContent).toContain("Works at home only");
  expect(button("Get Tailscale")).toBeDefined();
  await shown({ tailscale });
  expect(container.textContent).toContain("Turn on Tailscale on your phone first.");
  expect(container.querySelector('[role="alert"], [role="status"]')).toBeNull();
  await shown({
    lan: {
      mode: "lan",
      state: "unavailable",
      reason: "The saved mobile port (63888) is in use. Free port 63888 and retry.",
    },
    tailscale,
  });
  expect(container.textContent).toContain("Turn on Tailscale on your phone first.");
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "The saved mobile port (63888) is in use. Free port 63888 and retry.",
  );
  await shown({
    lan: { mode: "lan", state: "unavailable", addresses: [] },
    tailscale,
  });
  expect(container.querySelector('[role="alert"], [role="status"]')).toBeNull();

  try {
    await act(async () => {
      await setLanguagePreference("de");
    });
    await shown({
      lan: {
        ...lan,
        networkHint:
          "Windows treats this network as Public, which can block your phone. Set it to Private in Windows network settings.",
      },
      tailscale,
    });
    expect(container.textContent).not.toContain("Windows treats this network as Public");
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Windows stuft dieses Netzwerk als öffentlich ein",
    );

    await shown({
      lan: {
        mode: "lan",
        state: "unavailable",
        reason: "The saved mobile port (63888) is in use. Free port 63888 and retry.",
      },
      tailscale,
    });
    expect(container.textContent).not.toContain("The saved mobile port");
    expect(container.querySelector('[role="status"]')?.textContent).toContain("63888");

    await shown({
      lan: {
        mode: "lan",
        state: "unavailable",
        reason: "phone-pairing-error:invalid-response",
      },
      tailscale,
    });
    expect(container.textContent).not.toContain("phone-pairing-error");
    expect(container.textContent).not.toContain("Invalid phone pairing response");
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Kopplungsantwort");
  } finally {
    await act(async () => {
      await setLanguagePreference("en");
    });
  }
});

it("copies the same pairing code the QR shows, for the phone's Paste pairing code", async () => {
  const code = { v: 1, url: "http://192.168.1.5:61882", pairingId: "p1", secret: "s" };
  const state = {
    stage: "qr",
    machine,
    access: { lan },
    session: { pairingId: "p1", code },
    remainingSeconds: 90,
  } as unknown as PhonePairingState;
  await render(state);
  expect(container.textContent).toContain("choose Paste pairing code");
  const copy = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Copy code"),
  )!;
  await act(async () => copy.click());
  expect(copyText).toHaveBeenCalledWith(JSON.stringify(code));
  expect(container.textContent).toContain("Code copied");
});

it("exports the QR as PNG", async () => {
  const code = {
    kind: "bycoda.mobile-pairing",
    version: 1,
    endpoint: "http://192.168.1.20:3777",
    lanKey: "ab".repeat(32),
    routes: [{ endpoint: "http://100.101.102.103:3778", lanKey: "cd".repeat(32) }],
    environmentId: "env",
    name: "This computer",
    ticket: "a".repeat(43),
    expiresAt: new Date(Date.now() + 120_000).toISOString(),
  };
  const state = {
    stage: "qr",
    machine,
    access: { lan, tailscale },
    session: { pairingId: "p1", code },
    remainingSeconds: 90,
  } as unknown as PhonePairingState;
  await render(state);

  const fillRect = vi.fn();
  const drawImage = vi.fn();
  const ctx = { fillStyle: "", imageSmoothingEnabled: true, fillRect, drawImage };
  const getContext = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  const toDataURL = vi
    .spyOn(HTMLCanvasElement.prototype, "toDataURL")
    .mockReturnValue("data:image/png;base64,AAAA");
  const downloaded: Array<{ download: string; href: string }> = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloaded.push({ download: this.download, href: this.href });
  });
  class MockImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_value: string) {
      queueMicrotask(() => this.onload?.());
    }
  }
  vi.stubGlobal("Image", MockImage);

  const save = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Save QR"),
  )!;
  expect(save).toBeTruthy();
  await act(async () => {
    save.click();
    await Promise.resolve();
  });
  expect(fillRect).toHaveBeenCalledOnce();
  expect(drawImage).toHaveBeenCalledOnce();
  expect(downloaded).toEqual([
    { download: "bycoda-phone-qr.png", href: "data:image/png;base64,AAAA" },
  ]);

  getContext.mockReturnValue(null);
  await act(async () => {
    save.click();
    await Promise.resolve();
  });
  expect(container.textContent).toContain("The QR code could not be saved. Try again.");

  getContext.mockRestore();
  toDataURL.mockRestore();
  click.mockRestore();
});
