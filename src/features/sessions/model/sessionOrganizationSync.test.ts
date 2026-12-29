import { afterEach, expect, it, vi } from "vitest";
import { refreshSessionLayout, startLegacyTransfer } from "./sessionOrganizationSync";

const sync = vi.hoisted(() => vi.fn());
vi.mock("./sessionOrganizationHost", () => ({
  legacyPaths: () => ["open", "other"],
  syncLayout: sync,
}));
vi.mock("./sessionOrganizationCache", () => ({
  nativeLayout: () => true,
  groupPaths: () => ["open", "other"],
}));
vi.mock("../../group-lock/public/projectLock", () => ({ isProjectLocked: () => false }));
vi.mock("../../projects/public/recents", () => ({
  loadRecents: () => [],
  sameProjectPath: (a: string, b: string) => a === b,
}));
vi.mock("../../projects/public/projectRepositories", () => ({
  savedProjectLinks: () => ({ copiesOf: (key: string) => [key] }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sync.mockReset();
});

it("does not make agent folder reads wait for or fail with an unrelated peer", async () => {
  sync.mockImplementation(async (path) => {
    if (path === "other") throw new Error("offline");
    return true;
  });
  await expect(refreshSessionLayout("open")).resolves.toBeUndefined();
  await expect(refreshSessionLayout("other")).rejects.toThrow("offline");
});

it("backs off only failed legacy paths and suspends all transfer work while hidden", async () => {
  vi.useFakeTimers();
  const page = Object.assign(new EventTarget(), { hidden: true });
  vi.stubGlobal("document", page);
  sync.mockImplementation(async (path) => path === "open");
  const stop = startLegacyTransfer();
  try {
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sync).not.toHaveBeenCalled();
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(3));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sync.mock.calls.map(([path]) => path)).toEqual(["open", "other", "other"]);
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(200_000);
    expect(sync).toHaveBeenCalledTimes(3);
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(4));
    expect(sync.mock.calls[3][0]).toBe("other");
  } finally {
    stop();
  }
});

it("stops retrying deterministically blocked legacy paths while continuing transient retries", async () => {
  vi.useFakeTimers();
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  sync.mockImplementation(async (path) => (path === "open" ? "blocked" : false));
  const stop = startLegacyTransfer();
  try {
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(3));
    await vi.advanceTimersByTimeAsync(120_000);
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(4));
    expect(sync.mock.calls.map(([path]) => path)).toEqual(["open", "other", "other", "other"]);
  } finally {
    stop();
  }
});
