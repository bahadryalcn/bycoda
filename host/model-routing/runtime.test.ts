import { expect, it, vi } from "vitest";
import { EMPTY_MODEL_ROUTING } from "../../src/shared/model/host-contracts/model-routing";
import { createHostModelRoutingService, hostModelRoutingService } from "./runtime";
import { createModelRoutingService, type ModelRoutingPorts } from "./service";
import { readDisabledModels } from "../providers/disabled-models";
import { readDisabledProviders } from "../providers/disabled-providers";
import { providerAuthStatus } from "../providers/provider-auth";

const warm = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("./service", () => ({ createModelRoutingService: vi.fn((ports) => ports) }));
vi.mock("../providers/disabled-models", () => ({
  readDisabledModels: vi.fn(async () => ["claude:opus-4.7"]),
}));
vi.mock("../providers/disabled-providers", () => ({
  readDisabledProviders: vi.fn(async () => undefined),
}));
vi.mock("../providers/provider-accounts", () => ({
  hostProviderAccounts: vi.fn(async () => ({ codex: [{ id: "work" }] })),
}));
vi.mock("../providers/provider-auth", () => ({
  providerAuthStatus: vi.fn(async () => "signedOut"),
}));
vi.mock("../assistant/models/assistant-quota-reader", () => ({
  QUOTA_WARM_TIMEOUT_MS: 8_000,
  AssistantQuotaReader: class {
    reading = vi.fn(() => ({ leftPercent: 42 }));
    warm = warm;
  },
}));

it("uses catalog, disabled preferences, account auth and quota without picker fallback", async () => {
  createHostModelRoutingService({
    store: {} as never,
    catalog: async () => ({
      models: {
        claude: [{ id: "claude:claude-opus-4-7" }],
        codex: [{ id: "codex:x" }],
        grok: [{ id: "grok:x" }],
      },
    }),
    command: async () => "cli",
    readLimits: vi.fn(),
  });
  const ports = vi.mocked(createModelRoutingService).mock.calls.at(-1)![0] as ModelRoutingPorts;
  const entries = [
    {
      id: "a",
      harness: "claude" as const,
      model: "claude:claude-opus-4-7",
      modelSettings: {},
      unknownLimit: "use" as const,
    },
    {
      id: "b",
      harness: "codex" as const,
      providerAccountId: "work",
      model: "codex:x",
      modelSettings: {},
      unknownLimit: "use" as const,
    },
    {
      id: "c",
      harness: "codex" as const,
      providerAccountId: "missing",
      model: "codex:x",
      modelSettings: {},
      unknownLimit: "use" as const,
    },
    {
      id: "d",
      harness: "grok" as const,
      model: "grok:x",
      modelSettings: {},
      unknownLimit: "use" as const,
    },
  ];
  const signals = await ports.signals({ ...EMPTY_MODEL_ROUTING, entries });
  expect(signals.available(entries[0]!)).toBe(false);
  expect(signals.available(entries[1]!)).toBe(true);
  expect(signals.available({ ...entries[1]!, model: "missing" })).toBe(false);
  expect(signals.signedIn(entries[1]!)).toBe(false);
  expect(signals.signedIn(entries[2]!)).toBe(false);
  expect(signals.signedIn(entries[3]!)).toBe(true);
  expect(signals.quota(entries[1]!)).toEqual({ leftPercent: 42 });
  expect(providerAuthStatus).toHaveBeenCalledTimes(2);
  vi.mocked(providerAuthStatus).mockResolvedValue("unknown");
  vi.mocked(readDisabledModels).mockResolvedValue([]);
  const unknown = await ports.signals({ ...EMPTY_MODEL_ROUTING, entries }, { awaitQuota: true });
  expect(unknown.signedIn(entries[1]!)).toBe(true);
  expect(unknown.available(entries[0]!)).toBe(true);
});

it("skips every entry of a provider turned off in the desktop, and ignores an unreadable list", async () => {
  vi.mocked(readDisabledModels).mockResolvedValue([]);
  createHostModelRoutingService({
    store: {} as never,
    catalog: async () => ({
      models: { codex: [{ id: "codex:x" }], opencode: [{ id: "opencode:k" }] },
    }),
    command: async () => "cli",
    readLimits: vi.fn(),
  });
  const ports = vi.mocked(createModelRoutingService).mock.calls.at(-1)![0] as ModelRoutingPorts;
  const entry = (harness: "codex" | "opencode", model: string) => ({
    id: harness,
    harness,
    model,
    modelSettings: {},
    unknownLimit: "use" as const,
  });
  const codex = entry("codex", "codex:x");
  const opencode = entry("opencode", "opencode:k");
  const state = { ...EMPTY_MODEL_ROUTING, entries: [codex, opencode] };
  vi.mocked(readDisabledProviders).mockResolvedValueOnce(["opencode"]);
  const off = await ports.signals(state);
  expect(off.available(opencode)).toBe(false);
  expect(off.available(codex)).toBe(true);
  vi.mocked(readDisabledProviders).mockRejectedValueOnce(new Error("invalid"));
  expect((await ports.signals(state)).available(opencode)).toBe(true);
});

it("probes each account once for run-start resolutions and again for the settings read", async () => {
  vi.mocked(providerAuthStatus).mockClear();
  vi.mocked(providerAuthStatus).mockResolvedValue("signedOut");
  createHostModelRoutingService({
    store: {} as never,
    catalog: async () => ({ models: {} }),
    command: async () => "cli",
    readLimits: vi.fn(),
  });
  const ports = vi.mocked(createModelRoutingService).mock.calls.at(-1)![0] as ModelRoutingPorts;
  const entry = {
    id: "a",
    harness: "codex" as const,
    providerAccountId: "work",
    model: "m",
    modelSettings: {},
    unknownLimit: "use" as const,
  };
  const state = { ...EMPTY_MODEL_ROUTING, entries: [entry] };
  expect((await ports.signals(state)).signedIn(entry)).toBe(false);
  expect((await ports.signals(state)).signedIn(entry)).toBe(false);
  expect(providerAuthStatus).toHaveBeenCalledTimes(1);
  await ports.signals(state, { awaitQuota: true });
  expect(providerAuthStatus).toHaveBeenCalledTimes(2);
});

it("shares slow status probes across callers and bounds their wait", async () => {
  vi.useFakeTimers();
  try {
    const catalog = vi.fn(() => new Promise<never>(() => {}));
    vi.mocked(providerAuthStatus).mockClear();
    vi.mocked(providerAuthStatus).mockImplementation(() => new Promise<never>(() => {}));
    createHostModelRoutingService({
      store: {} as never,
      catalog,
      command: async () => "cli",
      readLimits: vi.fn(),
    });
    const ports = vi.mocked(createModelRoutingService).mock.calls.at(-1)![0] as ModelRoutingPorts;
    const entry = {
      id: "a",
      harness: "codex" as const,
      providerAccountId: "work",
      model: "codex:x",
      modelSettings: {},
      unknownLimit: "use" as const,
    };
    const state = { ...EMPTY_MODEL_ROUTING, entries: [entry] };
    const reads = Promise.all([
      ports.signals(state, { awaitQuota: true }),
      ports.signals(state, { awaitQuota: true }),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(catalog).toHaveBeenCalledTimes(1);
    expect(providerAuthStatus).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    for (const signal of await reads) {
      expect(signal.signedIn(entry)).toBe(true);
      expect(signal.available(entry)).toBe(false);
    }
  } finally {
    vi.mocked(providerAuthStatus).mockResolvedValue("signedOut");
    vi.useRealTimers();
  }
});

it("awaits one bounded quota warm-up for the settings status read only", async () => {
  createHostModelRoutingService({
    store: {} as never,
    catalog: async () => ({ models: {} }),
    command: async () => "cli",
    readLimits: vi.fn(),
  });
  const ports = vi.mocked(createModelRoutingService).mock.calls.at(-1)![0] as ModelRoutingPorts;
  const entry = (id: string, harness: "claude" | "codex") => ({
    id,
    harness,
    model: "m",
    modelSettings: {},
    unknownLimit: "use" as const,
  });
  const state = { ...EMPTY_MODEL_ROUTING, entries: [entry("a", "claude"), entry("b", "codex")] };
  warm.mockClear();
  await ports.signals(state);
  expect(warm).not.toHaveBeenCalled();
  await ports.signals(state, { awaitQuota: true });
  expect(warm.mock.calls.map((call: unknown[]) => call[0])).toEqual(["claude", "codex"]);
  // One shared budget across providers, never a fresh full wait per provider.
  for (const call of warm.mock.calls as unknown[][]) {
    expect(call[1]).toBeGreaterThan(0);
    expect(call[1]).toBeLessThanOrEqual(8_000);
  }
});

it("warms distinct routing quota targets concurrently within the shared budget", async () => {
  createHostModelRoutingService({
    store: {} as never,
    catalog: async () => ({ models: {} }),
    command: async () => "cli",
    readLimits: vi.fn(),
  });
  const ports = vi.mocked(createModelRoutingService).mock.calls.at(-1)![0] as ModelRoutingPorts;
  const entry = (id: string, harness: "claude" | "codex") => ({
    id,
    harness,
    model: "m",
    modelSettings: {},
    unknownLimit: "use" as const,
  });
  const state = { ...EMPTY_MODEL_ROUTING, entries: [entry("a", "claude"), entry("b", "codex")] };
  const first = Promise.withResolvers<undefined>();
  const second = Promise.withResolvers<undefined>();
  warm.mockReset();
  warm.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const pending = ports.signals(state, { awaitQuota: true });
  await vi.waitFor(() => expect(warm).toHaveBeenCalledTimes(2));
  first.resolve(undefined);
  second.resolve(undefined);
  await pending;
});

it("gives a store without a registered service a store-only one instead of failing runs", async () => {
  const store = {} as never;
  const service = hostModelRoutingService(store);
  expect(hostModelRoutingService(store)).toBe(service);
  const ports = vi.mocked(createModelRoutingService).mock.calls.at(-1)![0] as ModelRoutingPorts;
  expect(ports.store).toBe(store);
  expect(await ports.catalog()).toBeUndefined();
  const signals = await ports.signals(EMPTY_MODEL_ROUTING);
  const entry = {
    id: "a",
    harness: "codex",
    model: "codex:x",
    modelSettings: {},
    unknownLimit: "use",
  } as const;
  expect([signals.available(entry), signals.signedIn(entry), signals.quota(entry)]).toEqual([
    true,
    true,
    { unknown: true },
  ]);
});

it("run start waits only for the providers in the list", async () => {
  const catalog = vi.fn(async (_waitFor?: readonly string[]) => ({
    models: { codex: [{ id: "codex:x" }] },
    pending: ["hermes"],
  }));
  createHostModelRoutingService({
    store: {} as never,
    catalog,
    command: async () => "cli",
    readLimits: vi.fn(),
  });
  const ports = vi.mocked(createModelRoutingService).mock.calls.at(-1)![0] as ModelRoutingPorts;
  const entry = (harness: "codex" | "hermes") => ({
    id: harness,
    harness,
    model: `${harness}:x`,
    modelSettings: {},
    unknownLimit: "use" as const,
  });
  const codexOnly = { ...EMPTY_MODEL_ROUTING, entries: [entry("codex")] };
  expect((await ports.signals(codexOnly)).available(entry("codex"))).toBe(true);
  await ports.signals(codexOnly);
  expect(catalog.mock.calls.map(([waitFor]) => waitFor)).toEqual([["codex"]]);
  // A list that now names the pending provider reads again instead of calling it missing.
  await ports.signals({ ...EMPTY_MODEL_ROUTING, entries: [entry("codex"), entry("hermes")] });
  expect(catalog.mock.calls.at(-1)?.[0]).toEqual(["codex", "hermes"]);
});

it("refreshes and waits when a newly added provider was absent or empty outside pending", async () => {
  for (const initialModels of [
    { codex: [{ id: "codex:x" }] },
    { codex: [{ id: "codex:x" }], hermes: [] },
  ] as Record<string, { id: string }[]>[]) {
    let recovered = false;
    let holdSecondRouting: PromiseWithResolvers<void> | undefined;
    const catalog = vi.fn(async (waitFor?: readonly string[]) => {
      if (!waitFor) {
        return {
          models: recovered
            ? { codex: [{ id: "codex:x" }], hermes: [{ id: "hermes:x" }] }
            : initialModels,
        };
      }
      if (waitFor.includes("hermes")) {
        holdSecondRouting = Promise.withResolvers<void>();
        await holdSecondRouting.promise;
        return {
          models: { codex: [{ id: "codex:x" }], hermes: [{ id: "hermes:x" }] },
        };
      }
      return { models: initialModels };
    });
    createHostModelRoutingService({
      store: {} as never,
      catalog,
      command: async () => "cli",
      readLimits: vi.fn(),
    });
    const ports = vi.mocked(createModelRoutingService).mock.calls.at(-1)![0] as ModelRoutingPorts;
    const entry = (harness: "codex" | "hermes") => ({
      id: harness,
      harness,
      model: `${harness}:x`,
      modelSettings: {},
      unknownLimit: "use" as const,
    });
    const codexOnly = { ...EMPTY_MODEL_ROUTING, entries: [entry("codex")] };
    expect((await ports.signals(codexOnly)).available(entry("codex"))).toBe(true);

    // A save validates against live data where B has recovered, without updating run-start cache.
    recovered = true;
    expect(await ports.catalog()).toMatchObject({
      models: { hermes: [{ id: "hermes:x" }] },
    });

    // Within 30 s, resolving A+B waits for the routing catalog refresh and makes B eligible at once.
    const both = { ...EMPTY_MODEL_ROUTING, entries: [entry("codex"), entry("hermes")] };
    let settled = false;
    const resolution = ports.signals(both).then((signals) => {
      settled = true;
      return signals;
    });
    await vi.waitFor(() => expect(holdSecondRouting).toBeDefined());
    expect(settled).toBe(false);
    holdSecondRouting!.resolve();
    const signals = await resolution;
    expect(signals.available(entry("codex"))).toBe(true);
    expect(signals.available(entry("hermes"))).toBe(true);
  }
});

it("uses the other entries while a listed provider still reads its models, and waits for it once", async () => {
  vi.useFakeTimers();
  try {
    let loading = true;
    const lists = { codex: [{ id: "codex:x" }], hermes: [{ id: "hermes:x" }] };
    const catalog = vi.fn(async (_waitFor?: readonly string[], waitMs = 180_000) => {
      if (!loading) return { models: lists };
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      return { models: { codex: lists.codex }, pending: ["hermes"] };
    });
    createHostModelRoutingService({
      store: {} as never,
      catalog,
      command: async () => "cli",
      readLimits: vi.fn(),
    });
    const ports = vi.mocked(createModelRoutingService).mock.calls.at(-1)![0] as ModelRoutingPorts;
    const entry = (harness: "codex" | "hermes") => ({
      id: harness,
      harness,
      model: `${harness}:x`,
      modelSettings: {},
      unknownLimit: "use" as const,
    });
    const state = { ...EMPTY_MODEL_ROUTING, entries: [entry("codex"), entry("hermes")] };
    const first = ports.signals(state);
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await first).available(entry("codex"))).toBe(true);
    expect((await first).available(entry("hermes"))).toBe(false);
    const second = vi.fn();
    void ports.signals(state).then(second);
    await vi.advanceTimersByTimeAsync(0);
    expect(second).toHaveBeenCalled();
    // The late list is used without waiting for the catalog to grow old.
    loading = false;
    await vi.advanceTimersByTimeAsync(2_000);
    await ports.signals(state);
    await vi.advanceTimersByTimeAsync(0);
    expect((await ports.signals(state)).available(entry("hermes"))).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("run-start signals reuse the last catalog and bound a slow first account probe", async () => {
  vi.useFakeTimers();
  try {
    let slow = false;
    const catalog = vi.fn(async () =>
      slow ? new Promise<never>(() => {}) : { models: { codex: [{ id: "codex:x" }] } },
    );
    vi.mocked(providerAuthStatus).mockImplementation(() => new Promise<never>(() => {}));
    createHostModelRoutingService({
      store: {} as never,
      catalog,
      command: async () => "cli",
      readLimits: vi.fn(),
    });
    const ports = vi.mocked(createModelRoutingService).mock.calls.at(-1)![0] as ModelRoutingPorts;
    const entry = {
      id: "a",
      harness: "codex" as const,
      providerAccountId: "work",
      model: "codex:x",
      modelSettings: {},
      unknownLimit: "use" as const,
    };
    const state = { ...EMPTY_MODEL_ROUTING, entries: [entry] };
    const first = ports.signals(state);
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await first).available(entry)).toBe(true);
    // Catalog now hangs: the next resolution still answers from the last known catalog.
    slow = true;
    await vi.advanceTimersByTimeAsync(120_000);
    const second = ports.signals(state);
    await vi.advanceTimersByTimeAsync(2_000);
    const signals = await second;
    expect(signals.available(entry)).toBe(true);
    // An unprobed account is unknown, not signed out.
    expect(signals.signedIn(entry)).toBe(true);
  } finally {
    vi.mocked(providerAuthStatus).mockResolvedValue("signedOut" as never);
    vi.useRealTimers();
  }
});
