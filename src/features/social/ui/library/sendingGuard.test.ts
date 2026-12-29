// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RemoteMachine } from "../../../connections/model/protocol";
import { useSocialWorkspace, type SocialWorkspace } from "../shell/useSocialWorkspace";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  remoteRequest: vi.fn(),
  sectionSnapshot: vi.fn(),
  request: vi.fn(),
}));

vi.mock("../../../../shared/lib/foregroundPolling", () => ({
  startForegroundPolling: () => ({ stop: vi.fn() }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../../../connections/model/connections", () => ({ remoteRequest: mocks.remoteRequest }));
vi.mock("../../model/socialClient", () => ({
  socialClient: (machineId: string) => ({
    machineId,
    sectionSnapshot: (input: unknown) => mocks.sectionSnapshot(machineId, input),
    request: (action: string, input?: Record<string, unknown>) => mocks.request(action, input),
  }),
}));
vi.mock("../../../connections/model/localSync", () => ({
  isLocalSyncMachine: () => true,
}));

const machine = {
  id: "m1",
  name: "m1",
  endpoint: "",
  environmentId: "m1-env",
} as unknown as RemoteMachine;

let element: HTMLDivElement, root: Root, latest: SocialWorkspace;

function Probe() {
  const workspace = useSocialWorkspace("/work/brand");
  useEffect(() => {
    latest = workspace;
  });
  return null;
}

const flush = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

async function mountWith(snapshotPatch: Record<string, unknown>) {
  mocks.sectionSnapshot.mockResolvedValue({
    snapshot: { hostOnline: true, aiStopped: false, ...snapshotPatch },
  });
  await act(async () => root.render(createElement(Probe)));
  await flush();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  mocks.invoke.mockReset().mockImplementation(async (command: string) => {
    if (command === "remote_machines") return [machine];
    if (command === "social_authority_status") return {};
    return undefined;
  });
  mocks.remoteRequest.mockReset().mockResolvedValue([]);
  mocks.sectionSnapshot.mockReset();
  mocks.request
    .mockReset()
    .mockImplementation(async (action: string, input?: Record<string, unknown>) => {
      if (action === "execution.stop") return { stopped: input?.stopped === true };
      return {};
    });
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

it("enables sending with ENABLE_EXTERNAL_SENDS before lifting stop, and stops with execution.stop", async () => {
  await mountWith({ sendingEnabled: false, stopped: true });
  expect(latest.shell.sendingOn).toBe(false);

  await act(async () => latest.setSending(true));
  expect(mocks.request.mock.calls).toEqual([
    ["execution.enable", { confirm: "ENABLE_EXTERNAL_SENDS" }],
    ["execution.stop", { stopped: false }],
  ]);
  expect(latest.shell.sendingOn).toBe(true);

  mocks.request.mockClear();
  await act(async () => latest.setSending(false));
  expect(mocks.request.mock.calls).toEqual([["execution.stop", { stopped: true }]]);
  expect(latest.shell.sendingOn).toBe(false);
});

it("only lifts stop when sending was already enabled on this Host", async () => {
  await mountWith({ sendingEnabled: true, stopped: true });
  expect(latest.shell.sendingOn).toBe(false);

  await act(async () => latest.setSending(true));
  expect(mocks.request.mock.calls).toEqual([["execution.stop", { stopped: false }]]);
  expect(latest.shell.sendingOn).toBe(true);
});
