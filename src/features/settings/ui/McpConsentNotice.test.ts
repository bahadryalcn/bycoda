// @vitest-environment happy-dom
// The app-level notice for an external MCP client waiting on this computer's Host: it reads only
// that Host, opens Settings > External MCP access on Review and hides until another client asks.
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  remote: vi.fn(),
  capabilities: ["mcp.oauth.consents.v1"] as string[] | undefined,
  machines: [] as { id: string; environmentId: string; endpoint: string; name: string }[],
}));
vi.mock("../../connections/public/connections", () => ({
  remoteRequest: mock.remote,
  useRemoteMachines: () => ({ machines: mock.machines }),
  cachedRemoteCapabilities: () => mock.capabilities,
  loadRemoteCapabilities: async () => undefined,
}));
vi.mock("../../connections/public/remoteHealth", () => ({
  readRemoteConnection: () => ({ status: "connected" }),
}));
vi.mock("../../connections/public/localSync", () => ({
  isLocalSyncMachine: (machine: { id: string }) => machine.id === "local",
}));
import { setNativePollingWindow } from "../../../shared/lib/foregroundPolling";
import { toast, ToastRegion } from "../../../shared/ui/ToastRegion";
import { OPEN_SETTINGS_EVENT } from "../model/settingsLink";
import { McpConsentNotice } from "./McpConsentNotice";

const LOCAL = {
  id: "local",
  environmentId: "local-env",
  endpoint: "http://127.0.0.1:1",
  name: "This",
};
const OFFICE = {
  id: "office",
  environmentId: "office-env",
  endpoint: "https://office",
  name: "Office",
};
const CONSENT = {
  id: "consent-1",
  clientName: "Inspector",
  redirectHost: "127.0.0.1",
  resource: "/mcp",
  scopes: ["sessions:read"],
  createdAt: 1,
  expiresAt: Date.now() + 300_000,
  attemptsLeft: 5,
};

let consents: unknown[] = [CONSENT];
let unmount = async () => {};
async function render() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(Fragment, null, createElement(ToastRegion), createElement(McpConsentNotice)),
    ),
  );
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
  unmount = async () => {
    await act(async () => {
      toast.dismissAll();
      root.unmount();
    });
    container.remove();
  };
}
const notice = () =>
  document.querySelector<HTMLElement>('section[aria-label="An app asks to connect to bycoda"]');
const button = (name: string) =>
  [...(notice()?.querySelectorAll("button") ?? [])].find(
    (node) => node.textContent?.trim() === name || node.getAttribute("aria-label") === name,
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setNativePollingWindow({ shown: true, focused: true });
  consents = [CONSENT];
  mock.capabilities = ["mcp.oauth.consents.v1"];
  mock.machines = [OFFICE, LOCAL];
  mock.remote.mockImplementation(async (_machine: string, method: string) => {
    if (method === "mcp.oauth.consents.list") return { consents };
    throw new Error(`Unexpected RPC: ${method}`);
  });
});
afterEach(async () => {
  await unmount();
  unmount = async () => {};
  setNativePollingWindow(undefined);
  mock.remote.mockReset();
  vi.unstubAllGlobals();
});

it("reads only this computer's Host and opens External MCP access on Review", async () => {
  await render();
  expect(mock.remote.mock.calls.map((call) => call[0])).toEqual(["local"]);
  expect(notice()?.textContent).toContain("An app asks to connect to bycoda");
  expect(notice()?.textContent).toContain("Inspector");
  const opened = vi.fn();
  window.addEventListener(OPEN_SETTINGS_EVENT, opened);
  try {
    await act(async () => button("Review")!.click());
  } finally {
    window.removeEventListener(OPEN_SETTINGS_EVENT, opened);
  }
  expect((opened.mock.calls[0]![0] as CustomEvent).detail).toEqual({
    section: "mcp",
    anchor: "external-mcp-access",
  });
});

it("hides a dismissed request until another client asks", async () => {
  await render();
  await act(async () => button("Dismiss")!.click());
  expect(notice()).toBeNull();
});

it("stays silent and reads nothing when the Host does not offer connection requests", async () => {
  mock.capabilities = ["mcp.oauth.pending.v1"];
  await render();
  expect(mock.remote).not.toHaveBeenCalled();
  expect(notice()).toBeNull();
});

it("renders nothing while no client waits", async () => {
  consents = [];
  await render();
  expect(notice()).toBeNull();
});
