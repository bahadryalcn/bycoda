import { beforeEach, describe, expect, it, vi } from "vitest";
import { configureHostCommand } from "../../../platform/tauri/hostCommand";
import type { ProviderOperation } from "../../../shared/model/host-contracts/provider-operation";
import { HarnessLoginError } from "./authErrors";
import { providersRunOnHost, reviveProviderError, runProviderOperation } from "./hostOperation";
import { JsonRpcResponseError } from "./jsonRpc";

const operation: ProviderOperation = { name: "catalog.refresh", harness: "codex" };
const calls: string[] = [];
let poll: (args: Record<string, unknown>) => Promise<unknown>;

beforeEach(() => {
  calls.length = 0;
  configureHostCommand(async <T>(command: string, args?: Record<string, unknown>) => {
    calls.push(command);
    if (command === "provider.start") return { id: "00000000-0000-4000-8000-000000000001" } as T;
    if (command === "provider.cancel") return true as T;
    return (await poll(args ?? {})) as T;
  });
});

describe("runProviderOperation", () => {
  it("is on only where a Host command is configured", () => {
    expect(providersRunOnHost()).toBe(true);
  });

  it("asks again from the last position until the job is done", async () => {
    const afters: unknown[] = [];
    const seen: unknown[] = [];
    poll = async ({ after }) => {
      afters.push(after);
      return after === 0
        ? { state: "running", progress: [{ kind: "threadId", threadId: "t" }], next: 1 }
        : { state: "done", result: "ok", progress: [], next: 1 };
    };
    await expect(
      runProviderOperation(operation, { onProgress: (item) => seen.push(item) }),
    ).resolves.toBe("ok");
    expect(afters).toEqual([0, 1]);
    expect(seen).toEqual([{ kind: "threadId", threadId: "t" }]);
  });

  it("retries a failed poll twice, then cancels the job so no child outlives the window", async () => {
    poll = async () => {
      throw new Error("Connection lost");
    };
    await expect(runProviderOperation(operation)).rejects.toThrow("Connection lost");
    expect(calls.filter((command) => command === "provider.poll")).toHaveLength(3);
    expect(calls).toContain("provider.cancel");
  });

  it("recovers from one failed poll", async () => {
    let attempts = 0;
    poll = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("Blip");
      return { state: "done", result: 7, progress: [], next: 0 };
    };
    await expect(runProviderOperation(operation)).resolves.toBe(7);
    expect(calls).not.toContain("provider.cancel");
  });

  it("rejects at once on abort when asked to, and tells the Host to stop", async () => {
    poll = () => new Promise(() => undefined);
    const controller = new AbortController();
    const running = runProviderOperation(operation, {
      signal: controller.signal,
      abortReason: () => new Error("Cancelled here"),
    });
    await vi.waitFor(() => expect(calls).toContain("provider.poll"));
    controller.abort();
    await expect(running).rejects.toThrow("Cancelled here");
    expect(calls).toContain("provider.cancel");
  });

  it("without an abort reason waits for the Host to confirm the stop", async () => {
    let answers = 0;
    poll = async () => {
      answers += 1;
      return answers < 3
        ? { state: "running", progress: [], next: 0 }
        : {
            state: "failed",
            error: { name: "AbortError", message: "Sign-in cancelled" },
            progress: [],
            next: 0,
          };
    };
    const controller = new AbortController();
    const running = runProviderOperation(operation, { signal: controller.signal });
    controller.abort();
    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toContain("provider.cancel");
  });

  it("does not start when already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(runProviderOperation(operation, { signal: controller.signal })).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it("stops immediately without retrying or cancelling stale ids when the operation is gone or Host is updating", async () => {
    for (const message of [
      "This provider operation is no longer running.",
      "Machine is unreachable. This app is updating bycoda Host on this computer; it answers again in about a minute.",
    ]) {
      calls.length = 0;
      poll = async () => {
        throw new Error(message);
      };
      await expect(runProviderOperation(operation)).rejects.toThrow(message);
      expect(calls.filter((command) => command === "provider.poll")).toHaveLength(1);
      expect(calls).not.toContain("provider.cancel");
    }
  });
});

describe("reviveProviderError", () => {
  it("restores the typed errors screens branch on", () => {
    const login = reviveProviderError({
      name: "HarnessLoginError",
      message: "m",
      code: "spawnFailed",
      harness: "grok",
      exitCode: null,
      detail: "d",
    });
    expect(login).toBeInstanceOf(HarnessLoginError);
    expect(login).toMatchObject({ code: "spawnFailed", harness: "grok", detail: "d" });
    const rpc = reviveProviderError({ name: "JsonRpcResponseError", message: "m", code: -32000 });
    expect(rpc).toBeInstanceOf(JsonRpcResponseError);
    expect((rpc as JsonRpcResponseError).code).toBe(-32000);
    expect(reviveProviderError({ name: "AbortError", message: "m" }).name).toBe("AbortError");
    const timeout = reviveProviderError({ name: "TimeoutError", message: "slow" });
    expect(timeout).toMatchObject({ name: "TimeoutError", message: "slow" });
    // An unknown login code is not trusted as a typed error.
    expect(
      reviveProviderError({ name: "HarnessLoginError", message: "m", code: "other" }),
    ).not.toBeInstanceOf(HarnessLoginError);
  });
});
