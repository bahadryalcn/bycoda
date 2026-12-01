import { describe, expect, it, vi } from "vitest";
import { t } from "../../../shared/i18n/core";
import {
  canEditLastTurn,
  createEditedResendAttempt,
  createEditedResendCoordinator,
  lastEditableTurnStartIndex,
  lastTurnRecall,
  lastUserTurnStartIndex,
  prepareEditedResend,
  replaceEditedResend,
  sentCardNames,
  truncateBeforeLastEditableTurn,
  truncateBeforeLastUserTurn,
  userBlockRecall,
} from "./editLastTurn";
import { newSession, type Attachment, type Block } from "./session";

function chat(blocks: Block[]) {
  return { ...newSession("pi", "/tmp"), blocks };
}

describe("editLastTurn", () => {
  it("blocks editing CI repair requests whose context is absent from the composer", () => {
    const session = chat([
      {
        id: "repair",
        role: "user",
        text: "Fix 1 failed CI check for acme/web PR #42.",
        ciContext: "Checked commit: abc123\nRun tests: expected 200, received 500",
      },
      { id: "reply", role: "assistant", text: "Fixed the failing check." },
    ]);

    expect(canEditLastTurn(session)).toBe(false);
    expect(prepareEditedResend(session)).toBeNull();
  });

  it("finds the latest user turn", () => {
    const blocks: Block[] = [
      { id: "u1", role: "user", text: "first" },
      { id: "a1", role: "assistant", text: "ok" },
      { id: "u2", role: "user", text: "second" },
      { id: "a2", role: "assistant", text: "done" },
    ];
    expect(lastUserTurnStartIndex(blocks)).toBe(2);
    expect(truncateBeforeLastUserTurn(blocks).map((block) => block.id)).toEqual(["u1", "a1"]);
  });

  it("ignores draft user blocks when selecting the editable turn", () => {
    const blocks: Block[] = [
      { id: "submitted", role: "user", text: "keep this" },
      { id: "reply", role: "assistant", text: "answer" },
      { id: "draft", role: "user", text: "saved draft", draft: true },
    ];
    const session = chat(blocks);

    expect(lastUserTurnStartIndex(blocks)).toBe(0);
    expect(lastTurnRecall(session)).toEqual({
      text: "keep this",
      attachments: [],
    });
    expect(canEditLastTurn(session)).toBe(true);
  });

  it("ignores internal user turns when selecting the editable turn", () => {
    const blocks: Block[] = [
      { id: "visible", role: "user", text: "keep this" },
      { id: "reply", role: "assistant", text: "answer" },
      {
        id: "internal",
        role: "user",
        text: "hidden orchestration prompt",
        internal: true,
      },
    ];
    const session = chat(blocks);

    expect(lastUserTurnStartIndex(blocks)).toBe(0);
    expect(truncateBeforeLastUserTurn(blocks)).toEqual([]);
    expect(lastTurnRecall(session)).toEqual({
      text: "keep this",
      attachments: [],
    });
    expect(canEditLastTurn(session)).toBe(true);
  });

  it("recalls the last user message", () => {
    const session = chat([
      { id: "u1", role: "user", text: "hello" },
      { id: "a1", role: "assistant", text: "hi" },
    ]);
    expect(lastTurnRecall(session)).toEqual({
      text: "hello",
      attachments: [],
    });
  });

  it.each<[string, Partial<Block>]>([
    ["Opening hours", { noteCard: { id: "n", slug: "hours", title: "Opening hours" } }],
    [
      "#12 Fix the cart",
      {
        inboxCard: {
          provider: "github",
          kind: "issue",
          identifier: "#12",
          title: "Fix the cart",
          url: "https://example.com/12",
          source: "acme/shop",
          labels: [],
          prompt: "Details",
        },
      },
    ],
    ["Second opinion", { secondOpinion: { from: "claude", to: "codex" } }],
    ["Handoff", { secondOpinion: { from: "claude", to: "codex", kind: "handoff" } }],
    ["CI context", { ciContext: "Run tests: failed" }],
  ])("does not offer to edit the last message without its card: %s", (name, card) => {
    const block: Block = { id: "u1", role: "user", text: "hello", ...card };
    expect(sentCardNames(block, t)).toEqual([name]);
    expect(lastTurnRecall(chat([block]))).toBeNull();
    expect(canEditLastTurn(chat([block]))).toBe(false);
  });

  it("recalls the text with its tokens and the attachments in their original order", () => {
    const attachments = [
      { id: "a", name: "one.png", mimeType: "image/png", kind: "image", size: 1 },
      { id: "b", name: "two.png", mimeType: "image/png", kind: "image", size: 1 },
    ] as const;
    const session = chat([
      {
        id: "u1",
        role: "user",
        text: "[image2] is wrong, [image1] is right",
        attachments: [...attachments],
      },
      { id: "a1", role: "assistant", text: "hi" },
    ]);
    const recall = lastTurnRecall(session)!;
    expect(recall.text).toBe("[image2] is wrong, [image1] is right");
    expect(recall.attachments.map((file) => file.id)).toEqual(["a", "b"]);
  });

  it("restores /operator when editing an activation turn", () => {
    const session = chat([
      { id: "u1", role: "user", text: "list notes", bycoda: true },
      { id: "a1", role: "assistant", text: "Here they are." },
    ]);
    expect(lastTurnRecall(session)?.text).toBe("/operator list notes");
  });

  it("takes a saved draft back as composer input with its files", () => {
    const image = { id: "img", name: "image.png", mime: "image/png", size: 92_000 } as Attachment;
    expect(
      userBlockRecall({
        id: "d",
        role: "user",
        text: "[image1]",
        attachments: [image],
        draft: true,
      }),
    ).toEqual({ text: "[image1]", attachments: [image] });
    expect(userBlockRecall({ id: "e", role: "user", text: "  ", draft: true })).toBeNull();
  });

  it("allows edit on idle pi sessions without queued follow-ups", () => {
    const session = chat([
      { id: "u1", role: "user", text: "hello" },
      { id: "a1", role: "assistant", text: "hi" },
    ]);
    expect(canEditLastTurn(session)).toBe(true);
  });

  it("rewinds the whole Codex turn when the last message was steered", () => {
    const session = {
      ...newSession("codex", "/tmp"),
      blocks: [
        { id: "u1", role: "user" as const, text: "first", providerTurnId: "t1" },
        { id: "a1", role: "assistant" as const, text: "done" },
        { id: "u2", role: "user" as const, text: "second", providerTurnId: "t2" },
        { id: "a2", role: "assistant" as const, text: "working" },
        {
          id: "u3",
          role: "user" as const,
          text: "focus on tests",
          providerTurnId: "t2",
        },
        { id: "a3", role: "assistant" as const, text: "updated" },
      ],
    };

    expect(lastEditableTurnStartIndex(session)).toBe(2);
    expect(truncateBeforeLastEditableTurn(session).map((block) => block.id)).toEqual(["u1", "a1"]);
    expect(prepareEditedResend(session)).toMatchObject({
      providerTurnId: "t2",
      blocks: [{ id: "u1" }, { id: "a1" }],
    });
    expect(replaceEditedResend(session).blocks.map((block) => block.id)).toEqual(["u1", "a1"]);
  });

  it("restores edit mode when the provider never rewound", () => {
    const session = chat([
      { id: "u1", role: "user", text: "hello" },
      { id: "a1", role: "assistant", text: "hi" },
    ]);
    const rejected = vi.fn();
    const attempt = createEditedResendAttempt(session, rejected)!;

    expect(attempt.recoverAfterFailure(session)).toBe(session);
    attempt.reject();
    attempt.reject();

    expect(rejected).toHaveBeenCalledOnce();
    expect(rejected).toHaveBeenCalledWith({ providerRewound: false });
  });

  it("keeps provider and local history rewound when replacement is rejected", () => {
    const session = chat([
      { id: "u1", role: "user", text: "first" },
      { id: "a1", role: "assistant", text: "done" },
      { id: "u2", role: "user", text: "replace me" },
      { id: "a2", role: "assistant", text: "old answer" },
    ]);
    const rejected = vi.fn();
    const attempt = createEditedResendAttempt(session, rejected)!;

    attempt.markProviderRewound();
    const recovered = attempt.recoverAfterFailure(session);
    attempt.reject();

    expect(recovered.blocks.map((block) => block.id)).toEqual(["u1", "a1"]);
    expect(rejected).toHaveBeenCalledWith({ providerRewound: true });
  });

  it("does not reject or roll back a replacement accepted by the provider", () => {
    const session = chat([
      { id: "u1", role: "user", text: "hello" },
      { id: "a1", role: "assistant", text: "hi" },
    ]);
    const rejected = vi.fn();
    const attempt = createEditedResendAttempt(session, rejected)!;

    attempt.markProviderRewound();
    attempt.markAccepted();
    attempt.reject();

    expect(attempt.isAccepted()).toBe(true);
    expect(attempt.recoverAfterFailure(session)).toBe(session);
    expect(rejected).not.toHaveBeenCalled();
  });

  it("coordinates only one rewind per session", () => {
    const coordinator = createEditedResendCoordinator();

    const token = coordinator.start("one")!;
    expect(token).toBeTypeOf("symbol");
    expect(coordinator.isActive("one")).toBe(true);
    expect(coordinator.start("one")).toBeUndefined();
    expect(coordinator.start("two")).toBeTypeOf("symbol");
    coordinator.finish("one", Symbol("other"));
    expect(coordinator.isActive("one")).toBe(true);
    coordinator.finish("one", token);
    expect(coordinator.isActive("one")).toBe(false);
    expect(coordinator.start("one")).toBeTypeOf("symbol");
  });

  it("allows edit on idle OpenCode sessions", () => {
    const session = {
      ...chat([
        { id: "u1", role: "user", text: "hello" },
        { id: "a1", role: "assistant", text: "hi" },
      ]),
      harness: "opencode" as const,
    };
    expect(canEditLastTurn(session)).toBe(true);
  });

  it("blocks edit of a message with an inbox item, which the edit would lose", () => {
    const user = { id: "u1", role: "user" as const, text: "hello" };
    const session = (block: Block) => ({ ...chat([block]), harness: "opencode" as const });
    expect(canEditLastTurn(session(user))).toBe(true);
    expect(canEditLastTurn(session(Object.assign({ ...user }, { inboxCard: {} }) as Block))).toBe(
      false,
    );
  });

  it("blocks edit while busy, queued, or on unsupported harnesses", () => {
    const base = chat([
      { id: "u1", role: "user", text: "hello" },
      { id: "a1", role: "assistant", text: "hi" },
    ]);
    expect(canEditLastTurn({ ...base, busy: true })).toBe(false);
    expect(
      canEditLastTurn({
        ...base,
        queuedMessages: [{ id: "q1", text: "next", attachments: [] }],
      }),
    ).toBe(false);
    expect(canEditLastTurn({ ...chat([]), harness: "claude" })).toBe(false);
  });

  it("is not blocked by a subagent result that only waits", () => {
    const report = {
      id: "n",
      text: "Done",
      attachments: [],
      author: {
        kind: "delegation" as const,
        runId: "r",
        title: "Child",
        reason: "completion" as const,
      },
    };
    const base = chat([{ id: "u1", role: "user", text: "hello" }]);
    expect(canEditLastTurn({ ...base, queuedMessages: [report] })).toBe(true);
    expect(
      canEditLastTurn({ ...base, queuedMessages: [{ ...report, deliveryUnknown: true }] }),
    ).toBe(false);
  });

  it("never recalls text that an agent wrote", () => {
    const block: Block = { id: "u1", role: "user", text: "/epic Plan the shop" };
    expect(lastTurnRecall(chat([block]))?.text).toBe("/epic Plan the shop");
    expect(lastTurnRecall(chat([{ ...block, agentText: true }]))).toBeNull();
    expect(canEditLastTurn(chat([block]))).toBe(true);
    expect(canEditLastTurn(chat([{ ...block, agentText: true }]))).toBe(false);
    expect(
      lastTurnRecall(
        chat([
          { ...block, author: { kind: "task", id: "t", name: "Shop task", reason: "kickoff" } },
        ]),
      ),
    ).toBeNull();
  });
});
