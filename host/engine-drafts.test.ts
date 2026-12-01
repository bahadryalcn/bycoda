import { afterEach, describe, expect, it } from "vitest";
import { writeAttachmentChunk } from "./attachments/attachments";
import { cleanups, setup } from "./engine-support/engine.test-support";
import { buildDeterministicHandoff } from "../src/features/sessions/model/handoff";
import { buildConversationReplay } from "../src/features/sessions/model/conversationRewind";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const file = (letter: string, name: string) => ({
  id: `${letter.repeat(8)}-${letter.repeat(4)}-4${letter.repeat(3)}-a${letter.repeat(3)}-${letter.repeat(12)}`,
  name,
  mimeType: "text/plain",
  kind: "file" as const,
  size: 5,
});
const first = file("a", "first.txt");
const second = file("b", "second.txt");

async function chatWithDraft({ agent = false, files = [first] } = {}) {
  const t = await setup();
  for (const { id } of [first, second])
    await writeAttachmentChunk(t.store, {
      id,
      offset: 0,
      size: 5,
      data: Buffer.from("notes").toString("base64"),
    });
  await t.engine.command(
    {
      type: "draft",
      commandId: "saved",
      sessionId: t.id,
      text: "Look at the shop later",
      attachments: files,
    },
    undefined,
    agent ? { agentText: true } : { ownerClient: true },
  );
  const blocks = async () => (await t.store.session(t.id)).session.blocks;
  const send = async (command: object, options: object = { ownerClient: true }) => {
    const receipt = await t.engine.command(
      { type: "send", sessionId: t.id, ...command },
      undefined,
      options,
    );
    await t.waitForTurnStart(t.turns.length + 1);
    const turn = t.turns.at(-1)!;
    return {
      input: turn.input,
      end: async () => {
        turn.finish();
        await t.engine.waitForRun(t.id, receipt.runId);
      },
    };
  };
  return { ...t, blocks, send };
}

describe("a saved draft and other messages", () => {
  it.each([
    ["the owner's", false, "a plain send"],
    ["an agent's", true, "a plain send"],
    ["the owner's", false, "a queued row"],
    ["an agent's", true, "a queued row"],
  ] as const)("keeps %s draft (agent: %s) after %s", async (_whose, agent, how) => {
    const t = await chatWithDraft({ agent });
    if (how === "a queued row")
      await t.queues.park(t.id, undefined, { id: "row", text: "Newer text", attachments: [] });
    const turn = await t.send(
      { commandId: "newer", text: "Newer text" },
      how === "a queued row" ? { ownerRow: "row" } : undefined,
    );
    const draft = {
      id: "saved",
      draft: true,
      text: "Look at the shop later",
      attachments: [{ id: first.id, path: expect.any(String) }],
    };
    const [kept, sent] = (await t.blocks()).filter((block) => block.role === "user");
    expect(kept).toMatchObject(draft);
    expect(kept.agentText).toBe(agent ? true : undefined);
    expect(sent).toMatchObject({ id: "newer", text: "Newer text" });
    expect(sent.draft).toBeUndefined();
    expect(turn.input.text).not.toContain("Look at the shop later");
    expect(turn.input.attachments).toEqual([]);
    await turn.end();
    expect((await t.blocks()).find((block) => block.id === "saved")).toMatchObject(draft);
    // A second turn does not see it either, and the first stays the title's turn.
    const next = await t.send({ commandId: "next", text: "Next" });
    expect(next.input.text).not.toContain("Look at the shop later");
    await next.end();
    const { session } = await t.store.session(t.id);
    expect(session.blocks.filter((block) => block.role === "user").map(({ id }) => id)).toEqual([
      "saved",
      "newer",
      "next",
    ]);
    // Nor does a provider that takes the conversation over, or a replay of it.
    expect(buildDeterministicHandoff(session)).not.toContain("Look at the shop later");
    expect(buildConversationReplay(session.blocks)).not.toContain("Look at the shop later");
  });

  it("removes only the draft that a message names", async () => {
    const t = await chatWithDraft();
    const turn = await t.send({
      commandId: "sent",
      text: "Look at the shop now",
      draftBlockId: "saved",
      attachments: [first],
    });
    expect((await t.blocks()).filter((block) => block.role === "user")).toMatchObject([
      { id: "sent", text: "Look at the shop now" },
    ]);
    await turn.end();
  });

  it("lets a new draft be saved and sent after a turn", async () => {
    const t = await chatWithDraft();
    await (await t.send({ commandId: "newer", text: "Newer text" })).end();
    const turn = await t.send({ commandId: "sent", text: "Later", draftBlockId: "saved" });
    expect((await t.blocks()).some((block) => block.draft)).toBe(false);
    await turn.end();
  });
});

describe("the files of a draft that is sent", () => {
  it.each([
    ["keeps them without a list, as Send draft on a card sends it", undefined, ["first.txt"]],
    ["keeps the ones the message box still has", [first], ["first.txt"]],
    ["adds a new one", [first, second], ["first.txt", "second.txt"]],
    ["keeps the order of the message box", [second, first], ["second.txt", "first.txt"]],
    ["leaves out a removed one", [], []],
    ["takes a replaced one", [second], ["second.txt"]],
  ])("%s", async (_name, attachments, expected) => {
    const t = await chatWithDraft();
    const turn = await t.send({
      commandId: "sent",
      text: "Look at the shop now",
      draftBlockId: "saved",
      ...(attachments ? { attachments } : {}),
    });
    const sent = (await t.blocks()).find((block) => block.id === "sent");
    expect((sent?.attachments ?? []).map(({ name }) => name)).toEqual(expected);
    expect((turn.input.attachments ?? []).map(({ name }) => name)).toEqual(expected);
    for (const { path } of sent?.attachments ?? []) expect(path).toBeTruthy();
    await turn.end();
  });
});
