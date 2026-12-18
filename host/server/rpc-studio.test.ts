import { describe, expect, it, vi } from "vitest";
import type { StudioService } from "../studio/service";
import { hasOwnerRpcMethod } from "./owner-rpc";
import { handleStudioRpc, STUDIO_OWNER_RPC_METHODS } from "./rpc-studio";

function makeRequest(method: string, params: Record<string, unknown> = {}) {
  return {
    input: { method },
    params,
    result: undefined as unknown,
  };
}

describe("rpc-studio", () => {
  it("registers all Studio owner RPC methods in owner-rpc", () => {
    for (const method of STUDIO_OWNER_RPC_METHODS) {
      expect(hasOwnerRpcMethod(method)).toBe(true);
    }
  });

  it("dispatches studio.settings, capabilities, status, and jobs RPCs with validation", async () => {
    const studio = {
      getSettings: vi.fn(async () => ({ enabled: true, tier: "google_ai_ultra" })),
      updateSettings: vi.fn(async (patch) => ({ enabled: true, ...patch })),
      getCapabilities: vi.fn(async () => ({ tier: "google_ai_ultra", surfaces: [] })),
      getStatus: vi.fn(async () => ({ browserDownloadsEnabled: true, activeJobs: [] })),
      listJobs: vi.fn(async () => [{ id: "job-1", status: "running" }]),
      cancelJob: vi.fn(async (id: string) =>
        id === "job-1" ? { id, status: "cancelled" } : undefined,
      ),
    } as unknown as StudioService;

    const getReq = makeRequest("studio.settings.get");
    await handleStudioRpc({ studio }, getReq as never);
    expect(getReq.result).toEqual({ enabled: true, tier: "google_ai_ultra" });

    // Direct patch params
    const updReq1 = makeRequest("studio.settings.update", {
      enabled: false,
      tier: "google_ai_pro",
    });
    await handleStudioRpc({ studio }, updReq1 as never);
    expect(studio.updateSettings).toHaveBeenCalledWith({ enabled: false, tier: "google_ai_pro" });

    // Wrapped { patch } params
    const updReq2 = makeRequest("studio.settings.update", { patch: { visibility: "visible" } });
    await handleStudioRpc({ studio }, updReq2 as never);
    expect(studio.updateSettings).toHaveBeenLastCalledWith({ visibility: "visible" });

    // Strict rejection of unknown settings fields
    await expect(
      handleStudioRpc(
        { studio },
        makeRequest("studio.settings.update", { unknownField: true }) as never,
      ),
    ).rejects.toThrow();

    const capReq = makeRequest("studio.capabilities");
    await handleStudioRpc({ studio }, capReq as never);
    expect(capReq.result).toEqual({ tier: "google_ai_ultra", surfaces: [] });

    const statusReq = makeRequest("studio.status");
    await handleStudioRpc({ studio }, statusReq as never);
    expect(statusReq.result).toEqual({ browserDownloadsEnabled: true, activeJobs: [] });

    const listReq = makeRequest("studio.jobs.list", { status: "running", limit: 10 });
    await handleStudioRpc({ studio }, listReq as never);
    expect(studio.listJobs).toHaveBeenCalledWith({ status: "running", limit: 10 });
    expect(listReq.result).toEqual({ jobs: [{ id: "job-1", status: "running" }] });

    const cancelReq = makeRequest("studio.jobs.cancel", { jobId: "job-1" });
    await handleStudioRpc({ studio }, cancelReq as never);
    expect(cancelReq.result).toEqual({
      cancelled: true,
      job: { id: "job-1", status: "cancelled" },
    });

    const cancelMissing = makeRequest("studio.jobs.cancel", { id: "missing" });
    await handleStudioRpc({ studio }, cancelMissing as never);
    expect(cancelMissing.result).toEqual({ cancelled: false, job: null });

    await expect(
      handleStudioRpc({ studio }, makeRequest("studio.jobs.cancel", {}) as never),
    ).rejects.toThrow();
  });
});
