import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import type { OwnerRpcRequest } from "./owner-rpc-context";

const create = vi.hoisted(() => vi.fn());
vi.mock("../appearance/create-design", () => ({ createAppearanceDesign: create }));
vi.mock("../appearance/background-suggestions", () => ({ generateBackgroundSuggestion: vi.fn() }));
vi.mock("../appearance/theme-suggestions", () => ({ generateThemeSuggestions: vi.fn() }));

const { handleAppearanceRpc } = await import("./rpc-appearance");

const data = await mkdtemp(join(tmpdir(), "appearance-rpc-"));
afterAll(() => rm(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }));

const listeners = new Set<() => void>();
const authenticated = vi.fn(async (_token: string) => true);
const dependencies = {
  engine: {
    store: {
      attachmentDir: join(data, "attachments"),
      authenticated,
      subscribeAuthorizationChanges: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  },
} as unknown as Parameters<typeof handleAppearanceRpc>[0];

async function call(
  method: string,
  params: Record<string, unknown>,
  owner: string,
  extra: Partial<OwnerRpcRequest> = {},
) {
  const request = {
    input: { method },
    params,
    result: undefined,
    token: `token-${owner}`,
    tokenHash: owner,
    closing: false,
    ...extra,
  } as unknown as OwnerRpcRequest;
  await handleAppearanceRpc(dependencies, request);
  return { request, result: request.result as Record<string, unknown> };
}
const startParams = () => ({
  jobId: randomUUID(),
  kind: "scene",
  name: "Forest lake",
  prompt: "A forest lake",
  harness: "claude",
  model: "sonnet",
});

/** Provider work that only ends when its signal aborts. */
function holdUntilAborted() {
  const signals: AbortSignal[] = [];
  create.mockImplementation((_params: unknown, _run: unknown, signal: AbortSignal) => {
    signals.push(signal);
    return new Promise((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    );
  });
  return signals;
}

beforeEach(() => {
  create.mockReset();
  authenticated.mockReset();
  authenticated.mockResolvedValue(true);
});

it("starts a job without waiting for it and serves its result later", async () => {
  let finish!: (value: unknown) => void;
  create.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const params = startParams();
  const { result } = await call("appearance.jobs.start", params, "owner-a");
  expect(result).toMatchObject({ jobId: params.jobId, status: "running" });
  const { jobId: _jobId, name: _name, ...generation } = params;
  expect(create).toHaveBeenCalledWith(generation, undefined, expect.any(AbortSignal));

  finish({ kind: "scene", name: "Lake", html: "<canvas></canvas>" });
  await vi.waitFor(async () =>
    expect((await call("appearance.jobs.list", {}, "owner-a")).result).toMatchObject({
      jobs: [{ jobId: params.jobId, status: "done" }],
    }),
  );
  const read = await call("appearance.jobs.result", { jobId: params.jobId }, "owner-a");
  expect(read.result).toMatchObject({ design: { name: "Lake" } });
  // Results live in the Host's data folder, beside the attachments.
  const files = await readdir(join(data, "appearance-jobs"));
  expect(files.some((name) => name.endsWith(`${params.jobId}.scene.result.json`))).toBe(true);
  // The settled job no longer follows the credential.
  await vi.waitFor(() => expect(listeners.size).toBe(0));
  const dismissed = await call("appearance.jobs.dismiss", { jobId: params.jobId }, "owner-a");
  expect(dismissed.result).toEqual({ dismissed: true });
});

it("rejects invalid parameters before any provider work", async () => {
  await expect(
    call("appearance.jobs.start", { ...startParams(), jobId: "nope" }, "owner-b"),
  ).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
});

it("cancels only for the credential that started the job", async () => {
  const signals = holdUntilAborted();
  const { jobId, ...rest } = startParams();
  await call("appearance.jobs.start", { jobId, ...rest }, "owner-c");
  const other = await call("appearance.jobs.cancel", { jobId }, "owner-other");
  expect(other.result).toEqual({ status: null });
  expect(signals[0].aborted).toBe(false);
  const own = await call("appearance.jobs.cancel", { jobId }, "owner-c");
  expect(own.result).toEqual({ status: "cancelled" });
  expect(signals[0].aborted).toBe(true);
});

it("stops the provider work when its device is revoked", async () => {
  const signals = holdUntilAborted();
  await call("appearance.jobs.start", startParams(), "owner-d");
  for (const listener of listeners) listener();
  await Promise.resolve();
  expect(signals[0].aborted).toBe(false);
  authenticated.mockResolvedValue(false);
  for (const listener of listeners) listener();
  await vi.waitFor(() => expect(signals[0].aborted).toBe(true));
  await vi.waitFor(() => expect(listeners.size).toBe(0));
});

it("stops the provider work when the Host closes after the reply, as an interruption", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const signals = holdUntilAborted();
    const { request } = await call("appearance.jobs.start", startParams(), "owner-e");
    await vi.advanceTimersByTimeAsync(600);
    expect(signals[0].aborted).toBe(false);
    request.closing = true;
    await vi.advanceTimersByTimeAsync(600);
    expect(signals[0].aborted).toBe(true);
    expect((await call("appearance.jobs.list", {}, "owner-e")).result).toMatchObject({
      jobs: [{ status: "failed", interrupted: true }],
    });
  } finally {
    vi.useRealTimers();
  }
});
