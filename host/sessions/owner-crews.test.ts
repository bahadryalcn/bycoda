import { describe, expect, it, vi } from "vitest";
import type { CrewDefinition, SavedCrewAgent } from "../../src/features/crews/public/handles";
import { withChatCitations } from "../../src/features/sessions/model/chatCitation";
import { attachmentTokens } from "../../src/features/sessions/model/attachmentTokens";
import { joinMessages } from "../../src/features/sessions/model/composerReturn";
import type { Attachment, Block } from "../../src/features/sessions/model/session";
import { PROJECTLESS_PROJECT_ID } from "../../src/shared/model/host-contracts/projectless-sessions";
import { CrewRequestConflictError } from "../crews/crew-request-conflict";
import { createOwnerCrews, type CrewStart } from "./owner-crews";

const agent = { id: "agent-1", name: "Reviewer", handle: "reviewer" } as SavedCrewAgent;
const crew = (id: string, name: string) =>
  ({ id, name, agents: [agent] }) as unknown as CrewDefinition;
const session = { id: "chat", projectId: "project", cwd: "/shop", isCurrent: () => true };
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
  const files = vi.fn(async (_cwd: string): Promise<string[]> => ["src/App.tsx"]);
  const crews = createOwnerCrews({ library, blocks: async () => blocks, files, delegate, notify });
  return { crews, started, delegate, library, files, notify };
}

describe("/crew", () => {
  it("passes only the named message's uploaded files to the crew without local paths", async () => {
    const text = "/crew:docs Check the screenshot";
    const file = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      kind: "image" as const,
      size: 1,
      name: "ui.png",
      mimeType: "image/png",
    };
    const t = setup([
      user("command", text, { ownerMessageId: "m", attachments: [{ ...file, path: "/local" }] }),
    ]);
    await t.crews({ id: "m", text }, session);
    expect(t.delegate.mock.calls[0]?.[1]).toEqual(expect.objectContaining({ attachments: [file] }));
  });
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
    const projectless = { ...session, projectId: PROJECTLESS_PROJECT_ID };
    expect(await t.crews({ id: "m", text: "/crew:docs Go" }, projectless)).toContain("has none");
    expect(await t.crews({ id: "m", text: "Ask @someone" }, projectless)).toBe("");
  });
});

describe("names that are also files", () => {
  it("starts nothing for a bare name of a listed folder, and tells the owner and the agent", async () => {
    const text = "Update @docs";
    const t = setup([user("m", text)]);
    t.files.mockResolvedValue(["docs/intro.md"]);
    expect(await t.crews({ id: "m", text }, session)).toContain("also a file or folder");
    expect(t.files).toHaveBeenCalledExactlyOnceWith("/shop");
    expect(t.notify).toHaveBeenCalledExactlyOnceWith(
      "chat",
      expect.stringContaining("@crews:docs"),
    );
    expect(t.delegate).not.toHaveBeenCalled();
  });

  it("starts only the clear form when the files cannot be listed", async () => {
    vi.spyOn(console, "warn").mockImplementationOnce(() => {});
    const text = "Ask @reviewer and @crews:docs";
    const t = setup([user("m", text)]);
    t.files.mockRejectedValue(new Error("The file list is not complete"));
    expect(await t.crews({ id: "m", text }, session)).toContain("could not be compared");
    expect(t.started.map(({ target }) => target)).toEqual(["crew-2"]);
  });

  it("does not list the files when only clear forms are used", async () => {
    const text = "/crew:docs Go with @crews:release-team and @App.tsx";
    const t = setup([user("m", text)]);
    await t.crews({ id: "m", text }, session);
    expect(t.files).not.toHaveBeenCalled();
    expect(t.started.map(({ prompt }) => prompt)).toEqual(
      Array(2).fill("Go with @crews:release-team and @App.tsx"),
    );
  });
});

describe("Stop", () => {
  const text = "Ask @reviewer and @release-team";

  it("starts nothing when it comes while the files are listed", async () => {
    const t = setup([user("m", text)]);
    let current = true;
    t.files.mockImplementation(async () => {
      current = false;
      return [];
    });
    await t.crews({ id: "m", text }, { ...session, isCurrent: () => current });
    expect(t.files).toHaveBeenCalledOnce();
    expect(t.delegate).not.toHaveBeenCalled();
  });

  it("waits until work may change the folder, and only when the message starts some", async () => {
    const t = setup([user("m", text)]);
    let release!: () => void;
    const beforeWork = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
    const started = t.crews({ id: "m", text }, { ...session, beforeWork });
    await vi.waitFor(() => expect(beforeWork).toHaveBeenCalledOnce());
    expect(t.delegate).not.toHaveBeenCalled();
    release();
    await started;
    expect(t.delegate).toHaveBeenCalledTimes(2);

    const stopped = setup([user("m", text)]);
    const refuse = async () => Promise.reject(new Error("Turn cancelled"));
    expect(await stopped.crews({ id: "m", text }, { ...session, beforeWork: refuse })).toBe("");
    expect(stopped.delegate).not.toHaveBeenCalled();

    beforeWork.mockClear();
    await t.crews({ id: "m", text: "See @App.tsx" }, { ...session, beforeWork });
    expect(beforeWork).not.toHaveBeenCalled();
  });

  it("starts no further target when it comes between two", async () => {
    const t = setup([user("m", text)]);
    let current = true;
    t.delegate.mockImplementationOnce(async () => {
      current = false;
      return { id: "r1" };
    });
    const note = await t.crews({ id: "m", text }, { ...session, isCurrent: () => current });
    expect(t.delegate).toHaveBeenCalledOnce();
    expect(note).toContain("@reviewer (task r1)");
  });
});

describe("the outcome", () => {
  it("says that an edited row's new text did not reach a crew its first text started", async () => {
    const t = setup();
    const inputs = new Map<string, string>();
    t.delegate.mockImplementation(async (_target, { prompt, requestId }) => {
      if ((inputs.get(requestId) ?? prompt) !== prompt)
        throw new CrewRequestConflictError("Run request ID was reused with different input");
      inputs.set(requestId, prompt);
      return { id: "r1" };
    });
    // The steer was not delivered. The row keeps its id when the owner edits it, and is drained.
    await t.crews({ id: "row", text: "/crew:docs Old" }, session);
    const note = await t.crews({ id: "row", text: "/crew:docs New" }, session);
    expect([...inputs.values()]).toEqual(["Old"]);
    expect(note).toContain("Docs did not get the new text");
    expect(t.notify).toHaveBeenLastCalledWith("chat", expect.stringContaining("new message"));
  });

  it("gives advice that works after that turn was stopped", async () => {
    const blocks = [user("sent-by-hand", "/crew:docs New", { ownerMessageId: "row" })];
    const t = setup(blocks);
    const inputs = new Map<string, string>();
    t.delegate.mockImplementation(async (_target, { prompt, requestId }) => {
      if ((inputs.get(requestId) ?? prompt) !== prompt)
        throw new CrewRequestConflictError("Run request ID was reused with different input");
      inputs.set(requestId, prompt);
      return { id: "r1" };
    });
    const old = setup([user("row", "/crew:docs Old")]);
    await old.crews({ id: "row", text: "/crew:docs Old" }, session);
    inputs.set(old.started[0]!.requestId, "Old");

    const advice = "send a new message and change the wording";
    expect(await t.crews({ id: "row", text: "/crew:docs New" }, session)).toContain(advice);
    const stop: Block = { id: "stop", role: "system", text: "Stopped by you." };
    // The same text is a retry of the stopped message, so it meets the same work.
    blocks.push(stop, user("m2", "/crew:docs New"));
    expect(await t.crews({ id: "m2", text: "/crew:docs New" }, session)).toContain(advice);
    expect([...inputs.values()]).toEqual(["Old"]);
    blocks.push({ ...stop, id: "stop-2" }, user("m3", "/crew:docs New, please"));
    await t.crews({ id: "m3", text: "/crew:docs New, please" }, session);
    expect([...inputs.values()]).toEqual(["Old", "New, please"]);
  });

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
  /** `given` is the crew step's text. With Operator on, the block also has the command. */
  const again = async (blocks: Block[], message = text, given = message) => {
    const t = setup([...blocks, user("m9", message)]);
    await t.crews({ id: "m9", text: given }, session);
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

  it("says how to start new work when only a quote changed", async () => {
    const quoted = withChatCitations(text, [
      {
        version: 1,
        id: "quote",
        sessionId: "chat",
        blockId: "block",
        text: "A new quote",
        sourceText: "A new quote",
        occurrence: 0,
        comment: "",
      } as never,
    ]);
    const t = setup([user("m1", text), failure, user("m2", quoted)]);
    const note = await t.crews({ id: "m2", text: quoted }, session);
    expect(t.started.map(({ requestId }) => requestId)).toEqual([await first()]);
    const advice = "To start new work, send a new message and change the wording.";
    expect(note).toContain(advice);
    expect(t.notify).toHaveBeenCalledWith("chat", expect.stringContaining(advice));
  });

  it("starts nothing for a name that moved into indented code", async () => {
    const clear = "@crews:docs";
    expect(await again([user("m1", clear), failure], `    ${clear}`)).toEqual([]);
  });

  describe("with Operator", () => {
    const also = "Also @crews:docs";

    it.each(["/operator", "/mono", "/bycoda"])("finds the first start after %s", async (name) => {
      const typed = `${name} ${text}`;
      const blocks = [user("m1", typed), failure, user("m2", typed), failure];
      expect(await again(blocks, `/operator ${text}`, text)).toEqual([await first()]);
    });

    it("finds them through steers and renumbered files, with the same requests", async () => {
      const file = (id: string) =>
        ({
          id: id.repeat(8) + "-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          name: `${id}.png`,
          mimeType: "image/png",
          kind: "image",
          size: 1,
        }) as Attachment;
      const [one, two] = attachmentTokens([file("a"), file("b")]);
      const request = `${text} with ${one}`;
      const steer = user("s1", `${also} with ${one}`, {
        continuationOf: "m2",
        attachments: [file("b")],
      });
      const prompt = (id: string, extra: Partial<Block> = {}) =>
        user(id, `/operator ${request}`, { attachments: [file("a")], ...extra });
      const run = [
        prompt("sent-by-hand", { ownerMessageId: "row" }),
        failure,
        prompt("m2"),
        steer,
        failure,
      ];
      const expected = [
        { prompt: request, id: "row" },
        { prompt: steer.text, id: "s1" },
      ];
      const ids = await Promise.all(
        expected.map(async ({ id, prompt: sent }) => {
          const t = setup([user(id, sent)]);
          await t.crews({ id, text: sent }, session);
          return t.started[0]!.requestId;
        }),
      );
      // The desktop renumbers the steer's file; the phone does not.
      for (const joined of [`${request}\n\n${also} with ${two}`, `${request}\n\n${steer.text}`]) {
        const t = setup([...run, user("m3", `/operator ${joined}`)]);
        await t.crews({ id: "m3", text: joined }, session);
        expect(t.started.map(({ prompt: sent }) => sent)).toEqual(
          expected.map(({ prompt: sent }) => sent),
        );
        expect(t.started.map(({ requestId }) => requestId)).toEqual(ids);
      }
    });
  });

  it("follows a chain of retries and the id of a queued row", async () => {
    const chain = [user("m1", text), failure, user("m2", text), failure];
    expect(await again(chain)).toEqual([await first()]);
    const sent = user("sent-by-hand", text, { ownerMessageId: "row" });
    expect(await again([sent, failure])).toEqual([await first("row")]);
    // Also through a second retry.
    expect(await again([sent, failure, user("m2", text), failure])).toEqual([await first("row")]);
  });

  it("reuses the starts of a run and its steers, which a retry joins", async () => {
    const steer = user("s1", "Also @crews:docs", { continuationOf: "m1" });
    const ids = await again([user("m1", text), steer, failure], `${text}\n\n${steer.text}`);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(await first());
  });

  describe("after retries, steers and queued rows in any order", () => {
    const also = "Also @crews:docs";
    const more = "Then @crews:release-team";
    const steer = (id: string, owner: string, message = also, extra: Partial<Block> = {}) =>
      user(id, message, { continuationOf: owner, ...extra });
    const requestOf = async (id: string, message: string) => {
      const t = setup([user(id, message)]);
      await t.crews({ id, text: message }, session);
      return t.started[0]!.requestId;
    };
    const interrupted = {
      id: "cut",
      role: "system",
      notice: "interrupt",
      text: "Interrupted",
    } as Block;
    const row = user("sent-by-hand", text, { ownerMessageId: "row" });

    it.each<[string, string, Block]>([
      ["a sent message", "m1", user("m1", text)],
      ["a queued row", "row", row],
    ])("finds the first start of %s when its retry was steered", async (_, id, prompt) => {
      const blocks = [prompt, failure, user("m2", text), steer("s1", "m2"), failure];
      const expected = [await requestOf(id, text), await requestOf("s1", also)];
      expect(await again(blocks, `${text}\n\n${also}`)).toEqual(expected);
      // Retry the joined message, steer it too, and retry that.
      const longer = [
        ...blocks,
        user("m3", `${text}\n\n${also}`),
        failure,
        user("m4", `${text}\n\n${also}`),
        steer("s2", "m4", more),
        failure,
      ];
      expect(await again(longer, `${text}\n\n${also}\n\n${more}`)).toEqual([
        ...expected,
        await requestOf("s2", more),
      ]);
    });

    it("finds them in the chat as it is read after a Host restart", async () => {
      // JSON stands in for the store: no start is kept in memory between the messages.
      const blocks: Block[] = JSON.parse(
        JSON.stringify([
          row,
          interrupted,
          user("m2", text),
          steer("s1", "m2"),
          interrupted,
          user("m3", `${text}\n\n${also}`),
          interrupted,
        ]),
      );
      expect(await again(blocks, `${text}\n\n${also}`)).toEqual([
        await requestOf("row", text),
        await requestOf("s1", also),
      ]);
    });

    it("finds the first start when a steer of the retry may not have been delivered", async () => {
      const uncertain = steer("s1", "m2", also, { draft: true, followUpDelivery: "uncertain" });
      const blocks = [user("m1", text), failure, user("m2", text), uncertain, interrupted];
      expect(await again(blocks)).toEqual([await first()]);
      // Its row keeps its id when it is sent on its own later.
      const sent = user("drained", also, { ownerMessageId: "s1" });
      expect(await again([...blocks.slice(0, 3), failure, sent, failure], also)).toEqual([
        await requestOf("s1", also),
      ]);
    });

    it("finds them when Retry numbers a steer's file again, and when the phone does not", async () => {
      const file = (id: string) =>
        ({
          id: id.repeat(8) + "-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          name: `${id}.png`,
          mimeType: "image/png",
          kind: "image",
          size: 1,
        }) as Attachment;
      const [one, two] = attachmentTokens([file("a"), file("b")]);
      const prompt = `${text} with ${one}`;
      const added = `${also} with ${one}`;
      const run = [
        user("m1", prompt, { attachments: [file("a")] }),
        steer("s1", "m1", added, { attachments: [file("b")] }),
      ];
      const { text: joined } = joinMessages(
        run.map((block) => ({ text: block.text, attachments: block.attachments! })),
      );
      expect(joined).toBe(`${prompt}\n\n${also} with ${two}`);
      const expected = [await requestOf("m1", prompt), await requestOf("s1", added)];
      expect(await again([...run, failure], joined)).toEqual(expected);
      expect(await again([...run, failure], `${prompt}\n\n${added}`)).toEqual(expected);
    });

    it("finds them when a steer starts with indented code", async () => {
      const code = `    npm test\n\n${also}`;
      const run = [user("m1", text), steer("s1", "m1", code), failure];
      expect(await again(run, `${text}\n\n${code}`)).toEqual([
        await first(),
        await requestOf("s1", code),
      ]);
    });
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
