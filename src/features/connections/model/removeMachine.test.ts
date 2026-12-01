import { beforeEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ disconnect: vi.fn(), clear: vi.fn() }));
vi.mock("./connections", () => ({ disconnectMachine: calls.disconnect }));
vi.mock("./unsentMessageStore", () => ({ clearUnsentEnvironment: calls.clear }));

import { removeMachine } from "./removeMachine";

beforeEach(() => {
  calls.disconnect.mockReset().mockResolvedValue(undefined);
  calls.clear.mockReset().mockResolvedValue(undefined);
});

it("deletes unsent messages only after the computer was removed", async () => {
  calls.disconnect.mockRejectedValueOnce(new Error("Locked"));
  await expect(removeMachine({ id: "studio", environmentId: "env" })).rejects.toThrow("Locked");
  expect(calls.clear).not.toHaveBeenCalled();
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
