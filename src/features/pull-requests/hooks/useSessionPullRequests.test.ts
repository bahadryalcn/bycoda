import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionPullRequestLink } from "../../../shared/model/host-contracts/pull-requests";
import {
  clearLocalHostMachine,
  localHostChanged,
  replaceLocalHostProjects,
  setLocalHostMachine,
  setLocalHostProjectSessions,
} from "../../connections/model/localHostState";
import type { RemoteMachine } from "../../connections/model/protocol";

const hostFeatureRequest = vi.hoisted(() => vi.fn());
vi.mock("../../connections/public/hostFeatureClient", () => ({
  hostFeatureRequest,
  featureHost: vi.fn(),
  hostSupports: vi.fn(),
}));

import {
  clearSessionLinksRefusals,
  isSessionLinksQueryRefused,
  pullRequestLinksQuery,
  resetSessionLinksRefusalsForTests,
} from "../model/pullRequestQueries";
import { cachedPullRequestLinks, resolvePullRequestSessionId } from "./useSessionPullRequests";

const link = (id: string, sessionId: string, number: number): SessionPullRequestLink => ({
  id,
  sessionId,
  projectId: "p1",
  ref: { host: "github.com", repo: "acme/app", number },
  url: `https://github.com/acme/app/pull/${number}`,
  source: "agent",
  linkedAt: number,
});

describe("cachedPullRequestLinks", () => {
  it("joins the project-wide and per-session reads of one checkout without duplicates", () => {
    const client = new QueryClient();
    client.setQueryData(pullRequestLinksQuery("/repo").queryKey, [
      link("a", "s1", 1),
      link("b", "s2", 2),
    ]);
    client.setQueryData(pullRequestLinksQuery("/repo", "s2").queryKey, [link("b", "s2", 2)]);
    client.setQueryData(pullRequestLinksQuery("/other").queryKey, [link("c", "s3", 3)]);
    expect(cachedPullRequestLinks(client, "/repo").map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(cachedPullRequestLinks(client, "/missing")).toEqual([]);
  });

  it("does not retry definitive session-not-found refusals on pullRequests.links", () => {
    const query = pullRequestLinksQuery("/repo", "draft-1");
    const retry = query.retry as (failureCount: number, error: unknown) => boolean;
    expect(typeof retry).toBe("function");
    expect(retry(0, new Error("Host rejected request: Session not found on this machine"))).toBe(
      false,
    );
    expect(retry(0, "Host rejected request: Session belongs to another project.")).toBe(false);
    expect(retry(0, new Error("Machine is unreachable"))).toBe(true);
    expect(retry(3, new Error("Machine is unreachable"))).toBe(false);
  });
});

describe("pullRequests.links definitive refusal suppression and identity invalidation", () => {
  beforeEach(() => {
    hostFeatureRequest.mockReset();
    clearLocalHostMachine();
    replaceLocalHostProjects([]);
    resetSessionLinksRefusalsForTests();
  });

  afterEach(() => {
    clearLocalHostMachine();
    replaceLocalHostProjects([]);
    resetSessionLinksRefusalsForTests();
  });

  it("stops repeated SESSION_PROJECT_MISMATCH reads across observer refetches until identity changes", async () => {
    const localMachine = {
      id: "local",
      environmentId: "env-1",
      endpoint: "http://127.0.0.1:3776",
      name: "Desktop",
    } as RemoteMachine;
    setLocalHostMachine(localMachine);
    replaceLocalHostProjects([{ id: "p1", cwd: "/repo", name: "repo" }]);

    const mismatch = new Error("Host rejected request: Session belongs to another project.");
    hostFeatureRequest.mockRejectedValueOnce(mismatch);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const opts = pullRequestLinksQuery("/repo", "foreign-session");

    await expect(client.fetchQuery(opts)).rejects.toThrow("Session belongs to another project.");
    expect(hostFeatureRequest).toHaveBeenCalledTimes(1);

    const query = client.getQueryCache().build(client, opts);
    expect(isSessionLinksQueryRefused(query)).toBe(true);
    for (const refetch of [
      opts.refetchOnWindowFocus,
      opts.refetchOnReconnect,
      opts.refetchOnMount,
    ]) {
      expect(typeof refetch === "function" ? refetch(query) : refetch).toBe(false);
    }

    // Even a fresh QueryClient (simulating cache GC + remount) must not repeat the rejected RPC.
    const remountedClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await expect(remountedClient.fetchQuery(opts)).rejects.toThrow(
      "Session belongs to another project.",
    );
    expect(hostFeatureRequest).toHaveBeenCalledTimes(1);

    // Project identity change (e.g. rebase) clears the latch so the next read talks to the Host.
    replaceLocalHostProjects([{ id: "p2", cwd: "/repo", name: "repo" }]);
    localHostChanged();
    expect(isSessionLinksQueryRefused(query)).toBe(false);
    hostFeatureRequest.mockResolvedValueOnce({ links: [link("l1", "foreign-session", 42)] });
    await expect(remountedClient.fetchQuery(opts)).resolves.toEqual([
      link("l1", "foreign-session", 42),
    ]);
    expect(hostFeatureRequest).toHaveBeenCalledTimes(2);
  });

  it("clears a SESSION_NOT_FOUND latch once the local Host indexes the newly created session", async () => {
    const localMachine = {
      id: "local",
      environmentId: "env-1",
      endpoint: "http://127.0.0.1:3776",
      name: "Desktop",
    } as RemoteMachine;
    const project = { id: "p1", cwd: "/repo", name: "repo" };
    setLocalHostMachine(localMachine);
    replaceLocalHostProjects([project]);

    hostFeatureRequest.mockRejectedValueOnce(
      new Error("Host rejected request: Session not found on this machine"),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const opts = pullRequestLinksQuery("/repo", "draft-1");
    await expect(client.fetchQuery(opts)).rejects.toThrow("Session not found on this machine");
    expect(hostFeatureRequest).toHaveBeenCalledTimes(1);

    // Repeat attempt stays blocked while the session is still absent.
    await expect(client.fetchQuery(opts)).rejects.toThrow("Session not found on this machine");
    expect(hostFeatureRequest).toHaveBeenCalledTimes(1);

    // Once the Host indexes the session, the latch clears safely.
    setLocalHostProjectSessions(project, [{ id: "draft-1", projectId: project.id } as never]);
    localHostChanged();
    hostFeatureRequest.mockResolvedValueOnce({ links: [] });
    await expect(client.fetchQuery(opts)).resolves.toEqual([]);
    expect(hostFeatureRequest).toHaveBeenCalledTimes(2);
  });

  it("skips provably cross-project local sessions and unbound remote tabs before dispatching", () => {
    const localMachine = {
      id: "local",
      environmentId: "env-1",
      endpoint: "http://127.0.0.1:3776",
      name: "Desktop",
    } as RemoteMachine;
    const primary = { id: "p1", cwd: "G:\\work\\App", name: "App" };
    const alias = { id: "p1-alias", cwd: "G:/work/App", name: "App" };
    const other = { id: "p2", cwd: "G:/work/Other", name: "Other" };
    setLocalHostMachine(localMachine);
    replaceLocalHostProjects([primary, alias, other]);
    setLocalHostProjectSessions(alias, [{ id: "same-folder", projectId: alias.id } as never]);
    setLocalHostProjectSessions(other, [{ id: "other-folder", projectId: other.id } as never]);

    const emptyBindings = {
      readable: true,
      sessionFor: () => undefined,
      shellFor: () => undefined,
      pendingWorktree: () => undefined,
      hasRemoteSession: () => false,
    };

    // Same-folder alias stays eligible; cross-project session is suppressed (preserving auth).
    expect(resolvePullRequestSessionId("G:/work/App", "same-folder", emptyBindings)).toBe(
      "same-folder",
    );
    expect(
      resolvePullRequestSessionId("G:/work/App", "other-folder", emptyBindings),
    ).toBeUndefined();

    // Unbound remote tab is skipped until bound; bound remote tab resolves its Host session ID.
    expect(
      resolvePullRequestSessionId("remote://mac/Users/me/repo", "unsent-tab", emptyBindings),
    ).toBeUndefined();
    expect(
      resolvePullRequestSessionId("remote://mac/Users/me/repo", "tab-1", {
        ...emptyBindings,
        sessionFor: (id) => (id === "tab-1" ? "host-s1" : undefined),
      }),
    ).toBe("host-s1");

    // Explicit clear helper removes only targeted checkout refusals.
    clearSessionLinksRefusals({ cwd: "/repo" });
  });
});
