import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessCommandParamsSchema } from "../../src/shared/model/host-contracts/harness-command";
import type { ProviderOperationProgress } from "../../src/shared/model/host-contracts/provider-operation";
import { HarnessLoginError } from "../../src/integrations/harness/core/authErrors";
import { publishProbedCatalog } from "../../src/integrations/harness/core/probedCatalogStore";
import { offerSignInInstructionLine } from "../../src/integrations/harness/core/authInstructions";
import { HarnessCommandService } from "./harness-command-service";
import { providerWorkingFolder } from "./provider-operation-runner";
import { ProviderOperations, serializeProviderError } from "./provider-operations";

const adapters = vi.hoisted(() => ({
  login: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("../../src/integrations/harness/core/auth", () => ({ loginHarness: adapters.login }));
vi.mock("../../src/integrations/harness/core/register", () => ({
  registerBuiltinHarnesses: () => undefined,
}));
vi.mock("../../src/integrations/harness/core/registry", () => ({
  requireHarness: () => ({ refreshCatalog: adapters.refresh }),
}));

const folders: string[] = [];
const folder = () => {
  const path = mkdtempSync(join(tmpdir(), "bycoda-provider-ops-"));
  folders.push(path);
  return path;
};
afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const start = (operation: unknown) =>
  HarnessCommandParamsSchema.parse({ command: "provider.start", args: { operation } });
const login = { name: "auth.login", harness: "codex", accountId: "work" } as const;

describe("provider operation commands are validated before anything runs", () => {
  it("accepts one allowlisted operation with bounded parameters", () => {
    expect(start(login).command).toBe("provider.start");
    expect(
      start({ name: "text.run", harness: "claude", cwd: "~", prompt: "Hi", timeoutMs: 90_000 }),
    ).toBeDefined();
  });

  it("refuses unknown operations, extra fields, raw process input and unsafe values", () => {
    for (const operation of [
      { name: "process.spawn", command: "calc" },
      { ...login, argv: ["--version"] },
      { name: "auth.login", harness: "opencode" },
      { name: "auth.login", harness: "codex", accountId: "../other" },
      { ...login, createProfile: false },
      { name: "text.run", harness: "claude", cwd: "remote://env/repo", prompt: "Hi" },
      { name: "text.run", harness: "claude", cwd: "/repo\0", prompt: "Hi" },
      { name: "text.run", harness: "claude", cwd: "/repo", prompt: "" },
      { name: "text.run", harness: "claude", cwd: "/repo", prompt: "Hi", timeoutMs: 99_999_999 },
      { name: "catalog.refresh", harness: "acp" },
      { name: "codex.account", accountId: "default", request: { method: "thread/start" } },
      { name: "commands.discover", harness: "codex", cwd: "/repo" },
    ])
      expect(() => start(operation), JSON.stringify(operation)).toThrow();
    expect(() =>
      HarnessCommandParamsSchema.parse({
        command: "provider.poll",
        args: { id: "not-an-id", after: 0, waitMs: 0 },
      }),
    ).toThrow();
    expect(() =>
      HarnessCommandParamsSchema.parse({
        command: "provider.poll",
        args: { id: "00000000-0000-4000-8000-000000000000", after: 0, waitMs: 60_000 },
      }),
    ).toThrow();
  });
});

describe("ProviderOperations", () => {
  it("returns progress once, then the result", async () => {
    let finish!: (value: unknown) => void;
    let report!: (item: ProviderOperationProgress) => void;
    const operations = new ProviderOperations(
      (_operation, { progress }) =>
        new Promise((resolve) => {
          report = progress;
          finish = resolve;
        }),
    );
    const { id } = operations.start(login);
    await vi.waitFor(() => expect(report).toBeDefined());
    report({ kind: "signIn", code: "ABCD-EFGH" });
    const first = await operations.poll(id, 0, 0);
    expect(first).toEqual({
      state: "running",
      progress: [{ kind: "signIn", code: "ABCD-EFGH" }],
      next: 1,
    });
    // Asking again from the same position repeats what was not acknowledged.
    expect((await operations.poll(id, 0, 0)).progress).toHaveLength(1);
    const waiting = operations.poll(id, 1, 5_000);
    finish("done");
    expect(await waiting).toEqual({ state: "done", result: "done", progress: [], next: 1 });
    // A repeated final poll gets the same answer.
    expect(await operations.poll(id, 1, 0)).toMatchObject({ state: "done", result: "done" });
    operations.close();
  });

  it("keeps the error fields the screens branch on", async () => {
    const operations = new ProviderOperations(async () => {
      throw new HarnessLoginError("exited", "codex", "Codex sign-in exited with code 2.", {
        exitCode: 2,
        detail: "denied",
      });
    });
    const { id } = operations.start(login);
    const answer = await operations.poll(id, 0, 1_000);
    expect(answer).toMatchObject({
      state: "failed",
      error: {
        name: "HarnessLoginError",
        code: "exited",
        harness: "codex",
        exitCode: 2,
        detail: "denied",
      },
    });
    expect(serializeProviderError("plain")).toEqual({ name: "Error", message: "plain" });
    operations.close();
  });

  it("aborts the provider on cancel and reports the cancellation", async () => {
    let signal!: AbortSignal;
    const operations = new ProviderOperations(
      (_operation, context) =>
        new Promise((_resolve, reject) => {
          signal = context.signal;
          context.signal.addEventListener("abort", () => reject(context.signal.reason), {
            once: true,
          });
        }),
    );
    const { id } = operations.start(login);
    await vi.waitFor(() => expect(signal).toBeDefined());
    expect(operations.cancel(id)).toBe(true);
    expect(signal.aborted).toBe(true);
    expect(await operations.poll(id, 0, 1_000)).toMatchObject({
      state: "failed",
      error: { name: "AbortError" },
    });
    expect(operations.cancel(id)).toBe(false);
    operations.close();
  });

  it("cancels a job whose window stopped polling and stops a Host that closes", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const operations = new ProviderOperations(
      (_operation, { signal }) =>
        new Promise((_resolve, reject) => {
          signals.push(signal);
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
      1_000,
    );
    operations.start(login);
    const second = operations.start(login);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(500);
    // A poll renews the lease of its own job only.
    await operations.poll(second.id, 0, 0);
    await vi.advanceTimersByTimeAsync(700);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
    operations.close();
    expect(signals[1]?.aborted).toBe(true);
  });

  it("refuses an id it does not know", async () => {
    const operations = new ProviderOperations(async () => null);
    await expect(operations.poll("00000000-0000-4000-8000-000000000000", 0, 0)).rejects.toThrow(
      "no longer running",
    );
    expect(operations.cancel("00000000-0000-4000-8000-000000000000")).toBe(false);
    operations.close();
  });

  it("terminates held polls as failed on close and rejects new starts after close", async () => {
    const operations = new ProviderOperations(
      (_operation, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    );
    const { id } = operations.start(login);
    const waiting = operations.poll(id, 0, 15_000);
    operations.close();
    await expect(waiting).resolves.toMatchObject({
      state: "failed",
      error: { name: "AbortError", message: "Host stopping" },
    });
    expect(() => operations.start(login)).toThrow(/stopping/i);
  });
});

describe("the Host's operation runner", () => {
  const service = () =>
    new HarnessCommandService({
      backend: { invoke: async () => undefined as never },
      directory: folder(),
      activeBinaries: () => ({}),
    });
  const run = async (host: HarnessCommandService, operation: unknown) => {
    const { id } = (await host.execute(start(operation))) as { id: string };
    const poll = (after: number, waitMs: number) =>
      host.execute(
        HarnessCommandParamsSchema.parse({
          command: "provider.poll",
          args: { id, after, waitMs },
        }),
      ) as Promise<{ state: string; progress: unknown[]; next: number; [key: string]: unknown }>;
    return { id, poll };
  };

  beforeEach(() => {
    adapters.login.mockReset();
    adapters.refresh.mockReset();
  });

  it("runs the sign-in adapter, reports the link and device code, and stops it on cancel", async () => {
    adapters.login.mockImplementation(
      (_harness: string, _account: string, signal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          offerSignInInstructionLine(
            "codex:work",
            "Open https://auth.example.com/device and enter code ABCD-EFGH",
          );
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    );
    const host = service();
    const job = await run(host, login);
    const first = await job.poll(0, 2_000);
    expect(first.state).toBe("running");
    expect(first.progress).toEqual([
      { kind: "signIn", url: "https://auth.example.com/device", code: "ABCD-EFGH" },
    ]);
    expect(
      await host.execute(
        HarnessCommandParamsSchema.parse({ command: "provider.cancel", args: { id: job.id } }),
      ),
    ).toBe(true);
    expect(await job.poll(first.next, 2_000)).toMatchObject({
      state: "failed",
      error: { name: "AbortError" },
    });
    expect(adapters.login).toHaveBeenCalledWith("codex", "work", expect.any(AbortSignal));
    host.close();
  });

  it("creates a new account's folder before sign-in, keeps it on success and takes it back on failure", async () => {
    const root = folder();
    vi.stubEnv("BYCODA_DESKTOP_DB", "");
    vi.stubEnv("BYCODA_DESKTOP_DATA_DIR", root);
    const dir = join(root, "provider-accounts", "claude", "account-new");
    const operation = {
      name: "auth.login",
      harness: "claude",
      accountId: "account-new",
    };
    const seen: boolean[] = [];
    const outcomes = [
      new HarnessLoginError("timedOut", "claude", "Timed out."),
      new DOMException("Sign-in cancelled", "AbortError"),
      undefined,
      // Signing in again with an existing folder must never delete that folder.
      new HarnessLoginError("exited", "claude", "Exited."),
    ];
    adapters.login.mockImplementation(async () => {
      seen.push(existsSync(dir));
      const failure = outcomes.shift();
      if (failure) throw failure;
    });
    const host = service();
    const states: string[] = [];
    const left: boolean[] = [];
    for (let attempt = 0; attempt < 4; attempt++) {
      const job = await run(host, { ...operation, createProfile: true });
      states.push((await job.poll(0, 5_000)).state);
      left.push(existsSync(dir));
    }
    expect(seen).toEqual([true, true, true, true]);
    expect(states).toEqual(["failed", "failed", "done", "failed"]);
    expect(left).toEqual([false, false, true, true]);
    host.close();
  });

  it("never creates a folder for a conversation's sign-in and reports a folder it cannot create", async () => {
    const root = folder();
    vi.stubEnv("BYCODA_DESKTOP_DB", "");
    vi.stubEnv("BYCODA_DESKTOP_DATA_DIR", root);
    adapters.login.mockResolvedValue(undefined);
    const host = service();
    const conversation = await run(host, login);
    expect((await conversation.poll(0, 5_000)).state).toBe("done");
    expect(existsSync(join(root, "provider-accounts"))).toBe(false);

    adapters.login.mockClear();
    writeFileSync(join(root, "provider-accounts"), "not a folder");
    const blocked = await run(host, { ...login, createProfile: true });
    const answer = await blocked.poll(0, 5_000);
    expect(answer).toMatchObject({
      state: "failed",
      error: { name: "HarnessLoginError", code: "profileFailed", harness: "codex" },
    });
    expect(JSON.stringify(answer)).not.toContain("bycoda-provider-ops-");
    expect(adapters.login).not.toHaveBeenCalled();
    host.close();
  });

  it("passes a sign-in failure back with its kind", async () => {
    adapters.login.mockRejectedValue(
      new HarnessLoginError("timedOut", "codex", "Codex sign-in timed out. Please try again."),
    );
    const host = service();
    const job = await run(host, login);
    expect(await job.poll(0, 2_000)).toMatchObject({
      state: "failed",
      error: { name: "HarnessLoginError", code: "timedOut", harness: "codex" },
    });
    host.close();
  });

  it("hands a catalog probe's published list back to the window", async () => {
    const models = [{ id: "codex:a", harness: "codex", name: "A", nativeId: "a" }];
    adapters.refresh.mockImplementation(async () => {
      publishProbedCatalog("codex", models as never, true);
    });
    const host = service();
    const job = await run(host, { name: "catalog.refresh", harness: "codex" });
    expect(await job.poll(0, 2_000)).toMatchObject({
      state: "done",
      result: { models, live: true },
    });
    adapters.refresh.mockResolvedValue(undefined);
    const empty = await run(host, { name: "catalog.refresh", harness: "codex" });
    expect(await empty.poll(0, 2_000)).toMatchObject({ state: "failed" });
    host.close();
  });

  it("accepts only an existing absolute folder or ~ as the working folder", () => {
    const directory = folder();
    const file = join(directory, "file.txt");
    writeFileSync(file, "x");
    expect(providerWorkingFolder(directory)).toBe(directory);
    expect(providerWorkingFolder("~")).toMatch(/\S/);
    for (const bad of ["relative/path", join(directory, "missing"), file, "~user/x"])
      expect(() => providerWorkingFolder(bad), bad).toThrow();
  });
});
