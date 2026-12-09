import { describe, expect, it, vi } from "vitest";
import type { PullRequestRef } from "../../../shared/model/host-contracts/pull-requests";
import { createSnapshotBatcher, pullRequestRefKey } from "./pullRequestClient";

vi.mock("../../connections/public/hostFeatureClient", () => ({
  featureHost: vi.fn(),
  hostFeatureRequest: vi.fn(),
}));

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
