import { describe, expect, it, vi } from "vitest";
import { pullRequestError } from "../../src/shared/model/host-contracts/pull-requests";
import { HostDomainOutcomeError } from "../domains/context";
import {
  handlePullRequestsRpc,
  PULL_REQUESTS_OWNER_METHODS,
  pullRequestsSocketOperations,
} from "./rpc-pull-requests";

const SHA = "a".repeat(40);
const ref = { host: "github.com", repo: "acme/app", number: 12 };

function setup(projectId = "p1") {
  const service = {
    assertProject: vi.fn(async (id: string) => {
      if (id !== "p1") throw new Error("Project not found");
    }),
    legacyLink: vi.fn(async () => ({
      watchId: "w1",
      number: 12,
      url: "https://github.com/acme/app/pull/12",
      state: "OPEN",
    })),
    legacyUnlink: vi.fn(async () => ({ removed: true })),
    legacyLinked: vi.fn(async () => ({ watches: [{ watchId: "w1" }] })),
    detail: vi.fn(async () => ({ title: "PR" })),
    action: vi.fn(async () => {
      throw pullRequestError("HEAD_MOVED", "The pull request has new commits.");
    }),
    comment: vi.fn(async () => {
      throw pullRequestError("NETWORK", "GitHub could not be reached");
    }),
  };
  const dependencies = {
    pullRequests: service,
    engine: {
      store: {
        sessionProjectMembership: async (id: string) =>
          id === "missing" ? undefined : { projectId },
      },
    },
  };
  const run = async (method: string, params: Record<string, unknown>) => {
    const request = {
      input: { method },
      params,
      result: undefined as unknown,
      domainContext: { authorized: async () => true },
    };
    await handlePullRequestsRpc(dependencies as never, request as never);
    return request.result;
  };
  const context = { authorized: async () => true } as never;
  return { run, service, operations: pullRequestsSocketOperations(service as never), context };
}

describe("pullRequests owner RPC: mobile's original trio", () => {
  it("links by url or number through the link store", async () => {
    const s = setup();
    expect(
      await s.run("pullRequests.link", { projectId: "p1", sessionId: "s1", number: 12 }),
    ).toEqual({
      watchId: "w1",
      number: 12,
      url: "https://github.com/acme/app/pull/12",
      state: "OPEN",
    });
    expect(s.service.legacyLink).toHaveBeenCalledWith("p1", "s1", { number: 12 });
    await s.run("pullRequests.link", {
      projectId: "p1",
      sessionId: "s1",
      url: "https://github.com/acme/app/pull/12",
    });
    expect(s.service.legacyLink).toHaveBeenLastCalledWith("p1", "s1", {
      url: "https://github.com/acme/app/pull/12",
    });
  });

  it("rejects bad input with the messages installed builds show", async () => {
    const s = setup();
    await expect(
      s.run("pullRequests.link", {
        projectId: "p1",
        sessionId: "s1",
        url: "https://example.com/x",
      }),
    ).rejects.toThrow("url must be a github.com pull request link.");
    await expect(
      s.run("pullRequests.link", { projectId: "p1", sessionId: "s1", number: 0 }),
    ).rejects.toThrow("number must be a positive integer.");
    await expect(
      s.run("pullRequests.link", {
        projectId: "p1",
        sessionId: "s1",
        number: 13,
        url: "https://github.com/acme/app/pull/12",
      }),
    ).rejects.toThrow("number does not match url.");
    await expect(
      s.run("pullRequests.unlink", { projectId: "p1", sessionId: "s1" }),
    ).rejects.toThrow("watchId is required.");
    expect(s.service.legacyLink).not.toHaveBeenCalled();
  });

  it("refuses missing legacy sessions using membership alone", async () => {
    const s = setup();
    for (const method of ["pullRequests.link", "pullRequests.unlink", "pullRequests.linked"]) {
      await expect(
        s.run(method, { projectId: "p1", sessionId: "missing", number: 12, watchId: "w1" }),
      ).rejects.toThrow("Session not found on this machine");
    }
  });

  it("refuses a session of another project", async () => {
    const s = setup("other");
    await expect(
      s.run("pullRequests.linked", { projectId: "p1", sessionId: "s1" }),
    ).rejects.toThrow(/another project/);
    expect(s.service.legacyLinked).not.toHaveBeenCalled();
  });

  it("unlinks and lists", async () => {
    const s = setup();
    expect(
      await s.run("pullRequests.unlink", { projectId: "p1", sessionId: "s1", watchId: "w1" }),
    ).toEqual({ removed: true });
    expect(s.service.legacyUnlink).toHaveBeenCalledWith("p1", "s1", "w1");
    expect(await s.run("pullRequests.linked", { projectId: "p1", sessionId: "s1" })).toEqual({
      watches: [{ watchId: "w1" }],
    });
  });
});

describe("pullRequests service methods", () => {
  it("routes every service method over owner HTTP, the review guide included", () => {
    expect(PULL_REQUESTS_OWNER_METHODS).toContain("pullRequests.detail");
    expect(PULL_REQUESTS_OWNER_METHODS).toContain("pullRequests.review.submit");
    expect(PULL_REQUESTS_OWNER_METHODS).toContain("pullRequests.link");
    expect(PULL_REQUESTS_OWNER_METHODS).toContain("pullRequests.guide.write");
    expect(PULL_REQUESTS_OWNER_METHODS).toContain("pullRequests.guide.settings.set");
  });

  it("checks params against the contract before the service runs", async () => {
    const s = setup();
    expect(await s.run("pullRequests.detail", { projectId: "p1", ref, fresh: true })).toEqual({
      title: "PR",
    });
    expect(s.service.detail).toHaveBeenCalledWith("p1", ref, true);
    // A state change without the owner's confirmation never reaches GitHub.
    await expect(
      s.run("pullRequests.action", { projectId: "p1", ref, action: "merge", expectedHeadSha: SHA }),
    ).rejects.toThrow();
    await expect(s.run("pullRequests.detail", { projectId: "p9", ref })).rejects.toThrow(
      "Project not found",
    );
    expect(s.service.action).not.toHaveBeenCalled();
  });

  it("keeps pull request error text on the socket and says whether anything changed", async () => {
    const s = setup();
    expect(Object.keys(s.operations)).toContain("pullRequests.guide.get");
    const moved = await s.operations["pullRequests.action"]!(
      {
        projectId: "p1",
        ref,
        action: "merge",
        expectedHeadSha: SHA,
        confirm: "CHANGE_PR_STATE",
      },
      s.context,
    ).catch((error: unknown) => error);
    expect(moved).toBeInstanceOf(HostDomainOutcomeError);
    expect((moved as HostDomainOutcomeError).message).toMatch(/^PULL_REQUEST_HEAD_MOVED:/);
    expect((moved as HostDomainOutcomeError).delivery).toBe("not-sent");
    const unknown = await s.operations["pullRequests.comment"]!(
      { projectId: "p1", ref, body: "hi", confirm: "SEND_COMMENT" },
      s.context,
    ).catch((error: unknown) => error);
    expect((unknown as HostDomainOutcomeError).delivery).toBe("unknown");
  });
});

describe("pullRequests review guide methods", () => {
  it("route to the guide runs and refuse, not-sent, on a Host without them", async () => {
    const s = setup();
    const missing = await s.operations["pullRequests.guide.write"]!(
      { projectId: "p1", ref },
      s.context,
    ).catch((error: unknown) => error);
    expect((missing as HostDomainOutcomeError).message).toMatch(/^PULL_REQUEST_UNSUPPORTED:/);
    expect((missing as HostDomainOutcomeError).delivery).toBe("not-sent");

    const guides = {
      get: vi.fn(async () => ({ guide: null })),
      write: vi.fn(async () => ({ guide: null })),
      settings: vi.fn(async () => ({ global: { enabled: false }, project: null })),
      setSettings: vi.fn(async () => ({ global: { enabled: true }, project: null })),
    };
    Object.assign(s.service, { reviewGuides: guides });
    await s.run("pullRequests.guide.get", { projectId: "p1", ref });
    expect(guides.get).toHaveBeenCalledWith("p1", ref);
    await s.run("pullRequests.guide.write", { projectId: "p1", ref, expectedHeadSha: SHA });
    expect(guides.write).toHaveBeenCalledWith("p1", ref, SHA);
    await s.run("pullRequests.guide.settings.get", { projectId: "p1" });
    expect(guides.settings).toHaveBeenCalledWith("p1");
    await s.run("pullRequests.guide.settings.set", {
      projectId: "p1",
      scope: "global",
      settings: { enabled: true },
    });
    expect(guides.setSettings).toHaveBeenCalledWith("p1", "global", { enabled: true });
    // The contract refuses unknown settings fields before the guide runs see them.
    await expect(
      s.run("pullRequests.guide.settings.set", {
        projectId: "p1",
        scope: "global",
        settings: { enabled: true, extra: 1 },
      }),
    ).rejects.toThrow();
    expect(guides.setSettings).toHaveBeenCalledTimes(1);
  });
});
