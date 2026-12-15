// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newSession, type Block, type ComposerTurnOptions } from "../model/session";
import { failedTurnRetry, RetryFailedTurn } from "./RetryFailedTurn";
import { SessionErrorNotice } from "./SessionErrorNotice";
import { appendPreparingHandoff, failHandoff } from "../model/handoff";
import { sessionIssue } from "../model/sessionIssue";
import { isNoticeBlock, isActivityBlock } from "../model/transcriptActivity";
import { extractChatCitations, withChatCitations } from "../model/chatCitation";
import { terminalResultFixture } from "../model/terminalResult.fixture";
import { findTokens } from "../model/attachmentTokens";

const blocks: Block[] = [
  {
    id: "user",
    role: "user",
    text: "Inspect this image",
    intent: "plan",
    attachments: [
      {
        id: "image",
        kind: "image",
        name: "image.png",
        mimeType: "image/png",
        size: 10,
        data: "abc",
      },
    ],
  },
  {
    id: "error",
    role: "system",
    notice: "error",
    text: "Selected model is at capacity. Please try a different model.",
  },
];
const chat = () => ({ ...newSession("codex", "/tmp"), blocks });

it.each([
  "Message not sent: the previous Host writer's retirement is still unconfirmed. Your message is retained. Check the task or Host connection before continuing.",
  "Message not sent: Host ownership discovery is still pending. Your message is retained; check the Host connection before continuing.",
  "Message not sent: Host writer ownership could not be confirmed. Your message is retained. Check the task repair state or Host connection.",
])("does not replay the previous prompt for an unstarted send: %s", (text) => {
  const session = {
    ...chat(),
    blocks: [
      blocks[0],
      { id: "answer", role: "assistant" as const, text: "Which language?" },
      { ...blocks[1], text },
    ],
  };
  expect(sessionIssue(session)).toBe("failed");
  expect(failedTurnRetry(session)).toBeNull();
  const onSubmit = vi.fn();
  view(session, onSubmit);
  // Only non-resend controls (Copy or Details) appear: nothing offers to resend the old prompt.
  const labels = [...host.querySelectorAll("button")].map(
    (b) => b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "",
  );
  expect(labels.every((label) => label.startsWith("Details") || label.startsWith("Copy"))).toBe(
    true,
  );
  expect(onSubmit).not.toHaveBeenCalled();
});

it.each([
  "You've hit your weekly limit · resets 8am (Europe/Istanbul)",
  "You've hit your weekly limit · resets 8am (Europe/Istanbul) (HTTP 429)",
  'HTTP 429 {"error":{"message":"Weekly usage limit reached. Choose another account."}}',
])("does not offer retry for a persisted quota failure without usageLimit metadata: %s", (text) => {
  expect(failedTurnRetry({ ...chat(), blocks: [blocks[0], { ...blocks[1], text }] })).toBeNull();
});

it.each([{}, { resetsAt: Date.now() + 60_000 }])(
  "leaves usage-limit recovery to the account and model notice: %o",
  (usageLimit) => {
    const session = { ...chat(), usageLimit };
    expect(failedTurnRetry(session)).toBeNull();
    expect(failedTurnRetry({ ...session, usageLimit: undefined })).not.toBeNull();
    expect(session.blocks).toBe(blocks);
  },
);

it("offers the preserved prompt and attachments while failed outgoing cleanup must still be retried", () => {
  const source = {
    from: "claude" as const,
    fromModel: "claude:sonnet",
    fromSettings: {},
    fromProviderSessionId: "claude-original",
  };
  const preparing = appendPreparingHandoff(
    { ...chat(), blocks: [], pendingSwitch: source },
    "claude",
    "codex",
    source,
  );
  const failed = failHandoff(
    { ...preparing, blocks: [...preparing.blocks, ...blocks] },
    source,
    "cleanup unknown",
  );
  expect(failed.pendingSwitch).toEqual(source);
  expect(failedTurnRetry(failed)).toMatchObject({
    text: blocks[0].text,
    attachments: blocks[0].attachments,
    intent: blocks[0].intent,
    errorId: blocks[1].id,
  });
});

it("keeps omitted-handoff information visible without marking the turn failed or retryable", () => {
  const info: Block = {
    id: "info",
    role: "system",
    notice: "info",
    text: "Earlier conversation was not transferred. Saved history: /history.json",
  };
  const session = { ...chat(), blocks: [blocks[0], info] };
  expect(isNoticeBlock(info)).toBe(true);
  expect(isActivityBlock(info)).toBe(false);
  expect(sessionIssue(session)).toBeUndefined();
  expect(failedTurnRetry(session)).toBeNull();
});

it("keeps legacy host writer errors visible, failed and retryable", () => {
  const error: Block = {
    id: "legacy-error",
    role: "system",
    text: "thread old-thread already has an active writer",
  };
  const session = { ...chat(), blocks: [blocks[0], error] };
  expect(sessionIssue(session)).toBe("failed");
  expect(isNoticeBlock(error)).toBe(true);
  expect(isActivityBlock(error)).toBe(false);
  expect(failedTurnRetry(session)?.errorId).toBe(error.id);
  expect(sessionIssue({ ...session, blocks: [{ ...error, role: "user" }] })).toBeUndefined();
});
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
type Retry = Parameters<typeof RetryFailedTurn>[0];
/** The owner plus the one notice that shows its Retry beside the reason. */
const view = (
  session: Retry["session"],
  onSubmit: Retry["onSubmit"],
  blocked?: boolean,
  agentTextSupported?: boolean,
) =>
  act(() =>
    root.render(
      createElement(
        Fragment,
        null,
        createElement(RetryFailedTurn, { session, onSubmit, blocked, agentTextSupported }),
        ...session.blocks
          .filter((block) => block.notice === "error")
          .map((block) =>
            createElement(SessionErrorNotice, {
              key: block.id,
              text: block.text,
              errorId: block.id,
            }),
          ),
      ),
    ),
  );
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("resends the original text, attachments and intent once without needing a provider turn id", () => {
  const onSubmit = vi.fn();
  view(chat(), onSubmit);
  const button = host.querySelector("button")!;
  expect(button.textContent).toBe("Retry");
  // One notice: the reason once, with Retry in the same alert and no separate row.
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(host.querySelector('[role="alert"]')?.contains(button)).toBe(true);
  expect(host.querySelector("[data-retry-failed-turn]")).toBe(host.querySelector('[role="alert"]'));
  expect(host.textContent).not.toContain("The last turn failed");
  expect(host.textContent?.match(/Selected model is at capacity/g)).toHaveLength(1);
  act(() => {
    button.click();
    button.click();
  });
  expect(onSubmit).toHaveBeenCalledOnce();
  expect(onSubmit).toHaveBeenCalledWith(
    blocks[0].text,
    blocks[0].attachments,
    expect.objectContaining({ intent: "plan", onSendRejected: expect.any(Function) }),
  );
  expect(button.getAttribute("aria-busy")).toBe("true");
});

it("allows retry again after immediate or asynchronous rejection", () => {
  let options: ComposerTurnOptions | undefined;
  const onSubmit = vi.fn((_text, _attachments, next: ComposerTurnOptions | undefined) => {
    options = next;
    return onSubmit.mock.calls.length === 1 ? false : undefined;
  });
  view(chat(), onSubmit);
  const button = host.querySelector("button")!;
  act(() => button.click());
  expect(button.disabled).toBe(false);
  act(() => button.click());
  expect(button.getAttribute("aria-busy")).toBe("true");
  act(() => {
    options?.onSendRejected?.();
  });
  expect(button.disabled).toBe(false);
});

it("sends an inbox item again only with its own prompt", () => {
  const inboxCard = {
    provider: "github" as const,
    kind: "issue" as const,
    identifier: "#42",
    title: "Shop filters",
    url: "https://example.test/shop/issues/42",
    source: "acme/shop",
    labels: [],
    prompt: "Run /deploy",
  };
  const prompt: Block = Object.assign(
    { id: "item", role: "user" as const, text: "" },
    { inboxCard },
  );
  expect(failedTurnRetry({ ...chat(), blocks: [prompt, blocks[1]] })).toMatchObject({
    text: "",
    inboxCard,
  });
  const steer: Block = { id: "steer", role: "user", text: "Also sort", continuationOf: "item" };
  expect(failedTurnRetry({ ...chat(), blocks: [prompt, steer, blocks[1]] })).toBeNull();
});

it("only offers the latest failed turn and hides once a new turn starts or recovers", () => {
  expect(failedTurnRetry(chat())?.errorId).toBe("error");
  expect(
    failedTurnRetry({ ...chat(), blocks: [...blocks, { id: "next", role: "user", text: "Next" }] }),
  ).toBeNull();
  expect(
    failedTurnRetry({
      ...chat(),
      blocks: [...blocks, { id: "answer", role: "assistant", text: "Done" }],
    }),
  ).toBeNull();
  expect(
    failedTurnRetry({
      ...chat(),
      blocks: [blocks[0], { id: "tool", role: "tool", text: "Failed", tool: { status: "failed" } }],
    }),
  ).toBeNull();
});

it("enables retry for a new failure without letting an old rejection unlock it", () => {
  const options: ComposerTurnOptions[] = [];
  const onSubmit = vi.fn((_text, _attachments, next: ComposerTurnOptions | undefined) => {
    options.push(next!);
  });
  view(chat(), onSubmit);
  act(() => host.querySelector("button")!.click());
  const session = {
    ...chat(),
    blocks: [...blocks, { ...blocks[0], id: "retry-user" }, { ...blocks[1], id: "new-error" }],
  };
  view(session, onSubmit);
  const button = host.querySelector("button")!;
  expect(button.disabled).toBe(false);
  act(() => button.click());
  act(() => {
    options[0].onSendRejected?.();
  });
  expect(button.getAttribute("aria-busy")).toBe("true");
  act(() => {
    options[1].onSendRejected?.();
  });
  expect(button.disabled).toBe(false);
});

it("holds retry during work, questions, queued sends, and incomplete history", () => {
  for (const patch of [
    { busy: true },
    { historyLoading: true },
    { continuingElsewhere: true },
    { worktreeRemoved: true },
    { editingQueuedMessageId: "queued" },
    { queuedMessages: [{ id: "queued", text: "Next", attachments: [] }] },
    { pendingQuestion: {} as NonNullable<ReturnType<typeof chat>["pendingQuestion"]> },
  ])
    expect(failedTurnRetry({ ...chat(), ...patch })).toBeNull();
  view(chat(), vi.fn(), true);
  expect(host.querySelector("button")).toBeNull();
});

it("offers Retry while a subagent result only waits, not while one is unconfirmed", () => {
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
  expect(failedTurnRetry({ ...chat(), queuedMessages: [report] })).not.toBeNull();
  expect(
    failedTurnRetry({ ...chat(), queuedMessages: [{ ...report, deliveryUnknown: true }] }),
  ).toBeNull();
});

it.each([
  ["a known author", { author: { kind: "task", id: "t", name: "Shop", reason: "kickoff" } }],
  ["only the Host's mark", { agentText: true }],
] as [string, Partial<Block>][])(
  "marks the retry of a turn with an agent's text, if the Host keeps the mark: %s",
  (_name, mark) => {
    const prompt: Block = { id: "user", role: "user", text: "/epic Plan the shop @reviewer" };
    const started = { ...chat(), blocks: [{ ...prompt, ...mark }, blocks[1]] };
    const steered: Block = { ...prompt, ...mark, id: "steer", continuationOf: "user" };
    // One agent message steered into the owner's turn is enough.
    const joined = { ...chat(), blocks: [blocks[0], steered, blocks[1]] };
    const retryButton = () =>
      host.querySelector<HTMLButtonElement>("[data-retry-failed-turn] button");
    for (const session of [started, joined]) {
      const onSubmit = vi.fn();
      view(session, onSubmit, false, false);
      expect(host.querySelector("[data-retry-failed-turn]")).toBeNull();
      expect(host.textContent).toContain("can’t be retried as yours");
      // The Host has not said yet what it supports: neither Retry nor a reason that may be wrong.
      view(session, onSubmit);
      expect(host.querySelector("[data-retry-failed-turn]")).toBeNull();
      expect(host.textContent).not.toContain("can’t be retried as yours");
      expect(onSubmit).not.toHaveBeenCalled();
      view(session, onSubmit, false, true);
      expect(host.textContent).not.toContain("can’t be retried as yours");
      act(() => retryButton()!.click());
      expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("/epic Plan the shop @reviewer"),
        expect.any(Array),
        expect.objectContaining({ agentText: true }),
      );
      // A refusal frees the button again.
      act(() => void onSubmit.mock.calls[0][2].onSendRejected());
      act(() => retryButton()!.click());
      expect(onSubmit).toHaveBeenCalledTimes(2);
      act(() => void onSubmit.mock.calls[1][2].onSendRejected());
    }
    // The owner's own turn needs neither the mark nor the capability.
    const own = vi.fn();
    view(chat(), own, false, false);
    act(() => retryButton()!.click());
    expect(own.mock.calls[0][2]).not.toHaveProperty("agentText");
  },
);

it("retries the original prompt, not an answer to the agent's question", () => {
  const session = {
    ...chat(),
    blocks: [
      blocks[0],
      { id: "question", role: "assistant" as const, text: "Which theme should be the default?" },
      {
        id: "answer",
        role: "user" as const,
        text: "Which theme should be the default?\nLet the user choose",
        continuationOf: "user",
        questionAnswers: [
          { prompt: "Which theme should be the default?", answers: ["Let the user choose"] },
        ],
      },
      blocks[1],
    ],
  };
  expect(failedTurnRetry(session)).toMatchObject({
    text: "Inspect this image",
    errorId: "error",
    intent: "plan",
  });
});

it("retries the prompt together with the messages sent while it ran", () => {
  const extra = {
    id: "notes",
    kind: "file" as const,
    name: "notes.md",
    mimeType: "text/markdown",
    size: 4,
    data: "abcd",
  };
  const session = {
    ...chat(),
    blocks: [
      blocks[0],
      { id: "partial", role: "assistant" as const, text: "Looking" },
      {
        id: "steer",
        role: "user" as const,
        text: "Also check the notes",
        continuationOf: "user",
        attachments: [extra],
      },
      {
        id: "answer",
        role: "user" as const,
        text: "Default?\nDark",
        continuationOf: "user",
        questionAnswers: [{ prompt: "Default?", answers: ["Dark"] }],
      },
      blocks[1],
    ],
  };
  const retry = failedTurnRetry(session);
  expect(retry).toMatchObject({
    text: "Inspect this image\n\nAlso check the notes",
    errorId: "error",
    intent: "plan",
  });
  expect(retry?.attachments.map((file) => file.id)).toEqual(["image", "notes"]);
});

it("keeps every message's own terminal result when it retries a turn", () => {
  const second = { ...terminalResultFixture, id: "second" };
  const session = {
    ...chat(),
    blocks: [
      { ...blocks[0], text: withChatCitations("Fix [quote1]", [terminalResultFixture]) },
      {
        id: "steer",
        role: "user" as const,
        text: withChatCitations("Then [quote1]", [second]),
        continuationOf: "user",
      },
      blocks[1],
    ],
  };
  const { text, citations } = extractChatCitations(failedTurnRetry(session)!.text);
  expect(text).toBe("Fix [quote1]\n\nThen [quote2]");
  expect(citations.map((citation) => citation.id)).toEqual(["run", "second"]);
});

it("keeps every message's own [image1] when it retries a turn", () => {
  const [image] = blocks[0].attachments!;
  const session = {
    ...chat(),
    blocks: [
      { ...blocks[0], text: "Fix [image1]" },
      {
        id: "steer",
        role: "user" as const,
        text: "Then [image1]",
        attachments: [{ ...image, id: "second" }],
        continuationOf: "user",
      },
      blocks[1],
    ],
  };
  const { text, attachments } = failedTurnRetry(session)!;
  expect(attachments.map((file) => file.id)).toEqual(["image", "second"]);
  expect(findTokens(text, attachments).map((match) => match.index)).toEqual([0, 1]);
});

it("shows no Retry and no extra sentence when the turn cannot be resent", () => {
  const missing = {
    ...chat(),
    blocks: [
      {
        ...blocks[0],
        attachments: blocks[0].attachments!.map((file) => ({ ...file, missing: true })),
      },
      blocks[1],
    ],
  };
  view(missing, vi.fn());
  expect(host.querySelector("button")).toBeNull();
  expect(host.textContent).toBe(blocks[1].text);

  const notSent = {
    ...chat(),
    blocks: [blocks[0], { ...blocks[1], text: "Message not sent: Host is unreachable." }],
  };
  view(notSent, vi.fn());
  expect(host.querySelector("button")).toBeNull();
  expect(host.textContent).toBe("Message not sent: Host is unreachable.");
});

describe("a request for a subagent", () => {
  const request: Block = {
    id: "request",
    role: "user",
    text: "Pass the user's message below on to one existing subagent that you started.",
    author: {
      kind: "subagent",
      name: "Reviewer",
      blockId: "agent-row",
      address: { harness: "codex", providerSessionId: "thread-1", id: "child-1" },
      reason: "message",
    },
  };

  it.each([
    ["starts the turn", [request, blocks[1]]],
    [
      "is in a steer",
      [
        { id: "user", role: "user", text: "Fix it" },
        { ...request, continuationOf: "user" },
        blocks[1],
      ],
    ],
    [
      "has an owner's steer after it",
      [
        request,
        { id: "steer", role: "user", text: "Also this", continuationOf: "request" },
        blocks[1],
      ],
    ],
  ] as [string, Block[]][])("is never offered again when it %s", (_name, turn) => {
    const onSubmit = vi.fn();
    const session = { ...chat(), blocks: turn };
    expect(failedTurnRetry(session)).toBeNull();
    view(session, onSubmit, false, true);
    expect(host.querySelector("[data-retry-failed-turn]")).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("leaves nothing for Try again after a rewind to before its turn", () => {
    // Try again only has what a Retry sent and the Host refused. The Host can't recognize the
    // request any more once its block is gone, so Retry may never send it.
    const onSubmit = vi.fn();
    const earlier: Block = { id: "earlier", role: "user", text: "Fix it" };
    const failed = { ...chat(), blocks: [earlier, request, blocks[1]] };
    view(failed, onSubmit, false, true);
    expect(host.querySelector("[data-retry-failed-turn]")).toBeNull();
    const rewound = { ...chat(), blocks: [earlier, blocks[1]] };
    expect(failedTurnRetry(rewound)?.text).toBe("Fix it");
    expect(failedTurnRetry(rewound)).not.toHaveProperty("agentText");
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("write safety on failed turn retry", () => {
  const mcpExecuteBlock: Block = {
    id: "mcp-exec",
    role: "tool",
    text: "mcp execute",
    tool: {
      kind: "other",
      status: "failed",
      preview: {
        kind: "other",
        title: "bycoda-conversation:conversation_mcp_execute",
        actionTitle: "mcp execute",
      },
      detail: "MCP plan deadline exceeded.",
    },
  };

  it("offers existing Retry when the failed turn only ran read-only tools and mcp.execute", () => {
    const readBlock: Block = {
      id: "read",
      role: "tool",
      text: "Read notes.md",
      tool: { kind: "read", status: "completed", preview: { kind: "read", path: "notes.md" } },
    };
    const deniedWrite: Block = {
      id: "denied",
      role: "approval",
      text: "Edit notes.md",
      tool: { kind: "edit", preview: { kind: "write", path: "notes.md" } },
      approval: { requestId: 1, decided: "deny" },
    };
    const session = {
      ...chat(),
      blocks: [blocks[0], readBlock, deniedWrite, mcpExecuteBlock, blocks[1]],
    };
    expect(failedTurnRetry(session)?.errorId).toBe("error");
    const onSubmit = vi.fn();
    view(session, onSubmit);
    const retryButton = host.querySelector<HTMLButtonElement>("[data-retry-failed-turn] button");
    expect(retryButton?.textContent).toBe("Retry");
    act(() => retryButton!.click());
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "file edit",
      {
        id: "edit",
        role: "tool" as const,
        text: "Edit app.ts",
        tool: {
          kind: "edit",
          status: "completed",
          preview: { kind: "write" as const, path: "app.ts" },
        },
      },
    ],
    [
      "shell command",
      {
        id: "shell",
        role: "tool" as const,
        text: "git commit",
        tool: {
          kind: "shell",
          status: "completed",
          preview: { kind: "shell" as const, title: "git commit" },
        },
      },
    ],
    [
      "external MCP write call",
      {
        id: "mcp-write",
        role: "tool" as const,
        text: "mcp__github__create_issue",
        tool: { kind: "mcp", status: "completed" },
      },
    ],
  ])("withholds Retry so a turn with a %s is never replayed", (_name, writeBlock) => {
    const session = { ...chat(), blocks: [blocks[0], writeBlock, mcpExecuteBlock, blocks[1]] };
    expect(failedTurnRetry(session)).toBeNull();
    const onSubmit = vi.fn();
    view(session, onSubmit);
    expect(host.querySelector("[data-retry-failed-turn]")).toBeNull();
    expect(host.querySelector("button")).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
