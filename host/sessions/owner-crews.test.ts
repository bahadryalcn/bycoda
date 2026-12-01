import { describe, expect, it, vi } from "vitest";
import type { CrewDefinition, SavedCrewAgent } from "../../src/features/crews/public/handles";
import { withChatCitations } from "../../src/features/sessions/model/chatCitation";
import type { Block } from "../../src/features/sessions/model/session";
import { PROJECTLESS_PROJECT_ID } from "../../src/shared/model/host-contracts/projectless-sessions";
import { createOwnerCrews, type CrewStart } from "./owner-crews";

const agent = { id: "agent-1", name: "Reviewer", handle: "reviewer" } as SavedCrewAgent;
const crew = (id: string, name: string) =>
  ({ id, name, agents: [agent] }) as unknown as CrewDefinition;
const session = { id: "chat", projectId: "project" };
const user = (id: string, text: string, extra: Partial<Block> = {}): Block => ({
  id,
  role: "user",
  text,
  ...extra,
});
const failure: Block = { id: "error", role: "system", notice: "error", text: "Lost connection" };

function setup(
  blocks: Block[] = [],
  definitions = [crew("crew-1", "Release Team"), crew("crew-2", "Docs")],
) {
  const started: { target: string; prompt: string; requestId: string }[] = [];
  const delegate = vi.fn(
    async (
      target: { id: string },
      input: { prompt: string; requestId: string },
    ): Promise<CrewStart> => {
      started.push({ target: target.id, prompt: input.prompt, requestId: input.requestId });
      return { id: "r1" };
    },
  );
  const library = vi.fn(async () => ({ agents: [agent], definitions }));
  const notify = vi.fn();
  const crews = createOwnerCrews({ library, blocks: async () => blocks, delegate, notify });
  return { crews, started, delegate, library, notify };
}

describe("/crew", () => {
  it.each([
    "/crew:release-team Ship it",
    '/crew:"Release Team" Ship it',
    '/CREW:"release team" Ship it',
  ])("starts the crew %s names with the request only", async (text) => {
    const t = setup([user("m", text)]);
    expect(await t.crews({ id: "m", text }, session)).toContain("@release-team (run r1)");
    expect(t.started).toMatchObject([{ target: "crew-1", prompt: "Ship it" }]);
    expect(t.notify).toHaveBeenCalledWith("chat", expect.stringContaining("Release Team has"));
  });

  it("starts a crew once when the request also mentions it", async () => {
    const text = "/crew:release-team Ship it with @crews:release-team and @reviewer";
    const t = setup([user("m", text)]);
    await t.crews({ id: "m", text }, session);
    expect(t.started.map(({ target }) => target)).toEqual(["crew-1", "agent-1"]);
  });

  it.each(["/crew", "/crew:", "/crew:docs", "/crew docs Ship it", "/crew @reviewer"])(
    "starts nothing for the incomplete %s and says what is missing",
    async (text) => {
      const t = setup([user("m", text)]);
      expect(await t.crews({ id: "m", text }, session)).toContain("needs a crew and a request");
      expect(t.notify).toHaveBeenCalledOnce();
      expect(t.delegate).not.toHaveBeenCalled();
    },
  );

  it("starts nothing for an unknown or ambiguous name", async () => {
    const unknown = setup([user("m", "/crew:gone Ship it")]);
    expect(await unknown.crews({ id: "m", text: "/crew:gone Ship it" }, session)).toContain(
      "no crew named gone",
    );
    const text = "/crew:docs Ship it";
    const twins = setup([user("m", text)], [crew("crew-1", "Docs"), crew("crew-2", "docs")]);
    expect(await twins.crews({ id: "m", text }, session)).toMatch(
      /More than one crew.*\/crew:docs-\w{4}, \/crew:docs-\w{4}/,
    );
    expect(unknown.delegate).not.toHaveBeenCalled();
    expect(twins.delegate).not.toHaveBeenCalled();
  });

  it("is ignored inside quoted content", async () => {
    const text = withChatCitations("Explain", [
      {
        version: 1,
        id: "quote",
        sessionId: "chat",
        blockId: "block",
        text: "/crew:docs go @reviewer",
        sourceText: "/crew:docs go @reviewer",
        occurrence: 0,
        comment: "",
      } as never,
    ]);
    const t = setup([user("m", text)]);
    expect(await t.crews({ id: "m", text }, session)).toBe("");
    expect(t.library).not.toHaveBeenCalled();
  });
});

describe("mentions", () => {
  it("refuses an ambiguous mention and an unknown @crews: mention, and starts the others", async () => {
    const text = "Ask @docs, @crews:gone, @App.tsx and @reviewer";
    const t = setup([user("m", text)], [crew("crew-1", "Docs"), crew("crew-2", "docs")]);
    const note = await t.crews({ id: "m", text }, session);
    expect(note).toMatch(/@docs could mean more than one.*@crews:docs-\w{4}/);
    expect(note).toContain("@crews:gone is not a crew or member of this project");
    expect(t.started.map(({ target }) => target)).toEqual(["agent-1"]);
  });

  it.each(["/crew:docs Go", "Ask @reviewer"])(
    "starts nothing in Plan mode for %s",
    async (text) => {
      const t = setup([user("m", text, { intent: "plan" })]);
      expect(await t.crews({ id: "m", text }, session)).toContain("do not start in Plan mode");
      expect(t.delegate).not.toHaveBeenCalled();
    },
  );

  it("starts nothing for a steer into a Plan turn", async () => {
    const steer = user("s", "Ask @reviewer", { continuationOf: "m", draft: true });
    const t = setup([user("m", "Plan it", { intent: "plan" }), steer]);
    await t.crews({ id: "s", text: steer.text }, session);
    expect(t.delegate).not.toHaveBeenCalled();
  });

  it("says that a chat without a project has no crews", async () => {
    const t = setup();
    const projectless = { id: "chat", projectId: PROJECTLESS_PROJECT_ID };
    expect(await t.crews({ id: "m", text: "/crew:docs Go" }, projectless)).toContain("has none");
    expect(await t.crews({ id: "m", text: "Ask @someone" }, projectless)).toBe("");
  });
});

describe("the outcome", () => {
  it("tells a waiting start from a failed one, and still starts the rest", async () => {
    const text = "Ask @release-team, @docs and @reviewer";
    const t = setup([user("m", text)]);
    t.delegate
      .mockResolvedValueOnce({ id: "r1", waiting: "No model is free." })
      .mockRejectedValueOnce(new Error("No eligible model for Writer."));
    const note = await t.crews({ id: "m", text }, session);
    expect(note).toContain("It has not begun yet: No model is free.");
    expect(note).toContain("Could not delegate to @docs: No eligible model for Writer.");
    expect(note).toContain("Delegated to @reviewer (task r1)");
  });

  it("never fails the accepted message", async () => {
    const t = setup();
    t.library.mockRejectedValue(new Error("Busy"));
    vi.spyOn(console, "warn").mockImplementationOnce(() => {});
    expect(await t.crews({ id: "m", text: "/crew:docs Go" }, session)).toContain("Busy");
    expect(await t.crews({ id: "m", text: "See @App.tsx" }, session)).toBe("");
  });
});

describe("a message sent again after its turn failed", () => {
  const text = "Ask @reviewer";
  const first = async (id = "m1") => {
    const t = setup([user(id, text)]);
    await t.crews({ id, text }, session);
    return t.started[0]!.requestId;
  };
  const again = async (blocks: Block[], message = text) => {
    const t = setup([...blocks, user("m9", message)]);
    await t.crews({ id: "m9", text: message }, session);
    return t.started.map(({ requestId }) => requestId);
  };

  it.each<[string, Block]>([
    ["failed", failure],
    ["was stopped", { id: "stop", role: "system", text: "Stopped by you." }],
    [
      "was interrupted",
      { id: "cut", role: "system", notice: "interrupt", text: "Interrupted" } as Block,
    ],
  ])("reuses the first start when that turn %s", async (_, end) => {
    expect(await again([user("m1", text), end])).toEqual([await first()]);
  });

  it("follows a chain of retries and the id of a queued row", async () => {
    const chain = [user("m1", text), failure, user("m2", text), failure];
    expect(await again(chain)).toEqual([await first()]);
    expect(await again([user("queue-drain:chat:row", text), failure])).toEqual([
      await first("row"),
    ]);
  });

  it("reuses the starts of a run and its steers, which a retry joins", async () => {
    const steer = user("s1", "Also @crews:docs", { continuationOf: "m1" });
    const ids = await again([user("m1", text), steer, failure], `${text}\n\n${steer.text}`);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(await first());
  });

  it.each<[string, Block[]]>([
    ["the turn finished", [user("m1", text), { id: "a", role: "assistant", text: "Done" }]],
    [
      "the turn recovered",
      [user("m1", text), failure, { id: "a", role: "assistant", text: "Done" }],
    ],
    ["the text differs", [user("m1", `${text} now`), failure]],
    [
      "another agent wrote it",
      [
        user("m1", text, { author: { kind: "conversation", id: "x", name: "Other" } as never }),
        failure,
      ],
    ],
  ])("starts new work when %s", async (_, blocks) => {
    expect(await again(blocks)).not.toEqual([await first()]);
  });
});
