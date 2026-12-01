import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HandoffComposerCard } from "../../src/features/sessions/model/handoff";
import { ORIGIN_PLACE_NOTES } from "../../src/features/sessions/model/originPlace";
import type { Session } from "../../src/features/sessions/model/session";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { HostAuthorityFenceError } from "../storage/authority-fence";
import { RequestAuthorizationError } from "../store-db";
import { withHandoffCard } from "./handoff-card";
import { originPlace, withOriginRow } from "./origin-row";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.restoreAllMocks();
});

/** A new chat and the chat it was made from, in one project. */
async function chats(target: Partial<Session>, source: Partial<Session>) {
  const { store, engine, project, id } = await setup();
  const created = await engine.command({
    type: "create",
    commandId: "source",
    workspaceMode: "current",
    projectId: project.id,
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
  });
  const change = async (sessionId: string, changes: Partial<Session>) => {
    const value = await store.session(sessionId);
    return store.save(
      { ...value, revision: value.revision + 1, session: { ...value.session, ...changes } },
      { type: "test.place" },
    );
  };
  return {
    store,
    target: await change(id, target),
    source: await change(created.sessionId, source),
  };
}

const row = { sessionId: "source-chat", blockId: "reply", title: "Shop search" };

describe("the place of a handoff or second opinion", () => {
  it("is not mentioned when both chats use the same folder", async () => {
    const { store, target, source } = await chats({}, {});
    expect(await originPlace(store, target, { sessionId: source.session.id })).toBeUndefined();
  });

  it("names the project folder, also when another path spelling is used", async () => {
    const { store, target, source } = await chats({}, {});
    const worktreeCwd = join(source.session.cwd, "worktrees", "filters");
    const moved = { ...source, revision: source.revision + 1 };
    await store.save(
      { ...moved, session: { ...source.session, worktreeCwd } },
      { type: "test.place" },
    );
    const origin = { sessionId: source.session.id };
    expect(await originPlace(store, target, origin)).toBe("projectFolder");
    const same = join(worktreeCwd, "..", "filters");
    const inWorktree = { ...target, session: { ...target.session, worktreeCwd: same } };
    expect(await originPlace(store, inWorktree, origin)).toBeUndefined();
  });

  it("names another folder", async () => {
    const { store, target, source } = await chats({ worktreeCwd: join("shop", "new") }, {});
    expect(await originPlace(store, target, { sessionId: source.session.id })).toBe("otherFolder");
  });

  it("says nothing about a later message, an unknown source or another project", async () => {
    const { store, target, source } = await chats({ worktreeCwd: join("shop", "new") }, {});
    const origin = { sessionId: source.session.id };
    const started = {
      ...target,
      session: { ...target.session, blocks: [{ id: "ask", role: "user", text: "Hi" } as const] },
    };
    expect(await originPlace(store, started, origin)).toBeUndefined();
    expect(await originPlace(store, target, undefined)).toBeUndefined();
    expect(await originPlace(store, target, { sessionId: "gone" })).toBeUndefined();
    expect(
      await originPlace(store, { ...target, projectId: "another-project" }, origin),
    ).toBeUndefined();
  });

  it.each([
    ["source moved", "session", new HostAuthorityFenceError()],
    ["source cannot be read", "session", new SyntaxError("Unexpected end of JSON input")],
    ["source is gone", "session", new Error("Session not found on this machine")],
    ["project is gone", "project", new Error("Project is not registered on this machine")],
  ] as const)("says nothing when its %s", async (_name, read, error) => {
    const { store, target, source } = await chats({ worktreeCwd: join("shop", "new") }, {});
    vi.spyOn(store, read).mockRejectedValue(error);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await originPlace(store, target, { sessionId: source.session.id })).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.any(String), error);
  });

  it.each([
    ["sessionAuthority", Object.assign(new Error("disk I/O error"), { errcode: 10 })],
    ["session", Object.assign(new Error("The database worker failed"), { errcode: undefined })],
    ["project", new RequestAuthorizationError()],
  ] as const)("does not hide a database or access error from %s", async (read, error) => {
    const { store, target, source } = await chats({ worktreeCwd: join("shop", "new") }, {});
    vi.spyOn(store, read).mockRejectedValue(error);
    await expect(originPlace(store, target, { sessionId: source.session.id })).rejects.toBe(error);
  });

  it("is in the row, also where only its text is shown", async () => {
    const { target } = await chats({}, {});
    const linked = withOriginRow(target.session, row, "secondOpinion", "projectFolder");
    expect(linked.blocks.at(-1)).toMatchObject({
      text: `Second opinion on Shop search. ${ORIGIN_PLACE_NOTES.projectFolder}`,
      branchOrigin: { ...row, kind: "secondOpinion", place: "projectFolder" },
    });
    expect(withOriginRow(target.session, row, "handoff").blocks.at(-1)).toMatchObject({
      text: "Handed off from Shop search",
      branchOrigin: { ...row, kind: "handoff" },
    });
  });

  it("follows the summary of a handoff, which still cannot be sent twice", async () => {
    const { target } = await chats({}, {});
    const card = {
      from: "claude",
      to: "codex",
      brief: "The shop has filters.",
      source: row,
    } as HandoffComposerCard;
    const linked = withHandoffCard(target.session, card, "otherFolder");
    const handoff = linked.blocks.find((block) => block.role === "handoff")!;
    expect(handoff.text).toBe(`${card.brief}\n\n${ORIGIN_PLACE_NOTES.otherFolder}`);
    expect(linked.blocks.some((block) => block.branchOrigin?.place === "otherFolder")).toBe(true);
    const sent = {
      ...linked,
      blocks: linked.blocks.map((block) =>
        block.handoff ? { ...block, handoff: { ...block.handoff, pending: false } } : block,
      ),
    };
    expect(() => withHandoffCard(sent, card)).toThrow("already received");
  });
});
