import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PROJECTLESS_PROJECT_ID } from "../../src/shared/model/host-contracts/projectless-sessions";
import type { ManagedTurnHistoryAdapter } from "../engine";
import { cleanups, managedHistory, setup } from "../engine-support/engine.test-support";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "bycoda-projectless-contextual-"));
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("HOME", home);
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

// The new chat is always made in its source's project, so neither chat has one here.
it.each([
  ["handoff", true],
  ["secondOpinion", true],
  ["handoff", false],
  ["secondOpinion", false],
] as const)(
  "makes a contextual %s without a project in its own folder (managed Host: %s)",
  async (mode, managed) => {
    const prepareContextualWorkspace = vi.fn(async () => {
      throw new Error("Project is not registered on this machine");
    });
    const adapter: ManagedTurnHistoryAdapter = {
      ...managedHistory().adapter,
      exactGitRewindEnabled: () => false,
      workspaceForSession: vi.fn(async () => null),
      prepareContextualWorkspace,
    };
    const { engine, store, turns, waitForTurnStart } = await setup(
      "codex",
      {},
      managed ? adapter : undefined,
    );
    const { sessionId: sourceId } = await engine.command({
      type: "create",
      commandId: "source",
      projectId: PROJECTLESS_PROJECT_ID,
      harness: "codex",
      model: "codex:test",
      runtimeMode: "supervised",
    });
    const original = await store.session(sourceId);
    const source = await store.save(
      {
        ...original,
        revision: original.revision + 1,
        session: {
          ...original.session,
          // A place of the source that the new chat must not take over.
          worktreeCwd: original.session.cwd,
          branch: "shop-filters",
          blocks: [
            { id: "ask", role: "user", text: "Add filters" },
            { id: "reply", role: "assistant", text: "Filters added." },
          ],
        },
      },
      { type: "test.source" },
    );
    const input = {
      sessionId: sourceId,
      sourceBlockId: "reply",
      expectedRevision: source.revision,
      mode,
      harness: "claude",
      model: "claude:test",
      modelSettings: {},
    };
    const { digest } = await engine.previewContextual(input);
    const command = {
      ...input,
      type: "contextual",
      commandId: "contextual",
      previewDigest: digest,
    };
    const receipt = await engine.command(command);

    const created = await store.session(receipt.sessionId);
    expect(created.projectId).toBe(PROJECTLESS_PROJECT_ID);
    expect(created.session).toMatchObject({ harness: "claude", model: "claude:test" });
    expect(created.session.cwd).not.toBe(source.session.cwd);
    expect(created.session.worktreeCwd).toBeUndefined();
    expect(created.session.branch).toBeUndefined();
    expect(created.session.workspaceId).toBeUndefined();
    expect(prepareContextualWorkspace).not.toHaveBeenCalled();
    // The same request again is the same chat.
    expect(await engine.command(command)).toEqual(receipt);
    expect((await store.session(sourceId)).revision).toBe(source.revision);

    if (mode === "handoff") {
      expect(created.session.blocks.some((block) => block.role === "handoff")).toBe(true);
      expect(turns).toHaveLength(0);
      return;
    }
    await waitForTurnStart();
    expect(turns[0]!.input.cwd).toBe(created.session.cwd);
    expect(turns[0]!.input.text).toContain("Filters added.");
    turns[0]!.finish();
    await engine.waitForRun(receipt.sessionId, receipt.runId);
  },
);
