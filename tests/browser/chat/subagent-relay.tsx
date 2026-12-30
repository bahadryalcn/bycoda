import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  DelegatedRetentionFixture,
  seedDelegatedRetention,
  seedNestedDelegation,
} from "./delegated-retention";
import { SubagentAuditFixture, seedSubagentAudit } from "./subagent-audit";
import { SubagentSheet, useSubagentSheet } from "../../../src/features/sessions/ui/SubagentSheet";
import { useSubagentRelay } from "../../../src/features/sessions/ui/useSubagentRelay";
import type { RelayRequests } from "../../../src/features/sessions/model/subagentRelaySaved";
import {
  subagentMessageAuthor,
  subagentRelayBlock,
  subagentRelayBlockText,
  subagentRelayPrompt,
  type SubagentMessageRequest,
} from "../../../src/features/sessions/model/subagentRelay";
import { MessageQueue } from "../../../src/features/sessions/ui/MessageQueue";
import { ActivityDock } from "../../../src/features/sessions/ui/ActivityDock";
import { SessionSubagentsMenu } from "../../../src/features/sessions/ui/SessionSubagentsMenu";
import { sessionSubagents } from "../../../src/features/sessions/model/sessionSubagents";
import { DelegatedRunOwner, SubagentStack } from "../../../src/features/sessions/ui/SubagentCards";
import { SubagentStateLine } from "../../../src/features/sessions/ui/SubagentAnatomy";
import { SubagentStopButton } from "../../../src/features/sessions/ui/SubagentStopButton";
import { Button } from "../../../src/shared/ui/Button";
import { ArrowLeft, Copy, CornerDownRight, MessageSquarePlus } from "../../../src/shared/ui/icons";
import { t } from "../../../src/shared/i18n";
import type { AgentStep, Block } from "../../../src/features/sessions/model/session";
import { installInputModality } from "../../../src/shared/ui/inputModality";
import "../../../src/styles/index.css";

installInputModality();

const headerSteps: AgentStep[] = Array.from({ length: 16 }, (_, index) => ({
  id: `header-${index}`,
  kind: "tool",
  text: "Read",
  status: index ? "completed" : "failed",
}));

/** `?state-line`: the tab header's two lines with its real action count, in each state. */
function StateLineSpecimens() {
  const specimens = [
    { id: "running", status: "in_progress" },
    { id: "back", status: "in_progress", back: true },
    { id: "stop-failed", status: "in_progress", stopFailed: true },
    { id: "interrupted", status: "interrupted" },
    { id: "failed", status: "failed" },
    { id: "no-model", status: "completed", noModel: true },
    { id: "other-provider", status: "failed", otherProvider: true },
  ];
  const icon = (label: string, glyph: ReactNode) => (
    <Button iconOnly size="sm" variant="ghost" label={label}>
      {glyph}
    </Button>
  );
  return (
    <div className="flex min-w-0 flex-col gap-3 py-3">
      {specimens.map(({ id, status, back, stopFailed, noModel, otherProvider }) => (
        <div key={id} className="min-w-0 px-4" data-state-line-specimen={id}>
          <SubagentStateLine
            block={{
              id,
              role: "tool",
              text: "Reviewer",
              tool: { kind: "agent", status },
              agentRun: {
                name: "Reviewer",
                steps: headerSteps,
                startedAt: Date.now() - 270_000,
                ...(status === "in_progress" ? {} : { endedAt: Date.now() }),
              },
            }}
            busy={status === "in_progress"}
            steps={headerSteps}
            harness={otherProvider ? "antigravity" : "claude"}
            account={{ accountNumber: 2, accountLabel: "Personal" }}
            model={noModel ? undefined : "Claude Sonnet 5.6"}
            effort={noModel ? undefined : "Medium"}
            leading={back ? icon("Back", <ArrowLeft className="icon-sm" />) : undefined}
            actions={
              <div className="ms-auto flex shrink-0 items-center gap-1" data-specimen-actions>
                {icon("Add to chat", <MessageSquarePlus className="icon-sm" />)}
                {icon("Copy transcript", <Copy className="icon-sm" />)}
                {icon("Show in transcript", <CornerDownRight className="icon-sm" />)}
                {status === "in_progress" ? (
                  <SubagentStopButton
                    label="Stop this subagent"
                    stopping={false}
                    failed={!!stopFailed}
                    onStop={() => undefined}
                  />
                ) : null}
              </div>
            }
          />
        </div>
      ))}
    </div>
  );
}

const SAVED_REQUEST = "fixture-relay";
/** Stands in for the Host's saved rows, so a page reload keeps the request. */
const relayStorage: RelayRequests = {
  find: async () => JSON.parse(sessionStorage.getItem(SAVED_REQUEST) ?? "null") ?? undefined,
  save: async (_sessionId, request) =>
    sessionStorage.setItem(SAVED_REQUEST, JSON.stringify(request)),
  remove: async () => sessionStorage.removeItem(SAVED_REQUEST),
  isSaved: async () => sessionStorage.getItem(SAVED_REQUEST) !== null,
  exclusive: (_messageId, step) => step(),
};

const agent: Block = {
  id: "agent-1",
  role: "tool",
  text: "Review changes",
  tool: { callId: "spawn-1", kind: "agent", status: "in_progress" },
  agentRun: {
    name: "Reviewer",
    prompt: "Review the requested changes",
    steps: [],
    address: { harness: "claude", providerSessionId: "fixture-session", id: "agent-7" },
  },
};
const layoutAgent: Block = {
  ...agent,
  agentRun: {
    ...agent.agentRun,
    name: "Ssh Security subagent with a very long descriptive name",
    prompt: "Review " + "G:/Projects/very-long-directory/".repeat(12),
    steps: [
      {
        id: "message",
        kind: "message",
        text:
          "Evidence\n\n" + "Visible remote suggestions require verified integration. ".repeat(18),
      },
      {
        id: "nested",
        kind: "tool",
        toolKind: "agent",
        text: "Root subagent",
        status: "in_progress",
      },
      {
        id: "nested-2",
        kind: "tool",
        toolKind: "agent",
        text: "Ssh Engine subagent",
        status: "completed",
      },
      ...Array.from({ length: 12 }, (_, index) => ({
        id: `read-${index}`,
        kind: "tool" as const,
        toolKind: "read",
        text: "src/features/" + "long-directory/".repeat(12) + "terminal.ts",
        status: "completed",
      })),
    ],
  },
};
const statusStartedAt = Date.now() - 804_000;
const statusSteps: NonNullable<Block["agentRun"]>["steps"] = [
  {
    id: "read-complete",
    kind: "tool",
    toolKind: "read",
    text: "Read src/features/sessions/ui/ActivityDock.tsx",
    status: "completed",
  },
  {
    id: "check-failed",
    kind: "tool",
    toolKind: "execute",
    text: "pnpm test -- status-colors",
    status: "failed",
    detail: "Fixture check failed: expected status label to be visible.",
  },
  {
    id: "retry-complete",
    kind: "tool",
    toolKind: "execute",
    text: "pnpm test -- status-colors --retry",
    status: "completed",
    output: "Focused check passed after retry.",
  },
];
const statusAgents: Block[] = [
  ["running", "Implement Tools Shell subagent", "in_progress"],
  ["done", "Implement Browser Host subagent", "completed"],
  ["failed", "Implement Browser UI subagent", "failed"],
  ["interrupted", "Review remote transport subagent", "interrupted"],
  ["stopped", "Review device tools subagent", "stopped"],
].map<Block>(([id, name, status]) => ({
  id: `status-${id}`,
  role: "tool",
  text: name,
  tool: {
    callId: `status-call-${id}`,
    kind: "agent",
    status,
    ...(status === "failed" ? { detail: "Subagent could not complete its review." } : {}),
  },
  agentRun: {
    name,
    model: "gpt-6.1-sol",
    agentType: "worker",
    prompt: "Review the assigned tools surface and report concrete failures.",
    steps: statusSteps,
    startedAt: statusStartedAt,
    ...(status !== "in_progress" ? { endedAt: statusStartedAt + 600_000 } : {}),
  },
}));
const statusBlocks: Block[] = [
  {
    id: "status-user",
    role: "user",
    text: "Review tools and show each subagent's current state.",
    startedAt: statusStartedAt,
  },
  ...statusAgents,
];

function WorkflowFixture() {
  const [busy, setBusy] = useState(true);
  const blocks: Block[] = [
    { id: "workflow-user", role: "user", text: "Review findings" },
    { id: "workflow", role: "tool", text: "Workflow", tool: { callId: "workflow", kind: "other" } },
    ...["Research", "Review"].map((phase): Block => ({
      id: phase,
      role: "tool",
      text: `${phase} agent`,
      tool: {
        callId: `workflow:workflow:${phase}`,
        kind: "agent",
        status: busy ? "in_progress" : "completed",
      },
      agentRun: {
        name: `${phase} agent`,
        workflow: { callId: "workflow", phase },
        steps: [{ id: "report", kind: "message", text: `${phase} transcript fixture` }],
      },
    })),
  ];
  const sheet = useSubagentSheet(blocks, true);
  return (
    <main className="relative flex h-dvh flex-col justify-end bg-background-base p-4 text-content">
      <div data-composer className="mx-auto w-full max-w-4xl">
        {busy ? (
          <ActivityDock
            sessionId="workflow-fixture"
            harness="claude"
            blocks={blocks}
            busy
            visible
            atEnd
            pendingQuestion={false}
            onOpenAgent={(row) => sheet.open(row.blockId)}
          />
        ) : null}
        <SessionSubagentsMenu
          agents={sessionSubagents(blocks, busy)}
          onOpen={(row) => sheet.open(row.blockId)}
        />
        {busy ? <Button onClick={() => setBusy(false)}>Finish fixture workflow</Button> : null}
      </div>
      {sheet.block ? (
        <SubagentSheet block={sheet.block} busy={busy} visible onClose={sheet.close} />
      ) : null}
    </main>
  );
}

/** An ask the Host refused before any child session existed. */
function unstarted(id: string, name = "Subagent"): Block {
  return {
    id,
    role: "tool",
    text: name,
    tool: {
      kind: "subagent",
      title: name,
      status: "failed",
      detail: "Choose an available worktree of this project",
    },
    agentRun: { name, steps: [], unstarted: true },
  };
}

function Fixture() {
  const params = new URLSearchParams(location.search);
  const statusColors = params.has("status-colors");
  const completed = params.has("completed-history")
    ? Array.from({ length: Number(params.get("completed-history")) || 5 }, (_, index) => ({
        blockId: `delegated:done-${index}`,
        sessionId: `done-${index}`,
        harness: "codex" as const,
        name: `Review ${index + 1}`,
        kind: "agent" as const,
        status: "done" as const,
        detail: "",
      }))
    : undefined;
  const theme = params.get("theme");
  useEffect(() => {
    if (theme) document.documentElement.classList.toggle("theme-light", theme === "light");
  }, [theme]);
  const reviewer = params.has("layout") ? layoutAgent : agent;
  const command: Block = {
    id: "command-fixture",
    role: "tool",
    text: "echo focused-command",
    tool: {
      callId: "command-fixture",
      kind: "execute",
      status: "completed",
      output: "command output fixture",
    },
  };
  const sheet = useSubagentSheet(
    statusColors
      ? statusBlocks
      : [
          reviewer,
          command,
          {
            ...agent,
            id: "agent-2",
            agentRun: { name: "Explorer", steps: [] },
          },
        ],
    true,
  );
  const [submitted, setSubmitted] = useState<SubagentMessageRequest[]>([]);
  // `?off=unsupported|workflow|noAddress|otherSession|stopped` shows why the box is off.
  const off = params.get("off");
  const targetBlock = sheet.block && {
    ...sheet.block,
    tool: off === "stopped" ? { ...sheet.block.tool!, status: "stopped" } : sheet.block.tool,
    agentRun: sheet.block.agentRun && {
      ...sheet.block.agentRun,
      ...(off === "noAddress" || off === "unsupported" ? { address: undefined } : {}),
      ...(off === "workflow" ? { workflow: { callId: "workflow", phase: "Review" } } : {}),
    },
  };
  const block =
    off && targetBlock
      ? subagentRelayBlock(
          {
            harness: off === "unsupported" ? "cursor" : "claude",
            providerSessionId: off === "otherSession" ? "another-session" : "fixture-session",
          },
          targetBlock,
        )
      : undefined;
  const [blocked, setBlocked] = useState(params.has("blocked"));
  useEffect(() => {
    const block = () => setBlocked(true);
    window.addEventListener("block-relay", block);
    return () => window.removeEventListener("block-relay", block);
  }, []);
  const blockedReason = blocked
    ? "Messaging is unavailable in this conversation."
    : block && subagentRelayBlockText(block, t);
  const relay = useSubagentRelay({
    sessionId: "fixture",
    block: sheet.block,
    blocked: !!blockedReason,
    storage: relayStorage,
    deliver: async (message) => {
      if (params.has("reject")) return { state: "refused", reason: "This subagent changed." };
      setSubmitted((current) => [...current, message]);
      if (params.has("unknown") && !submitted.length)
        return { state: "unknown", reason: "The connection was interrupted." };
      return { state: params.has("held") ? "held" : "queued" };
    },
  });
  return (
    <main
      className="relative flex h-dvh min-w-0 flex-col bg-background-base text-content"
      data-session-drop
    >
      {params.has("state-line") ? (
        <StateLineSpecimens />
      ) : params.has("failed-cards") ? (
        <div className="min-w-0 p-4" data-transcript-reply>
          <DelegatedRunOwner.Provider value="fixture">
            <SubagentStack
              blocks={[
                "Verify (resume): fix failing Host tests",
                "Verify (resume): web, browser tests, screenshots",
              ].map((name, index): Block => ({
                ...agent,
                id: `delegated:failed-${index}`,
                tool: {
                  ...agent.tool!,
                  status: "failed",
                  detail: "Claude Code exited unexpectedly (exit code 1).",
                },
                agentRun: {
                  name,
                  model: "claude-opus-4-6",
                  ...(index ? { startedAt: 1000, endedAt: 1577000 } : {}),
                  steps: Array.from({ length: index ? 229 : 60 }, (_, step) => ({
                    id: String(step),
                    kind: "tool",
                    toolKind: "read",
                    text: "Read file",
                    status: "completed",
                  })),
                },
              }))}
            />
          </DelegatedRunOwner.Provider>
        </div>
      ) : params.has("start-failure") ? (
        <div className="flex flex-col gap-4 p-4" data-transcript-reply>
          <SubagentStack blocks={[unstarted("u1"), unstarted("u2")]} />
          <SubagentStack
            blocks={[
              { ...agent, id: "done", tool: { ...agent.tool!, status: "completed" } },
              unstarted("u3", "Advisor"),
              {
                ...agent,
                id: "failed",
                agentRun: { name: "Explorer", steps: [] },
                tool: { ...agent.tool!, status: "failed", detail: "Model unavailable" },
              },
            ]}
          />
        </div>
      ) : params.has("inline-status") ? (
        // Production renders these rows inside the reply wrapper that defines the quiet chrome inks.
        <div className="p-4" data-transcript-reply>
          <SubagentStack blocks={statusAgents} live />
          <SubagentStack blocks={[agent]} live />
        </div>
      ) : statusColors ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col justify-end gap-4 p-4">
          <div className="mx-auto flex w-full max-w-4xl flex-col gap-3">
            {statusAgents.slice(0, 2).map((block) => (
              <div key={block.id} data-status-specimen={block.id} className="min-w-0">
                <div className="text-ui-caption text-(--ui-text-secondary)">
                  {block.agentRun?.name}
                </div>
                <SubagentStateLine
                  block={block}
                  busy
                  steps={block.agentRun?.steps ?? []}
                  model={block.agentRun?.model}
                />
              </div>
            ))}
          </div>
          <div data-composer className="mx-auto w-full max-w-4xl">
            <ActivityDock
              sessionId="subagent-status-colors"
              harness="codex"
              blocks={completed ? [statusBlocks[0]] : statusBlocks}
              busy
              pendingQuestion={false}
              // `figures`: the provider reports sixteen subagents and four commands, most of them
              // before their rows exist. `asks` adds a delegated child that waits on the user.
              backgroundTasks={
                params.has("figures")
                  ? Array.from({ length: 20 }, (_, index) => `task-${index}`)
                  : undefined
              }
              backgroundAgents={params.has("figures") ? 16 : undefined}
              sessionSubagents={completed}
              delegatedAgents={
                params.has("asks")
                  ? [
                      {
                        blockId: "delegated:asks",
                        sessionId: "asks",
                        name: "Schema review",
                        kind: "agent",
                        status: "running",
                        needsInput: true,
                        detail: "",
                      },
                    ]
                  : completed?.slice(0, 3)
              }
              visible
              atEnd
              onOpenAgent={(entry) => sheet.open(entry.blockId)}
              onStopAll={completed ? undefined : async () => {}}
            />
          </div>
        </div>
      ) : (
        <div>
          <Button
            onClick={() => {
              sheet.open(agent.id);
            }}
          >
            Open reviewer
          </Button>
          <Button
            onClick={() => {
              sheet.open("agent-2");
            }}
          >
            Open explorer
          </Button>
          <Button onClick={() => sheet.open("command-fixture")}>Open command</Button>
          <output data-testid="submission-count">{submitted.length}</output>
          <pre data-testid="last-submission">{JSON.stringify(submitted.at(-1))}</pre>
          <output data-testid="message-ids">
            {new Set(submitted.map((message) => message.messageId)).size}
          </output>
        </div>
      )}
      {sheet.block ? (
        <SubagentSheet
          block={sheet.block}
          busy
          visible
          onClose={sheet.close}
          onShowInTranscript={sheet.close}
          relay={{ ...relay, blockedReason }}
        />
      ) : null}
    </main>
  );
}
const timelineSteps: AgentStep[] = [
  { id: "t-a1", kind: "message", round: 1, text: "Brief received. Starting the review." },
  {
    id: "t-m2",
    kind: "message",
    round: 2,
    text: `First queued line\nSecond line çğış ${"very-long-unbroken-token-".repeat(14)}\n**not bold**`,
    input: { sender: "owner", mode: "auto", effectiveMode: "queue", delivery: "accepted" },
  },
  { id: "t-a2", kind: "message", round: 2, text: "Answer to the **first** queued message." },
  {
    id: "t-m3",
    kind: "message",
    round: 3,
    text: "Second queued message",
    input: { mode: "queue", delivery: "submitted" },
  },
  { id: "t-a3", kind: "message", round: 3, text: "2. sıradaki deneme mesajını aldım." },
  {
    id: "t-failed",
    kind: "message",
    text: "Failed steer",
    input: {
      sender: "parent",
      mode: "steer",
      delivery: "failed",
      detail: "Host restarted before dispatch",
    },
  },
  ...["Queue A", "Queue B", "Queue C"].map((text, index): AgentStep => ({
    id: `t-q${index}`,
    kind: "message",
    text,
    input: { sender: "parent", mode: "queue", delivery: "queued" },
  })),
];
const timelineBlock: Block = {
  id: "delegated:timeline",
  role: "tool",
  text: "Timeline child",
  tool: { kind: "subagent", status: "completed" },
  agentRun: { name: "Timeline child", prompt: "Review the change", steps: timelineSteps, round: 3 },
};

function TimelineFixture() {
  return (
    <main
      className="relative flex h-dvh min-w-0 flex-col bg-background-base text-content"
      data-session-drop
    >
      <SubagentSheet block={timelineBlock} busy={false} visible onClose={() => {}} />
    </main>
  );
}

/** `?queue-review`: a message for a subagent whose delivery could not be confirmed. */
function QueueReviewFixture() {
  const author = subagentMessageAuthor({
    ...agent,
    agentRun: {
      name: "Reviewer",
      steps: [],
      address: { harness: "claude", providerSessionId: "fixture-session", id: "fixture-agent" },
    },
  })!;
  return (
    <main className="flex h-dvh min-w-0 flex-col justify-end bg-background-base p-4 text-content">
      <div className="mx-auto w-full max-w-4xl">
        <MessageQueue
          messages={[
            {
              id: "row",
              text: subagentRelayPrompt(author, "Check the shop"),
              attachments: [],
              author,
              deliveryUnknown: true,
            },
          ]}
          status="paused"
          canAttach
        />
      </div>
    </main>
  );
}

const nested = new URLSearchParams(location.search).has("nested");
const retention = nested || new URLSearchParams(location.search).has("retention");
const audit = new URLSearchParams(location.search).has("audit");
const workflow = new URLSearchParams(location.search).has("workflow");
const timeline = new URLSearchParams(location.search).has("timeline");
const queueReview = new URLSearchParams(location.search).has("queue-review");
if (nested) seedNestedDelegation();
else if (retention) seedDelegatedRetention();
if (audit) seedSubagentAudit();
createRoot(document.getElementById("root")!).render(
  queueReview ? (
    <QueueReviewFixture />
  ) : timeline ? (
    <TimelineFixture />
  ) : workflow ? (
    <WorkflowFixture />
  ) : audit ? (
    <SubagentAuditFixture />
  ) : retention ? (
    <DelegatedRetentionFixture />
  ) : (
    <Fixture />
  ),
);
