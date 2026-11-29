// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { newSession } from "../../features/sessions/model/session";
import { newTab } from "../../features/workspace/model/layout";
import { collectWorkspaceSnapshot } from "../../features/workspace/model/workspaceSnapshot";
import * as store from "../../features/sessions/data/sessionStore";
vi.mock("./sessionWindowOwnership", () => ({
  claimRestoredSessions: vi.fn().mockResolvedValue(new Set()),
  abortRestoredSession: vi.fn().mockResolvedValue(undefined),
  remoteSessionOwnershipKey: (cwd: string, id: string) => `remote:${cwd}:${id}`,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
vi.mock("../../features/sessions/data/sessionStore", async (original) => ({
  ...(await original<typeof import("../../features/sessions/data/sessionStore")>()),
  loadWorkspaceSnapshot: vi.fn(),
  listInFlightSessions: vi.fn().mockResolvedValue([]),
  listDeletedSessionIds: vi.fn().mockResolvedValue([]),
  getSession: vi.fn(),
}));

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

it("does not put open chats that were not interrupted into recovery", async () => {
  const chats = ["alpha", "beta"].map((id) => ({
    ...newSession("codex", `/${id}`),
    id,
    blocks: [{ id: `u-${id}`, role: "user" as const, text: "hello", durationMs: 10 }],
  }));
  vi.mocked(store.loadWorkspaceSnapshot).mockResolvedValue(
    collectWorkspaceSnapshot(
      chats.map((s) => newTab(s.id)),
      chats,
      "tab",
      "/alpha",
      new Map(),
    ),
  );
  vi.mocked(store.getSession).mockImplementation(
    async (id) => chats.find((s) => s.id === id) ?? null,
  );
  // A fresh module graph: the first-boot state of this launch, not the previous test's.
  vi.resetModules();
  const lifecycle = await import("./appLifecycle");
  const recovery = await import("../../features/workspace/model/sessionRecovery");
  const resumed = await lifecycle.loadResumedWorkspace();
  expect(resumed?.sessions.length).toBeGreaterThan(0);
  expect(recovery.getSessionRecovery()).toBeNull();
});
