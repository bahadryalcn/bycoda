import { expect, it, vi } from "vitest";

// A window that only needs the worktree list must not start the editor draft manager, which
// reads `isTauri` while its module loads; only a removal flushes drafts.
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));
vi.mock("../../files/public/editorDraftFlush", () => {
  throw new Error("editor drafts loaded with the worktree model");
});

it("loads the worktree model without the editor draft manager", async () => {
  await expect(import("./worktrees")).resolves.toHaveProperty("removeWorktree");
});
