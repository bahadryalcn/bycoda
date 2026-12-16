import { describe, expect, it, vi } from "vitest";
import type { PullRequestRef } from "../../../shared/model/host-contracts/pull-requests";
import {
  createSnapshotBatcher,
  hostSupport,
  projectCheckout,
  pullRequestRefKey,
  pullRequestsServed,
  readPullRequestForBranch,
} from "./pullRequestClient";

const { hostSupports, hostFeatureRequest } = vi.hoisted(() => ({
  hostSupports: vi.fn(),
  hostFeatureRequest: vi.fn(),
}));
vi.mock("../../connections/public/hostFeatureClient", () => ({
  featureHost: vi.fn(),
  hostFeatureRequest,
  hostSupports,
}));

describe("readPullRequestForBranch", () => {
  it.each([
    ["remote://desktop/G:/projects/clinic", "G:/projects/clinic"],
    ["remote://mac/Users/dev/clinic-wt", "/Users/dev/clinic-wt"],
    [String.raw`G:\projects\clinic`, String.raw`G:\projects\clinic`],
  ])("routes %s to its machine and checks the native checkout", async (cwd, hostPath) => {
    hostFeatureRequest.mockResolvedValueOnce({ snapshot: null });
    expect(await readPullRequestForBranch(cwd)).toBeNull();
    expect(hostFeatureRequest).toHaveBeenLastCalledWith(
      cwd,
      expect.any(String),
      "pullRequests.forBranch",
      { cwd: hostPath },
    );
  });
});

describe("hostSupport", () => {
  it("waits for the probe, steps aside for an outdated Host and lets reads report failures", () => {
    expect(hostSupport({ isError: false })).toBe("pending");
    expect(hostSupport({ data: true, isError: false })).toBe("supported");
    expect(hostSupport({ data: false, isError: false })).toBe("unsupported");
    // No Host reachable: the reads run and say why they failed.
    expect(hostSupport({ isError: true })).toBe("supported");
  });
});

describe("pullRequestsServed", () => {
  it("is false only for a Host without the service", async () => {
    hostSupports.mockResolvedValueOnce(false);
    expect(await pullRequestsServed("/w")).toBe(false);
    expect(hostSupports).toHaveBeenLastCalledWith("/w", "pullRequests.service.v1");
    hostSupports.mockRejectedValueOnce(new Error("This project's machine is not connected."));
    expect(await pullRequestsServed("/w")).toBe(true);
  });
});

describe("projectCheckout", () => {
  it("names no checkout for a projectless chat", () => {
    expect(projectCheckout("~")).toBeUndefined();
    expect(projectCheckout("")).toBeUndefined();
    expect(projectCheckout(undefined)).toBeUndefined();
    expect(projectCheckout("/w")).toBe("/w");
  });
});

const ref = (number: number, repo = "acme/app"): PullRequestRef => ({
  host: "github.com",
  repo,
  number,
});

describe("pullRequestRefKey", () => {
  it("ignores repository case like the Host", () => {
    expect(pullRequestRefKey(ref(7, "Acme/App"))).toBe(pullRequestRefKey(ref(7)));
  });
});

describe("createSnapshotBatcher", () => {
  it("joins one tick's reads per checkout and settles each ref", async () => {
    let flush = () => {};
    const request = vi.fn(async (_cwd: string, refs: PullRequestRef[]) => ({
      snapshots: refs.map((entry) =>
        entry.number === 2
          ? { ref: entry, error: "PULL_REQUEST_NOT_FOUND: gone" }
          : ({ ref: entry, title: `#${entry.number}` } as never),
      ),
    }));
    const load = createSnapshotBatcher(request, (next) => {
      flush = next;
    });
    const one = load("/a", ref(1));
    const again = load("/a", ref(1, "ACME/app"));
    const missing = load("/a", ref(2));
    const elsewhere = load("/b", ref(1));
    flush();
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledWith("/a", [ref(1), ref(2)]);
    await expect(one).resolves.toMatchObject({ title: "#1" });
    await expect(again).resolves.toMatchObject({ title: "#1" });
    await expect(missing).rejects.toThrow("PULL_REQUEST_NOT_FOUND: gone");
    await expect(elsewhere).resolves.toMatchObject({ title: "#1" });
  });

  it("rejects every waiter of a failed call", async () => {
    let flush = () => {};
    const load = createSnapshotBatcher(
      async () => {
        throw new Error("offline");
      },
      (next) => {
        flush = next;
      },
    );
    const read = load("/a", ref(1));
    flush();
    await expect(read).rejects.toThrow("offline");
  });
});
