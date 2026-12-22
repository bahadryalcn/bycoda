// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "../../../shared/i18n";
import type { PhonePairingApi } from "../model/phonePairingTypes";
import type { RemoteMachine } from "../model/protocol";
import { LocalNetworkAccessRow } from "./LocalNetworkAccessRow";

const api = vi.hoisted(() => ({
  access: vi.fn<PhonePairingApi["access"]>(),
  enable: vi.fn<PhonePairingApi["enable"]>(),
  disable: vi.fn<NonNullable<PhonePairingApi["disable"]>>(),
}));
vi.mock("../model/phonePairingApi", () => ({ phonePairingApi: api }));

const local: RemoteMachine = {
  id: "local",
  name: "Local sync",
  localHost: true,
  endpoint: "http://127.0.0.1:3776",
  environmentId: "local-environment",
};

afterEach(() => vi.unstubAllGlobals());

it("reads without enabling, shows the network hint and turns access off at once", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await setLanguagePreference("en");
  api.access.mockResolvedValue({
    mode: "lan",
    state: "ready",
    endpoint: "http://192.168.1.20:3777",
    networkHint: "Windows treats this network as Public.",
  });
  api.disable.mockResolvedValue({ mode: "lan", state: "setup-required" });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(createElement(LocalNetworkAccessRow, { machine: local, active: true })),
    );
    expect(api.enable).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Windows treats this network as Public.");
    const toggle = container.querySelector<HTMLElement>(
      '[role="switch"][aria-label="Local network access"]',
    )!;
    await act(async () => toggle.click());
    expect(api.disable).toHaveBeenCalledWith(local, "lan");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
