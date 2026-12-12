import { expect, it, vi } from "vitest";
import {
  createWorkItemReads,
  noteWorkItemMutation,
  subscribeWorkItemMutations,
} from "./workItemReads";

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

it("reuses a fresh answer only for the same list revision", async () => {
  const reads = createWorkItemReads<string>();
  const load = vi.fn(async () => `read ${load.mock.calls.length}`);
  const fresh = { updatedAt: "r1", maxAgeMs: 60_000 };
  expect(await reads.read("k", load, fresh)).toBe("read 1");
  for (let index = 0; index < 10; index += 1) await reads.read("k", load, fresh);
  expect(load).toHaveBeenCalledTimes(1);
  expect(await reads.read("k", load, { ...fresh, updatedAt: "r2" })).toBe("read 2");
  // Without a revision or reuse window every call reads again.
  await reads.read("k", load);
  await reads.read("k", load, { updatedAt: "r2" });
  expect(load).toHaveBeenCalledTimes(4);
  expect(reads.peek("k")).toBe("read 4");
});

it("shares one pending read per key and revision, and force starts a new one", async () => {
  const reads = createWorkItemReads<string>();
  const first = deferred<string>();
  const load = vi.fn(() => first.promise);
  const a = reads.read("k", load, { updatedAt: "r1" });
  const b = reads.read("k", load, { updatedAt: "r1" });
  await Promise.resolve();
  expect(load).toHaveBeenCalledTimes(1);
  const forced = reads.read("k", async () => "forced", { force: true });
  first.resolve("stale");
  expect(await a).toBe("stale");
  expect(await b).toBe("stale");
  expect(await forced).toBe("forced");
  // The superseded read never overwrote the forced answer.
  expect(reads.peek("k")).toBe("forced");
});

it("drops a late completion after a mutation invalidated the resource", async () => {
  const reads = createWorkItemReads<string>();
  const late = deferred<string>();
  const pending = reads.read("k", () => late.promise);
  await Promise.resolve();
  reads.invalidate("k");
  late.resolve("before comment");
  await pending;
  expect(reads.peek("k")).toBeNull();
});

it("keeps the older answer and its success time when a read fails", async () => {
  const reads = createWorkItemReads<string>();
  await reads.read("k", async () => "ok", { updatedAt: "r1" });
  await expect(
    reads.read("k", () => Promise.reject(new Error("offline")), { force: false }),
  ).rejects.toThrow("offline");
  expect(reads.peek("k")).toBe("ok");
  const load = vi.fn(async () => "again");
  expect(await reads.read("k", load, { updatedAt: "r1", maxAgeMs: 60_000 })).toBe("ok");
  expect(load).not.toHaveBeenCalled();
});

it("bounds weighted entries and always keeps the newest", async () => {
  const reads = createWorkItemReads<{ patch: string }>({
    weigh: (value) => value.patch.length,
    maxWeight: 10,
  });
  await reads.read("a", async () => ({ patch: "123456" }));
  await reads.read("b", async () => ({ patch: "123456" }));
  expect(reads.peek("a")).toBeNull();
  expect(reads.peek("b")).not.toBeNull();
  await reads.read("c", async () => ({ patch: "x".repeat(50) }));
  expect(reads.peek("c")).not.toBeNull();
});

it("clear supersedes pending reads", async () => {
  const reads = createWorkItemReads<string>();
  const late = deferred<string>();
  const pending = reads.read("k", () => late.promise);
  await Promise.resolve();
  reads.clear();
  late.resolve("old account");
  await pending;
  expect(reads.peek("k")).toBeNull();
});

it("notifies mutation listeners", () => {
  const listener = vi.fn();
  const stop = subscribeWorkItemMutations(listener);
  noteWorkItemMutation();
  stop();
  noteWorkItemMutation();
  expect(listener).toHaveBeenCalledTimes(1);
});
