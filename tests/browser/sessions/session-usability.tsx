import { AccountUsageMeters } from "../../../src/features/providers/ui/ProviderAccountUsage";
import { SessionDiscussionFixture } from "./session-discussion-fixture";
import { sessionInWorktree } from "../../../src/features/source-control/model/worktrees";
import { ProjectBackgroundDialog } from "../../../src/features/projects/ui/ProjectBackgroundDialog";
import { RailBackgroundControls } from "../../../src/features/projects/ui/RailBackgroundControls";
import { saveProjectChatBackgroundSettings } from "../../../src/features/projects/model/projectChatBackground";
import { UsageProviderChip } from "../../../src/app/shell/UsageProviderChip";
import { ResumeTurnRow } from "../../../src/features/sessions/ui/ResumeTurnRow";
import {
  ProviderSignInPanel,
  type ProviderSignInState,
} from "../../../src/features/sessions/ui/ProviderSignInPanel";
import { RemoveProjectDialog } from "../../../src/features/projects/ui/RemoveProjectDialog";
import { DeleteSessionDialog } from "../../../src/features/sessions/ui/DeleteSessionDialog";
import {
  offerSignInInstructionLine,
  signInInstructionsKey,
} from "../../../src/integrations/harness/core/authInstructions";
import { SessionImportDialog } from "../../../src/features/sessions/ui/SessionImportDialog";
import { AdditionalDirsDialog } from "../../../src/features/projects/ui/AdditionalDirsDialog";
import { saveAdditionalDirs } from "../../../src/features/projects/model/additionalDirs";
import { fixtureHost } from "./session-usability-host";
import { answerLocalHost, fixtureLocalHost } from "../support/localHost";
import {
  setLocalHostMachine,
  setLocalHostProject,
} from "../../../src/features/connections/model/localHostState";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mockIPC } from "@tauri-apps/api/mocks";
import { AgentTranscript } from "../../../src/features/sessions/ui/AgentTranscript";
import { SessionPane, type SessionPaneProps } from "../../../src/features/sessions/ui/SessionPane";
import { ModelSourceContext } from "../../../src/features/sessions/ui/modelSource";
import { newSession, type Session, type Block } from "../../../src/features/sessions/model/session";
import {
  setComposerAttachments,
  setComposerDraft,
} from "../../../src/features/sessions/model/draftCache";
import {
  beginDeliveryProgress,
  updateDeliveryProgress,
} from "../../../src/features/sessions/model/deliveryProgress";
import {
  modelsFor,
  resolveModel,
  findModel,
  setHarnessModels,
} from "../../../src/features/sessions/model/models";
import { registerHarness } from "../../../src/integrations/harness/core/registry";
import {
  getSessions,
  setSessions,
  useSessionsSelector,
} from "../../../src/features/sessions/model/sessionsStore";
import { languageReady } from "../../../src/shared/i18n";
import { applyThemePreference } from "../../../src/features/settings/model/appearance";
import { recordRemoteConnection } from "../../../src/features/connections/model/remoteHealth";
import "../../../src/styles/index.css";

// Reviews and imports ask this computer's Host, which only a desktop window reaches.
if (
  new URLSearchParams(location.search).has("reviewFixture") ||
  new URLSearchParams(location.search).has("controlDialogs")
)
  Object.assign(globalThis, { isTauri: true });

const machineFixture = new URLSearchParams(location.search).get("machineFixture");
if (machineFixture) {
  mockIPC(
    (command) =>
      command === "remote_machines"
        ? [
            {
              id: "office",
              environmentId: "office",
              name: "Office Mac",
              endpoint: "http://127.0.0.1:1",
            },
            {
              id: "build",
              environmentId: "build",
              name: "Build PC",
              endpoint: "http://127.0.0.1:2",
            },
          ]
        : null,
    { shouldMockEvents: true },
  );
  recordRemoteConnection("office");
  recordRemoteConnection("build", new Error("Machine is unreachable"));
}

const removeProjectParam = new URLSearchParams(location.search).get("removeProject");
if (removeProjectParam) {
  // `?removeProject=ok` counts 12 saved sessions; `?removeProject=error` rejects the way a Native
  // storage failure does (a plain string from the command), so the dialog shows its real error path.
  mockIPC(
    (command) => {
      if (command === "session_ids_by_project") {
        if (removeProjectParam === "error") throw "database is locked (code 5)";
        return Array.from({ length: 12 }, (_, index) => `fixture-session-${index}`);
      }
      return null;
    },
    { shouldMockEvents: true },
  );
}
const providerSignInParam = new URLSearchParams(location.search).get("providerSignIn");
const providerSignInState: ProviderSignInState =
  providerSignInParam === "running" ||
  providerSignInParam === "error" ||
  providerSignInParam === "complete"
    ? providerSignInParam
    : "idle";
if (providerSignInState === "running") {
  // The browser-fallback link and device code a login CLI prints on a Host without a browser.
  const key = signInInstructionsKey("claude");
  offerSignInInstructionLine(key, "Open https://claude.ai/device to sign in");
  offerSignInInstructionLine(key, "Enter the code: QZ7K-4MDP");
}
if (new URLSearchParams(location.search).has("projectVisual")) {
  mockIPC(() => null, { shouldMockEvents: true });
  (window as any).__TAURI_INTERNALS__.convertFileSrc = () => "/crew/star-wars/yoda.svg";
  saveProjectChatBackgroundSettings("/fixture/project", {
    path: "/fixture/image.png",
    emptyOpacity: 0.2,
    sessionOpacity: 0.3,
    scope: "empty",
    effect: "none",
  });
}
if (new URLSearchParams(location.search).has("controlDialogs")) {
  saveAdditionalDirs("/fixture/project", ["/fixture/extra"]);
  mockIPC(
    (command, args) => {
      if (command === "import_discover") {
        const base = {
          provider: "claude",
          path: "/fixture/a.jsonl",
          providerSessionId: "fixture-a",
          cwd: "/fixture/project",
          cwdExists: true,
          resumable: true,
          firstPrompt: "Fixture conversation",
          startedAt: 1700000000000,
          lastAt: 1700000100000,
          sizeBytes: 2048,
          kind: "interactive",
          model: null,
          archived: false,
        };
        const mode = new URLSearchParams(location.search).get("folderComposition");
        const candidates = new URLSearchParams(location.search).has("manyImports")
          ? Array.from({ length: 151 }, (_, index) => ({
              ...base,
              path: `/fixture/${index}.jsonl`,
              providerSessionId: `fixture-${index}`,
            }))
          : mode
            ? [
                base,
                {
                  ...base,
                  path: "/fixture/b.jsonl",
                  providerSessionId: "fixture-b",
                  cwd: "/fixture/other",
                },
                ...(mode === "mixed"
                  ? ["missing-one", "missing-two"].map((id) => ({
                      ...base,
                      path: `/fixture/${id}.jsonl`,
                      providerSessionId: id,
                      cwd: `/lost/${id}`,
                      cwdExists: false,
                    }))
                  : []),
              ]
            : [base];
        return { candidates, filesScanned: candidates.length, filesSkipped: 0, elapsedMs: 5 };
      }
      if (
        command === "remote_request" &&
        (args as { method?: string }).method === "sessions.importKeys"
      )
        return [];
      const answer = answerLocalHost(command, args as object | undefined);
      if (answer !== undefined) return answer;
      if (command === "import_read_claude") throw new Error("Fixture transcript unavailable");
      if (command.startsWith("plugin:event|")) return null;
      return undefined;
    },
    { shouldMockEvents: true },
  );
}

const reviewFixture = new URLSearchParams(location.search).get("reviewFixture");
const removedWorktreeFixture = new URLSearchParams(location.search).has("removedWorktree");
if (removedWorktreeFixture) {
  mockIPC(
    (command) => {
      if (command !== "git_worktrees") return null;
      return {
        defaultRoot: "/trees",
        worktrees: [
          { path: "/fixture", branch: "main", head: "abc123", isMain: true },
          { path: "/trees/feature", branch: "feature", head: "abc123", isMain: false },
        ],
      };
    },
    { shouldMockEvents: true },
  );
}
let checkpointReads = 0;
const checkpointDirectories: string[] = [];
if (reviewFixture !== null) {
  mockIPC(
    (command, args) => {
      const request = args as
        | { method?: string; params?: { command?: string; args?: { cwd: string } } }
        | undefined;
      if (
        command === "remote_request" &&
        request?.method === "workspace.run" &&
        request.params?.command === "session_checkpoint_status"
      ) {
        checkpointReads++;
        const { cwd } = request.params.args!;
        checkpointDirectories.push(cwd);
        if (reviewFixture === "scratch-missing") throw new Error("ENOENT: scratch is missing");
        if (reviewFixture === "worktree-busy" && checkpointReads === 1)
          throw new Error("Workspace checkpoint is still recording this turn");
        return {
          files: [
            {
              path: `${cwd}/src/example.ts`,
              relative: "src/example.ts",
              status: "modified",
              additions: 7,
              deletions: 2,
              exact: true,
              undoable: false,
            },
          ],
        };
      }
      if (command.startsWith("plugin:event|")) return null;
      const answer = answerLocalHost(command, args as object | undefined);
      if (answer !== undefined && answer !== null) return answer;
      throw new Error(`Unavailable in review fixture: ${command}`);
    },
    { shouldMockEvents: true },
  );
}

// The actual pane owns its Composer + PooledTranscript/AgentTranscript composition.
// Only native/provider boundaries and the outer controller callbacks are simulated.
const unavailable = async () => {
  throw new Error("No live provider in session usability fixture");
};
registerHarness({
  id: "claude",
  live: true,
  canSteer: true,
  sendTurn: unavailable,
  steerTurn: unavailable,
  cancelTurn: unavailable,
  stopSession: unavailable,
  forgetSession: unavailable,
  respondApproval: () => {},
  bindSession: () => {},
});
const modelId = "claude:usability-long";
const modelName = "Claude Sonnet research model with a deliberately long descriptive name";
setHarnessModels("claude", [
  { id: modelId, nativeId: "usability-long", harness: "claude", name: modelName },
]);
const modelSource = {
  modelsFor,
  resolve: resolveModel,
  find: findModel,
  available: () => true,
  probed: () => true,
  refresh: () => {},
  ...(new URLSearchParams(location.search).has("accountFixture")
    ? {
        accounts: {
          claude: [
            { id: "work", label: "Work" },
            { id: "personal", label: "Personal" },
          ],
        },
      }
    : {}),
};
const sessionId = "integrated-session-usability";
const historyFixture = new URLSearchParams(location.search).has("historyFixture");
const historyBlocks: Block[] = Array.from({ length: 32 }, (_, index) => ({
  id: `history-${index}`,
  role: index % 2 === 0 ? "user" : "assistant",
  text: `${index % 2 === 0 ? "Request" : "Response"} ${Math.floor(index / 2) + 1}`,
}));
let finishHistoryPage: (() => void) | undefined;
/** `session`: the pane has no copy yet. `history`: a read-only transcript reads its first messages. */
const loadingFixture = new URLSearchParams(location.search).get("loadingFixture");
const baseBlocks: Block[] = [
  {
    id: "user",
    role: "user",
    durationMs: 1200,
    text: new URLSearchParams(location.search).has("attachmentToken")
      ? "Inspect [file1] and explain the next safe step."
      : "Inspect the attached report and explain the next safe step.",
    attachments: [
      {
        id: "report",
        kind: "file",
        name: "workspace-report.csv",
        mimeType: "text/csv",
        size: 15,
        data: btoa("Name,Value\nA,1\n"),
      },
    ],
  },
  {
    id: "reply",
    role: "assistant",
    text: "The report is ready for review. See `src/example.ts`. Your draft and selected model remain available below.",
  },
];
const secondOpinionFixture = new URLSearchParams(location.search).has("secondOpinion");
const secondOpinionBlocks: Block[] = [
  {
    id: "opinion-origin",
    role: "system",
    text: "Second opinion on Shop search",
    branchOrigin: {
      sessionId: "shop-search",
      blockId: "shop-reply",
      title: "Shop search",
      kind: "secondOpinion",
    },
  },
  {
    id: "opinion-request",
    role: "user",
    durationMs: 1200,
    text: "Give a second opinion on the shop search.",
    secondOpinion: { from: "codex", to: "claude", request: "Add shop filters", files: 2 },
  },
  { id: "opinion-reply", role: "assistant", text: "The price filter misses an empty range." },
];
const initial: Session = {
  ...newSession(
    "claude",
    machineFixture === "projectless" || reviewFixture?.startsWith("scratch-") ? "~" : "/fixture",
    modelId,
  ),
  id: sessionId,
  title: "Integrated usability conversation with a long project title",
  ...(reviewFixture === "worktree-busy" ? { worktreeCwd: "/fixture-worktree" } : {}),
  ...(removedWorktreeFixture ? { worktreeCwd: "/trees/deleted", worktreeRemoved: true } : {}),
  blocks: machineFixture
    ? []
    : historyFixture
      ? historyBlocks.slice(12)
      : new URLSearchParams(location.search).has("socialDiscussion")
        ? []
        : removedWorktreeFixture
          ? [
              ...baseBlocks,
              { id: "failed-send", role: "user", text: "Continue with the report" },
              {
                id: "failed-checkout",
                role: "system",
                notice: "error",
                text: "Sistem belirtilen dosyayı bulamıyor. (os error 2)",
              },
            ]
          : secondOpinionFixture
            ? secondOpinionBlocks
            : baseBlocks,
  ...(loadingFixture ? { blocks: [] } : {}),
  ...(historyFixture ? { historyPartial: true } : {}),
  rewindHistory: new URLSearchParams(location.search).has("rewindFixture")
    ? [
        {
          id: "rewind-1",
          createdAt: 1700000000000,
          fromBlockId: "old-user",
          blocks: [{ id: "old-user", role: "user", text: "Earlier fixture message" }],
        },
      ]
    : undefined,
  context: { used: 64000, window: 128000 },
};
setComposerDraft(sessionId, "Keep this integrated draft");
setComposerAttachments(sessionId, [
  {
    id: "draft-file",
    kind: "file",
    name: "draft-context.txt",
    mimeType: "text/plain",
    size: 7,
    data: btoa("context"),
  },
]);
const events = {
  sends: 0,
  stops: 0,
  approvals: 0,
  queueAttempts: 0,
  historyPages: 0,
  machine: "",
  get checkpointReads() {
    return checkpointReads;
  },
  checkpointDirectories,
};
// The real pane resolves approval identity from the canonical session store.
// This computer's Host is known and owns the folder, as after the app started.
if (!machineFixture) {
  setLocalHostMachine(fixtureLocalHost);
  setLocalHostProject({ id: "fixture-project", cwd: "/fixture", name: "fixture" });
}
setSessions([initial]);
fixtureHost.current = () => getSessions().find((entry) => entry.id === sessionId);
type Mode = "idle" | "working" | "approval" | "unknown" | "tools" | "long";
type FixtureControl = {
  mode: (mode: Mode) => void;
  remount: () => void;
  events: typeof events;
  finishHistoryPage: () => void;
};
declare global {
  interface Window {
    sessionUsability: FixtureControl;
  }
}

function Fixture() {
  const session = useSessionsSelector((sessions) =>
    sessions.find((entry) => entry.id === sessionId)!,
  );
  const setSession = (update: Session | ((previous: Session) => Session)) =>
    setSessions((sessions) =>
      sessions.map((entry) =>
        entry.id === sessionId ? (typeof update === "function" ? update(entry) : update) : entry,
      ),
    );
  const [revision, setRevision] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(false);
  useEffect(() => {
    fixtureHost.approve = (requestId, decision) => {
      events.approvals++;
      setSession((value) => ({
        ...value,
        busy: false,
        blocks: value.blocks.map((block) =>
          block.approval?.requestId === requestId
            ? { ...block, approval: { ...block.approval, decided: decision } }
            : block,
        ),
      }));
    };
    window.sessionUsability = {
      events,
      finishHistoryPage: () => finishHistoryPage?.(),
      remount: () => setRevision((value) => value + 1),
      mode: (mode) => {
        if (mode === "unknown") {
          const owner = beginDeliveryProgress(sessionId, "queued", "provider");
          updateDeliveryProgress(sessionId, owner, "unknown");
        }
        setSession((previous) => ({
          ...previous,
          busy: mode === "working" || mode === "approval",
          blocks:
            mode === "approval"
              ? [
                  ...baseBlocks,
                  {
                    id: "approval",
                    role: "tool",
                    text: "Run pnpm test",
                    tool: { kind: "shell", status: "pending" },
                    approval: {
                      requestId: 7,
                      occurrenceId: "00000000-0000-4000-8000-000000000007",
                    },
                  },
                ]
              : mode === "tools"
                ? [
                    ...baseBlocks,
                    {
                      id: "failed-command",
                      role: "tool",
                      text: "pnpm test",
                      tool: {
                        kind: "shell",
                        status: "failed",
                        detail:
                          "Test runner exited before completion. Retry after fixing the configuration.",
                        output: Array.from(
                          { length: 80 },
                          (_, index) =>
                            `Saved output line ${index + 1}: workspace-validation-result-${"path/".repeat(20)}`,
                        ).join("\n"),
                        preview: { kind: "shell", title: "pnpm test --workspace" },
                      },
                    },
                  ]
                : mode === "long"
                  ? [
                      ...baseBlocks,
                      {
                        id: "long-answer",
                        role: "assistant",
                        text:
                          "## Review results\n\n" +
                          "This saved response keeps the explanation readable while retaining the complete report. ".repeat(
                            14,
                          ) +
                          "\n\n| File | Result |\n| --- | --- |\n| " +
                          "very-long-project-directory/".repeat(12) +
                          "report.json | Ready for review |\n\n```text\n" +
                          "saved-output/".repeat(60) +
                          "\n```",
                      },
                    ]
                  : baseBlocks,
          queuedMessages:
            mode === "unknown"
              ? [
                  {
                    id: "queued",
                    text: "Retained follow-up with unknown delivery",
                    attachments: [],
                    deliveryUnknown: true,
                  },
                ]
              : [],
          queueStatus: mode === "unknown" ? "paused" : "active",
        }));
      },
    };
  }, []);
  const noop = () => {};
  const props: SessionPaneProps = {
    session,
    visible: true,
    focused: true,
    inSplit: false,
    composerFocused: false,
    recents: [],
    hideProjectPicker: true,
    onFocus: noop,
    onClose: noop,
    onCwdChange: noop,
    onSessionMachineChange: machineFixture
      ? (_, environmentId) => {
          events.machine = environmentId ?? "";
        }
      : undefined,
    onBranchChange: noop,
    onWorktreeChange: removedWorktreeFixture
      ? async (_id, tree) => setSession((value) => sessionInWorktree(value, tree))
      : undefined,
    onWorkspaceModeChange: noop,
    onWorktreeBaseChange: noop,
    onModelChange: (_id, harness, model) => setSession((value) => ({ ...value, harness, model })),
    onSelectProviderAccount: noop,
    onModelSettingsChange: noop,
    onRuntimeModeChange: noop,
    onSubmit: () => {
      events.sends++;
      return false;
    },
    onSaveDraft: () => false,
    remoteHistoryHasMore: historyFixture && session.blocks.length < historyBlocks.length,
    remoteHistoryLoading: historyLoading,
    remoteSessionLoading: loadingFixture === "session",
    onLoadRemoteHistory: historyFixture
      ? async () => {
          events.historyPages++;
          setHistoryLoading(true);
          await new Promise<void>((resolve) => {
            finishHistoryPage = resolve;
          });
          setSession((value) => ({
            ...value,
            blocks: historyBlocks,
          }));
          setHistoryLoading(false);
          return 12;
        }
      : undefined,
    onRemoveDraft: () => false,
    onStop: () => {
      events.stops++;
      setSession((value) => ({ ...value, busy: false }));
    },
    onCompactContext: () => false,
    onPlaceSessionInFolder: noop,
    onDeleteQueuedMessage: noop,
    onEditQueuedMessage: noop,
    onQueuedMessageEditingChange: noop,
    onSteerQueuedMessage: () => {
      events.queueAttempts++;
      return false;
    },
    onResumeQueue: () => {
      events.queueAttempts++;
      return false;
    },
    onUsageLimitResumeAtReset: noop,
    onUsageLimitDismiss: noop,
    // The Host stand-in sends decisions, as the pane's own connection does.
    onApproval: noop,
    onQuestionReply: noop,
    onOpenFile: noop,
    onOpenDiff: noop,
    onSecondOpinion: noop,
    onOpenPlan: noop,
    onBuildPlan: noop,
    onNewTerminal: noop,
  };
  return (
    <main
      className="relative h-dvh min-h-0 min-w-0 bg-[var(--ui-surface)] text-content"
      data-integrated-session
    >
      <ModelSourceContext.Provider value={modelSource}>
        {loadingFixture === "history" ? (
          <AgentTranscript sessionId={sessionId} blocks={[]} historyLoading visible />
        ) : new URLSearchParams(location.search).has("socialDiscussion") ? (
          <SessionDiscussionFixture {...props} />
        ) : (
          <SessionPane key={revision} {...props} />
        )}
      </ModelSourceContext.Provider>
    </main>
  );
}
function ProviderUsageFixture({ provider }: { provider: "claude" | "grok" }) {
  const [refreshed, setRefreshed] = useState(false);
  const now = 1790000000000;
  const isClaude = provider === "claude";
  const failed = isClaude && !refreshed;
  return (
    <UsageProviderChip
      now={now}
      usageOnly
      accountId="default"
      accounts={
        isClaude
          ? [
              { provider: "claude", id: "default", label: "Personal", color: "green" },
              { provider: "claude", id: "bycoda", label: "bycoda", color: "orange" },
            ]
          : undefined
      }
      onRefresh={async () => setRefreshed(true)}
      onConsumeReset={isClaude ? async () => "reset" : undefined}
      limits={{
        provider,
        session: failed ? { usedPercent: 100, windowMinutes: 300, resetsAt: now - 1 } : null,
        weekly: {
          usedPercent: isClaude ? 2 : 8,
          windowMinutes: 10080,
          resetsAt: now + (isClaude ? 149 : 145) * 3_600_000,
        },
        monthly: null,
        resetCredits: isClaude
          ? {
              availableCount: 3,
              credits: ["first", "second", "third"].map((id) => ({
                id,
                kind: "fable",
                status: "available",
                resetType: "unknown",
                grantedAt: null,
                expiresAt: now + 2314 * 3_600_000,
                title: null,
                description: null,
              })),
            }
          : null,
        updatedAt: refreshed ? now : now - (isClaude ? 300 : 6) * 60_000,
        error: failed ? "Fixture quota request failed" : null,
        status: failed ? "error" : "ok",
      }}
    />
  );
}

const providerUsageFixture = new URLSearchParams(location.search).get("providerUsage");
applyThemePreference(new URLSearchParams(location.search).has("light") ? "light" : "dark");
void languageReady.then(() =>
  createRoot(document.getElementById("root")!).render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {new URLSearchParams(location.search).has("accountUsageFixture") ? (
        <main>
          <AccountUsageMeters now={1790000000000} limits={undefined} />
          <AccountUsageMeters
            now={1790000000000}
            limits={{
              provider: "codex",
              session: { usedPercent: 42, windowMinutes: 300, resetsAt: 1790010000000 },
              weekly: { usedPercent: 81, windowMinutes: 10080, resetsAt: 1790020000000 },
              monthly: null,
              updatedAt: 1790000000000,
              error: null,
              status: "ok",
            }}
          />
        </main>
      ) : new URLSearchParams(location.search).get("projectVisual") === "background" ? (
        <ProjectBackgroundDialog project="/fixture/project" name="Fixture" onClose={() => {}} />
      ) : new URLSearchParams(location.search).get("projectVisual") === "rail" ? (
        <RailBackgroundControls
          value={{ body: { color: "#123456", opacity: 25 } }}
          color="#654321"
          group
          onChange={() => {}}
        />
      ) : providerUsageFixture === "claude" || providerUsageFixture === "grok" ? (
        <ProviderUsageFixture provider={providerUsageFixture} />
      ) : new URLSearchParams(location.search).get("projectVisual") === "usageUnavailable" ? (
        <UsageProviderChip
          now={1790000000000}
          onRefresh={async () => {}}
          limits={{
            provider: "codex",
            session: null,
            weekly: null,
            monthly: null,
            resetCredits: null,
            updatedAt: 1790000000000,
            error: "No Codex usage data",
            status: "unavailable",
          }}
        />
      ) : new URLSearchParams(location.search).get("projectVisual") === "usage" ? (
        <UsageProviderChip
          now={1790000000000}
          onRefresh={async () => {}}
          limits={{
            provider: "codex",
            session: { usedPercent: 42, windowMinutes: 300, resetsAt: 1790010000000 },
            weekly: { usedPercent: 81, windowMinutes: 10080, resetsAt: 1790020000000 },
            monthly: null,
            resetCredits: {
              availableCount: 1,
              credits: [
                {
                  id: "fixture",
                  resetType: "codexRateLimits",
                  status: "available",
                  grantedAt: 1789990000000,
                  expiresAt: 1790090000000,
                  title: "Fixture reset",
                  description: "Fixture",
                },
              ],
            },
            updatedAt: 1790000000000,
            error: null,
            status: "ok",
          }}
        />
      ) : new URLSearchParams(location.search).has("resumeFixture") ? (
        <ResumeTurnRow
          block={{ id: "fixture-resume", role: "user", text: "Continue the retained draft." }}
          kind="resume"
        />
      ) : removeProjectParam ? (
        <RemoveProjectDialog
          name="bycoda"
          path="/work/bycoda"
          onCancel={() => {}}
          onConfirm={() => {}}
        />
      ) : new URLSearchParams(location.search).has("deleteSession") ? (
        // The real caller always passes the unused-worktree path, so the checkbox is part of the prompt.
        <DeleteSessionDialog
          title="Investigate why the nightly sync job fails only on the staging runner after the proxy change"
          unusedWorktree="C:/Users/demo/.bycoda/worktrees/bycoda/nightly-sync-3f9a"
          onClose={() => {}}
        />
      ) : new URLSearchParams(location.search).has("providerSignIn") ? (
        // `?providerSignIn=running|error|complete`; bare `?providerSignIn` stays idle.
        <ProviderSignInPanel
          harness="claude"
          state={providerSignInState}
          error={
            providerSignInState === "error"
              ? "The sign-in window was closed before it finished. Try again."
              : null
          }
          onSignIn={() => {}}
        />
      ) : new URLSearchParams(location.search).has("controlDialogs") ? (
        new URLSearchParams(location.search).get("controlDialogs") === "folders" ? (
          <AdditionalDirsDialog project="/fixture/project" name="Fixture" onClose={() => {}} />
        ) : (
          <SessionImportDialog onClose={() => {}} onImported={() => {}} />
        )
      ) : (
        <Fixture />
      )}
    </QueryClientProvider>,
  ),
);
