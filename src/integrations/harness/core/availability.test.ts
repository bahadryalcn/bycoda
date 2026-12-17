import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const resolvers = vi.hoisted(() => ({ claude: vi.fn(), codex: vi.fn() }));
const missing = (name: string) => () =>
  stalled.all
    ? new Promise(() => {})
    : Promise.reject(new Error(`${name} CLI not found. Install.`));
const stalled = vi.hoisted(() => ({ all: false }));

vi.mock("./child", () => ({
  resolveClaudeBinary: () => resolvers.claude(),
  resolveCodexBinary: () => resolvers.codex(),
  resolveAntigravityBinary: missing("Antigravity"),
  resolveCursorBinary: missing("Cursor"),
  resolveFxBinary: missing("fx"),
  resolveGrokBinary: missing("Grok Build"),
  resolveHermesBinary: missing("Hermes Agent"),
  resolveOmpBinary: missing("omp"),
  resolveOpenCodeBinary: missing("OpenCode"),
  resolvePiBinary: missing("Pi"),
  invokeProviderCommand: () => Promise.resolve([]),
}));
vi.mock("./registry", () => ({ isLiveHarness: () => true }));

async function load() {
  vi.resetModules();
  return import("./availability");
}

describe("probeHarnessAvailability", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    resolvers.claude.mockResolvedValue({ path: "claude" });
    resolvers.codex.mockResolvedValue({ path: "codex" });
  });
  afterEach(() => {
    stalled.all = false;
    vi.useRealTimers();
    vi.restoreAllMocks();
    resolvers.claude.mockReset();
    resolvers.codex.mockReset();
  });

  it("treats the documented not-found error as a missing CLI and caches the answer", async () => {
    resolvers.codex.mockRejectedValue(new Error("Codex CLI not found. Install it, then retry."));
    const mod = await load();
    await mod.probeHarnessAvailability();
    expect(mod.isHarnessAvailable("claude")).toBe(true);
    expect(mod.isHarnessAvailable("codex")).toBe(false);
    expect(mod.hasProbedHarnessAvailability()).toBe(true);
    await mod.probeHarnessAvailability();
    expect(resolvers.claude).toHaveBeenCalledTimes(1);
  });

  it("keeps the previous value and retries when the failure is not a missing CLI", async () => {
    const mod = await load();
    await mod.probeHarnessAvailability();
    expect(mod.isHarnessAvailable("claude")).toBe(true);

    resolvers.claude.mockRejectedValue(new Error("Host is unreachable (token=abc123secret)"));
    await mod.probeHarnessAvailability({ force: true });
    expect(mod.isHarnessAvailable("claude")).toBe(true);
    const logged = vi.mocked(console.warn).mock.calls.flat().join(" ");
    expect(logged).toContain("claude");
    expect(logged).not.toContain("abc123secret");

    // The failure was not cached as a finished probe, so the next call asks again.
    vi.advanceTimersByTime(1);
    await mod.probeHarnessAvailability({ force: true });
    expect(resolvers.claude).toHaveBeenCalledTimes(3);
  });

  it("does not claim a CLI is missing when the first probe only failed", async () => {
    resolvers.claude.mockRejectedValue(new Error("IPC channel closed"));
    const mod = await load();
    await mod.probeHarnessAvailability();
    expect(mod.hasProbedHarnessAvailability()).toBe(false);
    resolvers.claude.mockResolvedValue({ path: "claude" });
    await mod.probeHarnessAvailability();
    expect(mod.isHarnessAvailable("claude")).toBe(true);
    expect(mod.hasProbedHarnessAvailability()).toBe(true);
  });

  it("shares the original ten-second deadline across waves when the Host stops responding", async () => {
    stalled.all = true;
    resolvers.claude.mockReturnValue(new Promise(() => {}));
    resolvers.codex.mockReturnValue(new Promise(() => {}));
    const mod = await load();
    const pending = mod.probeHarnessAvailability();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mod.isHarnessAvailabilityProbing()).toBe(false);
    await pending;
    expect(mod.hasProbedHarnessAvailability()).toBe(false);
    expect(mod.harnessAvailabilityVerdict("antigravity")).toBe("unknown");
  });

  it("retries a failed forced check inside the previous successful round's TTL", async () => {
    const mod = await load();
    await mod.probeHarnessAvailability();
    resolvers.claude.mockRejectedValueOnce(new Error("Host unavailable"));
    await mod.probeHarnessAvailability({ force: true });
    await mod.probeHarnessAvailability();
    expect(resolvers.claude).toHaveBeenCalledTimes(3);
    expect(resolvers.codex).toHaveBeenCalledTimes(2);
  });

  it("bounds a hung resolver so a forced probe can start again", async () => {
    resolvers.claude.mockReturnValue(new Promise(() => undefined));
    const mod = await load();
    const probe = mod.probeHarnessAvailability();
    await vi.advanceTimersByTimeAsync(10_000);
    await probe;
    expect(mod.hasProbedHarnessAvailability()).toBe(false);

    resolvers.claude.mockResolvedValue({ path: "claude" });
    await mod.probeHarnessAvailability({ force: true });
    expect(mod.isHarnessAvailable("claude")).toBe(true);
  });

  it("reads the Host's not-installed answer as a missing CLI, not as a failed probe", async () => {
    // The window probes through the Host, whose resolver words a missing CLI differently from
    // the native one; reading it as a failure left the first probe unfinished forever.
    resolvers.codex.mockRejectedValue(
      new Error(
        "codex is not installed on this host or is missing from its PATH. Install its native CLI or standard npm package.",
      ),
    );
    const mod = await load();
    await mod.probeHarnessAvailability();
    expect(mod.harnessAvailabilityVerdict("codex")).toBe("missing");
    expect(mod.hasProbedHarnessAvailability()).toBe(true);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("publishes each answer as it arrives and settles even when one provider never answers", async () => {
    resolvers.codex.mockReturnValue(new Promise(() => undefined));
    const mod = await load();
    const changes: string[] = [];
    mod.subscribeHarnessAvailability(() => {
      changes.push(
        `${mod.harnessAvailabilityVerdict("claude")}/${mod.harnessAvailabilityVerdict("codex")}`,
      );
    });
    expect(mod.harnessAvailabilityVerdict("claude")).toBe("unknown");
    expect(mod.hasSettledHarnessAvailability()).toBe(false);

    const probe = mod.probeHarnessAvailability();
    expect(mod.isHarnessAvailabilityProbing()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    // Claude answered while Codex is still pending.
    expect(mod.harnessAvailabilityVerdict("claude")).toBe("present");
    expect(mod.harnessAvailabilityVerdict("codex")).toBe("unknown");
    expect(mod.hasSettledHarnessAvailability()).toBe(false);
    expect(changes).toContain("present/unknown");

    await vi.advanceTimersByTimeAsync(10_000);
    await probe;
    // Codex stays unknown (not "missing"), the round is over, and nothing claims a full probe.
    expect(mod.harnessAvailabilityVerdict("codex")).toBe("unknown");
    expect(mod.hasSettledHarnessAvailability()).toBe(true);
    expect(mod.isHarnessAvailabilityProbing()).toBe(false);
    expect(mod.hasProbedHarnessAvailability()).toBe(false);
  });

  it("asks again after a settled failure, and keeps an answer a later failure cannot disprove", async () => {
    resolvers.codex.mockRejectedValue(new Error("Host is unreachable"));
    const mod = await load();
    await mod.probeHarnessAvailability();
    expect(mod.hasSettledHarnessAvailability()).toBe(true);
    expect(mod.harnessAvailabilityVerdict("codex")).toBe("unknown");

    resolvers.codex.mockResolvedValue({ path: "codex" });
    resolvers.claude.mockRejectedValue(new Error("Host is unreachable"));
    await mod.probeHarnessAvailability();
    expect(mod.harnessAvailabilityVerdict("codex")).toBe("present");
    expect(mod.harnessAvailabilityVerdict("claude")).toBe("present");
  });

  it("retries only failed harnesses on non-forced follow-up within TTL instead of reprobing healthy ones", async () => {
    resolvers.codex.mockRejectedValueOnce(new Error("Host is unreachable"));
    const mod = await load();
    await mod.probeHarnessAvailability();
    expect(resolvers.claude).toHaveBeenCalledTimes(1);
    expect(resolvers.codex).toHaveBeenCalledTimes(1);

    resolvers.codex.mockResolvedValueOnce({ path: "codex" });
    await mod.probeHarnessAvailability();
    expect(resolvers.claude).toHaveBeenCalledTimes(1);
    expect(resolvers.codex).toHaveBeenCalledTimes(2);
    expect(mod.hasProbedHarnessAvailability()).toBe(true);

    // Explicit force still reprobes every provider.
    await mod.probeHarnessAvailability({ force: true });
    expect(resolvers.claude).toHaveBeenCalledTimes(2);
    expect(resolvers.codex).toHaveBeenCalledTimes(3);
  });
});
