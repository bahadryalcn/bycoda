import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ORIGIN_PLACE_NOTES,
  type OriginPlace,
} from "../../src/features/sessions/model/originPlace";
import { PROJECTLESS_PROJECT_ID } from "../../src/shared/model/host-contracts/projectless-sessions";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { branchSession } from "./branch-session";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "bycoda-projectless-origin-"));
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("HOME", home);
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

type Base = Awaited<ReturnType<typeof setup>>;

async function chat({ engine, project }: Base, commandId: string, projectless: boolean) {
  const { sessionId } = await engine.command({
    type: "create",
    commandId,
    ...(projectless
      ? { projectId: PROJECTLESS_PROJECT_ID }
      : { projectId: project.id, workspaceMode: "current" }),
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
  });
  return sessionId;
}

const opinion = { from: "claude", to: "codex", files: 0 } as const;
const actions = {
  handoff: (source: object) => ({
    text: "Add the price filter",
    handoffCard: {
      ...opinion,
      brief: "The shop search works.",
      request: "Finish the filters",
      source,
    },
  }),
  secondOpinion: (source: object) => ({
    text: "Give a second opinion on the shop search.",
    secondOpinion: { ...opinion, source },
  }),
};

/** Sends the first message of an action, which must reach the provider. */
async function sendAction(
  base: Base,
  kind: keyof typeof actions,
  sourceId: string,
  targetId: string,
  place: OriginPlace | undefined,
) {
  const { engine, store, turns, waitForTurnStart } = base;
  const source = { sessionId: sourceId, blockId: "reply", title: "Shop search" };
  const command = {
    type: "send",
    commandId: "first",
    sessionId: targetId,
    ...actions[kind](source),
  };
  const receipt = await engine.command(command);
  await waitForTurnStart();
  const { session } = await store.session(targetId);
  const rows = session.blocks.filter((block) => block.branchOrigin);
  expect(rows.map((block) => block.branchOrigin)).toEqual([
    { ...source, kind, ...(place ? { place } : {}) },
  ]);
  const prompt = turns[0]!.input.text;
  expect(prompt).toContain(command.text);
  for (const [name, note] of Object.entries(ORIGIN_PLACE_NOTES))
    expect(prompt.split(note)).toHaveLength(name === place ? 2 : 1);
  turns[0]!.finish();
  await engine.waitForRun(targetId, receipt.runId);
}

describe.each(["handoff", "secondOpinion"] as const)("a %s and chats without a project", (kind) => {
  it.each<[string, boolean, boolean, OriginPlace | undefined]>([
    ["both chats have none", true, true, "otherFolder"],
    ["only the source has none", true, false, undefined],
    ["only the new chat has none", false, true, undefined],
  ])("sends its first message when %s", async (_name, from, to, place) => {
    const base = await setup();
    const sourceId = await chat(base, "source", from);
    const targetId = await chat(base, "target", to);
    await sendAction(base, kind, sourceId, targetId, place);
  });

  it("still sends its first message when the source cannot be read", async () => {
    const base = await setup();
    const sourceId = await chat(base, "source", true);
    const targetId = await chat(base, "target", true);
    const read = base.store.session.bind(base.store);
    vi.spyOn(base.store, "session").mockImplementation((id, signal) =>
      id === sourceId ? Promise.reject(new Error("Incomplete session journal")) : read(id, signal),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await sendAction(base, kind, sourceId, targetId, undefined);
    expect(warn).toHaveBeenCalledWith(
      "Where a new conversation works could not be compared with its source",
      expect.objectContaining({ message: "Incomplete session journal" }),
    );
  });
});

it("makes a new chat from a reply without a project, and sends its first message", async () => {
  const base = await setup();
  const { engine, store, turns, waitForTurnStart } = base;
  const sourceId = await chat(base, "source", true);
  const original = await store.session(sourceId);
  const source = await store.save(
    {
      ...original,
      revision: original.revision + 1,
      session: {
        ...original.session,
        blocks: [
          { id: "ask", role: "user", text: "Add filters" },
          { id: "reply", role: "assistant", text: "Filters added." },
        ],
      },
    },
    { type: "test.source" },
  );
  const { sessionId } = await branchSession(
    {
      type: "branch",
      commandId: "branch",
      sessionId: sourceId,
      blockId: "reply",
      expectedRevision: source.revision,
    },
    {
      store,
      engine,
      workspaces: { workspaceForSession: async () => null, releasePrepared: async () => {} },
      authorize: async () => {},
    },
  );
  const branch = await store.session(sessionId);
  expect(branch.projectId).toBe(PROJECTLESS_PROJECT_ID);
  expect(branch.session.blocks[0]!.branchOrigin).toMatchObject({ sessionId: sourceId });
  // It works in its source's folder, so there is nothing to note.
  expect(branch.session.blocks[0]!.branchOrigin).not.toHaveProperty("place");

  const receipt = await engine.command({
    type: "send",
    commandId: "first",
    sessionId,
    text: "Add sorting",
  });
  await waitForTurnStart();
  expect(turns[0]!.input.cwd).toBe(source.session.cwd);
  expect(turns[0]!.input.text).toContain("Filters added.");
  expect(turns[0]!.input.text).toContain("Add sorting");
  for (const note of Object.values(ORIGIN_PLACE_NOTES))
    expect(turns[0]!.input.text).not.toContain(note);
  turns[0]!.finish();
  await engine.waitForRun(sessionId, receipt.runId);
});
