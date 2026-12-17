import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The desktop window configures no provider backend (the Host owns every provider process), so
// every entry point below must reach the Host through `hostCommand` / `hostRequest`. These tests
// run the real registry, auth, quota and catalog code; only the Host is faked.
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async () => {
    throw new Error("The window must not call a native provider command.");
  }),
  isTauri: () => false,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
vi.mock("../../../platform/tauri/fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/fs")>()),
  homeDir: vi.fn(async () => "/home/alice"),
}));

import { configureHostCommand, configureHostRequest } from "../../../platform/tauri/hostCommand";
import type {
  ProviderOperation,
  ProviderOperationPoll,
  ProviderOperationProgress,
} from "../../../shared/model/host-contracts/provider-operation";
import { catalogModelsFor } from "../../../features/sessions/model/models";
import { fetchCodexRateLimits } from "../../../features/providers/model/rateLimitsFetch";
import {
  saveProviderAccount,
  setDefaultProviderAccount,
} from "../../../features/providers/model/providerAccounts";
import { fetchGrokRateLimits } from "../providers/grok/grokQuota";
import { discoverPiSkills } from "../providers/pi/piSkills";
import { loginHarness, HarnessLoginError } from "./auth";
import {
  getSignInInstructions,
  signInInstructionsKey,
  subscribeSignInInstructions,
} from "./authInstructions";
import { invokeProviderCommand } from "./child";
import { registerBuiltinHarnesses } from "./register";
import {
  generateHarnessBranchName,
  refreshHarnessCatalogsStrict,
  runHarnessTextPrompt,
  stopHarnessTextPrompts,
} from "./registry";

type Script = {
  progress?: ProviderOperationProgress[];
  result?: unknown;
  error?: { name: string; message: string; code?: string | number; harness?: string };
  /** Never settles, so a test can cancel the operation. */
  hang?: boolean;
};

const host = {
  started: [] as ProviderOperation[],
  commands: [] as string[],
  requests: [] as string[],
  script: (_operation: ProviderOperation): Script => ({ result: null }),
};

const pending = new Map<string, { operation: ProviderOperation; polls: number }>();

function pollAnswer(id: string, after: number): ProviderOperationPoll {
  const job = pending.get(id)!;
  const script = host.script(job.operation);
  job.polls += 1;
  const progress = (script.progress ?? []).slice(after);
  const next = after + progress.length;
  if (script.hang || (job.polls === 1 && progress.length > 0))
    return { state: "running", progress, next };
  return script.error
    ? { state: "failed", error: script.error, progress, next }
    : { state: "done", result: script.result ?? null, progress, next };
}

function installDefaultHostCommand(): void {
  configureHostCommand(async <T>(command: string, args?: Record<string, unknown>) => {
    host.commands.push(command);
    switch (command) {
      case "binary.resolve":
        return { path: "/bin/cli" } as T;
      case "provider.start": {
        const operation = (args as { operation: ProviderOperation }).operation;
        host.started.push(operation);
        const id = `00000000-0000-4000-8000-${String(pending.size).padStart(12, "0")}`;
        pending.set(id, { operation, polls: 0 });
        return { id } as T;
      }
      case "provider.poll": {
        const { id, after } = args as { id: string; after: number };
        const answer = pollAnswer(id, after);
        // A real poll waits for news; without a pause a hung job would spin the event loop.
        if (answer.state === "running" && answer.progress.length === 0)
          await new Promise((resolve) => setTimeout(resolve, 10));
        return answer as T;
      }
      case "provider.cancel":
        return true as T;
      default:
        throw new Error(`Unexpected Host command ${command}`);
    }
  });
}

beforeAll(() => {
  registerBuiltinHarnesses();
  installDefaultHostCommand();
  configureHostRequest(async <T>(method: string) => {
    host.requests.push(method);
    return [{ id: "agent", name: "Agent" }] as T;
  });
});

beforeEach(() => {
  host.started.length = 0;
  host.commands.length = 0;
  host.requests.length = 0;
  host.script = () => ({ result: null });
  pending.clear();
});

describe("provider work from the window", () => {
  it("signs in through the Host and shows the link and code while it waits", async () => {
    host.script = () => ({
      progress: [{ kind: "signIn", url: "https://auth.example.com/device", code: "ABCD-EFGH" }],
    });
    const seen: unknown[] = [];
    const key = signInInstructionsKey("codex", "work");
    const stop = subscribeSignInInstructions(() => seen.push(getSignInInstructions(key)));
    await loginHarness("codex", "work");
    stop();
    expect(seen[0]).toEqual({ url: "https://auth.example.com/device", code: "ABCD-EFGH" });
    expect(host.started).toEqual([{ name: "auth.login", harness: "codex", accountId: "work" }]);
    expect(getSignInInstructions(key)).toBeUndefined();
  });

  it("keeps the sign-in error kind the screens branch on", async () => {
    host.script = () => ({
      error: {
        name: "HarnessLoginError",
        message: "Could not create the account folder on the host computer.",
        code: "profileFailed",
        harness: "claude",
      },
    });
    const profile = await loginHarness("claude", "account-new", undefined, {
      createProfile: true,
    }).catch((reason: unknown) => reason);
    expect(host.started).toEqual([
      {
        name: "auth.login",
        harness: "claude",
        accountId: "account-new",
        createProfile: true,
      },
    ]);
    expect((profile as HarnessLoginError).code).toBe("profileFailed");

    host.script = () => ({
      error: {
        name: "HarnessLoginError",
        message: "Codex sign-in exited with code 2.",
        code: "exited",
        harness: "codex",
      },
    });
    const error = await loginHarness("codex").catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(HarnessLoginError);
    expect((error as HarnessLoginError).code).toBe("exited");
  });

  it("probes a model catalog on the Host and publishes the Host's list", async () => {
    host.script = () => ({
      result: {
        live: true,
        models: [
          { id: "codex:host-model", harness: "codex", name: "Host model", nativeId: "host-model" },
        ],
      },
    });
    const probed = await refreshHarnessCatalogsStrict(["codex"], { force: true });
    expect([...probed]).toEqual(["codex"]);
    expect(host.started).toEqual([
      { name: "catalog.refresh", harness: "codex", accountId: "default" },
    ]);
    expect(catalogModelsFor("codex").map((model) => model.id)).toContain("codex:host-model");
  });

  it("coalesces concurrent routine catalog refreshes on the Host while keeping force refreshes fresh", async () => {
    let releaseFirst!: () => void;
    let starts = 0;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    host.script = () => {
      starts += 1;
      return {
        result: {
          live: true,
          models: [
            {
              id: `grok:model-${starts}`,
              harness: "grok",
              name: `Grok ${starts}`,
              nativeId: `model-${starts}`,
            },
          ],
        },
      };
    };
    const originalCommand = host.commands;
    configureHostCommand(async <T>(command: string, args?: Record<string, unknown>) => {
      originalCommand.push(command);
      if (command === "provider.start") {
        const operation = (args as { operation: ProviderOperation }).operation;
        host.started.push(operation);
        const id = `00000000-0000-4000-8000-${String(pending.size + 100).padStart(12, "0")}`;
        pending.set(id, { operation, polls: 0 });
        return { id } as T;
      }
      if (command === "provider.poll") {
        const { id, after } = args as { id: string; after: number };
        if (id.endsWith("100")) await gate;
        return pollAnswer(id, after) as T;
      }
      if (command === "binary.resolve") {
        return { path: "/bin/cli" } as T;
      }
      if (command === "provider.cancel") return true as T;
      throw new Error(`Unexpected Host command ${command}`);
    });
    try {
      const first = refreshHarnessCatalogsStrict(["grok"]);
      const second = refreshHarnessCatalogsStrict(["grok"]);
      await vi.waitFor(() => expect(host.commands).toContain("provider.poll"));
      expect(host.started).toHaveLength(1);
      await refreshHarnessCatalogsStrict(["grok"], { force: true });
      expect(host.started).toHaveLength(2);
      expect(catalogModelsFor("grok").map((model) => model.id)).toContain("grok:model-1");
      releaseFirst();
      const [firstProbed, secondProbed] = await Promise.all([first, second]);
      expect([...firstProbed]).toEqual(["grok"]);
      expect([...secondProbed]).toEqual(["grok"]);

      expect(catalogModelsFor("grok").map((model) => model.id)).toContain("grok:model-1");
    } finally {
      releaseFirst();
      installDefaultHostCommand();
    }
  });

  it("lets the Host resolve its active binary without forwarding cached renderer overrides", async () => {
    const resolveCalls: Array<Record<string, unknown> | undefined> = [];
    const { initializeProviderBinaryPaths, runtimeProviderBinaryPath } =
      await import("../../../features/providers/model/providerBinaryPaths");
    const { resolveCodexBinary } = await import("./child");
    configureHostCommand(async <T>(command: string, args?: Record<string, unknown>) => {
      host.commands.push(command);
      if (command === "binary.paths.read") {
        return {
          saved: { codex: "/saved/codex" },
          active: { codex: "/active/codex" },
        } as T;
      }
      if (command === "binary.resolve") {
        resolveCalls.push(args);
        return { path: "/active/codex" } as T;
      }
      throw new Error(`Unexpected Host command ${command}`);
    });
    try {
      await initializeProviderBinaryPaths();
      expect(runtimeProviderBinaryPath("codex")).toBe("/active/codex");
      await resolveCodexBinary();
      await resolveCodexBinary("/explicit/codex");
      expect(resolveCalls).toEqual([
        { provider: "codex" },
        { provider: "codex", binaryPath: "/explicit/codex" },
      ]);
    } finally {
      configureHostCommand(async <T>(command: string) => {
        if (command === "binary.paths.read") return { saved: {}, active: {} } as T;
        return undefined as T;
      });
      await initializeProviderBinaryPaths();
      installDefaultHostCommand();
    }
  });

  it("names the owner's default account to the Host's catalog probe", async () => {
    // The Host cannot read the window's account list, so the probe must carry the account.
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    });
    vi.stubGlobal("window", { dispatchEvent: () => true });
    try {
      saveProviderAccount({ id: "work", provider: "claude", label: "Work" });
      setDefaultProviderAccount("claude", "work");
      host.script = () => ({
        result: {
          live: true,
          models: [{ id: "claude:host", harness: "claude", name: "Host", nativeId: "host" }],
        },
      });
      await refreshHarnessCatalogsStrict(["claude"], { force: true });
      expect(host.started).toEqual([
        { name: "catalog.refresh", harness: "claude", accountId: "work" },
      ]);
      host.script = () => {
        setDefaultProviderAccount("claude", "default");
        return {
          result: {
            live: true,
            models: [{ id: "claude:late", harness: "claude", name: "Late", nativeId: "late" }],
          },
        };
      };
      await refreshHarnessCatalogsStrict(["claude"], { force: true });
      expect(catalogModelsFor("claude").map((model) => model.id)).not.toContain("claude:late");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("runs a one-shot prompt on the Host, streams its events and stops it on cancel", async () => {
    host.script = () => ({
      progress: [
        { kind: "threadId", threadId: "thread-1" },
        { kind: "event", event: { type: "message.delta", text: "Hel" } },
      ],
      result: "Hello",
    });
    const events: unknown[] = [];
    const threads: string[] = [];
    await expect(
      runHarnessTextPrompt({
        harness: "claude",
        cwd: "/home/alice/project",
        prompt: "Say hello",
        ephemeral: true,
        onEvent: (event) => events.push(event),
        onThreadId: (id) => void threads.push(id),
      }),
    ).resolves.toBe("Hello");
    expect(host.started[0]).toMatchObject({
      name: "text.run",
      harness: "claude",
      prompt: "Say hello",
    });
    expect(events).toEqual([{ type: "message.delta", text: "Hel" }]);
    await vi.waitFor(() => expect(threads).toEqual(["thread-1"]));

    host.script = () => ({ hang: true });
    const controller = new AbortController();
    const cancelled = runHarnessTextPrompt({
      harness: "claude",
      cwd: "/home/alice/project",
      prompt: "Never finishes",
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(host.started).toHaveLength(2));
    controller.abort();
    await expect(cancelled).rejects.toThrow("cancelled");
    await vi.waitFor(() => expect(host.commands).toContain("provider.cancel"));
  });

  it("stops only this window's prompts when the workspace closes", async () => {
    host.script = () => ({ hang: true });
    const running = runHarnessTextPrompt({ harness: "claude", cwd: "/home/alice", prompt: "Wait" });
    const settled = expect(running).rejects.toThrow("cancelled");
    await vi.waitFor(() => expect(host.started).toHaveLength(1));
    await stopHarnessTextPrompts();
    await settled;
    await vi.waitFor(() => expect(host.commands).toContain("provider.cancel"));
  });

  it("generates a branch name on the Host", async () => {
    host.script = () => ({ result: "fix-login" });
    await expect(generateHarnessBranchName("claude", "/repo", "Fix the login")).resolves.toBe(
      "fix-login",
    );
    expect(host.started).toEqual([
      { name: "branchName.generate", harness: "claude", cwd: "/repo", message: "Fix the login" },
    ]);
  });

  it("reads Codex limits through the Host and keeps a JSON-RPC refusal recognisable", async () => {
    host.script = () => ({ result: {} });
    await fetchCodexRateLimits("work");
    expect(host.started).toEqual([
      { name: "codex.account", accountId: "work", request: { method: "account/rateLimits/read" } },
    ]);

    host.started.length = 0;
    host.script = (operation) =>
      operation.name === "codex.account" && operation.request.method === "account/rateLimits/read"
        ? { error: { name: "JsonRpcResponseError", message: "Sign in", code: -32000 } }
        : { result: { account: null, requiresOpenaiAuth: true } };
    const limits = await fetchCodexRateLimits("work");
    expect(limits.status).toBe("unavailable");
    expect(
      host.started.map(
        (operation) => (operation as { request: { method: string } }).request.method,
      ),
    ).toEqual(["account/rateLimits/read", "account/read"]);
  });

  it("reads the Grok quota and the Pi commands through the Host", async () => {
    host.script = (operation) =>
      operation.name === "grok.quota"
        ? { result: { provider: "grok", status: "ok" } }
        : { result: [{ name: "skill:a", description: "A", invocation: "/skill:a", source: "pi" }] };
    await expect(fetchGrokRateLimits("default")).resolves.toMatchObject({ status: "ok" });
    await expect(discoverPiSkills("/repo")).resolves.toHaveLength(1);
    expect(host.started).toEqual([
      { name: "grok.quota", accountId: "default" },
      { name: "commands.discover", harness: "pi", cwd: "/repo" },
    ]);
  });

  it("lists the configured ACP agents with the Host's own RPC", async () => {
    await expect(invokeProviderCommand("generic_acp_list")).resolves.toHaveLength(1);
    expect(host.requests).toEqual(["generic_acp_list"]);
  });
});
