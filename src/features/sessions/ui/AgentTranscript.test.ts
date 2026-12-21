import { createElement, type ReactNode, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { newSession, type Block } from "../model/session";
import { AgentTranscript } from "./AgentTranscript";
import { TranscriptRetentionContext } from "./TranscriptPool";

function tool(id: string, approval?: Block["approval"]): Block {
  return {
    id,
    role: "tool",
    text: `Inspect hidden-detail-${id}`,
    tool: { kind: "shell", status: approval ? "pending" : "completed" },
    ...(approval ? { approval } : {}),
  };
}

function render(
  blocks: Block[],
  busy = false,
  latestTurnAccessory?: ReactNode,
  rewindProps: {
    canRewindMessage?: (blockId: string) => boolean;
    onRewindMessage?: (block: Block, action: "edit" | "return") => void;
  } = {},
) {
  return renderToStaticMarkup(
    createElement(AgentTranscript, { blocks, busy, latestTurnAccessory, ...rewindProps }),
  );
}

describe("AgentTranscript shell commands", () => {
  const shell = (id: string, shell: Block["shell"]): Block => ({
    id,
    role: "system",
    text: "",
    shell,
  });

  it("shows a command the user ran and its output, before any message", () => {
    const markup = render([
      shell("run", { command: "git status", output: "nothing to commit\n", exitCode: 0 }),
    ]);
    expect(markup).toContain("data-shell-run");
    expect(markup).toContain("git status");
    expect(markup).toContain("nothing to commit");
    expect(markup).not.toContain("exit 0");
  });

  it("keeps the command visible after a settled turn and marks a failure", () => {
    const markup = render([
      { id: "user", role: "user", text: "Inspect", startedAt: 1_000, durationMs: 2_000 },
      tool("a"),
      { id: "answer", role: "assistant", text: "Done" },
      shell("run", { command: "npm test", output: "1 failed", exitCode: 1 }),
      shell("slow", { command: "sleep 500", output: "", exitCode: null, timedOut: true }),
    ]);
    expect(markup).toContain("npm test");
    expect(markup).toContain("1 failed");
    expect(markup).toContain("exit 1");
    expect(markup).toContain("timed out");
  });
});

describe("AgentTranscript web search sources", () => {
  const search: Block = {
    id: "search",
    role: "tool",
    text: "WebSearch",
    tool: {
      kind: "search",
      status: "completed",
      preview: {
        kind: "search",
        title: "WebSearch",
        query: "club news",
        sources: [
          { title: "Club news today", url: "https://news.example/club", domain: "news.example" },
        ],
      },
    },
  };

  it("keeps the sources of folded web searches visible under the answer", () => {
    const markup = render([
      { id: "user", role: "user", text: "News?", startedAt: 1_000, durationMs: 2_000 },
      search,
      { id: "answer", role: "assistant", text: "Here is the news." },
    ]);
    expect(markup).toContain("data-turn-sources");
    expect(markup).toContain("Club news today");
  });
});

describe("AgentTranscript collapsed work", () => {
  it("offers one Edit from here action for each rewindable historical user message", () => {
    const markup = render(
      [
        { id: "first", role: "user", text: "First" },
        { id: "answer", role: "assistant", text: "Answer" },
        { id: "second", role: "user", text: "Second" },
      ],
      false,
      undefined,
      { canRewindMessage: () => true, onRewindMessage: () => {} },
    );

    expect(markup.match(/aria-label="Edit from here"/g)).toHaveLength(2);
    expect(markup).not.toContain('aria-haspopup="menu"');
    expect(markup).not.toContain("Return before this message");
  });

  it("keeps draft/internal messages out and disables unavailable Edit from here", () => {
    const markup = render(
      [
        { id: "first", role: "user", text: "First" },
        { id: "draft", role: "user", text: "Draft", draft: true },
        { id: "internal", role: "user", text: "Internal", internal: true },
        { id: "unavailable", role: "user", text: "Unavailable" },
      ],
      false,
      undefined,
      { canRewindMessage: (id) => id !== "unavailable", onRewindMessage: () => {} },
    );
    expect(markup.match(/aria-label="Edit from here"/g)).toHaveLength(2);
    // The reason rides in the shared tooltip (hover/focus), not a native title in the markup.
    expect(markup).not.toContain('title="This conversation can no longer be rewound."');
    expect(markup.match(/aria-disabled="true"/g)).toHaveLength(1);
    expect(markup).toContain('aria-description="This conversation can no longer be rewound."');
  });

  it("keeps the action visible but disabled while the session is busy", () => {
    const markup = render(
      [{ id: "busy-message", role: "user", text: "Still working" }],
      true,
      undefined,
      { canRewindMessage: () => false, onRewindMessage: () => {} },
    );
    expect(markup).toContain('aria-label="Edit from here"');
    expect(markup).toContain('aria-disabled="true"');
  });

  it("does not mark an interrupted turn without an answer as successful", () => {
    const markup = render([
      { id: "ask", role: "user", text: "Run tests", durationMs: 2000 },
      { id: "lost", role: "system", notice: "interrupt", text: "Connection lost" },
    ]);
    expect(markup).toContain("Connection lost");
    expect(markup).toContain("data-transcript-actions-row");
    expect(markup).not.toContain("lucide-check");
  });

  it("shows a stopped turn as stopped by the user", () => {
    const markup = render([
      { id: "stopped", role: "user", text: "Do this", turnOutcome: "stopped" },
      { id: "reasoning", role: "reasoning", text: "Thinking…", streaming: false },
    ]);
    expect(markup).toContain(">Stopped by you</p>");
    expect(markup).not.toContain("Thinking…");
  });

  it("keeps the completed time beside actions when a turn has no BTW control", () => {
    const markup = render([
      {
        id: "user",
        role: "user",
        text: "Inspect",
        startedAt: 1_000,
        durationMs: 2_000,
      },
      { id: "answer", role: "assistant", text: "Done" },
    ]);
    expect(markup).toContain('aria-label="Worked for 2s"');
    expect(markup).toContain("flex shrink-0 items-center gap-2");
    expect(markup).not.toContain("ml-auto flex shrink-0 items-center gap-2");
  });

  it("shows a /operator request without the command in its amber bubble", () => {
    const markup = render([{ id: "user", role: "user", text: "list my notes", bycoda: true }]);
    expect(markup).toContain('data-bycoda="true"');
    expect(markup).toContain("list my notes");
    expect(markup).not.toContain("/operator");

    const legacy = render([{ id: "old", role: "user", text: "/bycoda list my notes" }]);
    expect(legacy).toContain('data-bycoda="true"');
    expect(legacy).not.toContain("/bycoda");
  });

  it("shows bycoda for a saved legacy interruption notice", () => {
    const markup = render([
      { id: "user", role: "user", text: "Continue working" },
      { id: "notice", role: "system", text: "Turn interrupted when Bycoda quit." },
    ]);
    expect(markup).toContain("Turn interrupted when bycoda quit.");
    expect(markup).not.toContain("Turn interrupted when Bycoda quit.");
  });

  it.each([undefined, "error" as const])(
    "shows a host writer failure outside folded work, notice=%s",
    (notice) => {
      const markup = render([
        { id: "user", role: "user", text: "Continue" },
        {
          id: "failure",
          role: "system",
          notice,
          text: "thread old-thread already has an active writer",
        },
      ]);
      expect(markup).toContain('role="alert"');
      expect(markup).toContain("thread old-thread already has an active writer");
    },
  );

  it("shows Bycoda CLI actions instead of their long shell commands", () => {
    const command = "/repo/target/debug/Bycoda.app/Contents/MacOS/bycoda";
    const markup = render(
      [
        { id: "user", role: "user", text: "/bycoda list my notes" },
        {
          id: "help",
          role: "tool",
          text: `${command} app --help`,
          tool: { kind: "shell", status: "completed" },
        },
        {
          id: "notes",
          role: "tool",
          text: `${command} app notes.list --json '{}'`,
          tool: { kind: "shell", status: "in_progress" },
        },
      ],
      true,
    );
    // A live running group starts open so each call stays visible as it runs, still showing short Bycoda actions.
    expect(markup).toContain("Using bycoda");
    expect(markup).toContain('class="zen-phase-body" data-open="true"');
    expect(markup).toContain('data-bycoda-tool-call="--help"');
    expect(markup).toContain('data-bycoda-tool-call="notes.list"');
    expect(markup).not.toContain("Contents/MacOS/bycoda");

    // A lone call is its own row, so its short form is visible without a click.
    for (const [action, status, verb] of [
      ["--help", "completed", "Ran"],
      ["notes.list", "in_progress", "Running"],
    ] as const) {
      const row = render(
        [
          { id: "user", role: "user", text: "/bycoda list my notes" },
          {
            id: "call",
            role: "tool",
            text: `${command} app ${action}${action === "notes.list" ? " --json '{}'" : ""}`,
            tool: { kind: "shell", status },
          },
        ],
        true,
      );
      expect(row).toContain(`data-bycoda-tool-call="${action}"`);
      expect(row).toContain(`bycoda app ${action}`);
      expect(row).toContain(verb);
      expect(row).not.toContain("Contents/MacOS/bycoda");
      expect(row).not.toContain("Show error details for bycoda");
    }
  });

  it("shows the full command before approving a Bycoda CLI call", () => {
    const approvalTranscript = (props: ComponentProps<typeof AgentTranscript>) =>
      createElement(AgentTranscript, {
        ...props,
        approvalContext: {
          session: { ...newSession("codex", "/repo"), blocks: props.blocks },
          dispatch: () => {},
        },
      });
    const command = 'bycoda app sessions.send --json \'{"prompt":"private-marker"}\'';
    const markup = renderToStaticMarkup(
      approvalTranscript({
        blocks: [
          { id: "user", role: "user", text: "Send a follow-up" },
          {
            id: "call",
            role: "tool",
            text: command,
            tool: { kind: "shell", status: "pending" },
            approval: { requestId: 1 },
          },
        ],
        busy: true,
        onApproval: () => {},
      }),
    );
    expect(markup).toContain('data-bycoda-tool-call="sessions.send"');
    expect(markup).toContain("private-marker");
    expect(markup).toContain("Allow");

    const compound = renderToStaticMarkup(
      approvalTranscript({
        blocks: [
          { id: "user", role: "user", text: "List notes" },
          {
            id: "call",
            role: "tool",
            text: "bycoda app notes.list && echo extra",
            tool: { kind: "shell", status: "pending" },
            approval: { requestId: 2 },
          },
        ],
        busy: true,
        onApproval: () => {},
      }),
    );
    expect(compound).not.toContain("data-bycoda-tool-call");
    expect(compound).toContain("echo extra");
    expect(compound).toContain("Allow");
  });

  it("shows a failed Bycoda call's error line while its output stays closed", () => {
    const markup = render([
      { id: "user", role: "user", text: "/bycoda list notes" },
      {
        id: "notes",
        role: "tool",
        text: "bycoda app notes.list",
        tool: { kind: "shell", status: "failed", detail: "Connection refused" },
      },
    ]);
    expect(markup).toContain('data-bycoda-tool-call="notes.list"');
    expect(markup).toContain("Ran");
    expect(markup).toContain("bycoda app notes.list");
    expect(markup).toContain("Show error details for bycoda: List notes");
    expect(markup).toContain("Connection refused");
  });

  it("offers the saved CI context in a collapsed disclosure beside the short request", () => {
    const markup = render([
      {
        id: "ci-repair",
        role: "user",
        text: "Fix 1 failed CI check for acme/web PR #42.",
        ciContext: "Checked commit: abc123\n\nRun tests: expected <main>, received <script>",
      },
    ]);
    expect(markup).toContain("Fix 1 failed CI check for acme/web PR #42.");
    expect(markup).toMatch(/<details\b[^>]*>/);
    expect(markup).not.toMatch(/<details\b[^>]*\bopen[\s=>]/);
    expect(markup).toContain("CI context</span>");
    expect(markup).toContain(
      "Checked commit: abc123\n\nRun tests: expected &lt;main&gt;, received &lt;script&gt;",
    );
  });

  it("hides provider authentication errors handled by the sign-in modal", () => {
    const markup = renderToStaticMarkup(
      createElement(AgentTranscript, {
        harness: "grok",
        blocks: [
          {
            id: "auth-error",
            role: "system",
            notice: "error",
            text: "Authentication required\n\nGrok Build is not signed in.",
          },
        ],
      }),
    );

    expect(markup).not.toContain("Authentication required");
    expect(markup).not.toContain("Sign in to Grok Build");
    expect(markup).not.toContain("<button");
  });

  it("routes the CLI sign-in reply to the sign-in dialog while showing the normal explanation", () => {
    const markup = renderToStaticMarkup(
      createElement(AgentTranscript, {
        harness: "claude",
        blocks: [
          { id: "login", role: "assistant", text: "Not logged in · Please run /login" },
          {
            id: "explanation",
            role: "assistant",
            text: "Credentials expire: Not logged in · Please run /login",
          },
        ],
      }),
    );
    expect(markup).toContain("Credentials expire:");
    expect(markup.match(/Not logged in/g)).toHaveLength(1);
  });

  it("reveals an orchestration result after the finished turn and before its action row", () => {
    const card: Block = {
      id: "proposal",
      role: "plan",
      text: "Assignment plan",
      orchestration: {
        version: 1,
        leadId: "lead",
        cwd: "/repo",
        request: "Build",
        author: { harness: "claude", model: "claude:test", name: "Lead" },
        settings: {
          choices: [{ harness: "claude", model: "claude:test", name: "Worker" }],
          maxWorkers: 2,
        },
        status: "ready",
        title: "Proposed assignments",
        summary: "Implement and verify",
        tasks: [],
      },
    };
    const blocks: Block[] = [
      {
        id: "user",
        role: "user",
        text: "Build",
        startedAt: 1000,
        durationMs: 500,
      },
      card, // Existing records have the card before the work.
      tool("inspection"),
      {
        id: "answer",
        role: "assistant",
        text: "The investigation is complete.",
      },
    ];
    expect(render(blocks, true)).not.toContain("data-orchestration-review");
    const finished = render(blocks);
    expect(finished.indexOf("The investigation is complete.")).toBeLessThan(
      finished.indexOf("data-orchestration-result"),
    );
    expect(finished.indexOf("data-orchestration-review")).toBeLessThan(
      finished.indexOf('aria-label="Worked for 1s"'),
    );
    expect(finished.match(/data-orchestration-review/g)).toHaveLength(1);
    card.orchestration!.status = "planning";
    expect(render(blocks)).not.toContain("data-orchestration-review");
  });
  it("renders a standalone user URL as a compact link preview", () => {
    const markup = render([{ id: "user", role: "user", text: "https://www.example.com/docs" }]);

    expect(markup).toContain("data-user-link-preview");
    expect(markup).toContain("example.com/docs");
    expect(markup).toContain('href="https://');
    expect(markup).not.toContain("Open example.com");
    expect(markup).toContain("user-link-preview-title");
    expect(markup).toContain("user-message-with-link");
    expect(markup).toContain("user-message-bubble");
    expect(markup).not.toContain("text-ellipsis");
  });

  const draftControls = (block: Partial<Block>) =>
    renderToStaticMarkup(
      createElement(AgentTranscript, {
        blocks: [{ id: "draft", role: "user", text: "Explore this", draft: true, ...block }],
        onSendDraft: () => true,
        onEditDraft: () => true,
        onRemoveDraft: () => true,
      }),
    );

  it("offers the owner's saved draft to the message box and never sends it from here", () => {
    const markup = draftControls({});

    expect(markup).toContain('data-draft="true"');
    expect(markup).toContain(">Draft</span>");
    expect(markup).toContain("Put in message box");
    expect(markup).toContain("Remove draft");
    expect(markup).not.toContain("Send draft");
  });

  it("lets the owner send or remove a draft an agent wrote", () => {
    const markup = draftControls({ agentText: true });

    expect(markup).toContain("Remove draft");
    expect(markup).toContain("Send draft");
    expect(markup).not.toContain("Put in message box");
  });

  it("draws a message being sent as a normal bubble that says so, never as a draft", () => {
    const markup = draftControls({ followUpDelivery: "pending" });

    expect(markup).toContain("Explore this");
    expect(markup).toContain("Sending…");
    expect(markup).not.toContain("data-draft=");
    expect(markup).toContain('data-chat-message-surface="user"');
    expect(markup).not.toMatch(/Send draft|Remove draft|Put in message box|>Draft</);
  });

  it("shows uncertain delivery guidance from a restored saved draft", () => {
    const block = JSON.parse(
      JSON.stringify({
        id: "restored",
        role: "user",
        text: "Change direction",
        draft: true,
        followUpDelivery: "uncertain",
      }),
    ) as Block;
    const markup = render([block]);
    expect(markup).toContain('data-follow-up-delivery="uncertain"');
    expect(markup).toContain("May have been delivered");
    expect(markup).not.toContain(">Draft</span>");
  });

  it("keeps surrounding prose and previews its first URL", () => {
    const markup = render([
      {
        id: "user",
        role: "user",
        text: "Please check https://example.com/docs",
      },
    ]);

    expect(markup).toContain("data-user-link-preview");
    expect(markup).toContain("Please check");
    expect(markup).toContain('href="https://');
    expect(markup).not.toContain("Open example.com");
    expect(markup).not.toContain("Please check https://example.com/docs");
  });

  it("renders GitHub pull requests as compact work item chips", () => {
    const markup = render([
      {
        id: "user",
        role: "user",
        text: "Review https://github.com/acme/widgets/pull/73 please",
      },
    ]);

    expect(markup).toContain('data-github-work-item-chip="pr"');
    expect(markup).toContain('data-compact="true"');
    expect(markup).toContain("#73");
    expect(markup).not.toContain(">acme/widgets</span>");
    expect(markup).toContain("Review");
    expect(markup).toContain("please");
    expect(markup).not.toContain("user-link-preview-title");
  });

  it("keeps each completed turn's recorded model label", () => {
    const blocks: Block[] = [
      {
        id: "user",
        role: "user",
        text: "Remember this",
        durationMs: 9_000,
        turnModel: {
          harness: "claude",
          id: "claude:sonnet-5",
          name: "Claude Sonnet 5",
        },
      },
      { id: "answer", role: "assistant", text: "Remembered." },
    ];
    const markup = renderToStaticMarkup(
      createElement(AgentTranscript, {
        blocks,
        harness: "claude",
        model: "claude:opus-5",
      }),
    );

    expect(markup).toContain("Claude Sonnet 5 worked for 9s");
    expect(markup).not.toContain("Claude Opus 5 worked for 9s");
  });

  it("does not assign the current model to a legacy completed turn", () => {
    const blocks: Block[] = [
      {
        id: "user",
        role: "user",
        text: "Old prompt",
        durationMs: 9_000,
      },
      { id: "answer", role: "assistant", text: "Old answer." },
    ];
    const markup = renderToStaticMarkup(
      createElement(AgentTranscript, {
        blocks,
        harness: "claude",
        model: "claude:opus-5",
      }),
    );

    expect(markup).toContain("Worked for 9s");
    expect(markup).not.toContain("Claude Opus 5 worked for 9s");
  });
  it("marks the edited message with a quiet visual state instead of a text banner", () => {
    const markup = renderToStaticMarkup(
      createElement(AgentTranscript, {
        blocks: [{ id: "user", role: "user", text: "Edit this prompt" }],
        onEditLastTurn: () => {},
        editingLastTurn: true,
      }),
    );

    expect(markup).toContain('data-editing-last-turn="true"');
    expect(markup).toContain("edit-last-turn-bubble");
    expect(markup).toContain('aria-label="Message actions"');
    expect(markup).not.toContain("Editing this message");
  });

  it("renders the summary and answer without mounting a large completed tool trail", () => {
    const blocks: Block[] = [
      { id: "user", role: "user", text: "Check the project" },
      ...Array.from({ length: 1357 }, (_, index) => tool(String(index))),
      { id: "answer", role: "assistant", text: "The project checks passed." },
    ];
    const markup = render(blocks);
    expect(markup).toContain("The project checks passed.");
    expect(markup).toContain("Show the work");
    expect(markup.includes("hidden-detail-")).toBe(false);
    const short = render([blocks[0], tool("one"), tool("two"), blocks.at(-1)!]);
    const tagCount = (html: string) => html.match(/<[a-z]/g)?.length ?? 0;
    expect(tagCount(markup)).toBe(tagCount(short));
  });

  it("keeps live work visible before the assistant answers", () => {
    expect(render([tool("live")], true)).toContain("hidden-detail-live");
  });

  it("keeps an unresolved approval visible even when narration follows it", () => {
    const markup = render(
      [
        tool("approval", { requestId: 1 }),
        {
          id: "answer",
          role: "assistant",
          text: "Please approve the command.",
        },
      ],
      true,
    );
    expect(markup).toContain("hidden-detail-approval");
    expect(markup).toContain("Please approve the command.");
    expect(markup.includes('aria-label="Show the work"')).toBe(false);
  });

  it("opens a failed subagent's own row on its provider reason", () => {
    const markup = render(
      [
        { id: "user", role: "user", text: "Delegate this", startedAt: 1_000 },
        {
          id: "agent",
          role: "tool",
          text: "Inspect auth",
          tool: {
            callId: "agent-1",
            kind: "agent",
            status: "failed",
            detail: "Child process disconnected",
          },
        },
        { id: "answer", role: "assistant", text: "I could not finish." },
      ],
      // Live keeps the run pinned on its own row; settled keeps it there too —
      // a run that died parks under the fold line, already open on the reason.
      true,
    );

    expect(markup).toContain("Inspect auth");
    // The run's state line names the failure; the reason stays visible on the row while clicking opens its tab/sheet.
    expect(markup).toContain("Failed");
    expect(markup).toContain("Child process disconnected");
    expect(markup).toContain("Open Inspect auth in its own panel");

    const settledMarkup = render([
      { id: "user", role: "user", text: "Delegate this", startedAt: 1_000 },
      {
        id: "agent",
        role: "tool",
        text: "Inspect auth",
        tool: {
          callId: "agent-1",
          kind: "agent",
          status: "failed",
          detail: "Child process disconnected",
        },
      },
      { id: "answer", role: "assistant", text: "I could not finish." },
    ]);
    expect(settledMarkup).toContain("Child process disconnected");
    expect(settledMarkup).toContain("Open Inspect auth in its own panel");
  });

  it("gives each running subagent its own row above the work that folds", () => {
    const blocks: Block[] = [
      { id: "user", role: "user", text: "Review this", startedAt: 1_000 },
      { id: "lead", role: "assistant", text: "I will run two reviews." },
      {
        id: "a1",
        role: "tool",
        text: "Correctness review",
        tool: { callId: "agent-1", kind: "agent", status: "in_progress" },
        agentRun: {
          name: "Correctness review",
          model: "claude-haiku-4-5",
          steps: [{ id: "s1", kind: "tool", text: "Read src/App.tsx", status: "completed" }],
        },
      },
      {
        id: "a2",
        role: "tool",
        text: "Quality review",
        tool: { callId: "agent-2", kind: "agent", status: "in_progress" },
        agentRun: { name: "Quality review", model: "custom-review-model", steps: [] },
      },
      tool("t1"),
      { id: "answer", role: "assistant", text: "Both reviewers agree." },
    ];
    // A retained manual collapse keeps both runs behind the summary.
    const closed = renderToStaticMarkup(
      createElement(
        TranscriptRetentionContext.Provider,
        {
          value: {
            read: () => ({ disclosures: { "subagents:a1": false } }),
            setDisclosure: () => {},
          } as never,
        },
        createElement(AgentTranscript, { blocks, busy: true }),
      ),
    );

    expect(closed).toContain("0/2 done");
    expect(closed).toContain("Correctness review");
    expect(closed).not.toContain("Open Correctness review in its own panel");

    const markup = render(blocks, true);
    expect(markup).toContain("0/2 done");
    expect(markup).toContain("Open Quality review in its own panel");
    expect(markup).toContain("Correctness review");
    expect(markup).toContain("Quality review");
    expect(markup).toContain("Haiku 4.5");
    expect(markup).toContain("Custom Review Model");
    // Static rendering has no client motion preference; keep mascots still.
    expect(markup).not.toContain("mascot-active");
    expect(markup).not.toContain('shape-rendering="crispEdges"');
    expect(markup).toContain('viewBox="0 0 24 24"');
    expect(markup).not.toContain("are working");
    // A row counts its agent's work; it does not echo the call in flight,
    // which put a second scrolling command line on every row.
    expect(markup).toContain("1 step");
    expect(markup).not.toContain("Read src/App.tsx");
    expect(markup).not.toContain("starting up");
    // Active work uses the shared indicator; each row opens
    // on its own.
    expect(markup).not.toContain("shimmer-text");
    expect(markup).toContain('data-size="xs"');
    expect(markup).toContain("Open Correctness review in its own panel");
    // The rows sit outside the fold, so they stay put as the work collapses.
    expect(markup).toContain("Both reviewers agree.");
  });

  it("keeps the turn's status line at the top of the turn above a stack", () => {
    const markup = render(
      [
        { id: "user", role: "user", text: "Review this", startedAt: 1_000 },
        { id: "lead", role: "assistant", text: "I will run two reviews." },
        tool("t0"),
        { id: "plan", role: "assistant", text: "Splitting the review in two." },
        {
          id: "a1",
          role: "tool",
          text: "Independently review the current repository's recent changes for correctness and regressions. Inspect the uncommitted diff.",
          tool: { callId: "agent-1", kind: "agent", status: "in_progress" },
        },
        tool("t1"),
        { id: "answer", role: "assistant", text: "Both reviewers agree." },
      ],
      true,
    );

    // The line the work folds behind sits above everything it folds, and a
    // stack of delegated runs no longer pushes it down the turn.
    const statusAt = markup.indexOf("Show the work");
    const stackAt = markup.indexOf("Independently review");
    expect(statusAt).toBeGreaterThan(-1);
    expect(stackAt).toBeGreaterThan(statusAt);
    // Tool details collapse; the stack and every assistant update stay visible.
    expect(markup).not.toContain("hidden-detail-t1");
    expect(markup).toContain("Splitting the review in two.");
    // A row-length name is capped; the whole brief rides in the shared hover tooltip,
    // which static markup cannot show.
    expect(markup).toContain("Independently review the current repository&#x27;s recent…");
    expect(markup).not.toContain("Inspect the uncommitted diff.");
  });

  it("keeps a failed subagent as a compact row in chat without dumping its steps inline", () => {
    const markup = render(
      [
        { id: "user", role: "user", text: "Review this", durationMs: 4_000 },
        {
          id: "a1",
          role: "tool",
          text: "Correctness review",
          tool: { callId: "agent-1", kind: "agent", status: "failed" },
          agentRun: {
            name: "Correctness review",
            steps: [
              { id: "s1", kind: "message", text: "Reading the diff first." },
              { id: "s2", kind: "tool", text: "Read src/App.tsx" },
              { id: "s3", kind: "tool", text: "Read src/lib/session.ts" },
            ],
          },
        },
        { id: "answer", role: "assistant", text: "It could not finish." },
      ],
      true,
    );

    expect(markup).toContain("Correctness review");
    expect(markup).toContain("Failed");
    expect(markup).toContain("Open Correctness review in its own panel");
    expect(markup).not.toContain("Reading the diff first.");
    expect(markup).not.toContain("src/lib/session.ts");
  });

  it("keeps failed subagent tool steps out of the main chat so clicking opens the subagent view", () => {
    const markup = render([
      { id: "user", role: "user", text: "Run tests" },
      {
        id: "agent",
        role: "tool",
        text: "Run tests",
        tool: { callId: "agent-1", kind: "agent", status: "failed" },
        agentRun: {
          name: "Run tests",
          steps: [
            {
              id: "bash",
              kind: "tool",
              text: "npm test",
              toolKind: "execute",
              status: "failed",
              detail: "Tests failed: assertion error",
            },
          ],
        },
      },
    ]);

    expect(markup).toContain("Failed");
    expect(markup).toContain("Open Run tests in its own panel");
    expect(markup).not.toContain("Hide error details for npm test");
  });

  it("counts a failed step on a folded subagent row, so it is not hidden", () => {
    const markup = render([
      { id: "user", role: "user", text: "Run tests" },
      {
        id: "agent",
        role: "tool",
        text: "Run tests",
        // The run itself finished; only one of its steps did not.
        tool: { callId: "agent-1", kind: "agent", status: "completed" },
        agentRun: {
          name: "Run tests",
          steps: [
            { id: "read", kind: "tool", text: "Read package.json" },
            {
              id: "bash",
              kind: "tool",
              text: "npm test",
              status: "failed",
              detail: "Tests failed: assertion error",
            },
            { id: "fix", kind: "tool", text: "Edit src/App.tsx" },
          ],
        },
      },
    ]);

    // The visible row shows the count and mark; its accessible description spells them out.
    expect(markup).toContain("3 steps, 1 failed");
    expect(markup.replace(/<[^>]*>/g, "")).toContain("×1");
  });

  it("opens a lone subagent straight into its own transcript", () => {
    const markup = render(
      [
        { id: "user", role: "user", text: "Review this", durationMs: 4_000 },
        {
          id: "a1",
          role: "tool",
          text: "Correctness review",
          tool: { callId: "agent-1", kind: "agent", status: "completed" },
          agentRun: {
            name: "Correctness review",
            steps: [
              {
                id: "s1",
                kind: "tool",
                text: "Read src/App.tsx",
                status: "completed",
              },
              { id: "s2", kind: "message", text: "Nothing to flag." },
            ],
          },
        },
        { id: "answer", role: "assistant", text: "Clean." },
      ],
      true,
    );

    // One agent needs no stack header: its own row is the row.
    expect(markup).not.toContain("Show every subagent");
    expect(markup).toContain("Correctness review");
    expect(markup).toContain("1 step");
    expect(markup.replace(/<[^>]*>/g, "")).not.toContain("done");
    expect(markup).toContain("Open Correctness review in its own panel");
  });

  it("places a session accessory after the latest reply and before its action row", () => {
    const markup = render(
      [
        {
          id: "user",
          role: "user",
          text: "Change the files",
          startedAt: 1_000,
          durationMs: 500,
        },
        { id: "answer", role: "assistant", text: "Done changing files." },
      ],
      false,
      createElement("aside", { "data-test-review": true }, "Changed files"),
    );

    expect(markup.indexOf("Done changing files.")).toBeLessThan(markup.indexOf("Changed files"));
    expect(markup.indexOf("Changed files")).toBeLessThan(
      markup.indexOf('aria-label="Worked for 1s"'),
    );
  });

  it("renders an advisor interjection between answered work phases", () => {
    // Live: the interjection lands on its own labeled row. Once the turn
    // settles it folds into the work trail — covered below.
    const markup = render(
      [
        tool("before"),
        { id: "answer", role: "assistant", text: "Complete answer." },
        {
          id: "advisor",
          role: "system",
          text: "Check the fallback.",
          interjection: { customType: "advisor", severity: "concern" },
        },
        tool("after"),
        { id: "ack", role: "assistant", text: "Checked." },
      ],
      true,
    );

    expect(markup).toContain("Complete answer.");
    expect(markup).toContain('aria-label="Interjection: Advisor"');
    expect(markup).toContain("Concern");
    expect(markup).toContain("Check the fallback.");
    expect(markup).toContain("Checked.");
  });

  it("folds a settled turn's interjections into the work trail", () => {
    const blocks: Block[] = [
      { id: "user", role: "user", text: "Keep me posted" },
      tool("t1"),
      {
        id: "i1",
        role: "system",
        text: "ping from #general",
        interjection: { customType: "irc:incoming" },
      },
      {
        id: "i2",
        role: "system",
        text: "another ping",
        interjection: { customType: "irc:incoming" },
      },
      tool("t2"),
      {
        id: "i3",
        role: "system",
        text: "last ping",
        interjection: { customType: "irc:incoming" },
      },
      {
        id: "answer",
        role: "assistant",
        text: "The investigation is complete.",
      },
    ];

    const settled = render(blocks);
    // One fold line for the whole trail: the calls, and the notes they
    // absorbed. The dividers themselves stay behind the fold until opened.
    expect(settled).toContain("Ran 2 commands · 3 notes");
    expect(settled).toContain("The investigation is complete.");
    expect(settled).not.toContain('aria-label="Interjection:');
    expect(settled).not.toContain("ping from #general");

    // While the turn is live the same notes still land as their own rows.
    const live = render(blocks, true);
    expect(live.match(/aria-label="Interjection: irc:incoming"/g)).toHaveLength(3);
    expect(live).toContain("ping from #general");
  });

  it("keeps a mid-turn message visible after the turn settles, folding only the work", () => {
    // A message written between calls can be the reply to the user's prompt or
    // a request of them ("don't touch the Mac for 5 minutes"): it must not hide
    // behind the worked-for trail once the final answer lands.
    const blocks: Block[] = [
      { id: "u1", role: "user", text: "Inspect LocalMedia.tsx" },
      tool("t0"),
      { id: "n1", role: "assistant", text: "Checking LocalMedia.tsx and Host handlers first." },
      tool("t1"),
      { id: "a1", role: "assistant", text: "Final concise answer." },
    ];
    const settled = render(blocks, false);
    expect(settled).toContain("Final concise answer.");
    expect(settled).toContain("Checking LocalMedia.tsx and Host handlers first.");
    expect(settled).not.toContain("Inspect t1");

    const live = render(blocks, true);
    expect(live).toContain("Checking LocalMedia.tsx and Host handlers first.");
    expect(live).toContain("Final concise answer.");
  });
});

describe("worker assignment prompts", () => {
  it("hides the assignment envelope and keeps the task text", () => {
    const markup = renderToStaticMarkup(
      createElement(AgentTranscript, {
        managed: true,
        blocks: [
          {
            id: "u1",
            role: "user",
            internal: true,
            text: "Review the current branch against main.\n\n<bycoda_assignment>\nYou are a worker managed by a Bycoda lead. Your assigned write scope is: src/App.tsx.\n</bycoda_assignment>",
          },
          { id: "a1", role: "assistant", text: "Looking now" },
        ],
      }),
    );
    expect(markup).toContain("Review the current branch against main.");
    expect(markup).toContain("Looking now");
    expect(markup).not.toContain("bycoda_assignment");
    expect(markup).not.toContain("You are a worker managed by a Bycoda lead");
  });

  it("shows a short step summary beside duration and keeps the fold chevron inline with the title", () => {
    const markup = renderToStaticMarkup(
      createElement(AgentTranscript, {
        harness: "claude",
        blocks: [
          {
            id: "u1",
            role: "user",
            text: "Check tests",
            durationMs: 73_000,
            turnModel: { harness: "claude", id: "claude:opus-5", name: "Opus 5.5" },
          },
          tool("t1"),
          { id: "a1", role: "assistant", text: "Done." },
        ],
      }),
    );
    expect(markup).toContain("Opus 5.5 worked for 1m 13s");
    expect(markup).toContain("Ran a command");
    expect(markup).toContain('data-chevron="inline"');
  });
});
