// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { remoteRequest } from "../model/connections";
import { useMachineProbes } from "./useMachineProbes";

vi.mock("../model/connections", () => ({
  remoteRequest: vi.fn(),
  recordRemoteCapabilities: vi.fn(),
  reportRemoteMachineStatus: vi.fn(),
}));

const machines = [
  {
    id: "machine",
    environmentId: "environment",
    name: "Host",
    endpoint: "http://localhost:3021",
  },
];
const descriptor = {
  environmentId: "environment",
  providers: ["codex"],
  capabilities: ["workspace.run", "git.worktreeCreate"],
  buildIdentity: { buildId: "build" },
};

it("pauses probes while hidden and preserves unchanged result references on return", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let hidden = true;
  const visibility = vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  const request = vi.mocked(remoteRequest).mockResolvedValue(descriptor);
  const root = createRoot(document.createElement("div"));
  let result!: ReturnType<typeof useMachineProbes>;
  function Probe() {
    result = useMachineProbes(machines, false);
    return null;
  }
  const setHidden = async (value: boolean) => {
    hidden = value;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  };

  try {
    await act(async () => root.render(createElement(Probe)));
    expect(request).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    await setHidden(false);
    const first = result;
    expect(request).toHaveBeenCalledOnce();
    expect(first.status.machine).toBe("connected");

    await setHidden(true);
    expect(vi.getTimerCount()).toBe(0);
    await setHidden(false);
    expect(request).toHaveBeenCalledTimes(2);
    expect(result.status).toBe(first.status);
    expect(result.needsUpdate).toBe(first.needsUpdate);
    expect(result.versions).toBe(first.versions);
  } finally {
    await act(async () => root.unmount());
    visibility.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
