// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { copyText } from "../../../platform/tauri/clipboard";
import { PhonePairingFlow } from "./PhonePairingFlow";
import type { PhonePairingState } from "../model/phonePairingTypes";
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

it("copies the same pairing code the QR shows, for the phone's Paste pairing code", async () => {
  const code = { v: 1, url: "http://192.168.1.5:61882", pairingId: "p1", secret: "s" };
  const state = {
    stage: "qr",
    machine,
    access: { state: "ready" },
    session: { pairingId: "p1", code },
    remainingSeconds: 90,
  } as unknown as PhonePairingState;
  const noop = () => undefined;
  await act(async () =>
    root.render(
      createElement(PhonePairingFlow, {
        variant: "dialog",
        machines: [machine],
        state,
        onSelect: noop,
        onMode: noop,
        onClose: noop,
        onRefresh: noop,
        onEnable: noop,
        onDisable: noop,
        onCreate: noop,
        onRegenerate: noop,
      } as unknown as Parameters<typeof PhonePairingFlow>[0]),
    ),
  );
  expect(container.textContent).toContain("choose Paste pairing code");
  const copy = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Copy code"),
  )!;
  await act(async () => copy.click());
  expect(copyText).toHaveBeenCalledWith(JSON.stringify(code));
  expect(container.textContent).toContain("Code copied");
});

it("shows the dual-route indicator when LAN and Tailscale routes are both present and exports the QR as PNG", async () => {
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
    access: { state: "ready" },
    session: { pairingId: "p1", code },
    remainingSeconds: 90,
  } as unknown as PhonePairingState;
  const noop = () => undefined;
  await act(async () =>
    root.render(
      createElement(PhonePairingFlow, {
        variant: "dialog",
        machines: [machine],
        state,
        onSelect: noop,
        onMode: noop,
        onClose: noop,
        onRefresh: noop,
        onEnable: noop,
        onDisable: noop,
        onCreate: noop,
        onRegenerate: noop,
      } as unknown as Parameters<typeof PhonePairingFlow>[0]),
    ),
  );
  expect(container.textContent).toContain("Includes local network and Tailscale");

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
