// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RemoteMachine } from "./protocol";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  describe: vi.fn(),
  toast: vi.fn(),
  enabled: vi.fn(() => true),
  recovered: new Set<() => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("./connections", () => ({
  describeRemoteHost: mocks.describe,
  refreshRemoteMachines: vi.fn(),
}));
vi.mock("./machineEnabled", () => ({ isMachineEnabled: mocks.enabled }));
vi.mock("./remoteConnection", () => ({ sanitizeConnectionError: (text: string) => text }));
vi.mock("./remoteHealth", () => ({
  notifyRemoteRecovered: vi.fn(),
  subscribeRemoteRecovered: (listener: () => void) => {
    mocks.recovered.add(listener);
    return () => mocks.recovered.delete(listener);
  },
}));
vi.mock("../../../shared/ui/ToastRegion", () => ({ toast: { show: mocks.toast } }));

import {
  approveHostUpdates,
  dismissMachineUpdates,
  readMachineUpdates,
  retryMachineUpdate,
  startMachineUpdates,
} from "./machineUpdates";

const ssh = { target: "studio", remotePort: 3776 };
const machine = (id: string, extra: Partial<RemoteMachine> = {}): RemoteMachine => ({
  id,
  name: id,
  endpoint: id,
  environmentId: `env-${id}`,
  ssh,
  ...extra,
});
let machines: RemoteMachine[];
let job: Record<string, unknown>;
let stop: (() => void) | undefined;

const updated = () =>
  mocks.invoke.mock.calls
    .filter(([command]) => command === "remote_ssh_reconnect")
    .map(([, args]) => args);

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  mocks.recovered.clear();
  mocks.toast.mockReset();
  machines = [machine("local", { localHost: true }), machine("studio"), machine("laptop")];
  job = { done: true, error: null };
  mocks.describe.mockReset().mockResolvedValue({ buildIdentity: { version: "1.0.0" } });
  mocks.invoke.mockReset().mockImplementation(async (command: string) => {
    if (command === "remote_machines") return machines;
    if (command === "remote_ssh_reconnect") return "job";
    if (command === "remote_ssh_poll") return job;
    return undefined;
  });
});
afterEach(() => {
  stop?.();
  stop = undefined;
  dismissMachineUpdates();
  vi.useRealTimers();
});

const start = async (version = "1.0.1") => {
  stop = startMachineUpdates(version);
  await vi.advanceTimersByTimeAsync(0);
};
const states = () => readMachineUpdates().map(({ name, state }) => `${name}:${state}`);

it("updates this computer's Host and every SSH computer after one approval, once", async () => {
  machines.push(machine("tunnel", { ssh: null }));
  await approveHostUpdates("1.0.1");
  expect(mocks.invoke).toHaveBeenCalledWith("local_host_approve_release", { version: "1.0.1" });
  expect(updated()).toEqual([]);

  await start();
  expect(updated()).toEqual([
    { machineId: "studio", upgrade: true },
    { machineId: "laptop", upgrade: true },
  ]);
  expect(states()).toEqual(["studio:updated", "laptop:updated"]);
  // One message for the whole update, not one per computer.
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tone: "success" }));
  stop?.();
  await start();
  expect(updated()).toHaveLength(2);
});

it("does nothing without an approval, or for an approval of another release", async () => {
  await start();
  await approveHostUpdates("1.0.2");
  await start("1.0.1");
  expect(updated()).toEqual([]);
  // The app now runs the approved release.
  stop?.();
  await start("1.0.2");
  expect(updated()).toHaveLength(2);
});

it("never replaces the same or a newer Host", async () => {
  await approveHostUpdates("1.0.1");
  mocks.describe
    .mockResolvedValueOnce({ buildIdentity: { version: "1.0.1" } })
    .mockResolvedValueOnce({ buildIdentity: { version: "1.1.0" } });
  await start();
  expect(updated()).toEqual([]);
  expect(localStorage.length).toBe(0);
});

it("updates an unreachable computer when it comes back", async () => {
  machines = [machine("studio")];
  await approveHostUpdates("1.0.1");
  mocks.describe.mockRejectedValueOnce(new Error("offline"));
  await start();
  expect(updated()).toEqual([]);
  expect(states()).toEqual(["studio:offline"]);
  mocks.recovered.forEach((listener) => listener());
  await vi.advanceTimersByTimeAsync(0);
  expect(updated()).toHaveLength(1);
  expect(states()).toEqual(["studio:updated"]);
});

it("gives up on a computer that asks for a sign-in until the owner tries it again", async () => {
  machines = [machine("studio")];
  await approveHostUpdates("1.0.1");
  job = { done: false, prompt: { id: "p", message: "Password for studio", confirm: false } };
  await start();
  expect(mocks.invoke).toHaveBeenCalledWith("remote_ssh_cancel", { jobId: "job" });
  expect(readMachineUpdates()).toEqual([
    {
      environmentId: "env-studio",
      name: "studio",
      state: "failed",
      error: "Password for studio",
      needsSignIn: true,
    },
  ]);
  expect(mocks.toast).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(updated()).toHaveLength(1);

  job = { done: true, error: null };
  retryMachineUpdate("env-studio");
  await vi.advanceTimersByTimeAsync(0);
  expect(updated()).toHaveLength(2);
  expect(states()).toEqual(["studio:updated"]);
});

it("waits while another SSH setup is running", async () => {
  machines = [machine("studio")];
  await approveHostUpdates("1.0.1");
  const answer = mocks.invoke.getMockImplementation()!;
  let busy = true;
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "remote_ssh_reconnect" && busy)
      throw "Another SSH connection is being set up. Finish or cancel it first.";
    return answer(command);
  });
  await start();
  expect(mocks.toast).not.toHaveBeenCalled();
  expect(states()).toEqual(["studio:waiting"]);
  busy = false;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: "success" }));
});

it("waits while the computer is being updated by another installer", async () => {
  machines = [machine("studio")];
  await approveHostUpdates("1.0.1");
  job = { done: true, error: "Another host installation is running. Try again shortly." };
  await start();
  expect(states()).toEqual(["studio:waiting"]);
  // The other installer finished it meanwhile, so nothing is installed a second time.
  mocks.describe.mockResolvedValue({ buildIdentity: { version: "1.0.1" } });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(states()).toEqual(["studio:updated"]);
  expect(updated()).toHaveLength(1);
});
