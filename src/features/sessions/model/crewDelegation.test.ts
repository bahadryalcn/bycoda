import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CrewDefinition, SavedCrewAgent } from "../../crews/public/mentions";

const request = vi.hoisted(() => vi.fn());
const capabilities = vi.hoisted(() => vi.fn());

vi.mock("../../connections/public/connections", () => ({ remoteRequest: request }));
vi.mock("../../automations/public/hostMachines", () => ({
  backgroundMachines: async () => [{ id: "host" }],
  backgroundMachineFor: (machines: unknown[]) => machines[0],
  machineCapabilities: capabilities,
  machineProjects: async () => [{ id: "p1", cwd: "/work/app" }],
}));
vi.mock("../../connections/public/remoteProjects", () => ({ parseRemotePath: () => undefined }));

import { loadCrewMentionSource } from "./crewDelegation";

const dba = { id: "m1", name: "DBA", role: "specialist", handle: "dba" } as SavedCrewAgent;
const team = { id: "c1", name: "Data Team", agents: [dba] } as unknown as CrewDefinition;

beforeEach(() => {
  request.mockReset();
  capabilities.mockReset();
  request.mockImplementation(async (_machine: string, method: string) => {
    if (method === "crews.list") return { agents: [dba], definitions: [team] };
    throw new Error(`unexpected ${method}`);
  });
});

describe("loadCrewMentionSource", () => {
  it("offers members only when the Host can ask them", async () => {
    const source = { machineId: "host", projectId: "p1", agents: [dba], definitions: [team] };
    capabilities.mockResolvedValue(["crews.v1", "crews.member.ask.v1"]);
    expect(await loadCrewMentionSource("/work/app")).toEqual({ ...source, memberAsk: true });
    capabilities.mockResolvedValue(["crews.v1"]);
    expect(await loadCrewMentionSource("/work/app")).toEqual({ ...source, memberAsk: false });
  });

  it("reads nothing for a folder that is not a project", async () => {
    expect(await loadCrewMentionSource("/work/other")).toBeNull();
    expect(await loadCrewMentionSource("~")).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });
});
