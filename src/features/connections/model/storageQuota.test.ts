// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { AttachmentOwnership } from "./attachmentOwnership";
import { setItemFreeingSpace } from "./storageQuota";

const quota = () => Object.assign(new Error("full"), { name: "QuotaExceededError" });
const cacheKeys = () =>
  Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!).filter(
    (key) => key.startsWith("bycoda.remote-history.v2:"),
  );
/** A store that is full while any disposable remote list is cached. */
const fullWhileCached = () => {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (cacheKeys().length) throw quota();
      values.set(key, value);
    },
  };
};

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("bycoda.remote-history.v2:remote://a", "[1]");
  localStorage.setItem("bycoda.remote-history.v2:remote://b", "[2]");
  localStorage.setItem("bycoda.settings", "kept");
});

it("sweeps first, then drops the disposable list cache, then writes", () => {
  const storage = fullWhileCached();
  const sweep = vi.fn();
  setItemFreeingSpace(storage, "state", "value", sweep);
  expect(sweep).toHaveBeenCalledOnce();
  expect(storage.values.get("state")).toBe("value");
  expect(cacheKeys()).toEqual([]);
  expect(localStorage.getItem("bycoda.settings")).toBe("kept");
});

it("throws the quota error when nothing is left to free and rethrows other errors at once", () => {
  const full = { setItem: vi.fn(() => { throw quota(); }) };
  expect(() => setItemFreeingSpace(full, "state", "value")).toThrow("full");
  expect(full.setItem).toHaveBeenCalledTimes(2);
  const denied = { setItem: vi.fn(() => { throw new Error("denied"); }) };
  expect(() => setItemFreeingSpace(denied, "state", "value", vi.fn())).toThrow("denied");
  expect(denied.setItem).toHaveBeenCalledOnce();
});

it("saves an attachment claim ledger in a full store instead of holding the queue", async () => {
  const storage = fullWhileCached();
  const request = vi.fn(async () => ({}));
  const ownership = new AttachmentOwnership("owner", "scope", request, storage);
  await ownership.acquire("draft", ["file"]);
  expect(request).toHaveBeenCalledWith("attachments.claim", expect.objectContaining({ ids: ["file"] }));
  expect([...storage.values.keys()].some((key) => key.startsWith("bycoda:attachment-ownership"))).toBe(
    true,
  );
});
