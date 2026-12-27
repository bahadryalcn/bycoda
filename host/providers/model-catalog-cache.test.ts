import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexCatalogStore } from "./codex-catalog-store";
import { ModelCatalogCache } from "./model-catalog-cache";
import type { AgentModel } from "../../src/features/sessions/model/models";

afterEach(() => vi.useRealTimers());
const model = (id: string): AgentModel => ({ id, name: id });
const deferred = () => {
  let resolve!: (models: AgentModel[]) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<AgentModel[]>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

it("restores a Codex snapshot after Host restart and clears it on a successful empty result", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-codex-catalog-"));
  const file = join(directory, "catalog.json");
  const previous = [{ ...model("codex:known"), harness: "codex" as const }];
  const makeCache = (
    discover: () => Promise<AgentModel[]>,
    identity = "account-a",
    environment = "host-a",
  ) =>
    new ModelCatalogCache(["codex"], async () => "v1", discover, undefined, {
      store: new CodexCatalogStore(file, environment),
      identity: async () => identity,
    });
  try {
    await makeCache(async () => previous).read("/project");

    const refresh = deferred();
    const restarted = makeCache(() => refresh.promise);
    expect(await restarted.read("/project", true)).toMatchObject({
      models: { codex: previous },
      pending: ["codex"],
    });
    const complete = restarted.read("/project");
    refresh.reject(new Error("initialize timeout"));
    expect(await complete).toMatchObject({
      models: { codex: previous },
      errors: { codex: "initialize timeout" },
    });

    const offline = () => Promise.reject(new Error("offline"));
    expect((await makeCache(offline).read("/elsewhere")).models.codex).toEqual([]);
    expect((await makeCache(offline, "account-b").read("/project")).models.codex).toEqual([]);
    expect((await makeCache(offline, "account-a", "host-b").read("/project")).models.codex).toEqual(
      [],
    );
    expect((await makeCache(async () => []).read("/project")).models.codex).toEqual([]);
    expect((await makeCache(offline).read("/project")).models.codex).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("does not publish a late result after the default Codex profile changes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-codex-catalog-"));
  try {
    let identity = "account-a";
    const old = deferred();
    let beginOld!: () => void;
    const started = new Promise<void>((resolve) => (beginOld = resolve));
    const store = new CodexCatalogStore(join(directory, "catalog.json"), "host");
    const replacement = [{ ...model("codex:new"), harness: "codex" as const }];
    const cache = new ModelCatalogCache(
      ["codex"],
      async () => "v1",
      async () => {
        if (identity === "account-a") {
          beginOld();
          return old.promise;
        }
        return replacement;
      },
      undefined,
      { store, identity: async () => identity },
    );
    const previous = cache.read("/project");
    await started;
    identity = "account-b";
    expect((await cache.read("/project")).models.codex).toEqual(replacement);
    old.resolve([{ ...model("codex:old"), harness: "codex" }]);
    expect((await previous).models.codex).toEqual([]);
    expect(await store.read("/project", "account-a")).toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("publishes a fast provider within 150ms while sharing a slow discovery across callers", async () => {
  vi.useFakeTimers();
  const slow = deferred();
  const discover = vi.fn((provider: string) =>
    provider === "codex" ? Promise.resolve([model("codex:fast")]) : slow.promise,
  );
  const cache = new ModelCatalogCache(["codex", "pi"], async () => "v1", discover);
  const first = cache.read("/project", true);
  const second = cache.read("/project", true);
  await vi.advanceTimersByTimeAsync(150);
  expect(await first).toEqual({
    models: { codex: [model("codex:fast")] },
    errors: {},
    pending: ["pi"],
  });
  expect(await second).toEqual(await first);
  expect(discover).toHaveBeenCalledTimes(2);
  // A caller needing the complete catalog still waits for the same discovery.
  const complete = cache.read("/project");
  slow.resolve([model("pi:slow")]);
  expect((await complete).models.pi).toEqual([model("pi:slow")]);
  expect((await cache.read("/project", true)).pending).toBeUndefined();
  expect(discover).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("starts a few provider CLIs at a time across folders, and an awaited one at once", async () => {
  const started: string[] = [];
  const finish = new Map<string, () => void>();
  const cache = new ModelCatalogCache(
    ["codex", "claude", "cursor", "pi", "opencode"],
    async () => "v1",
    (provider, cwd) => {
      started.push(`${cwd}:${provider}`);
      return new Promise((resolve) =>
        finish.set(`${cwd}:${provider}`, () => resolve([model(`${provider}:one`)])),
      );
    },
  );
  const first = cache.read("/a");
  const second = cache.read("/b");
  await vi.waitFor(() => expect(started).toHaveLength(3));
  const awaited = cache.read("/b", false, false, { provider: "opencode" });
  await vi.waitFor(() => expect(started).toHaveLength(4));
  expect(started[3]).toBe("/b:opencode");
  finish.get("/b:opencode")!();
  expect((await awaited).models.opencode).toEqual([model("opencode:one")]);
  // Its end frees no place for the others: three slow ones still run.
  await new Promise((resolve) => setImmediate(resolve));
  expect(started).toHaveLength(4);
  finish.get(started[0])!();
  for (let index = 0; index < 10; index++) {
    await vi.waitFor(() => expect(started.length).toBeGreaterThan(index));
    finish.get(started[index])!();
  }
  await Promise.all([first, second]);
  expect(new Set(started).size).toBe(10);
});

it("waits only for the providers a reader names, whatever another one does", async () => {
  const claude = deferred();
  const cache = new ModelCatalogCache(
    ["claude", "hermes"],
    async () => "v1",
    (provider) => (provider === "claude" ? claude.promise : new Promise(() => {})),
  );
  expect(await cache.read("/p", false, false, { waitFor: [] })).toEqual({
    models: {},
    errors: {},
    pending: ["claude", "hermes"],
  });
  const own = cache.read("/p", false, false, { waitFor: ["claude"] });
  claude.resolve([model("claude:a")]);
  expect(await own).toMatchObject({
    models: { claude: [model("claude:a")] },
    pending: ["hermes"],
  });
  // A limited wait for the hanging one ends too.
  const limited = await cache.read("/p", false, false, { waitFor: ["hermes"], waitMs: 5 });
  expect(limited.models.claude).toEqual([model("claude:a")]);
});

it("answers a read of every provider without one that needs minutes, and shows it later", async () => {
  vi.useFakeTimers();
  const slow = deferred();
  const cache = new ModelCatalogCache(
    ["claude", "hermes"],
    async () => "v1",
    (provider) => (provider === "claude" ? Promise.resolve([model("claude:a")]) : slow.promise),
  );
  const read = cache.read("/p");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await read).toMatchObject({
    models: { claude: [model("claude:a")] },
    pending: ["hermes"],
  });
  slow.resolve([model("hermes:a")]);
  await vi.advanceTimersByTimeAsync(0);
  expect((await cache.read("/p")).models.hermes).toEqual([model("hermes:a")]);
});

it("retries a failed provider while a folder-independent one still answers", async () => {
  vi.useFakeTimers();
  const slow = deferred();
  const claude = vi
    .fn<() => Promise<AgentModel[]>>()
    .mockRejectedValueOnce(new Error("busy"))
    .mockResolvedValue([model("claude:a")]);
  const onChange = vi.fn();
  const cache = new ModelCatalogCache(
    ["claude", "hermes"],
    async () => "v1",
    (provider) => (provider === "claude" ? claude() : slow.promise),
    onChange,
    undefined,
    new Set(["hermes"]),
  );
  const first = await cache.read("/p", false, false, { waitFor: ["claude"] });
  expect(first).toMatchObject({ errors: { claude: "busy" }, pending: ["hermes"] });
  await vi.advanceTimersByTimeAsync(31_000);
  const retried = await cache.read("/p", false, false, { waitFor: ["claude"] });
  expect(retried).toMatchObject({
    models: { claude: [model("claude:a")] },
    pending: ["hermes"],
  });
  // Nothing is due while the slow one runs, so subscribers are not woken over and over.
  onChange.mockClear();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(onChange).not.toHaveBeenCalled();
  slow.resolve([model("hermes:a")]);
  await vi.advanceTimersByTimeAsync(0);
  expect(onChange).toHaveBeenCalled();
  const last = await cache.read("/p");
  expect(last.models.hermes).toEqual([model("hermes:a")]);
  expect(last.pending).toBeUndefined();
});

it("asks a folder-independent provider once for every folder, and shares its failure", async () => {
  vi.useFakeTimers();
  const first = deferred();
  const discover = vi.fn<(provider: string, cwd: string) => Promise<AgentModel[]>>(
    () => first.promise,
  );
  const cache = new ModelCatalogCache(
    ["hermes"],
    async () => "v1",
    discover,
    undefined,
    undefined,
    new Set(["hermes"]),
  );
  const reads = ["/a", "/b", "/c"].map((cwd) => cache.read(cwd));
  await vi.advanceTimersByTimeAsync(0);
  expect(discover).toHaveBeenCalledTimes(1);
  first.reject(new Error("no answer"));
  for (const read of await Promise.all(reads)) expect(read.errors.hermes).toBe("no answer");
  // A folder read for the first time neither starts another try nor hides the reason.
  expect((await cache.read("/d")).errors.hermes).toBe("no answer");
  expect(discover).toHaveBeenCalledTimes(1);
  // An owner's refresh tries at once.
  discover.mockResolvedValue([model("hermes:a")]);
  expect((await cache.read("/a", false, true)).models.hermes).toEqual([model("hermes:a")]);
  expect(discover).toHaveBeenCalledTimes(2);
  expect((await cache.read("/e")).models.hermes).toEqual([model("hermes:a")]);
  expect(discover).toHaveBeenCalledTimes(2);
});

it("keeps a folder-independent discovery and its list when the settings of another change", async () => {
  vi.useFakeTimers();
  const slow = deferred();
  const discover = vi.fn<(provider: string, cwd: string) => Promise<AgentModel[]>>(
    () => slow.promise,
  );
  const cache = new ModelCatalogCache(
    ["hermes"],
    async () => "v1",
    discover,
    undefined,
    undefined,
    new Set(["hermes"]),
  );
  const before = cache.read("/p");
  await vi.advanceTimersByTimeAsync(0);
  cache.clear();
  const after = cache.read("/p");
  await vi.advanceTimersByTimeAsync(0);
  slow.resolve([model("hermes:a")]);
  expect((await after).models.hermes).toEqual([model("hermes:a")]);
  await before;
  cache.clear();
  expect((await cache.read("/p")).models.hermes).toEqual([model("hermes:a")]);
  expect(discover).toHaveBeenCalledTimes(1);
});

it("tries a folder-independent provider that keeps failing ever less often", async () => {
  vi.useFakeTimers();
  const discover = vi.fn(async (): Promise<AgentModel[]> => {
    throw new Error("no answer");
  });
  const cache = new ModelCatalogCache(
    ["hermes"],
    async () => "v1",
    discover,
    undefined,
    undefined,
    new Set(["hermes"]),
  );
  for (let minute = 0; minute < 12 * 60; minute++) {
    await cache.read(`/folder-${minute % 6}`);
    await vi.advanceTimersByTimeAsync(60_000);
  }
  // Twelve hours of six folders in use: growing pauses, then about one try an hour.
  expect(discover.mock.calls.length).toBeLessThan(30);
  expect(discover.mock.calls.length).toBeGreaterThan(10);
});

it("bounds the initial binary lookup too, without starting duplicate work", async () => {
  vi.useFakeTimers();
  let ready!: (value: string) => void;
  const fingerprint = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        ready = resolve;
      }),
  );
  const discover = vi.fn(async () => [model("codex:test")]);
  const cache = new ModelCatalogCache(["codex"], fingerprint, discover);
  const preview = cache.read("/project", true);
  await vi.advanceTimersByTimeAsync(150);
  expect(await preview).toEqual({ models: {}, errors: {}, pending: ["codex"] });
  const complete = cache.read("/project");
  ready("v1");
  expect((await complete).models.codex).toHaveLength(1);
  expect(fingerprint).toHaveBeenCalledTimes(1);
});

it("keeps usable cached models during refresh and retries only the failed provider", async () => {
  vi.useFakeTimers();
  const slow = deferred();
  let version = "v1";
  const discover = vi.fn(async (provider: string) => [model(`${provider}:${version}`)]);
  const cache = new ModelCatalogCache(["codex", "pi"], async () => version, discover);
  await cache.read("/project");
  version = "v2";
  discover.mockImplementation((provider) =>
    provider === "pi" ? slow.promise : Promise.resolve([model("codex:v2")]),
  );
  const preview = cache.read("/project", true);
  await vi.advanceTimersByTimeAsync(150);
  expect((await preview).models).toEqual({ codex: [model("codex:v2")], pi: [model("pi:v1")] });
  const complete = cache.read("/project");
  slow.reject(new Error("Login required"));
  expect((await complete).errors.pi).toBe("Login required");
  discover.mockResolvedValue([model("pi:v2")]);
  await vi.advanceTimersByTimeAsync(30_000);
  expect((await cache.read("/project")).models.pi).toEqual([model("pi:v2")]);
  expect(discover.mock.calls.map(([provider]) => provider)).toEqual([
    "codex",
    "pi",
    "codex",
    "pi",
    "pi",
  ]);
});

it("refreshes after the TTL and isolates project caches and explicit invalidation", async () => {
  vi.useFakeTimers();
  const discover = vi.fn(async (_provider: string, cwd: string) => [model(cwd)]);
  const cache = new ModelCatalogCache(["codex"], async () => "v1", discover);
  await cache.read("/a");
  await vi.advanceTimersByTimeAsync(29 * 60_000);
  await cache.read("/a");
  await cache.read("/b");
  await vi.advanceTimersByTimeAsync(29 * 60_000);
  await cache.read("/a");
  await cache.read("/b");
  expect(discover).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(2 * 60_000);
  await cache.read("/a");
  expect(discover).toHaveBeenCalledTimes(3);
  cache.clear();
  await cache.read("/a");
  expect(discover).toHaveBeenCalledTimes(4);
});

it("backs off failed discovery between reads while explicit refresh and binary changes retry immediately", async () => {
  vi.useFakeTimers();
  let binary = "v1";
  const discover = vi.fn(async () => {
    throw new Error("Login required");
  });
  const cache = new ModelCatalogCache(["codex"], async () => binary, discover);
  await cache.read("/project");
  for (let index = 0; index < 20; index++) await cache.read("/project");
  expect(discover).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(30_000);
  await cache.read("/project");
  expect(discover).toHaveBeenCalledTimes(2);
  await cache.read("/project", false, true);
  expect(discover).toHaveBeenCalledTimes(3);
  binary = "v2";
  await cache.read("/project");
  expect(discover).toHaveBeenCalledTimes(4);
});

it("releases settled project catalogs while retaining recently used project results", async () => {
  const discover = vi.fn(async (_provider: string, cwd: string) => [model(cwd)]);
  const cache = new ModelCatalogCache(["codex"], async () => "v1", discover);
  for (let index = 0; index < 40; index++) await cache.read(`/project-${index}`);
  await cache.read("/project-39");
  expect(discover).toHaveBeenCalledTimes(40);
  await cache.read("/project-0");
  expect(discover).toHaveBeenCalledTimes(41);
});

it("shares forced reads with in-flight catalogs even beyond the settled cache limit", async () => {
  vi.useFakeTimers();
  const waiting = Array.from({ length: 40 }, deferred);
  const discover = vi.fn((_provider: string, cwd: string) => waiting[Number(cwd.slice(1))].promise);
  const cache = new ModelCatalogCache(["codex"], async () => "v1", discover);
  const previews = waiting.map((_, index) => cache.read(`/${index}`, true));
  await vi.advanceTimersByTimeAsync(150);
  await Promise.all(previews);
  const forced = cache.read("/0", false, true);
  waiting.forEach((pending, index) => pending.resolve([model(String(index))]));
  expect((await forced).models.codex).toEqual([model("0")]);
  await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(40));
  await vi.advanceTimersByTimeAsync(0);
  expect(discover).toHaveBeenCalledTimes(40);
});

it("does not retain an oversized settled catalog beyond the shared byte budget", async () => {
  const discover = vi.fn(async () => [model("x".repeat(9 * 1024 * 1024))]);
  const cache = new ModelCatalogCache(["codex"], async () => "v1", discover);
  await cache.read("/large");
  await cache.read("/large");
  expect(discover).toHaveBeenCalledTimes(2);
});

it("calls onChange only when the catalog differs from what was last read", async () => {
  vi.useFakeTimers();
  const slow = deferred();
  const onChange = vi.fn();
  const cache = new ModelCatalogCache(
    ["codex", "pi"],
    async () => "v1",
    (provider) => (provider === "codex" ? Promise.resolve([model("codex:a")]) : slow.promise),
    onChange,
  );
  const read = cache.read("/p", true);
  await vi.advanceTimersByTimeAsync(150);
  expect((await read).pending).toEqual(["pi"]);
  const before = onChange.mock.calls.length;
  slow.resolve([model("pi:a")]);
  await vi.advanceTimersByTimeAsync(0);
  expect(onChange.mock.calls.length).toBeGreaterThan(before);
  expect((await cache.read("/p", true)).pending).toBeUndefined();
  // A fresh entry revalidates silently: the re-read neither shows pending nor notifies.
  const settled = onChange.mock.calls.length;
  await vi.advanceTimersByTimeAsync(0);
  expect(onChange).toHaveBeenCalledTimes(settled);
  cache.clear();
  expect(onChange).toHaveBeenCalledTimes(settled + 1);
});

it("lets a subscriber that re-reads on every change settle instead of looping", async () => {
  let cache!: ModelCatalogCache;
  let reloads = 0;
  const discover = vi.fn(async () => [model("codex:a")]);
  cache = new ModelCatalogCache(
    ["codex"],
    async () => "v1",
    discover,
    () => {
      reloads++;
      if (reloads < 50) void cache.read("/p", true).catch(() => {});
    },
  );
  await cache.read("/p");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(reloads).toBeLessThan(5);
  expect(discover).toHaveBeenCalledTimes(1);
});

it("wakes subscribers when a failed provider is due, so an open stream retries it", async () => {
  vi.useFakeTimers();
  const onChange = vi.fn();
  const discover = vi
    .fn<() => Promise<AgentModel[]>>()
    .mockRejectedValueOnce(new Error("probe timed out"))
    .mockResolvedValue([model("claude:a")]);
  const cache = new ModelCatalogCache(["claude"], async () => "v1", discover, onChange);
  expect((await cache.read("/p")).errors.claude).toBe("probe timed out");
  const before = onChange.mock.calls.length;
  await vi.advanceTimersByTimeAsync(29_000);
  expect(onChange).toHaveBeenCalledTimes(before);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(onChange.mock.calls.length).toBeGreaterThan(before);
  expect(await cache.read("/p")).toMatchObject({ models: { claude: [model("claude:a")] } });
  // A healthy catalog schedules no further wake.
  const settled = onChange.mock.calls.length;
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(onChange).toHaveBeenCalledTimes(settled);
});

it("serves a provisional list at once and retries it like a failure", async () => {
  vi.useFakeTimers();
  const onChange = vi.fn();
  const discover = vi
    .fn<() => Promise<AgentModel[] | { models: AgentModel[]; provisional: true }>>()
    .mockResolvedValueOnce({ models: [model("claude:fallback")], provisional: true })
    .mockResolvedValue([model("claude:live")]);
  const cache = new ModelCatalogCache(["claude"], async () => "v1", discover, onChange);
  const first = await cache.read("/p");
  expect(first.models.claude).toEqual([model("claude:fallback")]);
  expect(first.errors).toEqual({});
  // Inside the backoff the fallback is served without another probe.
  await cache.read("/p");
  expect(discover).toHaveBeenCalledTimes(1);
  const before = onChange.mock.calls.length;
  await vi.advanceTimersByTimeAsync(31_000);
  expect(onChange.mock.calls.length).toBeGreaterThan(before);
  expect((await cache.read("/p")).models.claude).toEqual([model("claude:live")]);
  expect(discover).toHaveBeenCalledTimes(2);
});

it("shows another folder's lists while a new folder's discovery runs", async () => {
  vi.useFakeTimers();
  const slow = deferred();
  const cache = new ModelCatalogCache(
    ["claude"],
    async () => "v1",
    (_provider, cwd) => (cwd === "/a" ? Promise.resolve([model("claude:a")]) : slow.promise),
  );
  await cache.read("/a");
  const read = cache.read("/b", true);
  await vi.advanceTimersByTimeAsync(150);
  expect(await read).toMatchObject({
    models: { claude: [model("claude:a")] },
    pending: ["claude"],
  });
  slow.resolve([model("claude:b")]);
  expect((await cache.read("/b")).models.claude).toEqual([model("claude:b")]);
});

it("keeps reading when the onChange listener throws", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const cache = new ModelCatalogCache(
    ["codex"],
    async () => "v1",
    async () => [model("codex:a")],
    () => {
      throw new Error("boom");
    },
  );
  expect((await cache.read("/p")).models.codex).toEqual([model("codex:a")]);
  warn.mockRestore();
});

it("returns an already-listed model immediately without waiting for full discovery", async () => {
  const slowClaude = deferred();
  const slowPi = deferred();
  const cache = new ModelCatalogCache(
    ["claude", "pi"],
    async () => "v1",
    (provider, cwd) => {
      if (cwd === "/warm") {
        return Promise.resolve([model(`${provider}:known`)]);
      }
      return provider === "claude" ? slowClaude.promise : slowPi.promise;
    },
  );
  await cache.read("/warm");

  // New cwd inherits recent non-codex models; a listed model returns immediately while discovery runs.
  const immediate = await cache.read("/cold", true, false, {
    provider: "claude",
    model: "claude:known",
  });
  expect(immediate.models.claude).toEqual([model("claude:known")]);
  expect(immediate.pending).toEqual(["claude", "pi"]);

  // An unlisted model waits only for its own provider, not for other slow providers.
  const waitingForClaude = cache.read("/cold", true, false, {
    provider: "claude",
    model: "claude:fresh",
  });
  slowClaude.resolve([model("claude:known"), model("claude:fresh")]);
  const afterClaude = await waitingForClaude;
  expect(afterClaude.models.claude).toEqual([model("claude:known"), model("claude:fresh")]);
  expect(afterClaude.pending).toEqual(["pi"]);

  // Once the provider is no longer pending, a missing model also returns without waiting for others.
  const missing = await cache.read("/cold", true, false, {
    provider: "claude",
    model: "claude:missing",
  });
  expect(missing.models.claude?.some((candidate) => candidate.id === "claude:missing")).toBe(false);
  expect(missing.pending).toEqual(["pi"]);

  slowPi.resolve([model("pi:done")]);
  expect((await cache.read("/cold")).models.pi).toEqual([model("pi:done")]);
});
