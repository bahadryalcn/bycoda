import { afterEach, describe, expect, it } from "vitest";
import { HostStore } from "../store";
import { PullRequestStorage } from "./pull-request-storage";
import { ReviewDrafts } from "./review-drafts";

const ref = { host: "github.com" as const, repo: "acme/app", number: 3 };
const head = "a".repeat(40);
const next = "b".repeat(40);

const stores: HostStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});

function setup() {
  const store = new HostStore(":memory:");
  stores.push(store);
  const clock = { now: 10 };
  return {
    clock,
    drafts: new ReviewDrafts({ storage: new PullRequestStorage(store), now: () => clock.now }),
  };
}

const input = (headSha: string) => ({
  ref,
  headSha,
  body: "Looks close.",
  verdict: "comment" as const,
  comments: [{ id: "c1", path: "src/a.ts", side: "new" as const, line: 4, body: "Rename?" }],
});

describe("review drafts", () => {
  it("stores one draft per pull request bound to its head", async () => {
    const { drafts, clock } = setup();
    expect(await drafts.get(ref)).toBeNull();
    const saved = await drafts.set(input(head.toUpperCase()));
    expect(saved).toEqual({ ...input(head), updatedAt: 10 });
    expect(await drafts.get({ ...ref, repo: "Acme/App" })).toEqual(saved);
    clock.now = 20;
    // Re-applying on the new head replaces the draft.
    expect(await drafts.set({ ...input(next), comments: [] })).toMatchObject({
      headSha: next,
      comments: [],
      updatedAt: 20,
    });
  });

  it("discards only the draft of the submitted head when a head is given", async () => {
    const { drafts } = setup();
    await drafts.set(input(next));
    expect(await drafts.discard(ref, head)).toBe(false);
    expect(await drafts.get(ref)).not.toBeNull();
    expect(await drafts.discard(ref, next)).toBe(true);
    expect(await drafts.discard(ref)).toBe(false);
    await drafts.set(input(head));
    expect(await drafts.discard(ref)).toBe(true);
    expect(await drafts.get(ref)).toBeNull();
  });

  it("refuses a draft without an exact head or for another host's repository", async () => {
    const { drafts } = setup();
    await expect(drafts.set(input("abc"))).rejects.toThrow("PULL_REQUEST_FAILED:");
    await expect(drafts.set({ ...input(head), ref: { ...ref, repo: "a/b/c" } })).rejects.toThrow(
      "PULL_REQUEST_UNSUPPORTED:",
    );
  });
});
