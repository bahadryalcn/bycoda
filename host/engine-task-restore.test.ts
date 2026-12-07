import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "./store";
import { HostEngine } from "./engine";
import type { HostProvider } from "./providers/providers";
import type { HostSession } from "../src/features/connections/model/protocol";
import type { TaskListMeta } from "../src/features/sessions/model/session";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const taskList: TaskListMeta = {
  key: "claude-tasks",
  providerSessionId: "provider-1",
  items: [
    { id: "1", text: "Write tests", status: "completed" },
    { id: "2", text: "Ship it", status: "pending" },
  ],
};

async function fixture(providerSessionId?: string) {
  const directory = mkdtempSync(join(tmpdir(), "task-restore-"));
  const store = new HostStore(join(directory, "host.db"));
  const project = await store.addProject(directory, "Tasks");
  await store.save(
    {
      projectId: project.id,
      revision: 1,
      status: "idle",
      updatedAt: 1,
      desktop: { updatedAt: 0 },
      session: {
        id: "tasks-1",
        cwd: directory,
        title: "Tasks",
        harness: "claude",
        model: "claude:test",
        runtimeMode: "supervised",
        modelSettings: {},
        blocks: [
          { id: "user", role: "user", text: "Plan it" },
          { id: "tasks", role: "tasks", text: "", taskList },
        ],
        providerSessionId,
      },
    } as HostSession,
    {},
  );
  const provider = {
    bind: vi.fn(),
    restoreTaskLists: vi.fn(),
    send: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    approve: vi.fn(),
    answer: vi.fn(),
  } as HostProvider;
  const engine = new HostEngine(store, { claude: provider });
  cleanup.push(async () => {
    await engine.close();
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  await engine.ready;
  const receipt = await engine.command({
    type: "send",
    commandId: "send",
    sessionId: "tasks-1",
    text: "Continue",
  });
  await engine.waitForRun("tasks-1", receipt.runId);
  return provider;
}

it("reseeds the provider's task map from the persisted task panel on a resumed turn", async () => {
  const provider = await fixture("provider-1");
  expect(provider.send).toHaveBeenCalled();
  expect(provider.restoreTaskLists).toHaveBeenCalledWith("tasks-1", [taskList]);
  // The map is reseeded after the bind that decides which conversation it belongs to.
  expect(vi.mocked(provider.bind).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(provider.restoreTaskLists!).mock.invocationCallOrder[0],
  );
});

it("does not reseed tasks for a conversation without a provider thread to resume", async () => {
  const provider = await fixture();
  expect(provider.send).toHaveBeenCalled();
  expect(provider.restoreTaskLists).not.toHaveBeenCalled();
});
