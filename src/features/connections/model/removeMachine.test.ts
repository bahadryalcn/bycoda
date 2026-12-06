import { beforeEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  disconnect: vi.fn(),
  clear: vi.fn(),
  forget: vi.fn(),
  ensure: vi.fn(),
  clearLocal: vi.fn(),
  identity: vi.fn(),
}));
vi.mock("./connections", () => ({ disconnectMachine: calls.disconnect }));
vi.mock("./unsentMessageStore", () => ({ clearUnsentEnvironment: calls.clear }));
vi.mock("./machineEnabled", () => ({ forgetDisabledMachine: calls.forget }));
vi.mock("./localHost", () => ({ ensureLocalHost: calls.ensure }));
vi.mock("./localHostState", () => ({
  clearLocalHostMachine: calls.clearLocal,
  localHostIdentity: calls.identity,
}));

import { removeMachine } from "./removeMachine";

beforeEach(() => {
  calls.disconnect.mockReset().mockResolvedValue(undefined);
  calls.clear.mockReset().mockResolvedValue(undefined);
  calls.forget.mockReset();
  calls.ensure.mockReset().mockResolvedValue(undefined);
  calls.clearLocal.mockReset();
  calls.identity.mockReset().mockReturnValue(undefined);
});

it("deletes unsent messages only after the computer was removed", async () => {
  calls.disconnect.mockRejectedValueOnce(new Error("Locked"));
  await expect(removeMachine({ id: "studio", environmentId: "env" })).rejects.toThrow("Locked");
  expect(calls.clear).not.toHaveBeenCalled();
  expect(calls.forget).not.toHaveBeenCalled();
  await removeMachine({ id: "studio", environmentId: "env" });
  expect(calls.clear.mock.calls).toEqual([["env"]]);
});

it("does not report a removed computer as failed when its messages are deleted later", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  calls.clear.mockRejectedValue(new Error("unavailable"));
  await expect(removeMachine({ id: "studio", environmentId: "env" })).resolves.toBeUndefined();
  await removeMachine({ id: "other" });
  expect(calls.clear).toHaveBeenCalledTimes(1);
});

it("takes a removed computer off the off list so it can be added again", async () => {
  await removeMachine({ id: "studio", environmentId: "env" });
  expect(calls.forget).toHaveBeenCalledWith("env");
});

it("links this computer again and keeps its unsent messages when its own link is removed", async () => {
  calls.identity.mockReturnValue({ machineId: "local", environmentId: "env-local" });
  await removeMachine({ id: "local", environmentId: "env-local" });
  expect(calls.clearLocal).toHaveBeenCalledTimes(1);
  expect(calls.ensure).toHaveBeenCalledTimes(1);
  expect(calls.clear).not.toHaveBeenCalled();
});
