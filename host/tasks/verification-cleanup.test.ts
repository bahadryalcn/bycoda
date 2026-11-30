import { afterEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostProvider } from "../providers/providers";
import { HostEngine } from "../engine";
import { HostStore } from "../store";
import type { TaskContext } from "./context";
import { HostTasks } from "./service";
import { verify } from "./verification";

if (process.platform === "win32") vi.setConfig({ testTimeout: 60000 });
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup() {
  const fixture = realpathSync.native(mkdtempSync(join(tmpdir(), "bycoda-verify-cleanup-")));
  const directory = join(fixture, "workspace");
  mkdirSync(directory);
  const store = new HostStore(join(fixture, "host.db"));
  const project = await store.addProject(directory, "Verification cleanup fixture");
  const provider: HostProvider = {
    send: vi.fn(async () => undefined),
    cancel: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    bind: vi.fn(),
    approve: vi.fn(),
    answer: vi.fn(),
  };
  const engine = new HostEngine(store, { claude: provider });
  const tasks = new HostTasks(store, engine);
  const context = tasks as unknown as TaskContext;
  cleanups.push(async () => {
    // `close` drains until no job is left, so a job that never leaves would hang the test run.
    context.jobs.clear();
    await engine.close();
    await tasks.close();
    await store.close();
    rmSync(fixture, { recursive: true, force: true, maxRetries: 5 });
  });
  await tasks.save({
    id: "verified",
    title: "Verified task",
    prompt: "Do the work",
    projectId: project.id,
    harness: "claude",
    model: "claude:test",
    modelSettings: {},
    runtimeMode: "auto",
    maxRunMinutes: 0,
    isolate: false,
    review: true,
  });
  await context.write({ ...(await tasks.get("verified"))!, status: "verifying" });
  return { tasks, context, task: (await tasks.get("verified"))! };
}

it("releases a verification job whose final task read fails", async () => {
  const s = await setup();
  const wake = vi.spyOn(s.context, "wake").mockResolvedValue(undefined);
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  // Every read fails, as it does once the Host database starts closing.
  vi.spyOn(s.context, "find").mockRejectedValue(new Error("Host database is closing."));

  await verify(s.context, s.task);
  const job = s.context.jobs.get(s.task.id);
  expect(job).toBeDefined();
  // Not `idle()`: it never yields while a settled job stays registered.
  const [outcome] = await Promise.allSettled([job]);

  // A rejected job is an unhandled rejection, because nothing awaits it outside a drain.
  expect(outcome?.status).toBe("fulfilled");
  expect(s.context.jobs.has(s.task.id)).toBe(false);
  expect(s.context.jobControllers.has(s.task.id)).toBe(false);
  expect(logged).toHaveBeenCalledWith(
    "Could not finish a task verification:",
    "Host database is closing.",
  );
  expect(wake).toHaveBeenCalledTimes(1);
  await s.tasks.idle();
});
