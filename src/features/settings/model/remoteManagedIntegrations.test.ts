import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const requestMock = vi.hoisted(() => vi.fn());
vi.mock("../../connections/public/connections", () => ({
  remoteRequest: requestMock,
}));

import {
  clearRemoteManagedIntegrationsCache,
  discoverRemoteManagedIntegrations,
  getCachedRemoteManagedIntegrations,
  invalidateRemoteManagedIntegrations,
  parseManagedIntegrationProviders,
  REMOTE_MANAGED_INTEGRATIONS_TTL_MS,
  remoteManagedIntegrationsScopeKey,
  setCachedRemoteManagedIntegrations,
} from "./remoteManagedIntegrations";

const officeGlobal = { machineId: "host-a", environmentId: "env-a" };
const officeProject = { machineId: "host-a", environmentId: "env-a", projectId: "proj-1" };

describe("remoteManagedIntegrations", () => {
  beforeEach(() => {
    requestMock.mockReset();
    clearRemoteManagedIntegrationsCache();
  });

  afterEach(() => {
    clearRemoteManagedIntegrationsCache();
  });

  it("parses only allowlisted connected providers and strips account identifiers or secrets", () => {
    expect(parseManagedIntegrationProviders(null)).toBeNull();
    expect(parseManagedIntegrationProviders({ items: [] })).toBeNull();

    const parsed = parseManagedIntegrationProviders([
      { provider: "slack", connected: true, account: "secret@corp.test", token: "xoxb-secret" },
      { provider: "github", connected: true, identity: "private-user" },
      { provider: "github", connected: true },
      { provider: "jira", connected: false },
      { provider: "gitlab", connected: true, experimentalDisabled: true },
      { provider: "unknown-provider", connected: true },
      { provider: "email", connected: true, identity: "owner@example.test" },
      "bad-row",
    ]);

    expect(parsed).toEqual(["github", "email", "slack"]);
    expect(JSON.stringify(parsed)).not.toContain("secret");
    expect(JSON.stringify(parsed)).not.toContain("private-user");
    expect(JSON.stringify(parsed)).not.toContain("owner@example.test");
  });

  it("refuses incomplete Host or project scope without sending remote requests", async () => {
    expect(remoteManagedIntegrationsScopeKey({ machineId: "host-a" }, true)).toBeNull();
    expect(remoteManagedIntegrationsScopeKey(officeGlobal, false)).toBeNull();

    await expect(
      discoverRemoteManagedIntegrations({ machineId: "host-a" }, { globalOnly: true }),
    ).resolves.toEqual({ kind: "unavailable", providers: [] });
    await expect(
      discoverRemoteManagedIntegrations(officeGlobal, { globalOnly: false }),
    ).resolves.toEqual({ kind: "unavailable", providers: [] });
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("polls inbox.provider.* over the trusted host and returns inbox + enabled messaging providers", async () => {
    let seenRequestId = "";
    let polls = 0;
    requestMock.mockImplementation(
      async (_machineId: string, method: string, params: Record<string, unknown>) => {
        if (method === "inbox.provider.status") return { available: true, messaging: true };
        if (method === "inbox.provider.request") {
          seenRequestId = String(params.requestId ?? "");
          return { id: "job-1", state: "queued" };
        }
        if (method === "inbox.provider.result") {
          polls += 1;
          if (polls === 1) return { id: "job-1", state: "running" };
          return {
            id: "job-1",
            state: "completed",
            result: [
              { provider: "jira", connected: true, account: "leak@acme.test" },
              { provider: "linear", connected: false },
              { provider: "slack", connected: true },
            ],
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      },
    );

    const outcome = await discoverRemoteManagedIntegrations(officeProject, {
      globalOnly: false,
      interactive: true,
      pollDelayMs: () => 0,
    });

    expect(outcome).toEqual({ kind: "ready", providers: ["jira", "slack"] });
    expect(seenRequestId).toMatch(/^[A-Za-z0-9_-]{1,200}$/);
    expect(requestMock).toHaveBeenNthCalledWith(
      1,
      "host-a",
      "inbox.provider.status",
      {},
      false,
      true,
      "env-a",
    );
    expect(requestMock).toHaveBeenNthCalledWith(
      2,
      "host-a",
      "inbox.provider.request",
      {
        requestId: seenRequestId,
        action: "providers",
        managed: true,
        projectId: "proj-1",
      },
      false,
      true,
      "env-a",
    );
    expect(requestMock).toHaveBeenNthCalledWith(
      3,
      "host-a",
      "inbox.provider.result",
      { requestId: seenRequestId },
      false,
      true,
      "env-a",
    );
    expect(requestMock).toHaveBeenNthCalledWith(
      4,
      "host-a",
      "inbox.provider.result",
      { requestId: seenRequestId },
      false,
      true,
      "env-a",
    );
  });

  it("omits projectId in global scope and gracefully handles inbox-only older Hosts", async () => {
    requestMock.mockImplementation(async (_machineId: string, method: string) => {
      if (method === "inbox.provider.status") return { available: true };
      if (method === "inbox.provider.request")
        return {
          id: "job-2",
          state: "completed",
          result: [{ provider: "github", connected: true }],
        };
      throw new Error(`Unexpected RPC: ${method}`);
    });

    const outcome = await discoverRemoteManagedIntegrations(officeGlobal, {
      globalOnly: true,
      pollDelayMs: () => 0,
    });

    expect(outcome).toEqual({ kind: "ready", providers: ["github"] });
    const reqParams = requestMock.mock.calls[1]?.[2] as Record<string, unknown>;
    expect(reqParams).toMatchObject({ action: "providers", managed: true });
    expect("projectId" in reqParams).toBe(false);
  });

  it("stops cleanly without queueing a job when the remote desktop bridge is unavailable", async () => {
    requestMock.mockResolvedValueOnce({
      available: false,
      reason: "Open the updated bycoda desktop app on this computer.",
    });

    const outcome = await discoverRemoteManagedIntegrations(officeGlobal, {
      globalOnly: true,
      pollDelayMs: () => 0,
    });

    expect(outcome).toEqual({ kind: "unavailable", providers: [] });
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it("fails closed on failed receipt, timeout, malformed payload, or abort", async () => {
    requestMock.mockImplementation(async (_m: string, method: string) =>
      method === "inbox.provider.status"
        ? { available: true }
        : { id: "job", state: "failed", error: "denied" },
    );
    await expect(
      discoverRemoteManagedIntegrations(officeGlobal, { globalOnly: true, pollDelayMs: () => 0 }),
    ).resolves.toEqual({ kind: "error", providers: [] });

    let clock = 0;
    requestMock.mockImplementation(async (_m: string, method: string) => {
      clock += 10_000;
      if (method === "inbox.provider.status") return { available: true };
      return { id: "job", state: "running" };
    });
    await expect(
      discoverRemoteManagedIntegrations(officeGlobal, {
        globalOnly: true,
        timeoutMs: 5_000,
        pollDelayMs: () => 0,
        now: () => clock,
      }),
    ).resolves.toEqual({ kind: "error", providers: [] });

    const abort = new AbortController();
    requestMock.mockImplementation(async (_m: string, method: string) => {
      if (method === "inbox.provider.status") return { available: true };
      abort.abort();
      return { id: "job", state: "queued" };
    });
    await expect(
      discoverRemoteManagedIntegrations(officeGlobal, {
        globalOnly: true,
        signal: abort.signal,
        pollDelayMs: () => 0,
      }),
    ).resolves.toEqual({ kind: "aborted", providers: [] });
  });

  it("isolates cached scopes by host, environment and project, and expires stale entries", () => {
    const keyGlobalA = remoteManagedIntegrationsScopeKey(officeGlobal, true)!;
    const keyProjectA = remoteManagedIntegrationsScopeKey(officeProject, false)!;
    const keyGlobalB = remoteManagedIntegrationsScopeKey(
      { machineId: "host-a", environmentId: "env-repaired" },
      true,
    )!;
    expect(new Set([keyGlobalA, keyProjectA, keyGlobalB]).size).toBe(3);

    setCachedRemoteManagedIntegrations(keyGlobalA, ["github"], 1_000);
    setCachedRemoteManagedIntegrations(keyProjectA, ["jira"], 1_000);
    setCachedRemoteManagedIntegrations(keyGlobalB, ["slack"], 1_000);

    expect(getCachedRemoteManagedIntegrations(keyGlobalA, 1_500)).toEqual(["github"]);
    expect(getCachedRemoteManagedIntegrations(keyProjectA, 1_500)).toEqual(["jira"]);
    expect(getCachedRemoteManagedIntegrations(keyGlobalB, 1_500)).toEqual(["slack"]);

    // Past TTL: stale entry is evicted rather than returned.
    expect(
      getCachedRemoteManagedIntegrations(keyGlobalA, 1_000 + REMOTE_MANAGED_INTEGRATIONS_TTL_MS),
    ).toBeUndefined();

    // Invalidating host-a/env-a clears its scopes without touching a different environmentId.
    invalidateRemoteManagedIntegrations(officeGlobal);
    expect(getCachedRemoteManagedIntegrations(keyProjectA, 1_500)).toBeUndefined();
    expect(getCachedRemoteManagedIntegrations(keyGlobalB, 1_500)).toEqual(["slack"]);
  });
});
