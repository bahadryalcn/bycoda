// @vitest-environment happy-dom
// A session's sign-in request is claimed on its Host before the desktop runs the Settings
// sign-in: relayed for a Host on another computer, received by this computer's own Host.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  remote: vi.fn(),
  invoke: vi.fn(),
  open: vi.fn(),
  toast: vi.fn(),
  machines: [] as { id: string; environmentId: string; endpoint: string; name: string }[],
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mock.invoke }));
vi.mock("../../../platform/tauri/openExternal", () => ({ openExternal: mock.open }));
vi.mock("../../../shared/ui/ToastRegion", () => ({
  toast: { show: mock.toast },
  ToastSlot: ({ children }: { children: import("react").ReactNode }) => children,
}));
vi.mock("../../connections/public/connections", () => ({
  remoteRequest: mock.remote,
  useRemoteMachines: () => ({ machines: mock.machines }),
  cachedRemoteCapabilities: () => ["mcp.oauth.pending.v1"],
  loadRemoteCapabilities: async () => undefined,
}));
vi.mock("../../connections/public/remoteHealth", () => ({
  readRemoteConnection: () => ({ status: "connected" }),
}));
vi.mock("../../connections/public/localSync", () => ({
  isLocalSyncMachine: (machine: { id: string }) => machine.id === "local",
}));
import { setNativePollingWindow } from "../../../shared/lib/foregroundPolling";
import {
  refreshMcpSignInRequests,
  resetMcpSignInRequests,
  type McpSignInRequest,
} from "../model/mcpDeviceSignIn";
import { useMcpSignInRequests, type McpSignInRequests } from "./useMcpSignInRequests";
import { McpSignInRequests as McpSignInRequestsNotice } from "../ui/McpSignInRequests";

const REQUEST = {
  id: "7c4b1f0e-2f61-4c0b-9d7e-3f3a1d2c5b6a",
  server: "linear",
  projectId: "host-project",
  projectName: "Web",
  sessionId: "session-1",
  sessionTitle: "Fix the sign-in",
  createdAt: 1,
  expiresAt: Date.now() + 300_000,
};
const AUTHORIZATION =
  "https://auth.example.test/authorize?state=fixture-state&redirect_uri=http%3A%2F%2F127.0.0.1%3A45678%2Fcallback";

let signIns: McpSignInRequests;
function Harness() {
  signIns = useMcpSignInRequests();
  return null;
}

const roots: (() => Promise<void>)[] = [];
async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(Harness)));
  await flush();
  roots.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
}
const flush = () =>
  act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
const calls = (method: string) => mock.remote.mock.calls.filter((call) => call[1] === method);

let listed: McpSignInRequest[] = [REQUEST];
let claim: Record<string, unknown> = {};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setNativePollingWindow({ shown: true, focused: true });
  listed = [REQUEST];
  claim = {
    status: "claimed",
    id: REQUEST.id,
    name: "linear",
    projectId: "host-project",
    mode: "relay",
    expiresAt: REQUEST.expiresAt,
  };
  mock.remote.mockImplementation(async (_machine: string, method: string) => {
    if (method === "mcp.oauth.pending.list") return { requests: listed };
    if (method === "mcp.oauth.pending.claim") {
      listed = [];
      return claim;
    }
    if (method === "mcp.oauth.pending.dismiss") return { dismissed: true };
    if (method === "mcp.oauth.start") return { authorizationUrl: AUTHORIZATION };
    if (method === "mcp.oauth.complete") return { status: "success" };
    throw new Error(`Unexpected RPC: ${method}`);
  });
});

afterEach(async () => {
  for (const unmount of roots.splice(0)) await unmount();
  setNativePollingWindow(undefined);
  resetMcpSignInRequests();
  vi.unstubAllGlobals();
  for (const fn of [mock.remote, mock.invoke, mock.open, mock.toast]) fn.mockReset();
});

it("claims a remote Host's request, relays the browser's return and completes on that Host", async () => {
  mock.machines = [
    { id: "office", environmentId: "office-env", endpoint: "https://office", name: "Office" },
  ];
  const callback = Promise.withResolvers<{ state: string; code: string }>();
  mock.invoke.mockImplementation(async (command: string) => {
    if (command === "mcp_oauth_callback_bind") return { id: "local-callback", port: 45678 };
    if (command === "mcp_oauth_callback_wait") return callback.promise;
  });
  await mount();
  expect(signIns.requests.map((entry) => entry.id)).toEqual([REQUEST.id]);

  let running!: Promise<void>;
  await act(async () => {
    running = signIns.signIn(signIns.requests[0]);
  });
  await flush();
  expect(mock.remote).toHaveBeenCalledWith(
    "office",
    "mcp.oauth.pending.claim",
    { id: REQUEST.id },
    false,
    true,
    "office-env",
  );
  expect(mock.remote).toHaveBeenCalledWith(
    "office",
    "mcp.oauth.start",
    { name: "linear", projectId: "host-project", callbackPort: 45678 },
    false,
    true,
    "office-env",
  );
  expect(mock.open).toHaveBeenCalledWith(AUTHORIZATION);
  // The claimed request leaves the Host's list but stays here while its page is open.
  expect(signIns.active).toEqual({ id: REQUEST.id, waiting: true });
  expect(signIns.requests.map((entry) => entry.id)).toEqual([REQUEST.id]);

  await act(async () => {
    callback.resolve({ state: "fixture-state", code: "test-code" });
    await running;
  });
  expect(mock.remote).toHaveBeenCalledWith(
    "office",
    "mcp.oauth.complete",
    { name: "linear", projectId: "host-project", state: "fixture-state", code: "test-code" },
    false,
    true,
    "office-env",
  );
  expect(mock.invoke).toHaveBeenCalledWith("mcp_oauth_callback_cancel", { id: "local-callback" });
  expect(mock.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: "success" }));
  expect(signIns.active).toBeUndefined();
  expect(signIns.requests).toEqual([]);
});

it("lets this computer's own Host receive the redirect for a user-level connection", async () => {
  mock.machines = [
    { id: "local", environmentId: "local-env", endpoint: "http://127.0.0.1:1", name: "This" },
  ];
  const { projectId: _projectId, ...global } = REQUEST;
  listed = [global];
  claim = { status: "claimed", id: REQUEST.id, name: "linear", mode: "relay", expiresAt: 1 };
  await mount();
  await act(async () => signIns.signIn(signIns.requests[0]));
  expect(mock.remote).toHaveBeenCalledWith("local", "mcp.oauth.pending.claim", { id: REQUEST.id });
  expect(mock.remote).toHaveBeenCalledWith("local", "mcp.oauth.start", { name: "linear" });
  expect(mock.invoke).not.toHaveBeenCalled();
  expect(mock.open).toHaveBeenCalledWith(AUTHORIZATION);
  expect(calls("mcp.oauth.complete")).toEqual([]);
  expect(mock.toast).not.toHaveBeenCalled();
  expect(signIns.active).toBeUndefined();
});

it("starts nothing when another device claimed the request first", async () => {
  mock.machines = [
    { id: "local", environmentId: "local-env", endpoint: "http://127.0.0.1:1", name: "This" },
  ];
  claim = { status: "closed" };
  await mount();
  await act(async () => signIns.signIn(signIns.requests[0]));
  expect(calls("mcp.oauth.start")).toEqual([]);
  expect(mock.open).not.toHaveBeenCalled();
  expect(mock.toast).toHaveBeenCalledWith(
    expect.objectContaining({ message: "This request was already answered or expired." }),
  );
  expect(signIns.requests).toEqual([]);
});

it("dismisses a request on its Host and hides it before the next read", async () => {
  mock.machines = [
    { id: "local", environmentId: "local-env", endpoint: "http://127.0.0.1:1", name: "This" },
  ];
  await mount();
  const [entry] = signIns.requests;
  await act(async () => signIns.dismiss(entry));
  expect(mock.remote).toHaveBeenCalledWith("local", "mcp.oauth.pending.dismiss", {
    id: REQUEST.id,
  });
  expect(signIns.requests).toEqual([]);
  // A read that began before the dismissal still lists it; it stays hidden.
  await act(async () => refreshMcpSignInRequests([entry.host]));
  expect(signIns.requests).toEqual([]);
  expect(calls("mcp.oauth.start")).toEqual([]);
});

it("reports refusal, keeps the request listed, and allows retrying decline", async () => {
  mock.machines = [
    { id: "local", environmentId: "local-env", endpoint: "http://127.0.0.1:1", name: "This" },
  ];
  await mount();
  mock.remote.mockRejectedValueOnce(new Error("Host offline"));
  await act(async () => signIns.dismiss(signIns.requests[0]));
  expect(mock.toast).toHaveBeenCalledWith({
    tone: "danger",
    title: "linear",
    message: "Could not decline this sign-in request. Try again.",
  });
  expect(signIns.requests.map((request) => request.id)).toEqual([REQUEST.id]);
  expect(signIns.dismissing).toBe("");

  await act(async () => signIns.dismiss(signIns.requests[0]));
  expect(signIns.requests).toEqual([]);
});

it("labels the cross-device decline action explicitly in the sign-in notice", async () => {
  mock.machines = [
    { id: "local", environmentId: "local-env", endpoint: "http://127.0.0.1:1", name: "This" },
  ];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () => root.render(createElement(McpSignInRequestsNotice)));
  await act(async () => Promise.resolve());
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("button")];
  expect(buttons.some((button) => button.textContent?.trim() === "Decline on all devices")).toBe(
    true,
  );
  expect(buttons.some((button) => button.textContent?.trim() === "Dismiss")).toBe(false);
});
