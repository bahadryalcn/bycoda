// @vitest-environment happy-dom
import { act, createElement, Fragment, useCallback, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { createAppQueryClient } from "../../../shared/lib/queryClient";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { setLanguagePreference, t } from "../../../shared/i18n";
import { ToastRegion, type ToastAnnouncement } from "../../../shared/ui/ToastRegion";
import { SessionPane, type SessionPaneProps } from "../../sessions/ui/SessionPane";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import {
  saveProviderAccount,
  setDefaultProviderAccount,
} from "../../providers/model/providerAccounts";
import { PaneTree } from "../../workspace/ui/PaneTree";
import { leaf } from "../../workspace/model/layout";
import { TitleBar } from "../../../app/shell/TitleBar";
import { remoteSessionState } from "../model/remoteSessionState";
import { mergeQueueChange, type SharedQueue } from "../model/sharedQueue";
import { deliveryResolverFor } from "../../sessions/model/deliveryReview";
import type { Block, Session } from "../../sessions/model/session";
import { getSessions, resetSessionsStore, setSessions } from "../../sessions/model/sessionsStore";
import { DELEGATION_PARENT_KEY } from "../../../shared/model/host-contracts/delegation";
import { rewindConversationBeforeMessage } from "../../sessions/model/conversationRewind";
import { SHELL_FOLLOW_UP_PROMPT } from "../../sessions/model/shellRun";
import type { AgentModel } from "../../sessions/model/models";
import {
  loadRecentModelChoices,
  resetHarnessModelOverlays,
  resetDisabledModels,
  saveModelEnabled,
} from "../../sessions/model/models";
import {
  additionalDirsForSession,
  saveSessionAdditionalDirs,
} from "../../projects/public/additionalDirs";
import { saveAdditionalDirs } from "../../projects/model/additionalDirs";
import { rememberRemoteProject, remoteProjectFor } from "../model/remoteProjects";
import { RemoteSession, type RemoteSessionOverrides } from "./RemoteSession";
import { saveRemoteAutoReconnect } from "../../settings/model/settings";
import { outputTest } from "./RemoteSession.output.test-support";
import { outboxFixture } from "./remoteSessionOutboxFixture";
import { effort, settle, tooltipText, typeText } from "./RemoteSession.test-support";
import {
  cachedDescriptors,
  describeSessionHost,
  preloadRemoteSession,
  resetRemoteSessionCachesForTests,
} from "../model/remoteSessionSnapshotCache";
import {
  REMOTE_CAPABILITIES_TTL_MS,
  adoptRemoteMachineInventory,
  recordRemoteCapabilities,
  rememberRemoteSession,
  sessionAccessForMachine,
  remoteSessionFor,
  resetRemoteSessionReadsForTests,
} from "../model/connections";
import { invalidateConnection } from "../model/remoteLifecycle";
import "../model/remoteCommands";
import { requestRemoteStatusRead } from "../model/remoteStatusReads";
import { remoteCreateIntent, resetRemoteCreateIntentsForTests } from "../model/remoteCreateIntent";
import {
  notifyRemoteRecovered,
  readRemoteConnection,
  recordRemoteConnection,
  resetRemoteHealth,
  subscribeRemoteRecovered,
} from "../model/remoteHealth";
import { resetAutoContinueForTests } from "../../sessions/model/autoContinue";
import {
  admitDurableRemoteCommand,
  markDurableRemoteCommandStopped,
  readDurableRemoteCommand,
  readDurableRemoteEntry,
  savePendingRemoteCommand,
} from "../model/remoteOutbox";
import { DESKTOP_CONTROL_RECEIPTS_CAPABILITY } from "../model/desktopControlCapability";
import { resetRemoteQueuesForTests } from "../model/useRemoteQueue";
import { resetRemoteStopsForTests } from "../model/remoteTurnStop";
import { resetRemoteMachineChannelsForTests } from "../model/remoteMachineChannel";
import {
  readRemotePageCache,
  writeRemotePageCache,
  type RemotePageSnapshot,
} from "../model/remotePageCache";
import { watchKey, watchRun, watchedRun } from "../model/remoteTurnWatch";
import {
  clearComposerDraft,
  setComposerAttachments,
  setComposerDraft,
} from "../../sessions/model/draftCache";
import { captureApprovalRequest, readApprovalIntent } from "../../sessions/model/approvalIntents";
import { captureRemoteSessionActions } from "../model/remoteSessionActions";
import { saveDraftTarget } from "../model/draftTarget";
import { handedOverRequest, handOverFirstRequest } from "../model/firstRequest";
import { receiptKey, saveReceipt } from "../../tasks/model/sessionTaskReceipts";
import { beginResume } from "../model/resumeAttempts";
import { forgetMachineProviderDefaults } from "../model/machineDraftDefaults";
import { sendInProgress } from "../model/sendInProgress";
import {
  EMPTY_MACHINE_PROVIDER_DEFAULTS,
  HOST_PROVIDER_DEFAULTS,
  type MachineProviderDefaults,
} from "../../../shared/model/host-contracts/provider-defaults";
import type { AgentTextOptions } from "../model/agentText";
import { subscribeSideQuestionAsked } from "../model/sideQuestions";
import { appRequestCommandId } from "../../../shared/lib/id/appRequestId";
import { createApprovalOccurrenceId } from "../../../shared/model/approvalOccurrence";
import type {
  HostCommand,
  HostDescriptor,
  HostModelCatalog,
  HostSession,
  SessionSync,
  RemoteMachine,
} from "../model/protocol";
import { preloadModelPicker } from "../../sessions/ui/ModelPicker";
import { invalidateMachineSnapshot } from "../../automations/model/machineSnapshot";
import { ensureLocalHost, ensureLocalHostProject } from "../model/localHost";
import {
  keepUnsentMessage,
  resetUnsentMessagesForTests,
  syncUnsentMessages,
  unsentMessages,
} from "../model/unsentMessageStore";
import {
  prefetchLocalSessionPage,
  localSessionPagePreview,
} from "../model/localSessionPagePreview";
import { hostSessionBinding, saveHostSessionBinding } from "../model/sessionExecutionBinding";
import { newDefaultSession, type RuntimeMode } from "../../sessions/model/session";

/**
 * A new conversation in a local project. Every local session belongs to this computer's Host, so
 * the shell only needs the Host project registered; its owner is derived from that project.
 */
async function newLocalHostSession(cwd: string, runtimeMode?: RuntimeMode): Promise<Session> {
  await ensureLocalHostProject(cwd);
  return newDefaultSession(cwd, runtimeMode);
}

const transportProbe = vi.hoisted(() => ({
  current: undefined as RemoteSessionOverrides | undefined,
}));
/** Overrides for the usage budget gate: unset, the real rules and readings apply. */
const budgetGate = vi.hoisted(() => ({
  rules: undefined as unknown[] | undefined,
  check: undefined as ((session: Session) => Promise<unknown>) | undefined,
}));
vi.mock("../../usage/public/sendBudgetGate", async (original) => {
  const real = await original<typeof import("../../usage/public/sendBudgetGate")>();
  return {
    ...real,
    blockingUsageBudgets: (...args: Parameters<typeof real.blockingUsageBudgets>) =>
      (budgetGate.rules as ReturnType<typeof real.blockingUsageBudgets>) ??
      real.blockingUsageBudgets(...args),
    checkSendBudgets: (...args: Parameters<typeof real.checkSendBudgets>) =>
      budgetGate.check
        ? (budgetGate.check(args[0]) as ReturnType<typeof real.checkSendBudgets>)
        : real.checkSendBudgets(...args),
  };
});
const appWork = vi.hoisted(() => ({
  createSessionTask: vi.fn(),
  openAutomationProposal: vi.fn(),
  openWorkBoardAt: vi.fn(),
  copySessionTaskRecords: vi.fn(),
}));
vi.mock("../../tasks/public/sessionTaskReceipts", async (original) => {
  const real = await original<typeof import("../../tasks/public/sessionTaskReceipts")>();
  return {
    ...real,
    copySessionTaskRecords: (from: string, to: string) => {
      appWork.copySessionTaskRecords(from, to);
      real.copySessionTaskRecords(from, to);
    },
    keepRecordsOnDiscard: (from: string, to: string) => {
      appWork.copySessionTaskRecords(from, to);
      return real.keepRecordsOnDiscard(from, to);
    },
  };
});
vi.mock("../../tasks/public/workBoard", async (original) => ({
  ...(await original<typeof import("../../tasks/public/workBoard")>()),
  openWorkBoardAt: appWork.openWorkBoardAt,
}));
/** The Host's draft rows, for tests that need unsent messages to be saved. */
const hostDrafts = vi.hoisted(() => ({ rows: undefined as Map<string, object> | undefined }));
vi.mock("../model/localHost", async (original) => {
  const real = await original<typeof import("../model/localHost")>();
  return {
    ...real,
    localHostRequest: async (method: string, params: { sessionId: string; draft: object }) => {
      const { rows } = hostDrafts;
      if (rows && method === "queues.attachmentIds") return { queues: {} };
      if (!rows || !method.startsWith("composerDrafts."))
        return real.localHostRequest(method, params);
      if (method.endsWith(".set")) rows.set(params.sessionId, structuredClone(params.draft));
      if (method.endsWith(".clear")) rows.delete(params.sessionId);
      return {
        drafts: [...rows].map(([sessionId, draft]) => ({
          sessionId,
          draft: structuredClone(draft),
        })),
        revision: 1,
      };
    },
  };
});
vi.mock("../../tasks/public/taskCreation", async (original) => ({
  ...(await original<typeof import("../../tasks/public/taskCreation")>()),
  createSessionTask: appWork.createSessionTask,
}));
vi.mock("../../automations/public/proposal", async (original) => ({
  ...(await original<typeof import("../../automations/public/proposal")>()),
  openAutomationProposal: appWork.openAutomationProposal,
}));
vi.mock("../model/sessionExecutionBinding", async (original) => ({
  ...(await original<typeof import("../model/sessionExecutionBinding")>()),
}));
const streamRenders = vi.hoisted(() => ({ pane: 0, composer: 0 }));
vi.mock("../../../shared/lib/performanceTrace", async (original) => {
  const real = await original<typeof import("../../../shared/lib/performanceTrace")>();
  return {
    ...real,
    useSessionPerformanceTrace: (...args: Parameters<typeof real.useSessionPerformanceTrace>) => {
      streamRenders.pane += 1;
      return real.useSessionPerformanceTrace(...args);
    },
  };
});
vi.mock("../../settings/public/composerSpelling", async (original) => {
  const real = await original<typeof import("../../settings/public/composerSpelling")>();
  return {
    ...real,
    useComposerSpelling: () => {
      streamRenders.composer += 1;
      return real.useComposerSpelling();
    },
  };
});
vi.mock("../model/remoteOutboxDatabase", async (original) => ({
  ...(await original<typeof import("../model/remoteOutboxDatabase")>()),
  // Imported lazily: vi.mock factories are hoisted above this file's imports.
  ...(await import("./remoteSessionOutboxFixture")).outboxDatabaseMock,
}));
// Observe the real transport's render-probe contract without changing its props,
// the pane, or Composer's fail-closed creation policy. Creation transport tests
// call these callbacks explicitly; they do not claim that UI creation is wired.
vi.mock("./RemoteSession", async (importOriginal) => {
  const original = await importOriginal<typeof import("./RemoteSession")>();
  return {
    ...original,
    RemoteSession: (props: ComponentProps<typeof original.RemoteSession>) =>
      createElement(original.RemoteSession, {
        ...props,
        render: (overrides: RemoteSessionOverrides) => {
          transportProbe.current = overrides;
          return props.render(overrides);
        },
      }),
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: vi.fn(() => false),
  invoke: vi.fn(),
}));
vi.mock("../../../app/shell/WindowControls", () => ({ WindowControls: () => null }));
vi.mock("@tauri-apps/api/window", () => ({
  // Visibility watchers (a state illustration) read and follow the native window state.
  getCurrentWindow: () => ({
    label: "main",
    setTitle: async () => {},
    onResized: async () => () => {},
    onFocusChanged: async () => () => {},
    isMaximized: async () => false,
    isFullscreen: async () => false,
    isVisible: async () => true,
    isMinimized: async () => false,
    isFocused: async () => true,
  }),
  getAllWindows: async () => [{ label: "main" }],
}));
vi.mock("../model/remotePageCache", () => ({
  remotePageDeletionRevision: 0,
  readRemotePageCache: vi.fn(),
  writeRemotePageCache: vi.fn(),
  flushRemotePageCache: vi.fn().mockResolvedValue(undefined),
  deleteRemotePageCache: vi.fn(),
  forgetDeletedRemotePage: vi.fn(),
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("../../sessions/ui/AgentTranscript", () => ({
  AgentTranscript: ({
    blocks,
    busy,
    remoteHistoryHasMore,
    onLoadRemoteHistory,
    onSendDraft,
    onRemoveDraft,
    onOpenFile,
    onOpenDiff,
  }: {
    blocks: Block[];
    busy: boolean;
    remoteHistoryHasMore?: boolean;
    onLoadRemoteHistory?: () => void;
    onSendDraft?: (block: Block) => void;
    onRemoveDraft?: (block: Block) => void;
    onOpenFile?: (path: string) => void;
    onOpenDiff?: (path: string) => void;
  }) =>
    createElement(
      "ol",
      {
        "aria-label": "Transcript",
        "data-busy": busy,
        "data-history": String(!!remoteHistoryHasMore),
      },
      createElement("button", {
        "aria-label": "Open transcript file",
        onClick: () => onOpenFile?.("src/app.ts"),
      }),
      remoteHistoryHasMore
        ? createElement("button", {
            "aria-label": "Load earlier messages",
            onClick: () => void onLoadRemoteHistory?.(),
          })
        : null,
      createElement("button", {
        "aria-label": "Open transcript diff",
        onClick: () => onOpenDiff?.("src/app.ts"),
      }),
      blocks.map((block) =>
        createElement(
          "li",
          { key: block.id },
          block.text,
          block.draft && onSendDraft
            ? createElement(
                "button",
                {
                  "aria-label": "Send remote draft",
                  onClick: () => onSendDraft(block),
                },
                "Send draft",
              )
            : null,
          block.draft && onRemoveDraft
            ? createElement(
                "button",
                {
                  "aria-label": "Remove remote draft",
                  onClick: () => onRemoveDraft(block),
                },
                "Remove draft",
              )
            : null,
        ),
      ),
    ),
}));

const machine: RemoteMachine = {
  id: "machine",
  name: "Home server",
  endpoint: "ssh://me@home",
  environmentId: "env",
};
const gpt: AgentModel = {
  id: "codex:gpt-test",
  harness: "codex",
  name: "GPT Test",
  nativeId: "gpt-test",
  settings: [effort("reasoningEffort", "medium")],
};
const cursor: AgentModel = {
  id: "cursor:composer-test",
  harness: "cursor",
  name: "Composer Test",
  nativeId: "composer-test",
  settings: [],
};

let root: Root;
let container: HTMLDivElement;
let host: HostSession | undefined;
let catalog: HostModelCatalog | Error;
let providers: HostDescriptor["providers"];
let harnessSwitchSupported = false;
let accountSwitchSupported = false;
let attachmentOwnershipSupported = false;
let worktreeReattaches: unknown[] = [];
let steerSupported = false;
let lazyHistorySupported = false;
let inlineSyncSupported = false;
let inlineDelta: SessionSync | undefined;
let conversationRewindSupported = false;
let managedCreationSupported = true;
let contextReplaySupported = true;
let noteContextSupported = true;
let handoffCardSupported = true;
let ciContextSupported = true;
let agentTextSupported = true;
let secondOpinionSupported = true;
/** The machine's provider defaults; unset, the Host keeps none. */
let hostDefaults: (() => Promise<MachineProviderDefaults>) | undefined;
let workspaceDefaultMode: "current" | "worktree" = "current";
let additionalDirsSupported = false;
let creationV2Supported = false;
let workspacePreparationFailure: string | undefined;
let machineSessionDeleted = false;
let machineSessionRevisionHint: number | undefined;
let machineChangesFailure: string | undefined;
let machineChangesReset = false;
let historyReadDelay: Promise<void> | undefined;
let tailReadDelay: Promise<void> | undefined;
let commands: HostCommand[];
let projectKey: string;
let syncDelay: Promise<void> | undefined;
let dispatchDelay: Promise<void> | undefined;
let attachmentReadDelay: Promise<void> | undefined;
let describeDelay: Promise<void> | undefined;
let steerFailure: string | undefined;
let shellFailure: string | undefined;
/** What the host answers to a `send` (a refusal, as the other computer's turn makes it). */
let sendFailure: string | undefined;
let createFailure: string | undefined;
/** Makes a Stop fail the way a Host that could not confirm it does; `before` runs on the Host first. */
let cancelFailure: { message: string; before?: () => void } | undefined;
let commandStatusSupported = false;
let approvalOccurrenceSupported = true;
let desktopControlReceiptsSupported = true;
let statusRequests: string[];
let answerFailure: string | undefined;
let receiptRunId: string | undefined;
/** The host keeps the queue (`sessions.queue`); the test plays the host's side of it. */
let sharedQueueSupported = false;
let hostQueue: SharedQueue = { messages: [], revision: 0 };
let queueReadFailed = false;
let branchFailure: string | undefined;
/** Opens every Details disclosure on the page and returns the page text, raw failures included. */
const detailsText = async () => {
  for (const trigger of [...document.querySelectorAll("button")].filter(
    (entry) => entry.textContent === "Details",
  ))
    await act(async () => trigger.click());
  return document.body.textContent ?? "";
};
let branchActionFailure: string | undefined;
// False when a test needs "dev" as a free branch rather than one held by a worktree.
let devWorktree = true;
let currentBranch: string;
let createdBranch: string | undefined;
let createdWorktree: string | undefined;
let deletedSessions: string[];
/** What the session store holds for a host chat's queue, and what the app wrote to it. */
let savedQueue: unknown;
let queueWrites: { sessionId: string; queue: unknown }[];
/** While set, every request to the machine fails with this error. */
let machineDown: string | undefined;
const unreachable = "Machine is unreachable. Check the host and SSH tunnel, then reconnect.";

beforeEach(() => {
  // A send that has to wait is saved on this computer's Host first.
  hostDrafts.rows = new Map();
  appWork.copySessionTaskRecords.mockReset();
  resetUnsentMessagesForTests();
  outboxFixture.entries.clear();
  outboxFixture.settlements.clear();
  outboxFixture.modern.clear();
  outboxFixture.revision = 0;
  outboxFixture.unavailable = false;
  outboxFixture.failWrites = false;
  outboxFixture.afterCommit = undefined;
  approvalOccurrenceSupported = true;
  desktopControlReceiptsSupported = true;
  commandStatusSupported = false;
  statusRequests = [];
  transportProbe.current = undefined;
  invalidateMachineSnapshot();
  vi.mocked(invoke).mockReset();
  vi.mocked(readRemotePageCache).mockReset().mockResolvedValue(undefined);
  vi.mocked(writeRemotePageCache).mockReset().mockResolvedValue(undefined);
  resetRemoteMachineChannelsForTests();
  resetRemoteQueuesForTests();
  resetAutoContinueForTests();
  resetRemoteSessionCachesForTests();
  resetRemoteSessionReadsForTests();
  resetRemoteStopsForTests();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  clearComposerDraft("shell");
  resetDisabledModels();
  resetHarnessModelOverlays();
  harnessSwitchSupported = false;
  accountSwitchSupported = false;
  attachmentOwnershipSupported = false;
  steerSupported = false;
  lazyHistorySupported = false;
  conversationRewindSupported = false;
  managedCreationSupported = true;
  contextReplaySupported = true;
  noteContextSupported = true;
  handoffCardSupported = true;
  ciContextSupported = true;
  agentTextSupported = true;
  secondOpinionSupported = true;
  hostDefaults = undefined;
  forgetMachineProviderDefaults("env");
  createFailure = undefined;
  workspaceDefaultMode = "current";
  additionalDirsSupported = false;
  creationV2Supported = false;
  workspacePreparationFailure = undefined;
  machineSessionDeleted = false;
  machineSessionRevisionHint = undefined;
  inlineSyncSupported = false;
  inlineDelta = undefined;
  machineChangesFailure = undefined;
  machineChangesReset = false;
  historyReadDelay = undefined;
  tailReadDelay = undefined;
  localStorage.setItem("bycoda.modelControls", "beside");
  commands = [];
  host = undefined;
  syncDelay = undefined;
  dispatchDelay = undefined;
  attachmentReadDelay = undefined;
  describeDelay = undefined;
  steerFailure = undefined;
  shellFailure = undefined;
  sendFailure = undefined;
  cancelFailure = undefined;
  answerFailure = undefined;
  receiptRunId = undefined;
  sharedQueueSupported = false;
  hostQueue = { messages: [], revision: 0 };
  vi.mocked(isTauri).mockReturnValue(false);
  queueReadFailed = false;
  branchFailure = undefined;
  branchActionFailure = undefined;
  devWorktree = true;
  currentBranch = "main";
  createdBranch = undefined;
  createdWorktree = undefined;
  deletedSessions = [];
  savedQueue = null;
  queueWrites = [];
  machineDown = undefined;
  resetRemoteHealth();
  catalog = { models: { codex: [gpt] }, errors: {} };
  providers = ["codex"];
  projectKey = rememberRemoteProject("env", {
    id: "project",
    name: "repo",
    cwd: "/home/me/repo",
  }).key;
  localStorage.setItem(`bycoda.managedCreate:env:shell:${projectKey}`, "host-session");
  localStorage.setItem("bycoda.managedCreate:env:shell:~", "host-session");
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    if (command === "session_attachment_references")
      return {
        draftIds: [],
        queues: Object.fromEntries(
          (input as { queueSessionIds: string[] }).queueSessionIds.map((id) => [id, []]),
        ),
      };
    if (command === "session_list_drafts") return [];
    if (command === "remote_machines") return [machine];
    if (command === "session_get_queue") {
      if (queueReadFailed) throw new Error("queue storage unavailable");
      return savedQueue;
    }
    if (command === "read_file_base64") {
      if (attachmentReadDelay) await attachmentReadDelay;
      return "eA==";
    }
    if (command === "read_attachment_chunk") {
      if (attachmentReadDelay) await attachmentReadDelay;
      const { size, offset, length } = input as {
        size: number;
        offset: number;
        length: number;
      };
      const end = Math.min(size, offset + length);
      return { data: btoa("x".repeat(end - offset)), offset: end, size };
    }
    if (command === "session_set_queue") {
      queueWrites.push(input as { sessionId: string; queue: unknown });
      return undefined;
    }
    if (command !== "remote_request") return undefined;
    if (machineDown) throw machineDown;
    const { method, params } = input as {
      method: string;
      // Fixture dispatcher: each method reads its own loose parameters.
      params: HostCommand & { sessionId?: string } & Record<string, any>;
    };
    const workspace =
      method === "workspace.run"
        ? (params as unknown as {
            command: string;
            args: Record<string, unknown>;
          })
        : undefined;
    const operation = workspace?.command ?? method;
    const commandParams = workspace?.args ?? params;
    if (operation === "list_project_files" || operation === "list_claude_commands") return [];
    if (method === "environment.describe") {
      if (describeDelay) await describeDelay;
      return {
        protocolVersion: 1,
        environmentId: "env",
        name: "home",
        providers,
        capabilities: [
          ...(desktopControlReceiptsSupported ? [DESKTOP_CONTROL_RECEIPTS_CAPABILITY] : []),
          ...(approvalOccurrenceSupported ? ["sessions.approvalOccurrence.v1"] : []),
          "attachments.upload",
          ...(attachmentOwnershipSupported ? ["attachments.ownership.v1"] : []),
          "sessions.plan",
          "sessions.draft",
          ...(contextReplaySupported ? ["sessions.contextReplay.v1"] : []),
          ...(noteContextSupported ? ["sessions.noteContext.v1"] : []),
          ...(handoffCardSupported ? ["sessions.handoffCard.v1"] : []),
          ...(ciContextSupported ? ["sessions.ciContext.v1"] : []),
          ...(agentTextSupported ? ["sessions.agentText.v1"] : []),
          ...(secondOpinionSupported ? ["sessions.secondOpinion.v1"] : []),
          ...(hostDefaults ? [HOST_PROVIDER_DEFAULTS] : []),
          "workspaces.managed.v1",
          "workspaces.policy.v1",
          ...(creationV2Supported ? ["workspaces.creation.v2"] : []),
          ...(additionalDirsSupported ? ["sessions.additionalDirs.v1", "git.worktreeCreate"] : []),
          ...(managedCreationSupported ? ["sessions.managedCreation.v1"] : []),
          "worktrees.reattach.v1",
          ...(steerSupported
            ? ["sessions.steer", ...providers.map((id) => `sessions.steer.${id}`)]
            : []),
          ...(sharedQueueSupported ? ["sessions.queue"] : []),
          ...(harnessSwitchSupported ? ["sessions.harnessSwitch"] : []),
          ...(accountSwitchSupported ? ["sessions.configure.providerAccount.v1"] : []),
          ...(lazyHistorySupported ? ["sessions.lazyHistory", "machine.changes"] : []),
          ...(inlineSyncSupported ? ["machine.changes", "machine.changes.inlineSync"] : []),
          ...(conversationRewindSupported ? ["sessions.rewind"] : []),
          ...(shellSupported ? ["sessions.shell"] : []),
          ...(commandStatusSupported ? ["commands.status"] : []),
        ],
      };
    }
    if (method === "worktrees.reattach") {
      worktreeReattaches.push(params);
      const { path } = params as { path?: string };
      host = {
        ...host!,
        revision: host!.revision + 1,
        session: {
          ...host!.session,
          cwd: path!,
          worktreeCwd: undefined,
          worktreeRemoved: undefined,
        },
      };
      return { cwd: path };
    }
    if (method === "machine.changes") {
      if (machineChangesFailure) {
        const failure = machineChangesFailure;
        machineChangesFailure = undefined;
        throw new Error(failure);
      }
      const reset = machineChangesReset;
      machineChangesReset = false;
      const request = params as {
        sessions?: { sessionId: string; revision: number }[];
      };
      return {
        instanceId: "test-host",
        reset,
        sessions: machineSessionDeleted
          ? (request.sessions ?? [])
              .filter((entry) => entry.sessionId === "host-session")
              .map((entry) => ({
                sessionId: entry.sessionId,
                revision: entry.revision,
                deleted: true,
              }))
          : machineSessionRevisionHint === undefined
            ? []
            : (request.sessions ?? [])
                .filter((entry) => entry.sessionId === "host-session")
                .map((entry) => ({
                  sessionId: entry.sessionId,
                  revision: machineSessionRevisionHint!,
                  ...(inlineDelta ? { sync: inlineDelta } : {}),
                })),
        projects: [],
      };
    }
    if (method === "providerDefaults.get" && hostDefaults)
      return { state: { version: 1, document: await hostDefaults() } };
    if (method === "models.list") {
      if (catalog instanceof Error) throw catalog.message;
      return catalog;
    }
    if (method === "projects.list") return [{ id: "project", name: "repo", cwd: "/home/me/repo" }];
    if (method === "projects.workspacePolicy.get")
      return {
        resolved: {
          policy: { defaultMode: workspaceDefaultMode, integrationBranchRef: "refs/heads/main" },
        },
      };
    if (method === "workspaces.prepare") {
      if (workspacePreparationFailure) throw new Error(workspacePreparationFailure);
      createdBranch = "bycoda/session/host-session";
      createdWorktree = "/home/me/repo-worktrees/managed-session";
      return {
        // A creation-v2 Host also makes one worktree per requested repository.
        ...(creationV2Supported
          ? {
              extraWorktrees: Object.fromEntries(
                (params.repositories ?? []).map((dir: string) => [
                  dir,
                  "/home/me/docs-worktrees/session",
                ]),
              ),
              baseSource: "local",
            }
          : {}),
        workspace: {
          id: "workspace-session",
          revision: 1,
          owner: { kind: "session", id: params.owner.id },
          projectId: "project",
          environmentId: "env",
          path: createdWorktree,
          branchRef: `refs/heads/${createdBranch}`,
          directoryState: "present",
        },
      };
    }
    if (operation === "git_diff_index")
      return { head: "abc", branch: "main", files: [], conflicts: [] };
    if (operation === "git.branches" || operation === "git_branches") {
      if (branchFailure) throw new Error(branchFailure);
      if (workspace)
        return {
          current: currentBranch,
          detached: false,
          branches: ["main", "dev", ...(createdBranch ? [createdBranch] : [])].map((name) => ({
            name,
            current: name === currentBranch,
            remote: null,
          })),
        };
      return {
        current: currentBranch,
        branches: ["main", "dev", ...(createdBranch ? [createdBranch] : [])],
      };
    }
    if (operation === "git.worktrees" || operation === "git_worktrees")
      return {
        defaultRoot: "/home/me/repo-worktrees",
        worktrees: [
          {
            path: "/home/me/repo",
            branch: "main",
            head: "abc",
            isMain: true,
            missing: false,
          },
          ...(devWorktree
            ? [
                {
                  path: "/home/me/repo-worktrees/dev",
                  branch: "dev",
                  head: "def",
                  isMain: false,
                  missing: false,
                },
              ]
            : []),
          ...(createdWorktree
            ? [
                {
                  path: createdWorktree,
                  branch: createdBranch,
                  head: "abc",
                  isMain: false,
                  missing: false,
                },
              ]
            : []),
        ],
      };
    if (method === "git.worktreeCreate") {
      createdBranch = params.branch;
      createdWorktree = `/home/me/repo-worktrees/wt-${params.branch.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
      return {
        path: createdWorktree,
        branch: createdBranch,
        head: "abc",
        isMain: false,
        missing: false,
      };
    }
    if (
      operation === "git.switch" ||
      operation === "git.createBranch" ||
      operation === "git_checkout" ||
      operation === "git_create_branch"
    ) {
      if (branchActionFailure) throw new Error(branchActionFailure);
      currentBranch = String(operation.startsWith("git_") ? commandParams.name : params.branch);
      if (operation === "git.createBranch" || operation === "git_create_branch")
        createdBranch = currentBranch;
      if (workspace) return currentBranch;
      return {
        current: params.branch,
        branches: ["main", "dev", ...(createdBranch ? [createdBranch] : [])],
      };
    }
    if (method === "sessions.sync") {
      if (syncDelay) await syncDelay;
      return {
        kind: "snapshot",
        value:
          params.partial && lazyHistorySupported
            ? {
                ...host!,
                history: {
                  revision: host!.revision,
                  totalBlocks: host!.session.blocks.length,
                  before: 1,
                },
              }
            : host,
      };
    }
    if (method === "sessions.page") {
      const value = host!;
      if (params.before !== undefined && historyReadDelay) await historyReadDelay;
      if (params.before === undefined && tailReadDelay) await tailReadDelay;
      return params.before === undefined
        ? { sync: { kind: "snapshot", value }, before: 1, totalBlocks: 2, revision: value.revision }
        : {
            sync: {
              kind: "snapshot",
              value: {
                ...value,
                session: {
                  ...value.session,
                  blocks: [
                    { id: "older", role: "assistant", text: "Earlier reply" },
                    ...value.session.blocks,
                  ],
                },
              },
            },
            totalBlocks: 2,
            revision: value.revision,
          };
    }
    if (method === "attachments.upload") return { offset: params.size };
    if (method === "attachments.claim" || method === "attachments.release") return {};
    if (method === "attachments.claims") return { claims: [] };
    if (method.startsWith("sessions.queue.")) {
      const queueParams = params as unknown as {
        before: SharedQueue;
        after: SharedQueue;
      };
      if (method.endsWith(".change"))
        hostQueue = {
          ...mergeQueueChange(hostQueue, { before: queueParams.before, after: queueParams.after }),
          revision: hostQueue.revision + 1,
        };
      return { ...structuredClone(hostQueue), leased: true, hostTime: Date.now() };
    }
    if (method === "commands.status") {
      statusRequests.push(params.commandId);
      return null;
    }
    if (method === "commands.dispatch") {
      if (dispatchDelay && params.type !== "cancel") await dispatchDelay;
      if (params.type === "steer" && steerFailure) throw new Error(steerFailure);
      if (params.type === "shell" && shellFailure) throw new Error(shellFailure);
      if (params.type === "send" && sendFailure) throw new Error(sendFailure);
      if (params.type === "create" && createFailure) throw new Error(createFailure);
      if (params.type === "answer" && answerFailure) throw new Error(answerFailure);
      if (params.type === "cancel" && cancelFailure) {
        commands.push(params);
        cancelFailure.before?.();
        throw new Error(cancelFailure.message);
      }
      return dispatch(params);
    }
    // The exact state of one conversation, read fresh (a Stop that failed asks what became of its run).
    if (method === "sessions.get") {
      if (!host) throw new Error("Session not found");
      return structuredClone(host);
    }
    if (method === "sessions.delete") {
      deletedSessions.push(params.sessionId!);
      host = undefined;
      return { deleted: true };
    }
    throw new Error(`Unexpected method ${method}`);
  });
  // The real Tauri JSON boundary omits undefined optional projection fields.
  const requestWire = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const value = await requestWire(command, input);
    const method = (input as { method?: string } | undefined)?.method;
    return command === "remote_request" && method?.startsWith("sessions.") && value !== undefined
      ? JSON.parse(JSON.stringify(value))
      : value;
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  try {
    shellSupported = false;
    await act(async () => root.unmount());
    await settle();
    resetRemoteMachineChannelsForTests();
    resetRemoteQueuesForTests();
    resetAutoContinueForTests();
    resetRemoteCreateIntentsForTests();
    container.remove();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    localStorage.clear();
  } finally {
    if (vi.isFakeTimers()) vi.useRealTimers();
  }
});

/** Automatic reconnecting off: the session notice explains a drop at once instead of first
 * showing the quiet "Reconnecting…" phase. */
const explainAtOnce = () => saveRemoteAutoReconnect(false);

/** Whether the host in a test advertises `!command` support. */
let shellSupported = false;

/** A minimal host engine: persists commands the way the real one does. */
function dispatch(command: HostCommand) {
  commands.push(command);
  if (command.type === "create") {
    host = {
      projectId: command.projectId,
      revision: 1,
      status: "idle",
      updatedAt: 0,
      session: {
        id: command.sessionId ?? "host-session",
        cwd: command.worktreeCwd ?? "/home/me/repo",
        ...(command.workspaceId ? { workspaceId: command.workspaceId, workspaceRevision: 1 } : {}),
        harness: command.harness,
        providerAccountId: command.providerAccountId,
        model: command.model,
        modelSettings: command.modelSettings ?? {},
        runtimeMode: command.runtimeMode,
        title: "New remote session",
        blocks: [],
      },
    };
  } else if (host && command.type === "configure") {
    host = {
      ...host,
      revision: host.revision + 1,
      session: {
        ...host.session,
        ...(command.harness ? { harness: command.harness } : {}),
        ...(command.providerAccountId === undefined
          ? {}
          : { providerAccountId: command.providerAccountId ?? undefined }),
        model: command.model,
        modelSettings: command.modelSettings,
        runtimeMode: command.runtimeMode,
      },
    };
  } else if (host && command.type === "steer") {
    // The Host accepts a steer as a queue row that steers once the turn can take it. It never
    // answers "delivered": delivery is `deliverSteer` below, later.
    const id = command.queued?.id ?? command.commandId;
    const late = host.status !== "running" || host.runId !== command.runId;
    hostQueue = {
      ...hostQueue,
      messages: hostQueue.messages.some((row) => row.id === id)
        ? hostQueue.messages
        : [
            ...hostQueue.messages,
            { id, text: command.text, attachments: [], authorityGeneration: undefined },
          ],
      status: hostQueue.status ?? "active",
      // A steer whose turn is over is an ordinary row: it runs next.
      steerWhenReady: late
        ? hostQueue.steerWhenReady
        : { ...hostQueue.steerWhenReady, [id]: command.runId },
      revision: hostQueue.revision + 1,
    };
  } else if (host && command.type === "send") {
    host = {
      ...host,
      revision: host.revision + 1,
      status: "idle",
      session: {
        ...host.session,
        blocks: [
          ...host.session.blocks.filter((block) => block.id !== command.draftBlockId),
          { id: command.commandId, role: "user", text: command.text },
          { id: `${command.commandId}-reply`, role: "assistant", text: "Done" },
        ],
      },
    };
  } else if (host && command.type === "shell") {
    host = {
      ...host,
      revision: host.revision + 1,
      session: {
        ...host.session,
        blocks: [
          ...host.session.blocks,
          {
            id: command.commandId,
            role: "system",
            text: "",
            shell: { command: command.line, output: "on host", exitCode: 0 },
          },
        ],
      },
    };
  } else if (host && command.type === "answer") {
    host = {
      ...host,
      revision: host.revision + 1,
      session: {
        ...host.session,
        pendingQuestion: host.session.pendingQuestion && {
          ...host.session.pendingQuestion,
          delivery: "sending",
        },
      },
    };
  } else if (host && command.type === "draft") {
    host = {
      ...host,
      revision: host.revision + 1,
      session: {
        ...host.session,
        blocks: [
          ...host.session.blocks,
          {
            id: command.commandId,
            role: "user",
            text: command.text,
            draft: true,
          },
        ],
      },
    };
  } else if (host && command.type === "removeDraft") {
    host = {
      ...host,
      revision: host.revision + 1,
      session: {
        ...host.session,
        blocks: host.session.blocks.filter((block) => block.id !== command.draftBlockId),
      },
    };
  } else if (host && command.type === "rewind") {
    host = {
      ...host,
      revision: host.revision + 1,
      session: rewindConversationBeforeMessage(host.session, command.blockId),
    };
  }
  return {
    commandId: command.commandId,
    sessionId: "host-session",
    revision: host?.revision ?? 1,
    ...(command.type === "send" && receiptRunId ? { runId: receiptRunId } : {}),
  };
}

/** The Host writes a waiting steer into the turn: its row goes and the message joins the transcript. */
function deliverSteer(rowId: string) {
  const row = hostQueue.messages.find((entry) => entry.id === rowId)!;
  const { [rowId]: _delivered, ...waiting } = hostQueue.steerWhenReady ?? {};
  hostQueue = {
    ...hostQueue,
    messages: hostQueue.messages.filter((entry) => entry.id !== rowId),
    steerWhenReady: Object.keys(waiting).length ? waiting : undefined,
    revision: hostQueue.revision + 1,
  };
  host = {
    ...host!,
    revision: host!.revision + 1,
    session: {
      ...host!.session,
      blocks: [...host!.session.blocks, { id: rowId, role: "user", text: row.text }],
    },
  };
}

/** The turn ends before the Host could steer: the marks go and the rows stay as ordinary rows. */
function endTurnBeforeSteer() {
  hostQueue = { ...hostQueue, steerWhenReady: undefined, revision: hostQueue.revision + 1 };
  host = {
    ...host!,
    status: "idle",
    runId: undefined,
    revision: host!.revision + 1,
    session: { ...host!.session, busy: false },
  };
}

const shell = (): Session => ({
  id: "shell",
  cwd: projectKey,
  harness: "claude",
  model: "claude:sonnet-5",
  modelSettings: { reasoningEffort: "high" },
  runtimeMode: "supervised",
  title: "New session",
  blocks: [],
});

it.each(["codex", "cursor"] as const)(
  "shows the host's %s icon in the workspace tab when the local default is Claude",
  async (harness) => {
    providers = ["codex", "cursor"];
    catalog = { models: { codex: [gpt], cursor: [cursor] }, errors: {} };
    dispatch({
      type: "create",
      commandId: "existing-session",
      projectId: "project",
      harness,
      model: harness === "codex" ? gpt.id : cursor.id,
      runtimeMode: "supervised",
    });
    host!.session.title = "Remote conversation";
    rememberRemoteSession("shell", "host-session");
    const publish = vi.fn();
    const noop = () => {};

    function Workspace() {
      const [session, setSession] = useState(shell);
      const onSnapshot = useCallback((shellId: string, snapshot?: HostSession) => {
        publish(shellId, snapshot);
        if (snapshot)
          setSession((current) =>
            remoteSessionState(current, snapshot, remoteProjectFor(current.cwd)!),
          );
      }, []);
      return createElement(
        "div",
        null,
        createElement(TitleBar, {
          tabs: [
            {
              id: "remote-tab",
              project: "repo",
              title: session.title,
              more: [],
              sessionCount: 1,
              harnesses: [session.harness],
              busyHarnesses: [],
              files: [],
            },
          ],
          activeId: "remote-tab",
          cwd: session.cwd,
          onToggleSidebar: noop,
          onNew: noop,
          onSelect: noop,
          onClose: noop,
          onCloseMany: noop,
          onReorder: noop,
        }),
        createElement(PaneTree, {
          layout: leaf(session.id),
          sessions: [session],
          editorPanes: [],
          dirtyFileIds: new Set<string>(),
          fileErrorCounts: new Map<string, number>(),
          focusedId: session.id,
          visible: true,
          composerFocused: false,
          recents: [],
          onFocus: noop,
          onClose: noop,
          onRemoteSnapshot: onSnapshot,
        } as unknown as ComponentProps<typeof PaneTree>),
      );
    }

    await act(async () => root.render(createElement(Workspace)));
    await settle();
    expect(document.body.textContent).toContain("Remote conversation");
    expect(publish).toHaveBeenCalledWith(
      "shell",
      expect.objectContaining({
        session: expect.objectContaining({ harness }),
      }),
    );
    const icon = container.querySelector(
      '[data-title-tab-id="remote-tab"] [data-harness-status="idle"]',
    );
    const expected = document.createElement("div");
    expected.innerHTML = renderToStaticMarkup(createElement(HarnessIcon, { harness }));
    expect(icon?.firstElementChild?.isEqualNode(expected.firstElementChild)).toBe(true);
  },
);

async function render(
  session = shell(),
  extra: Partial<SessionPaneProps> = {},
  onToast?: (entry: ToastAnnouncement) => void,
) {
  const props = {
    session,
    visible: true,
    focused: true,
    inSplit: false,
    composerFocused: false,
    recents: [],
    onFocus: vi.fn(),
    onClose: vi.fn(),
    ...extra,
  } as unknown as SessionPaneProps;
  const pane = createElement(SessionPane, props);
  await act(async () =>
    root.render(
      onToast
        ? createElement(Fragment, null, createElement(ToastRegion, { onRecord: onToast }), pane)
        : pane,
    ),
  );
  await settle();
}
let remoteOverrides: RemoteSessionOverrides;
async function renderRemoteProbe(
  visible = true,
  session = shell(),
  client?: ReturnType<typeof createAppQueryClient>,
) {
  const pane = createElement(RemoteSession, {
    shell: session,
    visible,
    onOpenFile: vi.fn(),
    onOpenDiff: vi.fn(),
    onOpenPlan: vi.fn(),
    render: (overrides: RemoteSessionOverrides) => {
      remoteOverrides = overrides;
      return null;
    },
  });
  await act(async () =>
    root.render(client ? createElement(QueryClientProvider, { client }, pane) : pane),
  );
  await settle();
}
outputTest(
  openExistingChat,
  () => host!,
  (next) => {
    host = next;
  },
  renderRemoteProbe,
  () => remoteOverrides,
);
it("holds the composer while durable outbox storage is unavailable and recovers on retry", async () => {
  outboxFixture.unavailable = true;
  await renderRemoteProbe();
  expect(transportProbe.current).toBeUndefined();
  expect(document.body.textContent).toContain("Saved requests cannot be read.");
  outboxFixture.unavailable = false;
  const retry = [...document.body.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Retry"),
  );
  expect(retry).toBeDefined();
  await act(async () => retry!.click());
  await settle();
  expect(transportProbe.current).toBeDefined();
});

it("delivers pending Social context with the remote send outside its visible text", async () => {
  await renderRemoteProbe(true, {
    ...shell(),
    pendingContextReplay: "Use existing bycoda-social tools in this workspace.",
  });
  await act(async () => remoteOverrides.onSubmit!("shell", "Plan the week", []));
  await settle();
  expect(commands.find((command) => command.type === "send")).toMatchObject({
    text: "Plan the week",
    contextReplay: "Use existing bycoda-social tools in this workspace.",
  });
});

it("keeps pending Social context and the draft when the remote Host cannot preserve it", async () => {
  contextReplaySupported = false;
  await renderRemoteProbe(true, { ...shell(), pendingContextReplay: "Social workspace context" });
  await act(async () =>
    expect(remoteOverrides.onSubmit!("shell", "Keep my draft", [])).toBe(false),
  );
  expect(commands.some((command) => command.type === "send" || command.type === "create")).toBe(
    false,
  );
  expect(remoteOverrides.session).toBeDefined();
  expect(remoteOverrides.session!.retryMessage).toBeUndefined();
  expect(document.body.textContent).toContain("Update bycoda");
});
const byLabel = (prefix: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label^="${prefix}"]`);

function seedQuestionHost() {
  dispatch({
    type: "create",
    commandId: "question-session",
    projectId: "project",
    harness: "codex",
    model: gpt.id,
    runtimeMode: "supervised",
  });
  host = {
    ...host!,
    runId: "question-run",
    status: "running",
    session: {
      ...host!.session,
      busy: true,
      pendingQuestion: {
        requestId: 3,
        behavior: "nonBlocking",
        dismissAction: "skip",
        providerTurnId: "turn-q",
        questions: [
          {
            id: "scope",
            prompt: "Which scope?",
            multiSelect: false,
            allowCustom: true,
            options: [],
          },
        ],
      },
    },
  };
  rememberRemoteSession("shell", "host-session");
}

it("keeps a remote answer pending until provider confirmation and sends concurrent replies once", async () => {
  seedQuestionHost();
  await renderRemoteProbe();
  let release!: () => void;
  dispatchDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reply = { kind: "answered" as const, answers: {}, custom: { scope: "Keep drafts" } };
  await act(async () => {
    remoteOverrides.onQuestionReply!("shell", 3, reply);
    remoteOverrides.onQuestionReply!("shell", 3, reply);
  });
  expect(remoteOverrides.session?.pendingQuestion?.delivery).toBe("sending");
  await act(async () => {
    release();
  });
  await settle();
  expect(commands.filter((command) => command.type === "answer")).toHaveLength(1);
  expect(remoteOverrides.session?.pendingQuestion).toMatchObject({
    requestId: 3,
    delivery: "sending",
  });
  expect(remoteOverrides.session?.blocks.some((block) => block.questionAnswers?.length)).toBe(
    false,
  );
  expect(remoteOverrides.questionDraftScope).toContain("host-session");
});

it("holds an uncertain remote answer across remount without issuing a new command", async () => {
  seedQuestionHost();
  await renderRemoteProbe();
  answerFailure = "Connection lost before the receipt arrived";
  const reply = { kind: "answered" as const, answers: {}, custom: { scope: "Keep drafts" } };
  await act(async () => {
    remoteOverrides.onQuestionReply!("shell", 3, reply);
  });
  await settle();
  expect(remoteOverrides.session?.pendingQuestion?.delivery).toBe("unknown");
  const attemptCount = vi
    .mocked(invoke)
    .mock.calls.filter(
      ([, args]) =>
        (args as { method?: string; params?: { type?: string } })?.method === "commands.dispatch" &&
        (args as { params?: { type?: string } })?.params?.type === "answer",
    ).length;
  await act(async () => root.render(null));
  answerFailure = undefined;
  await renderRemoteProbe();
  expect(remoteOverrides.session?.pendingQuestion?.delivery).toBe("unknown");
  await act(async () => {
    remoteOverrides.onQuestionReply!("shell", 3, reply);
  });
  await settle();
  expect(commands.filter((command) => command.type === "answer")).toHaveLength(0);
  expect(attemptCount).toBeGreaterThanOrEqual(1);
});

it("names the Host's reason when it refuses an answer, and lets the owner send the answer again", async () => {
  seedQuestionHost();
  await renderRemoteProbe();
  answerFailure =
    "Host rejected request: The answer is too long. Keep it under 100,000 characters.";
  const reply = { kind: "answered" as const, answers: {}, custom: { scope: "Keep drafts" } };
  await act(async () => {
    remoteOverrides.onQuestionReply!("shell", 3, reply);
  });
  await settle();
  expect(remoteOverrides.session?.pendingQuestion?.delivery).toBe("failed");
  expect(remoteOverrides.session?.pendingQuestion?.error).toContain("The answer is too long");
  expect(remoteOverrides.session?.pendingQuestion?.error).not.toContain("did not confirm");
  expect(commands.filter((command) => command.type === "answer")).toHaveLength(0);
  answerFailure = undefined;
  await act(async () => {
    remoteOverrides.onQuestionReply!("shell", 3, reply);
  });
  await settle();
  expect(commands.filter((command) => command.type === "answer")).toHaveLength(1);
});

it.each(["cancel", "approve", "answer"] as const)(
  "blocks desktop %s on an older Host before dispatch and keeps answer input recoverable",
  async (kind) => {
    desktopControlReceiptsSupported = false;
    if (kind === "answer") seedQuestionHost();
    else openRunningChat();
    const occurrenceId = createApprovalOccurrenceId();
    host = {
      ...host!,
      runId: "desktop",
      session: {
        ...host!.session,
        ...(kind === "approve"
          ? {
              blocks: [
                {
                  id: "approval-old-host",
                  role: "approval" as const,
                  text: "Approve",
                  approval: { requestId: 777, occurrenceId },
                },
              ],
            }
          : {}),
      },
    };
    await renderRemoteProbe();
    const token =
      kind === "approve" ? captureApprovalRequest(remoteOverrides.session!, 777) : undefined;
    await act(async () => {
      if (kind === "cancel") remoteOverrides.onStop!("shell");
      if (kind === "approve") await remoteOverrides.onApproval!("shell", 777, "allow", token);
      if (kind === "answer")
        remoteOverrides.onQuestionReply!("shell", 3, {
          kind: "answered",
          answers: {},
          custom: { scope: "Keep draft" },
          attachments: {
            scope: [
              {
                id: "draft-file",
                name: "draft.txt",
                mimeType: "text/plain",
                kind: "file",
                size: 1,
              },
            ],
          },
        });
    });
    await settle();
    expect(commands.filter((command) => command.type === kind)).toHaveLength(0);
    expect(
      (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
    ).toBeUndefined();
    if (kind === "answer") {
      expect(remoteOverrides.session?.pendingQuestion).toMatchObject({
        delivery: "failed",
        error: expect.stringContaining("Update bycoda"),
      });
      expect(remoteOverrides.questionDraftScope).toContain("host-session");
      expect(
        vi
          .mocked(invoke)
          .mock.calls.some(
            ([name]) => name === "read_file_base64" || name === "read_attachment_chunk",
          ),
      ).toBe(false);
    }
  },
);

it("keeps a previously uncertain desktop answer when an old Host cannot confirm it", async () => {
  desktopControlReceiptsSupported = false;
  seedQuestionHost();
  host = { ...host!, runId: "desktop" };
  const command = {
    type: "answer" as const,
    commandId: "unknown-desktop-answer",
    sessionId: "host-session",
    runId: "desktop",
    requestId: 3,
    reply: { kind: "skipped" as const },
  };
  savePendingRemoteCommand(projectKey, "env", command, "shell");
  await renderRemoteProbe();
  expect(remoteOverrides.session?.pendingQuestion?.delivery).toBe("unknown");
  const retry = [...document.body.querySelectorAll("button")].find(
    (button) => button.textContent === "Retry",
  );
  expect(retry).toBeDefined();
  await act(async () => retry!.click());
  await settle();
  expect(
    (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
  ).toMatchObject({
    commandId: command.commandId,
  });
  expect(remoteOverrides.session?.pendingQuestion?.delivery).toBe("unknown");
  expect(commands.filter((entry) => entry.type === "answer")).toHaveLength(0);
});

/** An answer the Host refused or never got: it was saved, and the Host has no receipt for it. */
const savedAnswer = {
  type: "answer" as const,
  commandId: "saved-answer",
  sessionId: "host-session",
  runId: "question-run",
  requestId: 3,
  reply: { kind: "answered" as const, answers: { scope: ["Keep drafts"] } },
};
const savedRequest = async () =>
  (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command;
const retryButton = () =>
  [...document.body.querySelectorAll("button")].find((button) => button.textContent === "Retry");

it("drops a saved answer whose turn is over, shows its text and frees the chat", async () => {
  commandStatusSupported = true;
  seedQuestionHost();
  host = {
    ...host!,
    status: "idle",
    session: { ...host!.session, busy: false, pendingQuestion: undefined },
  };
  savePendingRemoteCommand(projectKey, "env", savedAnswer, "shell");
  await renderRemoteProbe();
  for (let i = 0; i < 4; i++) await settle();
  expect(await savedRequest()).toBeUndefined();
  expect(commands.filter((entry) => entry.type === "answer")).toHaveLength(0);
  // The answer was never sent, so its text must not vanish without a word.
  expect(document.body.textContent).toContain("Keep drafts");
  expect(document.body.textContent).not.toContain("Saved requests need review");
});

it("sends a saved answer again only on Retry, once and under its own id, while its question is open", async () => {
  commandStatusSupported = true;
  seedQuestionHost();
  savePendingRemoteCommand(projectKey, "env", savedAnswer, "shell");
  await renderRemoteProbe();
  for (let i = 0; i < 4; i++) await settle();
  expect(await savedRequest()).toMatchObject({ commandId: "saved-answer" });
  expect(commands.filter((entry) => entry.type === "answer")).toHaveLength(0);
  await act(async () => retryButton()!.click());
  for (let i = 0; i < 4; i++) await settle();
  expect(commands.filter((entry) => entry.type === "answer")).toEqual([
    expect.objectContaining({ commandId: "saved-answer" }),
  ]);
  expect(await savedRequest()).toBeUndefined();
});

it.each(["sending", "unreadable"] as const)(
  "keeps a saved answer, and never sends it again, when the Host cannot prove it did not run (%s)",
  async (state) => {
    commandStatusSupported = true;
    seedQuestionHost();
    if (state === "sending")
      host!.session.pendingQuestion = { ...host!.session.pendingQuestion!, delivery: "sending" };
    else {
      const original = vi.mocked(invoke).getMockImplementation()!;
      vi.mocked(invoke).mockImplementation(async (command, input) => {
        if ((input as { method?: string } | undefined)?.method === "sessions.get")
          throw new Error("RPC_WS_DEADLINE: no answer");
        return original(command, input);
      });
    }
    savePendingRemoteCommand(projectKey, "env", savedAnswer, "shell");
    await renderRemoteProbe();
    for (let i = 0; i < 4; i++) await settle();
    await act(async () => retryButton()!.click());
    for (let i = 0; i < 4; i++) await settle();
    expect(commands.filter((entry) => entry.type === "answer")).toHaveLength(0);
    expect(await savedRequest()).toMatchObject({ commandId: "saved-answer" });
  },
);

it("shows its notice only while its own tab is on screen", async () => {
  commandStatusSupported = true;
  seedQuestionHost();
  host!.session.pendingQuestion = { ...host!.session.pendingQuestion!, delivery: "sending" };
  savePendingRemoteCommand(projectKey, "env", savedAnswer, "shell");
  await renderRemoteProbe();
  for (let i = 0; i < 4; i++) await settle();
  expect(document.body.textContent).toContain("Saved requests need review");
  // Every open tab stays mounted, and notices share one stack for the whole window.
  await renderRemoteProbe(false);
  expect(document.body.textContent).not.toContain("Saved requests need review");
  await renderRemoteProbe();
  expect(document.body.textContent).toContain("Saved requests need review");
});

it("allows Host-owned controls on a Host without desktop receipt capability", async () => {
  desktopControlReceiptsSupported = false;
  seedQuestionHost();
  await renderRemoteProbe();
  await act(async () => remoteOverrides.onQuestionReply!("shell", 3, { kind: "skipped" }));
  await settle();
  expect(commands.filter((command) => command.type === "answer")).toHaveLength(1);
});
const STALE_NOTICE = "Showing last loaded conversation. Updates have not been verified.";
/** Nothing tells the owner that the conversation is old or could not be read. */
/** The shown first-load placeholder; it announces itself only after the loading delay. */
const sessionLoading = () =>
  document.body.querySelector('[role="status"][aria-label="Loading session…"]');
const expectNoReadNotice = () => {
  expect(document.body.textContent).not.toContain("Couldn’t refresh conversation");
  expect(document.body.textContent).not.toContain(STALE_NOTICE);
};
/** Each read of the conversation's messages, in order: its method and how it ended. */
const reads = () =>
  vi.mocked(invoke).mock.calls.flatMap(([command, input], index) => {
    const method = (input as { method?: string } | undefined)?.method ?? "";
    return command === "remote_request" &&
      ["sessions.get", "sessions.sync", "sessions.page"].includes(method)
      ? [{ method, result: vi.mocked(invoke).mock.settledResults[index]?.type ?? "incomplete" }]
      : [];
  });
const readResults = () => reads().map((read) => read.result);
const answeredReads = () => readResults().filter((result) => result === "fulfilled").length;
/** The reads so far, for the message of a failed count: names the read nobody expected. */
const readLog = () =>
  reads()
    .map((read) => `${read.method}:${read.result}`)
    .join(" ");
/** The Host answered, so the messages on screen are not only a saved copy. */
function expectConversationLoaded() {
  expect(answeredReads()).toBeGreaterThan(0);
  expect(document.body.textContent).toContain("Earlier reply");
  expect(sessionLoading()).toBeNull();
  expectNoReadNotice();
}
const conversationLoaded = () => vi.waitFor(expectConversationLoaded);
const type = (text: string) => typeText(container, text);
async function send(text: string) {
  await type(text);
  await act(async () => byLabel("Send")!.click());
  await settle();
}

/** Exercise transport admission/recovery below the separately tested UI gate. */
async function sendTransport(text: string, options?: AgentTextOptions) {
  expect(transportProbe.current?.onSubmit).toBeTypeOf("function");
  await act(async () => transportProbe.current!.onSubmit!("shell", text, [], options));
  await settle();
}
it("does not dispatch when durable outbox admission fails and retains the draft", async () => {
  openExistingChat();
  await render();
  outboxFixture.failWrites = true;
  await send("Keep this draft");
  expect(commands.filter((command) => command.type === "send")).toHaveLength(0);
  expect(document.body.textContent).toContain("Cannot save remote requests.");
  expect(container.querySelector("textarea")?.value).toContain("Keep this draft");
  outboxFixture.failWrites = false;
  await act(async () => byLabel("Send")!.click());
  await settle();
  expect(commands.filter((command) => command.type === "send")).toMatchObject([
    { text: "Keep this draft" },
  ]);
});

describe("a send under a usage budget set to block new turns", () => {
  afterEach(() => {
    budgetGate.rules = undefined;
    budgetGate.check = undefined;
  });

  it("is refused when usage is over the limit, and the composer keeps the text", async () => {
    openExistingChat();
    await render();
    budgetGate.rules = [{ label: "App" }];
    budgetGate.check = async () => ({ exceeded: { label: "App" } });
    await send("Over the limit");
    expect(sends()).toHaveLength(0);
    await vi.waitFor(() => expect(document.body.textContent).toContain("Usage budget: App"));
    expect(document.body.textContent).toContain("Budget reached");
    await vi.waitFor(() =>
      expect(container.querySelector("textarea")?.value).toContain("Over the limit"),
    );
  });

  it("warns and still sends when usage cannot be verified", async () => {
    openExistingChat();
    await render();
    budgetGate.rules = [{ label: "App" }];
    budgetGate.check = async () => ({ unverified: { label: "App" } });
    await send("Unverifiable");
    await vi.waitFor(() => expect(sentTexts()).toEqual(["Unverifiable"]));
    expect(document.body.textContent).toContain("Usage could not be verified");
  });

  it("sends once when Send is pressed again while the check is still running", async () => {
    openExistingChat();
    await render();
    let release: ((value: unknown) => void) | undefined;
    budgetGate.rules = [{ label: "App" }];
    budgetGate.check = () => new Promise((resolve) => (release = resolve));
    await type("Only once");
    await act(async () => byLabel("Send")!.click());
    await act(async () => byLabel("Send")?.click());
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(sends()).toHaveLength(0);
    await act(async () => release!({}));
    await settle();
    await vi.waitFor(() => expect(sentTexts()).toEqual(["Only once"]));
  });

  it("does not wait for any reading when no blocking rule applies", async () => {
    openExistingChat();
    await render();
    budgetGate.rules = [];
    budgetGate.check = () => {
      throw new Error("no reading expected");
    };
    await send("Plain send");
    expect(sentTexts()).toEqual(["Plain send"]);
  });
});

it("keeps admitted evidence when Stop arrives before the original dispatch", async () => {
  openExistingChat();
  await renderRemoteProbe();
  let release!: () => void;
  outboxFixture.afterCommit = new Promise<void>((resolve) => {
    release = resolve;
  });
  await act(async () => remoteOverrides.onSubmit!("shell", "Keep original identity", []));
  await vi.waitFor(() => expect(outboxFixture.entries.size).toBe(1));
  const original = (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell"))
    .command!;
  await act(async () => remoteOverrides.onStop!("shell"));
  await vi.waitFor(async () =>
    expect(
      (await readDurableRemoteEntry(projectKey, "env", original.commandId)).entry?.stopRequested,
    ).toBe(true),
  );
  await act(async () => release());
  await settle();
  const held = (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command;
  expect(held).toEqual(original);
  expect(commands.filter((command) => command.type === "send")).toHaveLength(0);
  expect(outboxFixture.settlements.size).toBe(0);
});

it.each(["stop", "retry"])(
  "recovers an idle chat on %s without replaying the uncertain send",
  async (action) => {
    commandStatusSupported = true;
    openExistingChat({ status: "idle", runId: "previous-completed-run" });
    const command = {
      type: "send",
      commandId: "unknown-send",
      sessionId: "host-session",
      text: "Publish once",
    } as const;
    await admitDurableRemoteCommand(projectKey, "env", command, "shell");
    await renderRemoteProbe();
    await vi.waitFor(() => expect(retryButton()).toBeTruthy());
    await act(async () => {
      if (action === "stop") transportProbe.current!.onStop!("shell");
      else retryButton()!.click();
    });
    await vi.waitFor(async () => expect(await savedRequest()).toBeUndefined());
    expect(commands.filter((entry) => entry.type === "send")).toHaveLength(0);
    expect(document.body.textContent).toContain("Publish once");
  },
);

it.each(["idle", "running"] as const)(
  "checks the actual %s state when restoring a stopped send with a retained run id",
  async (status) => {
    commandStatusSupported = true;
    openExistingChat({ status, runId: "retained-run" });
    const command = {
      type: "send",
      commandId: "stopped-before-restart",
      sessionId: "host-session",
      text: "Recover this message",
    } as const;
    await admitDurableRemoteCommand(projectKey, "env", command, "shell");
    await markDurableRemoteCommandStopped(projectKey, "env", command.commandId);
    await renderRemoteProbe();
    await vi.waitFor(() => expect(statusRequests).toContain(command.commandId));
    if (status === "idle") {
      await vi.waitFor(async () => expect(await savedRequest()).toBeUndefined());
      expect(document.body.textContent).toContain(command.text);
    } else {
      await vi.waitFor(() => expect(retryButton()).toBeTruthy());
      expect(await savedRequest()).toMatchObject({ commandId: command.commandId });
    }
    expect(commands).toEqual([]);
  },
);

it.each(["idle", "delivered"] as const)(
  "rechecks a held send once when the Host later reports it %s, without resending",
  async (change) => {
    commandStatusSupported = true;
    openExistingChat({ status: "running", runId: "retained-run" });
    const command = {
      type: "send",
      commandId: "held-send",
      sessionId: "host-session",
      text: "Publish once",
    } as const;
    await admitDurableRemoteCommand(projectKey, "env", command, "shell");
    await markDurableRemoteCommandStopped(projectKey, "env", command.commandId);
    await renderRemoteProbe();
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("Saved requests need review"),
    );
    expect(statusRequests).toEqual([command.commandId]);
    host = {
      ...host!,
      revision: host!.revision + 1,
      status: change === "idle" ? "idle" : "running",
      session: {
        ...host!.session,
        blocks: [
          ...host!.session.blocks,
          {
            role: "user",
            id: change === "delivered" ? command.commandId : "other",
            text: command.text,
          },
        ],
      },
    };
    await act(async () => notifyRemoteRecovered("env"));
    await vi.waitFor(async () => expect(await savedRequest()).toBeUndefined());
    expect(statusRequests).toEqual([command.commandId, command.commandId]);
    expect(document.body.textContent).not.toContain("Saved requests need review");
    expect(remoteOverrides.session?.busy).toBe(change !== "idle");
    expect(document.body.textContent).not.toContain("older than 29 days");
    if (change === "idle") expect(document.body.textContent).toContain(command.text);
    else expect(document.body.textContent).not.toContain(command.text);
    expect(commands).toEqual([]);
  },
);

const saveUnreadable = (sessionId: string) =>
  outboxFixture.entries.set(
    `bycoda.remote-command.v1:${JSON.stringify([projectKey, "env"])}:bad`,
    JSON.stringify({
      v: 2,
      savedAt: Date.now(),
      command: { type: "send", commandId: "bad", sessionId, text: "Written last week" },
    }),
  );

it("opens a chat while an unreadable request of another chat is saved", async () => {
  openExistingChat();
  saveUnreadable("another-session");
  await renderRemoteProbe();
  await vi.waitFor(() => expect(remoteOverrides.session?.blocks.length).toBeGreaterThan(0));
  expect(document.body.textContent).not.toContain("needs recovery");
  expect(remoteOverrides.sendBlockedReason).toBeUndefined();
});

it("shows the message of its own unreadable request and opens once that is archived", async () => {
  openExistingChat();
  saveUnreadable("host-session");
  remoteOverrides = {} as RemoteSessionOverrides;
  await renderRemoteProbe();
  await vi.waitFor(() => expect(document.body.textContent).toContain("Written last week"));
  expect(remoteOverrides.session).toBeUndefined();
  const press = async (label: string) => {
    const button = [...document.body.querySelectorAll("button")].find(
      (entry) => entry.textContent?.trim() === label,
    );
    await act(async () => button?.click());
    await settle();
  };
  await press("Archive reviewed request");
  // The confirm button ignores a press that follows the first one too fast.
  await vi.waitFor(async () => {
    await press("Archive");
    expect(outboxFixture.entries.size).toBe(0);
  });
  await vi.waitFor(() => expect(remoteOverrides.session?.blocks.length).toBeGreaterThan(0));
  expect(document.body.textContent).not.toContain("needs recovery");
});

it("releases an idle chat with a legacy unconfirmed send but keeps its text for review", async () => {
  commandStatusSupported = true;
  openExistingChat({ status: "idle", runId: "last-run" });
  const command = {
    type: "send",
    commandId: "saved-before-timestamps",
    sessionId: "host-session",
    text: "Keep the original message",
  };
  localStorage.setItem(
    `bycoda.remote-command.v1:${JSON.stringify([projectKey, "env"])}:${command.commandId}`,
    JSON.stringify(command),
  );
  await renderRemoteProbe();
  await vi.waitFor(() => expect(statusRequests).toContain(command.commandId));
  await vi.waitFor(async () => expect(await savedRequest()).toBeUndefined());
  expect(document.body.textContent).toContain(command.text);
  expect(document.body.textContent).not.toContain("older than 29 days");
  expect(remoteOverrides.session?.busy).toBe(false);
  expect(commands).toEqual([]);
});

it("keeps a restored unknown command when stopped without readmitting it", async () => {
  openExistingChat();
  const original: HostCommand = {
    type: "send",
    commandId: "already-unknown",
    sessionId: "host-session",
    text: "Original",
  };
  await admitDurableRemoteCommand(projectKey, "env", original, "shell");
  const revision = outboxFixture.revision;
  await render();
  expect(outboxFixture.revision).toBe(revision);
  await act(async () => transportProbe.current!.onStop!("shell"));
  await vi.waitFor(async () =>
    expect(
      (await readDurableRemoteEntry(projectKey, "env", original.commandId)).entry?.stopRequested,
    ).toBe(true),
  );
  await settle();
  expect(
    (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
  ).toEqual(original);
  expect(outboxFixture.settlements.size).toBe(0);
  expect(commands.filter((command) => command.type === "send")).toHaveLength(0);
});
describe("a saved request that was stopped before its reply", () => {
  const already = "The task was already created before Stop.";
  const first = { type: "send", commandId: "stopped-turn", text: "/task Fix the label" } as const;
  /** Saves the stopped request, and the Host then reports this receipt for it. */
  const recover = async (command: HostCommand, receipt: object) => {
    commandStatusSupported = true;
    extendHost([], {
      "commands.status": () => ({
        commandId: command.commandId,
        sessionId: "host-session",
        revision: 2,
        ...receipt,
      }),
    });
    await admitDurableRemoteCommand(projectKey, "env", command, "shell");
    await markDurableRemoteCommandStopped(projectKey, "env", command.commandId);
    await renderRemoteProbe();
  };
  const entry = async (id: string) => (await readDurableRemoteEntry(projectKey, "env", id)).entry;
  const cancels = () => commands.filter((command) => command.type === "cancel");

  it("is over when the Host says that no turn runs", async () => {
    openExistingChat();
    await recover({ ...first, sessionId: "host-session" }, { turn: "none" });
    await vi.waitFor(() => expect(document.body.textContent).toContain(already));
    expect(await entry(first.commandId)).toBeUndefined();
    expect(commands).toHaveLength(0);
  });

  it("stays for recovery when the Host names neither a run nor its absence", async () => {
    openExistingChat();
    await recover({ ...first, sessionId: "host-session" }, {});
    await vi.waitFor(async () =>
      expect(await detailsText()).toContain("without its run ID. It was kept for recovery"),
    );
    expect(await entry(first.commandId)).toMatchObject({ stopRequested: true });
    expect(document.body.textContent).not.toContain(already);
    expect(commands).toHaveLength(0);
  });

  it("names the epic when the stopped message was one for Orchestrator", async () => {
    openExistingChat();
    const epic = { ...first, text: "Plan the shop", intent: "orchestrate" as const };
    await recover({ ...epic, sessionId: "host-session" }, { turn: "none" });
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("The epic was already created before Stop."),
    );
    expect(document.body.textContent).not.toContain(already);
    expect(await entry(first.commandId)).toBeUndefined();
  });

  it("cancels exactly the run the Host names", async () => {
    openExistingChat();
    await recover({ ...first, sessionId: "host-session" }, { runId: "accepted-run" });
    await vi.waitFor(() => expect(cancels()).toMatchObject([{ runId: "accepted-run" }]));
    await vi.waitFor(async () => expect(await entry(first.commandId)).toBeUndefined());
    expect(document.body.textContent).not.toContain(already);
  });

  it("opens the chat of a stopped create whose message started no turn", async () => {
    const create = {
      type: "create",
      commandId: "stopped-create",
      sessionId: "host-session",
      projectId: "project",
      harness: "codex",
      model: gpt.id,
      runtimeMode: "supervised",
    } as const;
    dispatch(create);
    commands = [];
    await recover({ ...create, firstTurn: first }, { turn: "none" });
    await vi.waitFor(() => expect(remoteSessionFor("shell")).toBe("host-session"));
    await vi.waitFor(() => expect(document.body.textContent).toContain(already));
    expect(await entry(create.commandId)).toBeUndefined();
    expect(commands).toHaveLength(0);
  });
});

// The model panel opens with the model list and the current model's settings side by side.
async function openModels(triggerLabel: string) {
  // The panel's parts load on demand; have them ready before it opens.
  await act(async () => {
    await preloadModelPicker();
  });
  await act(async () => byLabel(triggerLabel)!.click());
}
// Effort is an inline radio row in the panel's settings column.
async function chooseEffort(label: string) {
  const trigger = document.body.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="dialog"][aria-label^="Codex GPT Test"]',
  )!;
  await act(async () => trigger.click());
  const option = [
    ...document.body.querySelectorAll<HTMLButtonElement>('[data-setting-id] [role="radio"]'),
  ].find((button) => button.getAttribute("aria-label") === label);
  expect(option, `Expected effort option ${label}`).toBeDefined();
  await act(async () => option!.click());
  expect(option!.getAttribute("aria-checked")).toBe("true");
  if (trigger.getAttribute("aria-expanded") === "true") await act(async () => trigger.click());
  await settle();
}

it("uses the normal composer with the host branch in its top row", async () => {
  // As the app renders every pane.
  await render(shell(), { hideProjectPicker: true });
  expect(container.querySelector("textarea")).not.toBeNull();
  expect(container.querySelector("[data-composer]")?.textContent).not.toContain("Home server");
  expect(byLabel("Branch main")).not.toBeNull();
  expect(
    [...document.body.querySelectorAll("button")].some(
      (button) => button.textContent === "Source Control",
    ),
  ).toBe(false);
  // The host's model, keeping the tab's effort where the model supports it.
  expect(byLabel("Codex GPT Test")?.getAttribute("aria-label")).toBe("Codex GPT Test, effort High");
  expect(document.body.textContent).toContain("GPT Test");
  // Nothing from the old standalone remote view or local-only tools.
  expect(document.body.textContent).not.toContain("New remote session");
  expect(document.body.textContent).not.toContain("Apply settings");
  expect(byLabel("Upload file")?.closest(".hidden")).toBeNull();
  expect(byLabel("Mode")?.closest(".hidden")).toBeNull();
  await act(async () => byLabel("Mode")!.click());
  expect(document.body.textContent).toContain("Plan mode");
  expect(document.body.textContent).toContain("Draft");
  expect(document.body.textContent).not.toContain("Operator");
  // No local project picker; host project actions are allowed.
  expect(
    container.querySelector('button[aria-label^="Project "]:not([aria-label="Project actions"])'),
  ).toBeNull();
});

it("opens transcript files and diffs through the shared remote tabs", async () => {
  const onOpenFile = vi.fn();
  const onOpenDiff = vi.fn();
  openExistingChat();
  await render(shell(), { onOpenFile, onOpenDiff });
  await send("Inspect files");
  await act(async () => byLabel("Open transcript file")!.click());
  await act(async () => byLabel("Open transcript diff")!.click());
  expect(onOpenFile).toHaveBeenCalledWith("remote://env/home/me/repo/src/app.ts");
  expect(onOpenDiff).toHaveBeenCalledWith("remote://env/home/me/repo/src/app.ts", undefined);
});

it("loads an existing conversation through a host-verified legacy project alias", async () => {
  dispatch({
    type: "create",
    commandId: "create-alias",
    projectId: "project",
    harness: "codex",
    model: gpt.id,
    runtimeMode: "supervised",
  });
  host = {
    ...host!,
    projectId: "canonical-project",
    session: {
      ...host!.session,
      blocks: [{ id: "old", role: "assistant", text: "Conversation through alias" }],
    },
  };
  rememberRemoteSession("shell", "host-session");
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const call = input as { method?: string } | undefined;
    if (command === "remote_request" && call?.method === "projects.list")
      return [
        { id: "project", cwd: "/home/me/repo/" },
        { id: "canonical-project", cwd: "/home/me/repo" },
      ];
    if (command === "remote_request" && call?.method === "projects.open")
      return { id: "canonical-project", cwd: "/home/me/repo" };
    return original(command, input);
  });
  await render();
  expect(document.body.textContent).toContain("Conversation through alias");
  expect(document.body.textContent).not.toContain(
    "This session belongs to a different host project",
  );
  expect(document.body.textContent).not.toContain("Loading conversation");
  await send("Continue here");
  expect(
    commands.some((command) => command.type === "send" && command.sessionId === "host-session"),
  ).toBe(true);
});

it("opens a host conversation in an already mounted empty tab", async () => {
  await render();
  dispatch({
    type: "create",
    commandId: "existing-session",
    projectId: "project",
    harness: "codex",
    model: gpt.id,
    runtimeMode: "supervised",
  });
  host = {
    ...host!,
    session: {
      ...host!.session,
      title: "Codex · Existing conversation",
      blocks: [{ id: "old-message", role: "user", text: "Earlier message" }],
    },
  };
  commands = [];
  await act(async () => rememberRemoteSession("shell", "host-session"));
  await settle();
  expect(document.body.textContent).toContain("Earlier message");
  await send("Continue here");
  expect(commands.some((command) => command.type === "create")).toBe(false);
  expect(commands.some((command) => command.type === "send")).toBe(true);
});

it("keeps an unopened remote conversation docked while its transcript loads", async () => {
  dispatch({
    type: "create",
    commandId: "existing-session",
    projectId: "project",
    harness: "codex",
    model: gpt.id,
    runtimeMode: "supervised",
  });
  host = {
    ...host!,
    session: {
      ...host!.session,
      id: "unopened-session",
      blocks: [{ id: "old-message", role: "user", text: "Earlier message" }],
    },
  };
  rememberRemoteSession("shell", "unopened-session");
  let releaseSync = () => {};
  syncDelay = new Promise<void>((resolve) => {
    releaseSync = resolve;
  });

  await render();
  const composer = container.querySelector("[data-session-composer]");
  expect(composer?.classList.contains("max-w-3xl")).toBe(true);
  // Says it is loading instead of a blank pane, and never offers a new chat.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 550));
  });
  expect(sessionLoading()).not.toBeNull();
  expect(document.body.textContent).not.toContain("Work on repo.");

  await act(async () => {
    releaseSync();
    syncDelay = undefined;
  });
  await settle();
  expect(document.body.textContent).toContain("Earlier message");
  expect(sessionLoading()).toBeNull();
  expect(container.querySelector("[data-session-composer]")).toBe(composer);
});

it("shows a preloaded conversation's transcript on its first render", async () => {
  dispatch({
    type: "create",
    commandId: "existing-session",
    projectId: "project",
    harness: "codex",
    model: gpt.id,
    runtimeMode: "supervised",
  });
  host = {
    ...host!,
    session: {
      ...host!.session,
      id: "preloaded-session",
      blocks: [{ id: "old-message", role: "user", text: "Earlier message" }],
    },
  };
  await preloadRemoteSession(machine.id, "preloaded-session");
  rememberRemoteSession("shell", "preloaded-session");
  // Hold every later sync: what shows must come from the preload alone.
  syncDelay = new Promise<void>(() => {});

  await act(async () =>
    root.render(
      createElement(SessionPane, {
        session: shell(),
        visible: true,
        focused: true,
        inSplit: false,
        composerFocused: false,
        recents: [],
        onFocus: vi.fn(),
        onClose: vi.fn(),
      } as unknown as SessionPaneProps),
    ),
  );
  expect(document.body.textContent).toContain("Earlier message");
  expect(document.body.textContent).not.toContain("Work on repo.");
});

describe("warm session open identity", () => {
  const remoteCalls = () =>
    vi
      .mocked(invoke)
      .mock.calls.filter(([command]) => command === "remote_request")
      .map(
        ([, input]) =>
          input as {
            method: string;
            params?: { supportedProviders?: unknown };
          },
      );
  // Only the session's own identity check asks with the provider list and blocks its read;
  // the shared machine status watcher describes on its own schedule.
  const sessionDescribes = () =>
    remoteCalls().filter(
      (call) => call.method === "environment.describe" && !!call.params?.supportedProviders,
    ).length;
  const transcriptReads = () =>
    remoteCalls().filter((call) => call.method.startsWith("sessions.")).length;
  const openExisting = async () => {
    dispatch({
      type: "create",
      commandId: "existing-session",
      projectId: "project",
      harness: "codex",
      model: gpt.id,
      runtimeMode: "supervised",
    });
    rememberRemoteSession("shell", "host-session");
    await renderRemoteProbe();
  };
  const reopen = async () => {
    await act(async () => root.render(null));
    await settle();
    vi.mocked(invoke).mockClear();
    await renderRemoteProbe();
  };
  const answerDescribeAs = (environmentId: string) => {
    const answer = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, input) => {
      const value = await answer(command, input);
      return command === "remote_request" &&
        (input as { method: string }).method === "environment.describe"
        ? { ...(value as HostDescriptor), environmentId }
        : value;
    });
  };

  it("reads the transcript without describing again on a warm reopen", async () => {
    await openExisting();
    expect(sessionDescribes()).toBe(1);
    // A describe that never answers cannot hold the first transcript read of a warm open.
    describeDelay = new Promise<void>(() => {});
    await reopen();
    expect(sessionDescribes()).toBe(0);
    expect(transcriptReads()).toBeGreaterThan(0);
  });

  it("shares the cold identity read between sessions opened on the same machine", async () => {
    openExistingChat();
    adoptRemoteMachineInventory([machine]);
    const secondShell = { ...shell(), id: "shell-2" };
    rememberRemoteSession(secondShell.id, "other-host-session");
    let release!: () => void;
    describeDelay = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await act(async () =>
        root.render(
          createElement(
            Fragment,
            null,
            [shell(), secondShell].map((session) =>
              createElement(RemoteSession, {
                key: session.id,
                shell: session,
                visible: true,
                onOpenFile: vi.fn(),
                onOpenDiff: vi.fn(),
                onOpenPlan: vi.fn(),
                render: () => null,
              }),
            ),
          ),
        ),
      );
      await settle();
      expect(sessionDescribes()).toBe(1);
    } finally {
      await act(async () => release());
    }
    await settle();
    expect(transcriptReads()).toBeGreaterThan(0);
  });

  it("describes again after the connection generation changes", async () => {
    await openExisting();
    await act(async () => root.render(null));
    invalidateConnection("env");
    await reopen();
    expect(sessionDescribes()).toBe(1);
  });

  it("keeps a retired pending describe from answering a new connection", async () => {
    adoptRemoteMachineInventory([machine]);
    let release!: () => void;
    describeDelay = new Promise<void>((resolve) => {
      release = resolve;
    });
    const old = describeSessionHost(machine.id).catch((error: unknown) => error);
    try {
      await vi.waitFor(() => expect(sessionDescribes()).toBe(1));
      invalidateConnection(machine.environmentId);
      describeDelay = undefined;
      const current = await describeSessionHost(machine.id);
      expect(sessionDescribes()).toBe(2);
      release();
      expect(await old).toBeInstanceOf(Error);
      expect(cachedDescriptors.get(machine.id)).toBe(current);
    } finally {
      release();
      await old;
    }
  });

  it("refreshes the provider descriptor on reopen after its freshness window", async () => {
    await openExisting();
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + REMOTE_CAPABILITIES_TTL_MS + 1);
    try {
      await reopen();
      expect(sessionDescribes()).toBe(1);
      expect(transcriptReads()).toBeGreaterThan(0);
    } finally {
      now.mockRestore();
    }
  });

  it("describes again after a recovery", async () => {
    await openExisting();
    await act(async () => root.render(null));
    await act(async () => notifyRemoteRecovered("env"));
    await reopen();
    expect(sessionDescribes()).toBe(1);
  });

  it("describes again after a failed read in the open session", async () => {
    await openExisting();
    machineDown = unreachable;
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await settle();
    machineDown = undefined;
    await reopen();
    expect(sessionDescribes()).toBeGreaterThan(0);
  });

  it("describes again when the Host advertises different capabilities", async () => {
    await openExisting();
    await act(async () => root.render(null));
    recordRemoteCapabilities("env", ["sessions.changed"]);
    await reopen();
    expect(sessionDescribes()).toBe(1);
  });

  it("refuses a changed Host identity before reading the transcript", async () => {
    await openExisting();
    await act(async () => root.render(null));
    invalidateConnection("env");
    answerDescribeAs("other-env");
    await reopen();
    expect(sessionDescribes()).toBe(1);
    expect(transcriptReads()).toBe(0);
    expect(readRemoteConnection("env").status).toBe("identity-mismatch");
  });

  it("does not trust a descriptor cached for another environment", async () => {
    await openExisting();
    await act(async () => root.render(null));
    cachedDescriptors.set(machine.id, {
      ...cachedDescriptors.get(machine.id)!,
      environmentId: "other-env",
    });
    await reopen();
    expect(sessionDescribes()).toBe(1);
  });
});

it("omits the branch chip when the remote folder has no repository", async () => {
  branchFailure = "fatal: not a git repository (or any of the parent directories): .git";
  // A remote project keeps the branches it last had, so use one never looked up.
  const unlisted = rememberRemoteProject("env", {
    id: "project",
    name: "unlisted",
    cwd: "/home/me/unlisted",
  });
  await render({ ...shell(), cwd: unlisted.key, workspaceMode: "current" });
  expect(document.querySelector('[data-composer-chip="branch"]')).toBeNull();
  expect(byLabel("No git repository")).toBeNull();
});

it("holds explicit worktree remote creation and drafts when the Host lacks managed creation", async () => {
  managedCreationSupported = false;
  // Supply the new read-only discovery contract so this checks missing creator
  // readiness rather than failing earlier on an obsolete Host fixture.
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const request = input as { method?: string; params?: { command?: string } } | undefined;
    if (command === "remote_request") {
      if (request?.method === "projects.list")
        return [{ id: "project", name: "repo", cwd: "/home/me/repo" }];
      if (request?.method === "environment.describe") {
        const descriptor = (await original(command, input)) as HostDescriptor;
        return {
          ...descriptor,
          capabilities: [
            ...descriptor.capabilities,
            "workspaces.managed.v1",
            "workspaces.policy.v1",
          ],
        };
      }
      if (request?.method === "projects.workspacePolicy.get")
        return {
          resolved: { policy: { defaultMode: "current", integrationBranchRef: "refs/heads/main" } },
        };
      if (request?.method === "workspace.run" && request.params?.command === "git_diff_index")
        return { head: "abc", branch: "main", files: [], conflicts: [] };
    }
    return original(command, input);
  });
  await render({ ...shell(), workspaceMode: "worktree" });
  await type("Keep this unsent remote message");
  expect(await detailsText()).toContain(
    "Update bycoda to create managed sessions on this remote computer.",
  );
  expect(byLabel("Send")!.getAttribute("aria-disabled")).toBe("true");
  await act(async () => byLabel("Send")!.click());
  await act(async () =>
    container
      .querySelector("textarea")!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      ),
  );
  expect(container.querySelector("textarea")!.value).toBe("Keep this unsent remote message");
  expect(commands).toEqual([]);
  expect(remoteSessionFor("shell")).toBeUndefined();

  await act(async () => byLabel("Mode")!.click());
  const draft = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.includes("Save this message without starting"),
  );
  expect(draft).toBeDefined();
  await act(async () => draft!.click());
  await type("Keep this unsent remote draft");
  const saveDraft = byLabel("Save draft")!;
  expect(saveDraft.getAttribute("aria-disabled")).toBe("true");
  expect(saveDraft.disabled).toBe(false);
  await act(async () => byLabel("Save draft")!.click());
  await act(async () =>
    container
      .querySelector("textarea")!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      ),
  );
  expect(container.querySelector("textarea")!.value).toBe("Keep this unsent remote draft");
  expect(commands).toEqual([]);
  expect(remoteSessionFor("shell")).toBeUndefined();
});

/** An older Host cannot answer workspace discovery or prepare managed ownership. */
function useLegacyCreationHost() {
  managedCreationSupported = false;
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const request = input as { method?: string } | undefined;
    if (command === "remote_request" && request?.method === "environment.describe") {
      const descriptor = (await original(command, input)) as HostDescriptor;
      return {
        ...descriptor,
        capabilities: descriptor.capabilities.filter(
          (capability) => !capability.startsWith("workspaces."),
        ),
      };
    }
    return original(command, input);
  });
}

it.each([
  ["current", "send"],
  ["current", "draft"],
  ["current", "shell"],
  [undefined, "send"],
  [undefined, "draft"],
  [undefined, "shell"],
] as const)("transport: creates a %s current-checkout %s on a legacy Host", async (mode, kind) => {
  useLegacyCreationHost();
  shellSupported = kind === "shell";
  try {
    await render({ ...shell(), workspaceMode: mode });
    if (kind === "draft") await saveDraftTransport("Review this later");
    else {
      await type(kind === "shell" ? "!git status" : "Use my checkout");
      expect(byLabel("Send")!.disabled).toBe(false);
      await act(async () => byLabel("Send")!.click());
      await settle();
    }
    expect(commands.map((command) => command.type)).toEqual(
      kind === "shell" ? ["create", "shell", "send"] : ["create", kind],
    );
    expect(commands[0]).toMatchObject({
      type: "create",
      projectId: "project",
      ...(mode ? { workspaceMode: mode } : {}),
      model: "codex:gpt-test",
    });
    expect(commands[0]).not.toHaveProperty("sessionId");
    expect(commands[0]).not.toHaveProperty("workspaceId");
    expect(commands[0]).not.toHaveProperty("worktreeCwd");
    expect(commands[1]).toMatchObject({ sessionId: "host-session" });
    if (kind === "shell") expect(commands[2]).toMatchObject({ text: SHELL_FOLLOW_UP_PROMPT });
    expect(remoteSessionFor("shell")).toBe("host-session");
    expect(
      vi.mocked(invoke).mock.calls.some(([, input]) => {
        const method = (input as { method?: string } | undefined)?.method;
        return method === "workspaces.prepare" || method === "projects.workspacePolicy.get";
      }),
    ).toBe(false);
  } finally {
    shellSupported = false;
  }
});

it.each([
  ["worktree", "send"],
  ["worktree", "draft"],
  ["worktree", "shell"],
] as const)("transport: keeps %s mode closed for a %s on a legacy Host", async (mode, kind) => {
  useLegacyCreationHost();
  shellSupported = kind === "shell";
  try {
    await render({ ...shell(), workspaceMode: mode });
    if (kind === "draft") await saveDraftTransport("Keep this draft");
    else if (kind === "shell") await sendTransport("!git status", { shell: true });
    else await sendTransport("Keep this message");
    expect(commands).toEqual([]);
    expect(remoteSessionFor("shell")).toBeUndefined();
    expect(await detailsText()).toContain(
      "Update bycoda to create managed sessions on this remote computer.",
    );
  } finally {
    shellSupported = false;
  }
});

it("transport: creates the host session with the chosen settings on the first message", async () => {
  await render();
  await chooseEffort("Medium");
  expect(commands).toHaveLength(0);
  await sendTransport("Fix the tests");
  expect(commands.map((command) => command.type)).toEqual(["create", "send"]);
  expect(commands[0]).toMatchObject({
    projectId: "project",
    harness: "codex",
    model: "codex:gpt-test",
    modelSettings: { reasoningEffort: "medium" },
  });
  expect(commands[1]).toMatchObject({
    sessionId: "host-session",
    text: "Fix the tests",
  });
  expect(remoteSessionFor("shell")).toBe("host-session");
  expect(document.body.textContent).toContain("Fix the tests");
});

it("keeps No project on the desktop and sends its first turn to the selected Host scratch scope", async () => {
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    if (command === "remote_machines") {
      return [{ ...machine, id: "backup", environmentId: "backup", name: "Backup Host" }, machine];
    }
    const request = input as { method?: string } | undefined;
    const result = await original(command, input);
    if (command === "remote_request" && request?.method === "environment.describe") {
      const descriptor = result as HostDescriptor;
      return {
        ...descriptor,
        capabilities: [...descriptor.capabilities, "sessions.projectless.v1"],
      };
    }
    return result;
  });
  await render({ ...shell(), cwd: "~", remoteExecutionEnvironmentId: machine.environmentId });
  await sendTransport("Run in scratch");
  expect(commands[0]).toMatchObject({ type: "create", projectId: "bycoda-projectless-sessions" });
  expect(commands[0]).not.toHaveProperty("worktreeCwd");
  expect(commands[1]).toMatchObject({ type: "send", text: "Run in scratch" });
  await vi.waitFor(() =>
    expect(transportProbe.current?.session?.scratchCwd).toBe(host!.session.cwd),
  );
  const destinations = vi.mocked(invoke).mock.calls.flatMap(([command, input]) => {
    const request = input as { method?: string; machineId?: string } | undefined;
    return command === "remote_request" && request?.method === "commands.dispatch"
      ? [request.machineId]
      : [];
  });
  expect(destinations).toEqual([machine.id, machine.id]);
  expect(remoteSessionFor("shell")).toBe("host-session");
});

it("has no scratch folder for a chat in a project", async () => {
  openExistingChat();
  await renderRemoteProbe();
  expect(remoteOverrides.session?.blocks).toHaveLength(2);
  expect(remoteOverrides.session?.scratchCwd).toBeUndefined();
});

it("keeps the projectless draft when its Host does not advertise projectless sessions", async () => {
  await render({ ...shell(), cwd: "~", remoteExecutionEnvironmentId: machine.environmentId });
  await sendTransport("Keep my draft");
  expect(commands).toEqual([]);
  expect(remoteSessionFor("shell")).toBeUndefined();
  expect(document.body.textContent).toContain(
    "bycoda cannot start sessions without a project. Update it and try again.",
  );
});

it("transport: keeps a new session on its selected remote provider", async () => {
  providers = ["codex", "cursor"];
  catalog = {
    models: { codex: [gpt], cursor: [cursor] },
    errors: {},
  };
  await render({
    ...shell(),
    harness: "cursor",
    model: cursor.id,
    modelSettings: {},
  });
  await sendTransport("Use Cursor remotely");
  expect(commands[0]).toMatchObject({
    type: "create",
    harness: "cursor",
    model: cursor.id,
  });
});

it("lets an existing Claude host session select another installed provider", async () => {
  providers = ["claude", "codex"];
  harnessSwitchSupported = true;
  const claude = {
    id: "claude:opus-5",
    name: "Opus",
    harness: "claude" as const,
  };
  catalog = { models: { claude: [claude], codex: [gpt] }, errors: {} };
  host = {
    projectId: "project",
    revision: 1,
    status: "idle",
    updatedAt: 0,
    session: {
      id: "host-session",
      cwd: "/home/me/repo",
      harness: "claude",
      model: claude.id,
      runtimeMode: "supervised",
      title: "Earlier Claude chat",
      modelSettings: {},
      blocks: [{ id: "earlier", role: "user", text: "Earlier work" }],
    },
  };
  rememberRemoteSession("shell", "host-session");
  await render();
  await openModels("Claude Code Opus");
  const codexTab = document.querySelector<HTMLButtonElement>('[role="tab"][aria-label="Codex"]');
  expect(codexTab).not.toBeNull();
  await act(async () => codexTab!.click());
  const option = document.querySelector<HTMLButtonElement>('[role="option"]');
  await act(async () => option!.click());
  await settle();
  expect(commands.at(-1)).toMatchObject({
    type: "configure",
    harness: "codex",
    model: gpt.id,
  });
  expect(host?.session.harness).toBe("codex");
  expect(document.body.textContent).toContain("Earlier work");
});

it("keeps Host models selectable despite the desktop's local model settings", async () => {
  const visible = {
    id: "claude:sonnet-5",
    name: "Sonnet",
    harness: "claude" as const,
  };
  const hostOnly = {
    id: "claude:opus-4-6",
    name: "Opus 4.6",
    harness: "claude" as const,
  };
  providers = ["claude"];
  catalog = { models: { claude: [visible, hostOnly] }, errors: {} };
  saveModelEnabled("claude:opus-4.6", false);
  host = {
    projectId: "project",
    revision: 1,
    status: "idle",
    updatedAt: 0,
    session: {
      id: "host-session",
      cwd: "/home/me/repo",
      harness: "claude",
      model: visible.id,
      runtimeMode: "supervised",
      modelSettings: {},
      title: "Earlier chat",
      blocks: [{ id: "earlier", role: "user", text: "Work" }],
    },
  };
  rememberRemoteSession("shell", "host-session");
  await render();
  await openModels("Claude Code Sonnet");
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  // A known model also shows its price after the name.
  expect(options.map((option) => option.textContent?.replace(/\$.*$/, ""))).toEqual([
    "Sonnet",
    "Opus 4.6",
  ]);
  await act(async () => options[1].click());
  await vi.waitFor(() =>
    expect(commands.at(-1)).toMatchObject({ type: "configure", model: hostOnly.id }),
  );
});

it("transport: drops settings from the tab that the host's model does not offer", async () => {
  await render({
    ...shell(),
    harness: "codex",
    model: "codex:gpt-test",
    modelSettings: { reasoningEffort: "high", serviceTier: "fast" },
  });
  await sendTransport("Fix the tests");
  expect(commands[0]).toMatchObject({
    type: "create",
    model: "codex:gpt-test",
  });
  expect(commands[0]).toHaveProperty("modelSettings", {
    reasoningEffort: "high",
  });
});

it("sends a remote plan turn from the plus menu", async () => {
  openExistingChat();
  await render();
  await act(async () => byLabel("Mode")!.click());
  const plan = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.includes("Plan mode"),
  )!;
  await act(async () => plan.click());
  await send("Plan the migration");
  expect(commands.at(-1)).toMatchObject({
    type: "send",
    text: "Plan the migration",
    intent: "plan",
  });
});

/** Draft transport coverage; the real Composer gate is asserted separately. */
async function saveDraftTransport(text: string) {
  expect(transportProbe.current?.onSaveDraft).toBeTypeOf("function");
  await act(async () => transportProbe.current!.onSaveDraft!("shell", text, []));
  await settle();
}

const transcriptItems = (text: string) =>
  [...container.querySelectorAll("ol[aria-label='Transcript'] li")].filter((item) =>
    item.textContent?.includes(text),
  );

it("transport: saves and sends a remote draft", async () => {
  await render();
  await saveDraftTransport("Review this later");
  expect(commands.map((command) => command.type)).toEqual(["create", "draft"]);
  expect(commands.at(-1)).toMatchObject({
    type: "draft",
    text: "Review this later",
  });
  expect(byLabel("Send remote draft")).not.toBeNull();
  await act(async () => byLabel("Send remote draft")!.click());
  await settle();
  expect(commands.at(-1)).toMatchObject({
    type: "send",
    text: "Review this later",
    draftBlockId: commands[1].commandId,
  });
});

it("transport: keeps a new draft on screen while the host confirms it", async () => {
  await render();
  let releaseSync = () => {};
  syncDelay = new Promise<void>((resolve) => {
    releaseSync = resolve;
  });
  await saveDraftTransport("Review this later");
  expect(commands.map((command) => command.type)).toEqual(["create", "draft"]);
  expect(transcriptItems("Review this later")).toHaveLength(1);
  expect(document.body.textContent).not.toContain("Work on repo.");
  expect(container.querySelector('[aria-label="Transcript"]')?.getAttribute("data-busy")).toBe(
    "false",
  );
  expect(byLabel("Send remote draft")).not.toBeNull();
  expect(byLabel("Remove remote draft")).not.toBeNull();
  await act(async () => {
    releaseSync();
    syncDelay = undefined;
  });
  await settle();
  expect(transcriptItems("Review this later")).toHaveLength(1);
});

it("transport: replaces a sent draft with its message at once", async () => {
  await render();
  await saveDraftTransport("Review this later");
  syncDelay = new Promise<void>(() => {});
  await act(async () => byLabel("Send remote draft")!.click());
  expect(commands.at(-1)).toMatchObject({ type: "send" });
  expect(transcriptItems("Review this later")).toHaveLength(1);
  expect(byLabel("Send remote draft")).toBeNull();
});

it("transport: removes a draft-only conversation with its draft, as a local one", async () => {
  await render();
  await saveDraftTransport("Review this later");
  const sessionId = remoteSessionFor("shell");
  expect(sessionId).toBe("host-session");
  // What a /task of this tab left moves with its messages. Going back, it is copied right before
  // the delete removes it.
  expect(appWork.copySessionTaskRecords).toHaveBeenCalledWith("shell", sessionId);
  let deletedAtCopy: string[] | undefined;
  appWork.copySessionTaskRecords.mockImplementationOnce((from: string, to: string) => {
    expect([from, to]).toEqual([sessionId, "shell"]);
    deletedAtCopy = [...deletedSessions];
  });
  await act(async () => byLabel("Remove remote draft")!.click());
  expect(transcriptItems("Review this later")).toHaveLength(0);
  await settle();
  await vi.waitFor(() => expect(deletedSessions).toEqual([sessionId]));
  expect(deletedAtCopy).toEqual([]);
  expect(commands.some((command) => command.type === "removeDraft")).toBe(false);
  expect(remoteSessionFor("shell")).toBeUndefined();
  expect(document.body.textContent).not.toContain("Work on repo.");
});

it("transport: keeps a sent message visible until the host sync confirms it", async () => {
  await render();
  await sendTransport("First");
  let releaseSync = () => {};
  syncDelay = new Promise<void>((resolve) => {
    releaseSync = resolve;
  });
  await type("Second");
  await act(async () => byLabel("Send")!.click());
  expect(commands.at(-1)).toMatchObject({ type: "send", text: "Second" });
  const secondMessages = () =>
    [...container.querySelectorAll("ol[aria-label='Transcript'] li")].filter(
      (item) => item.textContent === "Second",
    );
  expect(secondMessages()).toHaveLength(1);
  expect(container.querySelector("ol[aria-label='Transcript']")?.getAttribute("data-busy")).toBe(
    "true",
  );
  await act(async () => {
    releaseSync();
    syncDelay = undefined;
  });
  await settle();
  expect(secondMessages()).toHaveLength(1);
});

it("transport: shows a message in flight at once, with its progress on the Send button", async () => {
  await render();
  await sendTransport("First");
  let releaseDispatch = () => {};
  dispatchDelay = new Promise<void>((resolve) => {
    releaseDispatch = resolve;
  });

  await type("Second");
  await act(async () => byLabel("Send")!.click());
  expect(document.body.textContent).toContain("Second");
  expect(document.body.textContent).not.toContain("Waiting for the host to confirm");
  expect(byLabel("Sending…")?.getAttribute("aria-busy")).toBe("true");
  expect(byLabel("Stop")).not.toBeNull();

  await act(async () => {
    releaseDispatch();
    dispatchDelay = undefined;
  });
  await settle();
  expect(commands.at(-1)).toMatchObject({ type: "send", text: "Second" });
  expect(byLabel("Sending…")).toBeNull();
});

it("transport: keeps the first turn active while its accepted message awaits host sync", async () => {
  await render();
  let releaseSync = () => {};
  syncDelay = new Promise<void>((resolve) => {
    releaseSync = resolve;
  });
  await sendTransport("First remote turn");
  expect(commands.map((command) => command.type)).toEqual(["create", "send"]);
  const transcript = () => container.querySelector("ol[aria-label='Transcript']");
  expect(transcript()?.textContent).toContain("First remote turn");
  expect(transcript()?.getAttribute("data-busy")).toBe("true");
  await act(async () => {
    releaseSync();
    syncDelay = undefined;
  });
  await settle();
  expect(transcript()?.querySelectorAll("li")).toHaveLength(2);
  expect(transcript()?.getAttribute("data-busy")).toBe("false");
});

it("starts a remote session in the worktree chosen before its first message", async () => {
  await render();
  // Existing worktrees are chosen from the branch chip's "Existing worktrees" group.
  await act(async () => byLabel("Branch main")!.click());
  await settle();
  const worktree = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (button) => button.textContent?.includes("repo-worktrees/dev") ?? false,
  );
  expect(worktree).toBeDefined();
  await act(async () => worktree!.click());
  await send("Work in dev");
  expect(commands[0]).toMatchObject({
    type: "create",
    worktreeCwd: "/home/me/repo-worktrees/dev",
  });
  expect(host?.session.cwd).toBe("/home/me/repo-worktrees/dev");
  expect(container.querySelector('[aria-label="Workspace Worktree"]')?.tagName).toBe("DIV");
  expect(byLabel("Workspace Worktree")).toBeNull();
});

it("creates a host worktree through the composer and selects it", async () => {
  await render();
  await act(async () => byLabel("Workspace Current checkout")!.click());
  expect(document.body.querySelector('[aria-label="Workspace"]')).not.toBeNull();
  expect(document.body.textContent).toContain("New worktree");
  expect(document.body.textContent).not.toContain("Existing worktree…");
  expect(document.body.textContent).not.toContain("Worktree settings");
  expect(document.body.querySelector('[aria-label="Existing worktrees"]')).toBeNull();
  expect(document.body.querySelector('input[placeholder="Search worktrees…"]')).toBeNull();
  const create = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim().startsWith("New worktree") ?? false,
  );
  await act(async () => create!.click());
  expect(byLabel("Workspace New worktree")).not.toBeNull();
  expect(byLabel("Create worktree from main")).not.toBeNull();
  expect(byLabel("Branch main")).toBeNull();
  await act(async () => byLabel("Create worktree from main")!.click());
  const devBase = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (button) => button.textContent?.trim() === "dev",
  );
  await act(async () => devBase!.click());
  expect(byLabel("Create worktree from dev")).not.toBeNull();
  expect(invoke).not.toHaveBeenCalledWith(
    "remote_request",
    expect.objectContaining({ method: "git.worktreeCreate" }),
  );
  await send("Work in new tree");
  expect(invoke).toHaveBeenCalledWith(
    "remote_request",
    expect.objectContaining({
      method: "workspaces.prepare",
      params: expect.objectContaining({
        projectId: "project",
        owner: { kind: "session", id: "host-session" },
        baseRef: "dev",
      }),
    }),
  );
  expect(commands[0]).toMatchObject({
    type: "create",
    sessionId: "host-session",
    workspaceId: "workspace-session",
    worktreeCwd: createdWorktree,
  });
});

it("uses Host worktree policy and binds preparation to the reserved authoritative creation identity", async () => {
  workspaceDefaultMode = "worktree";
  await render();
  await send("Use the policy default");
  const prepare = vi
    .mocked(invoke)
    .mock.calls.find(
      ([, input]) => (input as { method?: string })?.method === "workspaces.prepare",
    );
  expect(prepare?.[1]).toMatchObject({
    params: {
      owner: { kind: "session", id: "host-session" },
      idempotencyKey: "session:host-session:workspace",
      baseRef: "refs/heads/main",
    },
  });
  expect(commands[0]).toMatchObject({
    type: "create",
    sessionId: "host-session",
    workspaceId: "workspace-session",
    worktreeCwd: "/home/me/repo-worktrees/managed-session",
  });
  expect(host?.session.workspaceId).toBe("workspace-session");
});

it("starts a new creation identity when the draft moves to another project after a failed send", async () => {
  workspaceDefaultMode = "worktree";
  workspacePreparationFailure = "Workspace storage is busy";
  await render();
  await sendTransport("First attempt");
  expect(commands).toEqual([]);
  workspacePreparationFailure = undefined;
  const other = rememberRemoteProject("env", {
    id: "other-project",
    name: "other",
    cwd: "/home/me/other",
  });
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const call = input as { method?: string } | undefined;
    if (command === "remote_request" && call?.method === "projects.list")
      return [
        { id: "project", cwd: "/home/me/repo" },
        { id: "other-project", cwd: "/home/me/other" },
      ];
    if (command === "remote_request" && call?.method === "projects.open")
      return { id: "other-project", cwd: "/home/me/other" };
    return original(command, input);
  });
  await render({ ...shell(), cwd: other.key, workspaceMode: "worktree" });
  await sendTransport("Second project");
  const owners = vi
    .mocked(invoke)
    .mock.calls.filter(
      ([, input]) => (input as { method?: string })?.method === "workspaces.prepare",
    )
    .map(([, input]) => (input as { params: { owner: { id: string } } }).params.owner.id);
  expect(owners).toHaveLength(2);
  expect(owners).toEqual(["host-session", expect.any(String)]);
  expect(owners[1]).not.toBe("host-session");
});

describe("extra folders of a new-worktree Host session", () => {
  const methodCalls = (method: string) =>
    vi
      .mocked(invoke)
      .mock.calls.filter(([, input]) => (input as { method?: string })?.method === method);
  const setUp = (supported: boolean) => {
    workspaceDefaultMode = "worktree";
    additionalDirsSupported = supported;
    creationV2Supported = supported;
    saveSessionAdditionalDirs("shell", projectKey, ["remote://env/home/me/docs"]);
    // The chosen repositories of the project are what each gets a worktree for.
    if (supported) saveAdditionalDirs(projectKey, ["remote://env/home/me/docs"]);
    const original = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, input) => {
      const call = input as
        | { method?: string; params?: { command?: string; args?: { cwd?: string } } }
        | undefined;
      if (
        command === "remote_request" &&
        call?.method === "workspace.run" &&
        call.params?.command === "git_worktrees" &&
        call.params.args?.cwd === "/home/me/docs"
      )
        return {
          defaultRoot: "/home/me/docs-worktrees",
          worktrees: [
            { path: "/home/me/docs", branch: "main", head: "abc", isMain: true, missing: false },
          ],
        };
      return original(command, input);
    });
  };

  it("asks the Host for a worktree per chosen repository and sends its path while the picker keeps the folder", async () => {
    setUp(true);
    await render();
    await send("Work with docs");
    expect(methodCalls("git.worktreeCreate")).toHaveLength(0);
    expect(methodCalls("workspaces.prepare")[0]![1]).toMatchObject({
      params: { repositories: ["/home/me/docs"] },
    });
    expect(commands.find((command) => command.type === "send")).toMatchObject({
      additionalDirs: ["/home/me/docs-worktrees/session"],
    });
    expect(additionalDirsForSession("shell", projectKey)).toEqual(["remote://env/home/me/docs"]);
  });

  it("leaves extra folders alone on a Host without the capability", async () => {
    setUp(false);
    await render();
    await send("Work with docs");
    expect(methodCalls("git.worktreeCreate")).toHaveLength(0);
    expect(commands.find((command) => command.type === "send")).not.toHaveProperty(
      "additionalDirs",
    );
  });
});

it("keeps managed preparation failures off the project checkout and retries the same owner", async () => {
  workspaceDefaultMode = "worktree";
  workspacePreparationFailure = "Workspace storage is busy";
  await render();
  await sendTransport("First attempt");
  expect(commands).toEqual([]);
  workspacePreparationFailure = undefined;
  await sendTransport("Try the same workspace");
  const prepares = vi
    .mocked(invoke)
    .mock.calls.filter(
      ([, input]) => (input as { method?: string })?.method === "workspaces.prepare",
    );
  expect(prepares).toHaveLength(2);
  expect(prepares[0][1]).toMatchObject({
    params: {
      owner: { kind: "session", id: "host-session" },
      idempotencyKey: "session:host-session:workspace",
    },
  });
  expect(prepares[1][1]).toMatchObject({
    params: {
      owner: { kind: "session", id: "host-session" },
      idempotencyKey: "session:host-session:workspace",
    },
  });
  expect(commands[0]).toMatchObject({
    workspaceId: "workspace-session",
    worktreeCwd: "/home/me/repo-worktrees/managed-session",
  });
  expect(invoke).not.toHaveBeenCalledWith(
    "remote_request",
    expect.objectContaining({ method: "git.worktreeCreate" }),
  );
});

it("searches and creates a host branch from the composer picker", async () => {
  await render();
  await act(async () => byLabel("Branch main")!.click());
  const search = document.body.querySelector<HTMLInputElement>(
    'input[aria-label="Search or create a branch"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      search,
      "feature/test",
    );
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const create = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.includes("Create and checkout feature/test"),
  );
  await act(async () => create!.click());
  await settle();
  expect(invoke).toHaveBeenCalledWith(
    "remote_request",
    expect.objectContaining({
      method: "workspace.run",
      params: expect.objectContaining({
        command: "git_create_branch",
        args: expect.objectContaining({
          name: "feature/test",
          cwd: "/home/me/repo",
        }),
      }),
    }),
  );
  expect(byLabel("Branch feature/test")).not.toBeNull();
});

it("keeps a failed host branch action in the picker", async () => {
  devWorktree = false;
  branchActionFailure = "Could not lock the repository index on the host";
  await render();
  await act(async () => byLabel("Branch main")!.click());
  const dev = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (button) => button.textContent?.includes("dev"),
  );
  await act(async () => dev!.click());
  await settle();
  expect(document.body.querySelector('[aria-label="Branch picker"]')).not.toBeNull();
  expect(await detailsText()).toContain(branchActionFailure);
});

it("offers to stash or commit when the host needs a clean tree before switching", async () => {
  devWorktree = false;
  branchActionFailure = "Commit or stash changes on the host before switching branches";
  await render();
  await act(async () => byLabel("Branch main")!.click());
  const dev = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (button) => button.textContent?.includes("dev"),
  );
  await act(async () => dev!.click());
  await settle();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Commit or stash your local changes before switching to “dev”.",
  );
});

it("locks a started remote session to its worktree like a local session", async () => {
  host = {
    projectId: "project",
    revision: 1,
    status: "idle",
    updatedAt: 0,
    session: {
      id: "host-session",
      cwd: "/home/me/repo",
      harness: "codex",
      model: "codex:gpt-test",
      modelSettings: {},
      runtimeMode: "supervised",
      title: "Existing conversation",
      blocks: [{ id: "first", role: "user", text: "Earlier work" }],
    },
  };
  rememberRemoteSession("shell", "host-session");
  await render();
  expect(container.querySelector('[aria-label="Workspace Current checkout"]')?.tagName).toBe("DIV");
  expect(byLabel("Workspace Current checkout")).toBeNull();
  expect(byLabel("Branch main")).not.toBeNull();
  expect(commands).toHaveLength(0);
});

it("continues a started chat whose worktree was removed in the folder the owner picks", async () => {
  host = {
    projectId: "project",
    revision: 1,
    status: "idle",
    updatedAt: 0,
    session: {
      id: "host-session",
      cwd: "/home/me/repo",
      worktreeCwd: "/home/me/repo-worktrees/gone",
      worktreeRemoved: true,
      harness: "codex",
      model: "codex:gpt-test",
      modelSettings: {},
      runtimeMode: "supervised",
      title: "Existing conversation",
      blocks: [{ id: "first", role: "user", text: "Earlier work" }],
    },
  };
  rememberRemoteSession("shell", "host-session");
  worktreeReattaches = [];
  await render();
  const text = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes(label),
    );
  expect(text("Continue in main")).toBeDefined();
  await act(async () => text("Continue in main")!.click());
  await settle();
  expect(worktreeReattaches).toEqual([
    { projectId: "project", sessionId: "host-session", path: "/home/me/repo" },
  ]);
  await settle();
  expect(text("Continue in main")).toBeUndefined();
  expect(commands).toHaveLength(0);
});

it("applies effort changes directly and uses them on the next turn", async () => {
  openExistingChat();
  await render();
  await send("First");
  await chooseEffort("Low");
  expect(commands.at(-1)).toMatchObject({
    type: "configure",
    model: "codex:gpt-test",
    modelSettings: { reasoningEffort: "low" },
  });
  expect(host?.session.modelSettings).toEqual({ reasoningEffort: "low" });
  await settle();
  expect(commands.filter((command) => command.type === "configure")).toHaveLength(1);
  await send("Second");
  expect(commands.at(-1)).toMatchObject({ type: "send", text: "Second" });

  // Reopening the tab shows the saved setting.
  await act(async () => root.unmount());
  root = createRoot(container);
  await render();
  expect(byLabel("Codex GPT Test")?.getAttribute("aria-label")).toBe("Codex GPT Test, effort Low");
});

it("opens an existing conversation without flashing a model warning during a short probe failure", async () => {
  openExistingChat();
  catalog = { models: {}, errors: { codex: "Model probe failed" } };
  const warnings: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.textContent?.includes("Couldn’t load models")) warnings.push(node.textContent);
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  const reads = () =>
    vi
      .mocked(invoke)
      .mock.calls.filter(
        ([, input]) => (input as { method?: string } | undefined)?.method === "models.list",
      ).length;
  try {
    await render();
    expect(reads()).toBeGreaterThan(0);
    const beforeRecovery = reads();
    catalog = { models: { codex: [gpt] }, errors: {} };
    await act(async () => {
      await vi.waitFor(() => expect(reads()).toBeGreaterThan(beforeRecovery), { timeout: 4_000 });
    });
    expect(warnings).toEqual([]);
  } finally {
    observer.disconnect();
  }
});

it("keeps a saved model's effort editable when the host catalog fails", async () => {
  openExistingChat();
  host = { ...host!, session: { ...host!.session, modelSettings: { reasoningEffort: "high" } } };
  await render();
  await send("First");
  catalog = new Error("Codex CLI is not authenticated");
  await act(async () => root.unmount());
  root = createRoot(container);
  await render();
  expect(document.body.textContent).toContain("Couldn’t load models");
  expect(byLabel("Codex GPT Test")?.getAttribute("aria-label")).toBe("Codex GPT Test, effort High");
  await chooseEffort("Low");
  expect(commands.at(-1)).toMatchObject({
    type: "configure",
    model: "codex:gpt-test",
    modelSettings: { reasoningEffort: "low" },
  });
});

it("keeps retained Claude models available during a temporary catalog probe failure", async () => {
  const model = { id: "claude:opus-5-5", name: "Opus 5.5", harness: "claude" as const };
  providers = ["claude"];
  catalog = { models: { claude: [model] }, errors: { claude: "Claude probe timed out" } };
  openExistingChat();
  host = { ...host!, session: { ...host!.session, harness: "claude", model: model.id } };
  await render();
  await openModels("Claude Code Opus 5.5");
  expect(document.querySelector('[role="option"]')?.textContent).toContain(model.name);
  expect(document.body.textContent).not.toContain("Couldn’t load models");
});

it("explains a dropped connection above the session and reconnects from there", async () => {
  explainAtOnce();
  machineDown = unreachable;
  await render();
  expect(document.body.textContent).toContain("Can’t reach Home server");
  // The transport text stays behind Details instead of filling the bar.
  expect(document.body.textContent).not.toContain("The computer did not answer");
  const details = [...document.body.querySelectorAll("button")].find(
    (button) => button.textContent === "Details",
  )!;
  await act(async () => details.click());
  expect(document.querySelector('[aria-label="Error details"]')?.textContent).toContain(
    "The machine did not answer",
  );
  await act(async () => details.click());
  expectNoReadNotice();
  expect(container.querySelector("textarea")).not.toBeNull();
  const reconnect = [...document.body.querySelectorAll("button")].find(
    (button) => button.textContent === "Reconnect",
  )!;
  machineDown = undefined;
  await act(async () => reconnect.click());
  await settle();
  await settle();
  expect(document.body.textContent).not.toContain("Can’t reach Home server");
});

it("suppresses model catalog connection and SSH_CONNECTING toasts while the machine is unreachable", async () => {
  explainAtOnce();
  catalog = new Error("Machine is unreachable right now: a connection attempt is in progress.");
  machineDown = unreachable;
  await render();
  expect(document.body.textContent).toContain("Can’t reach Home server");
  expect(document.body.textContent).not.toContain("Couldn’t load models");
  expect(document.body.textContent).not.toContain("This computer is busy right now");
});

it("stops loading an uncached remote session while its machine is already offline and resumes on recovery", async () => {
  explainAtOnce();
  dispatch({
    type: "create",
    commandId: "existing-session",
    projectId: "project",
    harness: "codex",
    model: gpt.id,
    runtimeMode: "supervised",
  });
  host = {
    ...host!,
    session: {
      ...host!.session,
      blocks: [{ id: "old-message", role: "user", text: "Earlier message" }],
    },
  };
  rememberRemoteSession("shell", "host-session");
  recordRemoteConnection("env", unreachable);
  machineDown = unreachable;
  vi.mocked(invoke).mockClear();
  await render();
  const callsWhileOffline = vi
    .mocked(invoke)
    .mock.calls.filter(
      ([command, input]) =>
        command === "remote_request" &&
        ["sessions.sync", "sessions.get", "sessions.page", "models.list"].includes(
          (input as { method?: string } | undefined)?.method ?? "",
        ),
    );
  expect(callsWhileOffline).toHaveLength(0);
  expect(sessionLoading()).toBeNull();
  await vi.waitFor(
    () => expect(container.querySelector('[data-machine-unavailable="offline"]')).not.toBeNull(),
    { timeout: 4_000 },
  );
  machineDown = undefined;
  await act(async () => notifyRemoteRecovered("env"));
  await settle();
  await settle();
  expect(document.body.textContent).toContain("Earlier message");
});

it("refuses sending while disconnected, keeps the draft, and sends once the machine answers", async () => {
  dispatch({
    type: "create",
    commandId: "existing-session",
    projectId: "project",
    harness: "codex",
    model: gpt.id,
    runtimeMode: "supervised",
  });
  host = {
    ...host!,
    session: {
      ...host!.session,
      blocks: [{ id: "old-message", role: "user", text: "Earlier message" }],
    },
  };
  commands = [];
  rememberRemoteSession("shell", "host-session");
  machineDown = unreachable;
  await render();
  await type("Fix the tests");
  expect(await tooltipText(byLabel("Send")!)).toContain(
    "Can’t reach Home server. Reconnect before sending.",
  );
  // Sending while disconnected is refused so the chat never sticks waiting on a dead link.
  expect(byLabel("Send")!.getAttribute("aria-disabled")).toBe("true");
  await act(async () => byLabel("Send")!.click());
  await settle();
  await settle();
  expect(container.querySelector("textarea")!.value).toBe("Fix the tests");
  expect(commands).toHaveLength(0);
  expect(
    (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
  ).toBeUndefined();
  machineDown = undefined;
  await act(async () => notifyRemoteRecovered("env"));
  await vi.waitFor(() => expect(byLabel("Send")!.getAttribute("aria-disabled")).not.toBe("true"));
  await act(async () => byLabel("Send")!.click());
  await settle();
  await settle();
  expect(commands.map((command) => command.type)).toEqual(["send"]);
  expect(commands[0]).toMatchObject({ text: "Fix the tests", sessionId: "host-session" });
  expect(
    (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
  ).toBeUndefined();
});

it("transport: refuses a first message while disconnected without marking the chat busy", async () => {
  machineDown = unreachable;
  await render();
  await type("Fix the tests");
  await sendTransport("Fix the tests");
  await settle();
  await settle();
  expect(commands).toHaveLength(0);
  expect(container.querySelector("textarea")!.value).toBe("Fix the tests");
  expect(byLabel("Stop")).toBeNull();
  machineDown = undefined;
  await act(async () => notifyRemoteRecovered("env"));
  await vi.waitFor(() => expect(byLabel("Send")!.getAttribute("aria-disabled")).not.toBe("true"));
  await sendTransport("Fix the tests");
  for (let i = 0; i < 4; i++) await settle();
  expect(commands.map((command) => command.type)).toEqual(["create", "send"]);
  expect(transcriptItems("Fix the tests")).toHaveLength(1);
});

it("reports a failed conversation command to its machine's shared connection state", async () => {
  openExistingChat();
  await render();
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const request = input as { method?: string; params?: HostCommand } | undefined;
    if (request?.method === "commands.dispatch" && request.params?.type === "send")
      throw new Error("RPC_WS_BLOCKED: Host authentication was refused");
    return original(command, input);
  });
  await sendTransport("Keep this unsent message");
  expect(readRemoteConnection(machine.environmentId).status).toBe("connection-blocked");
  expect(commands).toEqual([]);
});

it("cancels a proven not-sent send locally on Stop while offline", async () => {
  openExistingChat();
  await renderRemoteProbe();
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const request = input as { method?: string; params?: HostCommand } | undefined;
    if (request?.method === "commands.dispatch" && request.params?.type === "send") {
      machineDown = unreachable;
      throw new Error("Machine is unreachable. No active SSH tunnel.");
    }
    return original(command, input);
  });
  await act(async () => {
    remoteOverrides.onSubmit!("shell", "bağlanılabilir durumda", []);
  });
  await vi.waitFor(() => expect(remoteOverrides.session?.busy).toBe(true));
  expect(
    (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
  ).toMatchObject({ type: "send", text: "bağlanılabilir durumda" });
  await act(async () => {
    remoteOverrides.onStop!("shell");
  });
  await vi.waitFor(() => expect(remoteOverrides.session?.busy).toBe(false));
  expect(
    (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
  ).toBeUndefined();
});

it("settles an in-flight send that fails with not-sent after Stop was requested", async () => {
  openExistingChat();
  await renderRemoteProbe();
  let rejectDispatch!: (reason: Error) => void;
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const request = input as { method?: string; params?: HostCommand } | undefined;
    if (request?.method === "commands.dispatch" && request.params?.type === "send") {
      return await new Promise((_, reject) => {
        rejectDispatch = reject;
      });
    }
    return original(command, input);
  });
  await act(async () => {
    remoteOverrides.onSubmit!("shell", "cancel mid-flight", []);
  });
  await vi.waitFor(() => expect(rejectDispatch).toBeTypeOf("function"));
  await act(async () => {
    remoteOverrides.onStop!("shell");
  });
  machineDown = unreachable;
  await act(async () => {
    rejectDispatch(new Error("Machine is unreachable. No active SSH tunnel."));
  });
  await vi.waitFor(() => expect(remoteOverrides.session?.busy).toBe(false));
  expect(
    (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
  ).toBeUndefined();
});

it("does not show a stale saved transcript preview as busy while offline", async () => {
  lazyHistorySupported = true;
  openExistingChat({ status: "running", runId: "stale-run" });
  machineDown = unreachable;
  const cached = {
    ...host!,
    status: "running" as const,
    runId: "stale-run",
    history: { revision: host!.revision, totalBlocks: 4, before: 3 },
    session: { ...host!.session, blocks: [host!.session.blocks.at(-1)!] },
  };
  vi.mocked(readRemotePageCache).mockResolvedValue(cached as unknown as RemotePageSnapshot);
  await renderRemoteProbe();
  await vi.waitFor(() =>
    expect(remoteOverrides.sendRefusedReason).toContain("saved transcript preview"),
  );
  // The owner has to reconnect: this does not end by itself.
  expect(remoteOverrides.sendWaiting).toBe(false);
  expect(remoteOverrides.session?.busy).toBe(false);
});

it("marks a saved preview that is being refreshed as a wait, not as a problem", async () => {
  lazyHistorySupported = true;
  openExistingChat();
  tailReadDelay = new Promise<void>(() => {});
  const cached = {
    ...host!,
    history: { revision: host!.revision, totalBlocks: 4, before: 3 },
    session: { ...host!.session, blocks: [host!.session.blocks.at(-1)!] },
  };
  vi.mocked(readRemotePageCache).mockResolvedValue(cached as unknown as RemotePageSnapshot);
  await renderRemoteProbe();
  await vi.waitFor(() =>
    expect(remoteOverrides.sendRefusedReason).toContain("Loading conversation"),
  );
  expect(remoteOverrides.sendWaiting).toBe(true);
});

it("reports an explicit error instead of silently ignoring Stop on a running turn while offline", async () => {
  openExistingChat({ status: "running", runId: "live-run" });
  await renderRemoteProbe();
  expect(remoteOverrides.session?.busy).toBe(true);
  machineDown = unreachable;
  await act(async () => notifyRemoteRecovered("env"));
  await vi.waitFor(() =>
    expect(remoteOverrides.sendRefusedReason).toContain(
      "Can’t reach Home server. Reconnect before sending.",
    ),
  );
  await act(async () => {
    remoteOverrides.onStop!("shell");
  });
  await vi.waitFor(() => expect(document.body.textContent).toContain("Could not stop the turn:"));
});

it("asks to connect the machine when it is not set up on this computer", async () => {
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "remote_machines" ? [] : undefined,
  );
  await render();
  // The reason sits behind the info button; the page states the title and offers Connections.
  expect(document.body.textContent).toContain("This project’s computer isn’t available");
  expect(container.querySelector('[data-machine-unavailable="not-added"]')).not.toBeNull();
  expect(container.querySelector("textarea")).toBeNull();
});

it("holds the Extras setting during a running turn and applies it after the turn ends", async () => {
  openExistingChat();
  await render();
  await send("First");
  host = {
    ...host!,
    revision: host!.revision + 1,
    status: "running",
    runId: "run",
    session: { ...host!.session, busy: true },
  };
  await vi.waitFor(() => expect(byLabel("Stop")).not.toBeNull(), {
    timeout: 4_000,
  });
  await chooseEffort("Low");
  expect(byLabel("Stop")).not.toBeNull();
  expect(commands.some((command) => command.type === "configure")).toBe(false);

  await act(async () => byLabel("Stop")!.click());
  expect(commands.at(-1)).toMatchObject({ type: "cancel", runId: "run" });

  host = {
    ...host!,
    revision: host!.revision + 1,
    status: "idle",
    runId: undefined,
    session: { ...host!.session, busy: false },
  };
  await vi.waitFor(
    () =>
      expect(commands.at(-1)).toMatchObject({
        type: "configure",
        modelSettings: { reasoningEffort: "low" },
      }),
    { timeout: 4_000 },
  );
});

it.each([false, true])(
  "transport: reconciles a lost create response without redispatching (remount: %s)",
  async (remount) => {
    commandStatusSupported = true;
    const original = vi.mocked(invoke).getMockImplementation()!;
    let accepted: ReturnType<typeof dispatch> | undefined;
    let receiptAvailable = !remount;
    const attempts: HostCommand[] = [];
    vi.mocked(invoke).mockImplementation(async (command, input) => {
      const request = input as { method?: string; params?: HostCommand } | undefined;
      if (request?.method === "commands.dispatch" && request.params?.type === "create") {
        attempts.push(request.params);
        accepted = dispatch(request.params);
        throw new Error("Response lost after host accepted the request");
      }
      if (
        request?.method === "commands.status" &&
        request.params?.commandId === attempts[0]?.commandId
      )
        return receiptAvailable ? accepted : null;
      return original(command, input);
    });
    await render();
    await sendTransport("Keep this first message");
    await settle();
    if (remount) {
      expect(attempts).toHaveLength(1);
      expect(commands.map((command) => command.type)).toEqual(["create"]);
      await act(async () => root.unmount());
      receiptAvailable = true;
      root = createRoot(container);
      await render();
      await settle();
    }
    expect(attempts).toHaveLength(1);
    expect(commands.map((command) => command.type)).toEqual(["create", "send"]);
    expect(commands[1]).toMatchObject({
      text: "Keep this first message",
      sessionId: "host-session",
    });
    expect(transcriptItems("Keep this first message")).toHaveLength(1);
  },
);

it("holds an unconfirmed create on an older Host without dispatching it again", async () => {
  const original = vi.mocked(invoke).getMockImplementation()!;
  const attempts = vi.fn();
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const request = input as { method?: string; params?: HostCommand } | undefined;
    if (request?.method === "commands.dispatch" && request.params?.type === "create") {
      attempts(request.params.commandId);
      throw new Error("RPC_WS_INTERRUPTED: reply lost; outcome is unknown");
    }
    return original(command, input);
  });
  await render();
  await sendTransport("Keep my unconfirmed request");
  await settle();
  expect(attempts).toHaveBeenCalledOnce();
  expect(document.body.textContent).toContain("Remote outcome is unknown");
});

it("settles a send whose response was lost once the Host reports its receipt, without sending it again", async () => {
  commandStatusSupported = true;
  openExistingChat();
  const original = vi.mocked(invoke).getMockImplementation()!;
  let lost = true;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const request = input as {
      method?: string;
      params?: HostCommand & { commandId?: string };
    };
    if (request?.method === "commands.dispatch" && request.params?.type === "send" && lost) {
      lost = false;
      dispatch(request.params);
      throw new Error(
        "RPC_WS_INTERRUPTED: Host connection was interrupted while sending a request. The operation outcome is unknown; reconcile its command receipt before retrying.",
      );
    }
    if (request?.method === "commands.status") {
      statusRequests.push(request.params!.commandId as string);
      const known = commands.find((entry) => entry.commandId === request.params!.commandId);
      return known ? { commandId: known.commandId, sessionId: "host-session", revision: 1 } : null;
    }
    return original(command, input);
  });
  await render();
  await sendTransport("Settle me once");
  for (let i = 0; i < 4; i++) await settle();
  expect(commands.filter((command) => command.type === "send")).toHaveLength(1);
  expect(statusRequests.length).toBeGreaterThan(0);
  expect(
    (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
  ).toBeUndefined();
});

it("settles an unapplied configure command when the Host reports no receipt instead of locking sends", async () => {
  commandStatusSupported = true;
  openExistingChat();
  const original = vi.mocked(invoke).getMockImplementation()!;
  let configureAttempts = 0;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const request = input as {
      method?: string;
      params?: HostCommand & { commandId?: string };
    };
    if (request?.method === "commands.dispatch" && request.params?.type === "configure") {
      configureAttempts += 1;
      throw new Error(
        "RPC_WS_REMOTE: The Host operation could not be confirmed. Refresh its state before retrying. The operation outcome is unknown.",
      );
    }
    if (request?.method === "commands.status") {
      statusRequests.push(request.params!.commandId as string);
      return null;
    }
    return original(command, input);
  });
  await render();
  const trigger = document.body.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="dialog"][aria-label^="Codex GPT Test"]',
  )!;
  await act(async () => trigger.click());
  const lowOption = [
    ...document.body.querySelectorAll<HTMLButtonElement>('[data-setting-id] [role="radio"]'),
  ].find((button) => button.getAttribute("aria-label") === "Low")!;
  await act(async () => lowOption.click());
  if (trigger.getAttribute("aria-expanded") === "true") await act(async () => trigger.click());
  await vi.waitFor(
    async () => {
      expect(statusRequests.length).toBeGreaterThan(0);
      expect(
        (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
      ).toBeUndefined();
    },
    { timeout: 4_000 },
  );
  await settle();
  expect(configureAttempts).toBe(1);
  expect(document.body.textContent).not.toContain("Remote outcome is unknown");
  await sendTransport("Send after unapplied configure");
  await settle();
  expect(
    commands.some(
      (command) => command.type === "send" && command.text === "Send after unapplied configure",
    ),
  ).toBe(true);
});

it("self-heals a persisted unapplied configure entry on mount when commands.status returns null", async () => {
  commandStatusSupported = true;
  openExistingChat();
  await admitDurableRemoteCommand(
    projectKey,
    "env",
    {
      type: "configure",
      commandId: "stuck-configure-id",
      sessionId: "host-session",
      harness: "codex",
      model: "codex:test",
      modelSettings: { reasoningEffort: "low" },
      runtimeMode: "supervised",
    },
    "shell",
  );
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const request = input as {
      method?: string;
      params?: HostCommand & { commandId?: string };
    };
    if (
      request?.method === "commands.status" &&
      request.params?.commandId === "stuck-configure-id"
    ) {
      statusRequests.push("stuck-configure-id");
      return null;
    }
    return original(command, input);
  });
  await render();
  await vi.waitFor(
    async () => {
      expect(statusRequests).toContain("stuck-configure-id");
      expect(
        (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
      ).toBeUndefined();
    },
    { timeout: 4_000 },
  );
  await settle();
  expect(document.body.textContent).not.toContain("Remote outcome is unknown");
  await sendTransport("Unlocked after restart");
  await settle();
  expect(
    commands.some(
      (command) => command.type === "send" && command.text === "Unlocked after restart",
    ),
  ).toBe(true);
});

it("does not loop a configure refused as busy and retries it once the turn finishes", async () => {
  commandStatusSupported = true;
  openExistingChat();
  const original = vi.mocked(invoke).getMockImplementation()!;
  let refuseBusy = true;
  let configureAttempts = 0;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const request = input as {
      method?: string;
      params?: HostCommand & { commandId?: string };
    };
    if (request?.method === "commands.dispatch" && request.params?.type === "configure") {
      configureAttempts += 1;
      if (refuseBusy) {
        refuseBusy = false;
        throw new Error(
          "Host rejected request: [RPC_WS_RETRYABLE] Wait for the current turn before changing settings",
        );
      }
    }
    return original(command, input);
  });
  await render();
  await chooseEffort("Low");
  await vi.waitFor(() => expect(configureAttempts).toBe(1), { timeout: 4_000 });
  await settle();
  expect(configureAttempts).toBe(1);
  expect(
    (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
  ).toBeUndefined();
  // The Host advances revision as the turn completes; the waiting configure applies once.
  host = {
    ...host!,
    revision: host!.revision + 1,
    status: "idle",
    runId: undefined,
    session: { ...host!.session, busy: false },
  };
  await vi.waitFor(() => expect(configureAttempts).toBe(2), { timeout: 4_000 });
  expect(commands.at(-1)).toMatchObject({
    type: "configure",
    modelSettings: { reasoningEffort: "low" },
  });
});

it("never sends a request again past the replay horizon, and says its outcome is unknown", async () => {
  commandStatusSupported = true;
  openExistingChat();
  const issuedAt = Date.now() - 31 * 24 * 60 * 60 * 1000;
  const commandId =
    `${issuedAt.toString(16).padStart(12, "0")}`.replace(/^(.{8})(.{4})/, "$1-$2") +
    "-7000-8000-000000000000";
  savePendingRemoteCommand(
    projectKey,
    "env",
    { type: "send", commandId, sessionId: "host-session", text: "Too old" },
    "shell",
  );
  await render();
  await settle();
  await settle();
  expect(statusRequests).toEqual([commandId]);
  expect(commands.filter((command) => command.type === "send")).toHaveLength(0);
  expect(document.body.textContent).toContain("will not be sent automatically");
  machineDown = unreachable;
  await act(async () => notifyRemoteRecovered("env"));
  await settle();
  expect(document.body.textContent).not.toContain("Your message will be sent automatically");
});

it("transport: ignores a late create response after its tab has switched conversations", async () => {
  await render();
  let release!: () => void;
  dispatchDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  await sendTransport("Pending first message");
  await act(async () => rememberRemoteSession("shell", "different-session"));
  await act(async () => {
    release();
    dispatchDelay = undefined;
  });
  await settle();
  expect(remoteSessionFor("shell")).toBe("different-session");
  expect(commands.map((command) => command.type)).toEqual(["create"]);
  expect(document.body.textContent).not.toContain("Pending first message");
});

it("transport: names the create window until the receipt has bound the host session", async () => {
  await render();
  let release!: () => void;
  dispatchDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  await sendTransport("First message");
  expect(remoteCreateIntent("shell")).toMatchObject({ shellId: "shell", environmentId: "env" });
  expect(remoteSessionFor("shell")).toBeUndefined();
  await act(async () => {
    release();
    dispatchDelay = undefined;
  });
  await settle();
  expect(remoteSessionFor("shell")).toBe("host-session");
  expect(remoteCreateIntent("shell")).toBeUndefined();
});

it("transport: still binds a created session to its tab when the binding changed meanwhile but is empty again", async () => {
  await render();
  let release!: () => void;
  dispatchDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  await sendTransport("Pending first message");
  await act(async () => rememberRemoteSession("shell", "different-session"));
  await act(async () => rememberRemoteSession("shell"));
  await act(async () => {
    release();
    dispatchDelay = undefined;
  });
  await settle();
  expect(remoteSessionFor("shell")).toBe("host-session");
});

it("transport: does not take a created session another tab already shows", async () => {
  await render();
  let release!: () => void;
  dispatchDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  await sendTransport("Pending first message");
  await act(async () => rememberRemoteSession("shell", "different-session"));
  await act(async () => rememberRemoteSession("shell"));
  await act(async () => rememberRemoteSession("other-shell", "host-session"));
  await act(async () => {
    release();
    dispatchDelay = undefined;
  });
  await settle();
  expect(remoteSessionFor("shell")).toBeUndefined();
  expect(remoteSessionFor("other-shell")).toBe("host-session");
});

// --- queue and recovery across a restart or a dropped connection -------------

/** These wait on the pane's real polling, which is slower when the machine is busy. */
const slow = (name: string, run: () => Promise<void>) => it(name, run, 20_000);

/** A host chat that already has one exchange and a provider thread, opened in the tab. */
function openExistingChat(patch: Partial<HostSession> = {}) {
  dispatch({
    type: "create",
    commandId: "existing-session",
    projectId: "project",
    harness: "codex",
    model: gpt.id,
    runtimeMode: "supervised",
  });
  host = {
    ...host!,
    ...patch,
    session: {
      ...host!.session,
      providerSessionId: "thread-1",
      blocks: [
        { id: "old-user", role: "user", text: "Earlier message" },
        { id: "old-reply", role: "assistant", text: "Earlier reply" },
      ],
      ...patch.session,
    },
  };
  commands = [];
  rememberRemoteSession("shell", "host-session");
}

/** Adds capabilities to the Host, and answers for methods that the fixture does not have. */
function extendHost(
  capabilities: string[],
  answers: Record<string, (params: never) => unknown> = {},
) {
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const request = input as { method?: string; params?: unknown } | undefined;
    const method = command === "remote_request" ? (request?.method ?? "") : "";
    if (Object.hasOwn(answers, method)) return answers[method]!(request!.params as never);
    const value = await original(command, input);
    if (method !== "environment.describe") return value;
    const descriptor = value as HostDescriptor;
    return { ...descriptor, capabilities: [...descriptor.capabilities, ...capabilities] };
  });
}

function offerRemoteAccounts(includeDefault = true) {
  accountSwitchSupported = true;
  catalog = {
    models: { codex: [gpt] },
    errors: {},
    accounts: {
      codex: [
        ...(includeDefault ? [{ id: "default", label: "Host default" }] : []),
        { id: "remote-work", label: "Remote work", isDefault: true },
      ],
    },
  };
}

it.each([false, true])(
  "uses the remote Host account catalog for a new composer (projectless: %s)",
  async (projectless) => {
    saveProviderAccount({
      id: "local-only",
      provider: "codex",
      label: "Windows account",
    });
    setDefaultProviderAccount("codex", "local-only");
    offerRemoteAccounts();
    const session = { ...shell(), providerAccountId: "local-only" };
    await render(
      projectless
        ? { ...session, cwd: "~", remoteExecutionEnvironmentId: machine.environmentId }
        : session,
    );
    const picker = container.querySelector<HTMLButtonElement>(
      "[data-composer-model-controls] button[aria-haspopup]",
    )!;
    await act(async () => picker.click());
    await vi.waitFor(() => {
      expect(picker.getAttribute("aria-label")).toContain("Remote work");
      expect(picker.getAttribute("aria-label")).not.toContain("Windows account");
      expect(picker.getAttribute("aria-label")).not.toContain("Unavailable computer account");
    });
    expect(
      container.ownerDocument.querySelector('[role="radiogroup"][aria-label="Account"]'),
    ).toBeNull();
    expect(commands).toHaveLength(0);
  },
);

it.each([true, false])(
  "shows only named remote accounts in the composer when the Host includes its CLI profile: %s",
  async (includeDefault) => {
    offerRemoteAccounts(includeDefault);
    openExistingChat();
    await render();
    const picker = container.querySelector<HTMLButtonElement>(
      "[data-composer-model-controls] button[aria-haspopup]",
    )!;
    await act(async () => picker.click());
    await vi.waitFor(() => {
      const accounts = container.ownerDocument.querySelector(
        '[role="radiogroup"][aria-label="Account"]',
      );
      expect(accounts?.textContent).toContain("Remote work");
      expect(accounts?.textContent).not.toContain("Host default");
    });
    expect(commands).toHaveLength(0);
    const account = [
      ...container.ownerDocument.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    ].find((button) => button.textContent?.includes("Remote work"))!;
    await act(async () => account.click());
    await vi.waitFor(() =>
      expect(commands.at(-1)).toMatchObject({
        type: "configure",
        providerAccountId: "remote-work",
      }),
    );
  },
);

describe("a built-in advisor on a chat that changes account", () => {
  const advisorOn = (accountId: string) =>
    JSON.stringify({ harness: "claude", model: "claude:opus-5", providerAccountId: accountId });
  const claudeModel: AgentModel = {
    id: "claude:opus-5",
    harness: "claude",
    name: "Opus",
    nativeId: "opus-5",
    settings: [],
  };
  const chosenAdvisor = JSON.stringify({ ...JSON.parse(advisorOn("acct-c")), accountChosen: true });
  function claudeChat(advisor: string) {
    providers = ["claude", "codex"];
    harnessSwitchSupported = true;
    accountSwitchSupported = true;
    catalog = {
      models: { claude: [claudeModel], codex: [gpt] },
      errors: {},
      accounts: {
        claude: ["acct-a", "acct-b", "acct-c"].map((id) => ({ id, label: id })),
        codex: [{ id: "default", label: "Host default" }],
      },
    };
    host = {
      projectId: "project",
      revision: 1,
      status: "idle",
      updatedAt: 0,
      session: {
        id: "host-session",
        cwd: "/home/me/repo",
        harness: "claude",
        model: claudeModel.id,
        runtimeMode: "supervised",
        providerAccountId: "acct-a",
        title: "Advisor chat",
        modelSettings: { crossAdvisor: advisor },
        blocks: [{ id: "earlier", role: "user", text: "Earlier work" }],
      },
    };
    rememberRemoteSession("shell", "host-session");
  }
  const lastAdvisor = () =>
    (commands.at(-1) as { modelSettings?: Record<string, string> }).modelSettings?.crossAdvisor;
  const switchTo = (harness: "claude" | "codex") =>
    act(async () =>
      remoteOverrides.onModelChange!(
        "shell",
        harness,
        harness === "claude" ? claudeModel.id : gpt.id,
      ),
    );

  it("uses the selected account's Host defaults when switching an existing chat to Codex", async () => {
    claudeChat(advisorOn("acct-a"));
    hostDefaults = async () => ({
      ...structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS),
      global: { codex: { effort: "low" } },
      accounts: { codex: { default: { effort: "high" } } },
      projects: { "/home/me/repo": { defaults: { codex: { runtimeMode: "full-access" } } } },
    });
    await renderRemoteProbe();
    await act(async () => remoteOverrides.onModelChange!("shell", "codex", gpt.id, "default"));
    await vi.waitFor(() =>
      expect(commands.at(-1)).toMatchObject({
        type: "configure",
        harness: "codex",
        model: gpt.id,
        modelSettings: { reasoningEffort: "high" },
        runtimeMode: "full-access",
      }),
    );
  });

  it("sends the latest settings once after the new provider's defaults arrive", async () => {
    claudeChat(advisorOn("acct-a"));
    let answer!: (document: MachineProviderDefaults) => void;
    hostDefaults = () => new Promise((resolve) => (answer = resolve));
    await renderRemoteProbe();
    await switchTo("codex");
    expect(commands).toHaveLength(0);
    await act(async () => {
      remoteOverrides.onRuntimeModeChange!("shell", "supervised");
    });
    await act(async () => {
      remoteOverrides.onModelSettingsChange!(
        "shell",
        { reasoningEffort: "low" },
        "reasoningEffort",
      );
    });
    await act(async () =>
      answer({
        ...structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS),
        global: { codex: { effort: "high", runtimeMode: "full-access" } },
      }),
    );
    await vi.waitFor(() =>
      expect(commands.at(-1)).toMatchObject({
        type: "configure",
        harness: "codex",
        modelSettings: { reasoningEffort: "low" },
        runtimeMode: "supervised",
      }),
    );
    await settle();
    expect(commands.filter(({ type }) => type === "configure")).toHaveLength(1);
  });

  it("keeps the provider choice unsent after a defaults error and retries on a new pick", async () => {
    claudeChat(advisorOn("acct-a"));
    const read = vi
      .fn<() => Promise<MachineProviderDefaults>>()
      .mockRejectedValueOnce(new Error("Defaults unavailable"))
      .mockResolvedValue({
        ...structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS),
        global: { codex: { effort: "high" } },
      });
    hostDefaults = read;
    await renderRemoteProbe();
    await switchTo("codex");
    expect(read).toHaveBeenCalledTimes(1);
    expect(commands).toHaveLength(0);
    await switchTo("codex");
    await vi.waitFor(() =>
      expect(commands.at(-1)).toMatchObject({
        type: "configure",
        harness: "codex",
        modelSettings: { reasoningEffort: "high" },
      }),
    );
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps its saved reference when the account is selected", async () => {
    claudeChat(advisorOn("acct-a"));
    await renderRemoteProbe();
    await act(async () => remoteOverrides.onSelectProviderAccount!("shell", "claude", "acct-b"));
    await vi.waitFor(() =>
      expect(commands.at(-1)).toMatchObject({ type: "configure", providerAccountId: "acct-b" }),
    );
    expect(lastAdvisor()).toBe(advisorOn("acct-a"));
  });

  it("never moves when the owner chose its account", async () => {
    claudeChat(chosenAdvisor);
    await renderRemoteProbe();
    await act(async () => remoteOverrides.onSelectProviderAccount!("shell", "claude", "acct-b"));
    await vi.waitFor(() =>
      expect(commands.at(-1)).toMatchObject({ type: "configure", providerAccountId: "acct-b" }),
    );
    expect(lastAdvisor()).toBe(chosenAdvisor);
    await vi.waitFor(() => expect(host!.session.providerAccountId).toBe("acct-b"));
    await settle();
    await switchTo("codex");
    await vi.waitFor(() =>
      expect(commands.at(-1)).toMatchObject({ type: "configure", harness: "codex" }),
    );
    expect(lastAdvisor()).toBe(chosenAdvisor);
  });

  it("keeps the account it really ran on when the chat leaves Claude", async () => {
    claudeChat(advisorOn("acct-a"));
    host!.session.providerAccountId = "acct-b";
    await renderRemoteProbe();
    await switchTo("codex");
    await vi.waitFor(() =>
      expect(commands.at(-1)).toMatchObject({ type: "configure", harness: "codex" }),
    );
    expect(JSON.parse(lastAdvisor()!)).toEqual(JSON.parse(advisorOn("acct-b")));
  });

  it("goes to another provider and back on the default account", async () => {
    claudeChat(advisorOn("acct-a"));
    host!.session.providerAccountId = undefined;
    await renderRemoteProbe();
    await switchTo("codex");
    await vi.waitFor(() => expect(host!.session.harness).toBe("codex"));
    expect(JSON.parse(lastAdvisor()!)).toEqual(JSON.parse(advisorOn("default")));
    await vi.waitFor(() => expect(remoteOverrides.session?.harness).toBe("codex"));
    await settle();
    await switchTo("claude");
    await vi.waitFor(() => expect(host!.session.harness).toBe("claude"));
    expect(JSON.parse(lastAdvisor()!)).toEqual(JSON.parse(advisorOn("default")));
  });

  it("keeps an unmarked reference to another account when the account is selected", async () => {
    claudeChat(advisorOn("acct-c"));
    await renderRemoteProbe();
    await act(async () => remoteOverrides.onSelectProviderAccount!("shell", "claude", "acct-b"));
    await vi.waitFor(() =>
      expect(commands.at(-1)).toMatchObject({ type: "configure", providerAccountId: "acct-b" }),
    );
    expect(lastAdvisor()).toBe(advisorOn("acct-c"));
  });

  it("keeps its saved reference when a model change names another account", async () => {
    claudeChat(advisorOn("acct-a"));
    await renderRemoteProbe();
    await act(async () =>
      remoteOverrides.onModelChange!("shell", "claude", claudeModel.id, "acct-b"),
    );
    await vi.waitFor(() =>
      expect(commands.at(-1)).toMatchObject({ type: "configure", providerAccountId: "acct-b" }),
    );
    expect(lastAdvisor()).toBe(advisorOn("acct-a"));
  });

  it("keeps an unmarked reference to another account when a model change names an account", async () => {
    claudeChat(advisorOn("acct-c"));
    await renderRemoteProbe();
    await act(async () =>
      remoteOverrides.onModelChange!("shell", "claude", claudeModel.id, "acct-b"),
    );
    await vi.waitFor(() =>
      expect(commands.at(-1)).toMatchObject({ type: "configure", providerAccountId: "acct-b" }),
    );
    expect(lastAdvisor()).toBe(advisorOn("acct-c"));
  });

  it("waits for the project's Claude account when a draft leaves Claude before it is known", async () => {
    claudeChat(advisorOn("acct-a"));
    host = undefined;
    rememberRemoteSession("shell");
    let answer!: (document: MachineProviderDefaults) => void;
    hostDefaults = () => new Promise((resolve) => (answer = resolve));
    forgetMachineProviderDefaults("env");
    saveDraftTarget("shell", {
      harness: "claude",
      model: claudeModel.id,
      settings: { crossAdvisor: JSON.stringify({ harness: "claude", model: claudeModel.id }) },
      mode: "supervised",
      chosen: "owner",
    });
    await renderRemoteProbe();
    await switchTo("codex");
    await act(async () => void remoteOverrides.onSubmit!("shell", "Start", []));
    expect(commands.filter(({ type }) => type === "create")).toHaveLength(0);
    await act(async () =>
      answer({
        ...structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS),
        projects: {
          "/home/me/repo": {
            accounts: { claude: "acct-b" },
            defaults: { codex: { effort: "high", runtimeMode: "full-access" } },
          },
        },
      }),
    );
    await vi.waitFor(() =>
      expect(commands[0]).toMatchObject({
        type: "create",
        harness: "codex",
        model: gpt.id,
        modelSettings: { reasoningEffort: "high" },
        runtimeMode: "full-access",
      }),
    );
    const { modelSettings } = commands[0] as { modelSettings?: Record<string, string> };
    expect(JSON.parse(modelSettings!.crossAdvisor!)).toEqual(JSON.parse(advisorOn("acct-b")));
  });

  it("keeps the account it would run on when a new chat's draft leaves Claude", async () => {
    claudeChat(advisorOn("acct-a"));
    host = undefined;
    rememberRemoteSession("shell");
    await renderRemoteProbe(true, {
      ...shell(),
      harness: "claude",
      model: claudeModel.id,
      modelSettings: { crossAdvisor: advisorOn("acct-a") },
    });
    await vi.waitFor(() => expect(remoteOverrides.onSelectProviderAccount).toBeTypeOf("function"));
    await act(async () => remoteOverrides.onSelectProviderAccount!("shell", "claude", "acct-b"));
    await switchTo("codex");
    await act(async () => remoteOverrides.onSubmit!("shell", "Start", []));
    await vi.waitFor(() => expect(commands[0]).toMatchObject({ type: "create", harness: "codex" }));
    const { modelSettings } = commands[0] as { modelSettings?: Record<string, string> };
    expect(JSON.parse(modelSettings!.crossAdvisor!)).toEqual(JSON.parse(advisorOn("acct-b")));
  });

  it("keeps its saved reference when a new chat's draft changes account", async () => {
    claudeChat(advisorOn("acct-a"));
    host = undefined;
    // A new chat: the tab has no conversation on the Host.
    rememberRemoteSession("shell");
    const session = {
      ...shell(),
      harness: "claude" as const,
      model: claudeModel.id,
      providerAccountId: "acct-a",
      modelSettings: { crossAdvisor: advisorOn("acct-a") },
    };
    await renderRemoteProbe(true, session);
    await vi.waitFor(() => expect(remoteOverrides.onSelectProviderAccount).toBeTypeOf("function"));
    await act(async () => remoteOverrides.onSelectProviderAccount!("shell", "claude", "acct-b"));
    await act(async () => remoteOverrides.onSubmit!("shell", "Start", []));
    await vi.waitFor(() =>
      expect(commands[0]).toMatchObject({
        type: "create",
        providerAccountId: "acct-b",
        modelSettings: { crossAdvisor: advisorOn("acct-a") },
      }),
    );
  });
});

it("configures and clears the account of a direct remote session on its Host", async () => {
  offerRemoteAccounts();
  openExistingChat();
  await renderRemoteProbe();
  await vi.waitFor(() => expect(remoteOverrides.onSelectProviderAccount).toBeTypeOf("function"));

  await act(async () => remoteOverrides.onModelChange!("shell", "codex", gpt.id, "local-only"));
  expect(commands).toHaveLength(0);
  await act(async () => remoteOverrides.onModelChange!("shell", "codex", gpt.id, "remote-work"));
  await vi.waitFor(() =>
    expect(commands.at(-1)).toMatchObject({
      type: "configure",
      sessionId: "host-session",
      providerAccountId: "remote-work",
    }),
  );
  await vi.waitFor(() => expect(host!.session.providerAccountId).toBe("remote-work"));
  await settle();

  await act(async () => remoteOverrides.onSelectProviderAccount!("shell", "codex", "default"));
  await vi.waitFor(() =>
    expect(commands.at(-1)).toMatchObject({ type: "configure", providerAccountId: null }),
  );
});

it("creates a direct remote session with its selected Host account", async () => {
  offerRemoteAccounts();
  const session = { ...shell(), providerAccountId: "local-only" };
  await renderRemoteProbe(true, session);
  await vi.waitFor(() => expect(remoteOverrides.onSelectProviderAccount).toBeTypeOf("function"));
  expect(remoteOverrides.session?.providerAccountId).toBeUndefined();

  await act(async () => remoteOverrides.onSelectProviderAccount!("shell", "codex", "remote-work"));
  await act(async () =>
    expect(remoteOverrides.onSubmit!("shell", "Use the owner's account", [])).toBe(true),
  );
  await vi.waitFor(() =>
    expect(commands[0]).toMatchObject({ type: "create", providerAccountId: "remote-work" }),
  );
});

it("creates a direct remote session on the Host's default named account even without clicking the picker", async () => {
  offerRemoteAccounts();
  await renderRemoteProbe(true, shell());
  await vi.waitFor(() => expect(remoteOverrides.onSubmit).toBeTypeOf("function"));
  await act(async () =>
    expect(remoteOverrides.onSubmit!("shell", "Start on default", [])).toBe(true),
  );
  await vi.waitFor(() =>
    expect(commands[0]).toMatchObject({ type: "create", providerAccountId: "remote-work" }),
  );
});

it("keeps model changes available on an older remote Host without account switching", async () => {
  offerRemoteAccounts();
  accountSwitchSupported = false;
  harnessSwitchSupported = true;
  providers = ["codex", "cursor"];
  openExistingChat();
  await renderRemoteProbe();
  expect(remoteOverrides.onSelectProviderAccount).toBeUndefined();
  await act(async () => remoteOverrides.onModelChange!("shell", "cursor", cursor.id));
  await vi.waitFor(() =>
    expect(commands.at(-1)).toMatchObject({ type: "configure", model: cursor.id }),
  );
  expect(commands.at(-1)).not.toHaveProperty("providerAccountId");
});

it.each(["send", "draft", "shell"] as const)(
  "authority intent: binds a new %s to the displayed generation",
  async (kind) => {
    shellSupported = true;
    openExistingChat({ authorityGeneration: 3 });
    await renderRemoteProbe();
    await act(async () => {
      if (kind === "draft") remoteOverrides.onSaveDraft!("shell", "new draft", []);
      else if (kind === "shell")
        remoteOverrides.onSubmit!("shell", "!echo fixture", [], { shell: true });
      else remoteOverrides.onSubmit!("shell", "new send", []);
    });
    await settle();
    expect(commands.find((command) => command.type === kind)).toMatchObject({
      authorityGeneration: 3,
      sessionId: "host-session",
    });
  },
);

it("authority intent: captures Send before upload and never upgrades it from a newer snapshot", async () => {
  openExistingChat({ authorityGeneration: 2 });
  await renderRemoteProbe();
  let release!: () => void;
  attachmentReadDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  await act(async () => {
    remoteOverrides.onSubmit!("shell", "original authority", [
      {
        id: "file",
        name: "note.txt",
        kind: "file",
        mimeType: "text/plain",
        size: 1,
        path: "C:/fictional/note.txt",
      },
    ]);
  });
  host = { ...host!, authorityGeneration: 3 };
  await renderRemoteProbe();
  await act(async () => {
    attachmentReadDelay = undefined;
    release();
  });
  await settle();
  expect(commands.find((command) => command.type === "send")).toMatchObject({
    authorityGeneration: 2,
    text: "original authority",
  });
});

it("authority intent: checks the old pending ID once and keeps its old payload when the displayed floor advances", async () => {
  commandStatusSupported = true;
  openExistingChat({ authorityGeneration: 3 });
  const pending: HostCommand = {
    type: "send",
    commandId: "old-pending-id",
    sessionId: "host-session",
    text: "old unsolved request",
    authorityGeneration: 2,
  };
  savePendingRemoteCommand(projectKey, "env", pending, "shell");
  await renderRemoteProbe();
  const retry = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent === "Retry",
  )!;
  expect(retry).toBeTruthy();
  await act(async () => retry.click());
  await settle();
  // The pending check and the Retry button each check this one ID; neither sends it.
  expect(statusRequests.length).toBeGreaterThan(0);
  expect(new Set(statusRequests)).toEqual(new Set(["old-pending-id"]));
  expect(commands).toEqual([]);
  expect(
    (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
  ).toEqual(pending);
  expect(document.body.textContent).toContain("earlier session authority");
});

it("authority intent: binds Stop to the displayed running generation", async () => {
  openRunningChat();
  host = { ...host!, authorityGeneration: 3 };
  await renderRemoteProbe();
  await act(async () => remoteOverrides.onStop!("shell"));
  await settle();
  expect(commands.find((command) => command.type === "cancel")).toMatchObject({
    authorityGeneration: 3,
    sessionId: "host-session",
  });
});

it.each(["approve", "answer", "usageLimit", "compact", "removeDraft"] as const)(
  "authority intent: binds a new %s control at its action boundary",
  async (kind) => {
    if (kind === "answer") seedQuestionHost();
    else openExistingChat();
    host = {
      ...host!,
      authorityGeneration: 3,
      ...(kind === "approve" ? { runId: "approval-run", status: "running" as const } : {}),
      session: {
        ...host!.session,
        ...(kind === "approve"
          ? {
              blocks: [
                {
                  id: "approval-7",
                  role: "approval" as const,
                  text: "Original approval",
                  approval: { requestId: 7, occurrenceId: createApprovalOccurrenceId() },
                },
              ],
            }
          : {}),
        ...(kind === "usageLimit" ? { usageLimit: { resetsAt: Date.now() + 10000 } } : {}),
        ...(kind === "removeDraft"
          ? {
              blocks: [
                ...host!.session.blocks,
                { id: "draft", role: "user" as const, text: "draft", draft: true },
              ],
            }
          : {}),
      },
    };
    await renderRemoteProbe();
    const approvalToken =
      kind === "approve" ? captureApprovalRequest(remoteOverrides.session!, 7) : undefined;
    await act(async () => {
      if (kind === "approve") await remoteOverrides.onApproval!("shell", 7, "allow", approvalToken);
      if (kind === "answer") remoteOverrides.onQuestionReply!("shell", 3, { kind: "skipped" });
      if (kind === "usageLimit") remoteOverrides.onUsageLimitDismiss!("shell");
      if (kind === "compact") remoteOverrides.onCompactContext!("shell");
      if (kind === "removeDraft") remoteOverrides.onRemoveDraft!("shell", "draft");
    });
    await settle();
    expect(commands.find((command) => command.type === kind)).toMatchObject({
      authorityGeneration: 3,
    });
  },
);

it("keeps the actual approval port stable across a pane rerender and retains the true command promise outcome", async () => {
  openExistingChat();
  host = {
    ...host!,
    authorityGeneration: 3,
    runId: "stable-approval-run",
    status: "running",
    session: {
      ...host!.session,
      blocks: [
        {
          id: "stable-approval",
          role: "approval",
          text: "Original command",
          approval: { requestId: 713, occurrenceId: createApprovalOccurrenceId() },
        },
      ],
    },
  };
  await renderRemoteProbe();
  const originalSession = remoteOverrides.session!;
  const token = captureApprovalRequest(originalSession, 713);
  const originalCallback = remoteOverrides.onApproval!;
  const port = captureRemoteSessionActions("shell")!;
  expect(token).toBeDefined();
  expect(port.current()).toBe(true);
  await renderRemoteProbe(false);
  expect(port.current()).toBe(true);
  await act(async () => {
    await originalCallback("shell", 713, "allow", token);
  });
  await settle();
  expect(commands.filter((command) => command.type === "approve")).toHaveLength(1);
  expect(commands.find((command) => command.type === "approve")).toMatchObject({
    approvalOccurrenceId: originalSession.blocks[0].approval!.occurrenceId,
  });
  expect(readApprovalIntent(remoteOverrides.session!, 713)).toMatchObject({
    callback: "fulfilled",
    providerAck: "unproved",
    repeatBlocked: true,
  });
  await act(async () => {
    await remoteOverrides.onApproval!(
      "shell",
      713,
      "deny",
      captureApprovalRequest(remoteOverrides.session!, 713),
    );
  });
  expect(commands.filter((command) => command.type === "approve")).toHaveLength(1);
});

function openOccurrenceApproval(
  requestId: number,
  occurrenceId: string | undefined = createApprovalOccurrenceId(),
) {
  openExistingChat();
  host = {
    ...host!,
    runId: `approval-${requestId}`,
    status: "running",
    session: {
      ...host!.session,
      blocks: [
        {
          id: `approval-block-${requestId}`,
          role: "approval",
          text: "  Original remote approval\r\n漢🦀  ",
          approval: { requestId, occurrenceId },
        },
      ],
    },
  };
  return occurrenceId;
}

it.each(["capability", "absent", "malformed"] as const)(
  "remote approval refuses %s identity before central or low-level effect",
  async (failure) => {
    const requestId = 8401;
    const occurrenceId = openOccurrenceApproval(requestId);
    if (failure === "capability") approvalOccurrenceSupported = false;
    else
      host!.session.blocks[0].approval!.occurrenceId = failure === "absent" ? undefined : "invalid";
    await renderRemoteProbe();
    const value = remoteOverrides.session!;
    const token = captureApprovalRequest(value, requestId);
    let accepted: unknown;
    await act(async () => {
      accepted = await remoteOverrides.onApproval!("shell", requestId, "allow", token);
    });
    expect(accepted).toBe(false);
    expect(commands.filter((command) => command.type === "approve")).toEqual([]);
    const port = captureRemoteSessionActions("shell")!;
    expect(() =>
      port.actions.approve(requestId, "allow", failure === "capability" ? occurrenceId : undefined),
    ).toThrow(failure === "capability" ? /Update bycoda/ : /cannot be verified/);
    expect(commands.filter((command) => command.type === "approve")).toEqual([]);
  },
);

it("remote approval low-level DTO carries the supplied original nonce without looking up a newer same-ID value", async () => {
  const requestId = 8402;
  const original = openOccurrenceApproval(requestId)!;
  await renderRemoteProbe();
  const port = captureRemoteSessionActions("shell")!;
  remoteOverrides.session!.blocks[0].approval!.occurrenceId = createApprovalOccurrenceId();
  await act(async () => {
    await port.actions.approve(requestId, "allow", original);
  });
  expect(commands.filter((command) => command.type === "approve")).toMatchObject([
    { requestId, approvalOccurrenceId: original },
  ]);
  // This is the actual client DTO boundary with a mocked Host; server-side
  // refusal of stale A is covered separately with the real Host DesktopLive.
});

it("remote central callback refuses in-place same-ID nonce replacement after capture", async () => {
  const requestId = 8403;
  openOccurrenceApproval(requestId);
  await renderRemoteProbe();
  const value = remoteOverrides.session!;
  const token = captureApprovalRequest(value, requestId);
  value.blocks[0].approval!.occurrenceId = createApprovalOccurrenceId();
  await act(async () => {
    await remoteOverrides.onApproval!("shell", requestId, "allow", token);
  });
  expect(commands.filter((command) => command.type === "approve")).toEqual([]);
});

it("keeps the exact original nonce and command ID in the actual outbox through a pending callback and later same-ID metadata", async () => {
  const requestId = 8404;
  const occurrenceId = openOccurrenceApproval(requestId)!;
  await renderRemoteProbe();
  let finish!: () => void;
  dispatchDelay = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let sent: unknown;
  try {
    await act(async () => {
      sent = remoteOverrides.onApproval!(
        "shell",
        requestId,
        "allow",
        captureApprovalRequest(remoteOverrides.session!, requestId),
      );
    });
    await settle();
    const original = (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell"))
      .command!;
    expect(original).toMatchObject({
      type: "approve",
      requestId,
      approvalOccurrenceId: occurrenceId,
    });
    expect(original.commandId).toBeTruthy();
    remoteOverrides.session!.blocks[0].approval!.occurrenceId = createApprovalOccurrenceId();
    await act(async () => {
      await remoteOverrides.onApproval!(
        "shell",
        requestId,
        "deny",
        captureApprovalRequest(remoteOverrides.session!, requestId),
      );
    });
    expect(
      (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
    ).toEqual(original);
    await act(async () => {
      finish();
      dispatchDelay = undefined;
      await sent;
    });
    expect(commands.filter((command) => command.type === "approve")).toMatchObject([
      { commandId: original.commandId, approvalOccurrenceId: occurrenceId, decision: "allow" },
    ]);
    expect(commands.filter((command) => command.type === "approve")).toHaveLength(1);
  } finally {
    finish();
    dispatchDelay = undefined;
    await sent;
  }
});

it("authority intent: keeps deferred Configure on its old generation until an explicit fresh change", async () => {
  openRunningChat();
  host = { ...host!, authorityGeneration: 2 };
  await renderRemoteProbe();
  await act(async () => remoteOverrides.onRuntimeModeChange!("shell", "auto"));
  expect(commands.filter((command) => command.type === "configure")).toEqual([]);
  host = { ...host!, authorityGeneration: 3 };
  endTurn();
  await vi.waitFor(() => expect(remoteOverrides.session?.busy).toBe(false), { timeout: 5000 });
  await settle();
  expect(commands.filter((command) => command.type === "configure")).toEqual([]);
  expect(document.body.textContent).toContain("earlier session authority");
  await act(async () => remoteOverrides.onRuntimeModeChange!("shell", "auto"));
  await settle();
  expect(commands.find((command) => command.type === "configure")).toMatchObject({
    authorityGeneration: 3,
    runtimeMode: "auto",
  });
}, 10000);

it("locks remote sends through rewind and waits for an authoritative snapshot before acknowledging", async () => {
  conversationRewindSupported = true;
  openExistingChat();
  host = {
    ...host!,
    session: {
      ...host!.session,
      blocks: [
        { id: "old-user", role: "user", text: "Earlier message" },
        { id: "old-reply", role: "assistant", text: "Earlier reply" },
        { id: "latest-user", role: "user", text: "Remove this turn" },
      ],
    },
  };
  await renderRemoteProbe();
  expect(remoteOverrides.onRewindMessage).toBeTypeOf("function");

  let releaseDispatch!: () => void;
  dispatchDelay = new Promise<void>((resolve) => {
    releaseDispatch = resolve;
  });
  let releaseSync!: () => void;
  syncDelay = new Promise<void>((resolve) => {
    releaseSync = resolve;
  });
  const syncCalls = vi
    .mocked(invoke)
    .mock.calls.filter(
      (call) => (call[1] as { method?: string } | undefined)?.method === "sessions.sync",
    ).length;
  let completed = false;
  let rewind!: Promise<boolean>;
  await act(async () => {
    rewind = Promise.resolve(remoteOverrides.onRewindMessage!("shell", "latest-user"));
    void rewind.then(() => {
      completed = true;
    });
  });
  expect(remoteOverrides.onSubmit!("shell", "Must wait", [])).toBe(false);
  expect(commands.filter((command) => command.type === "send")).toHaveLength(0);
  expect(commands.filter((command) => command.type === "rewind")).toHaveLength(0);

  await act(async () => {
    releaseDispatch();
    dispatchDelay = undefined;
  });
  await vi.waitFor(() =>
    expect(commands.filter((command) => command.type === "rewind")).toHaveLength(1),
  );
  expect(commands.find((command) => command.type === "rewind")).toMatchObject({
    blockId: "latest-user",
    expectedRevision: 1,
  });
  await vi.waitFor(() =>
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(
          (call) => (call[1] as { method?: string } | undefined)?.method === "sessions.sync",
        ).length,
    ).toBeGreaterThan(syncCalls),
  );
  expect(completed).toBe(false);
  expect(remoteOverrides.session?.providerSessionId).toBe("thread-1");

  await act(async () => {
    releaseSync();
    syncDelay = undefined;
  });
  await expect(rewind).resolves.toBe(true);
  expect(remoteOverrides.session?.blocks.map((block) => block.id)).toEqual([
    "old-user",
    "old-reply",
  ]);
  expect(remoteOverrides.session?.providerSessionId).toBeUndefined();
  expect(host?.session.providerSessionId).toBeUndefined();

  await act(async () => {
    expect(remoteOverrides.onSubmit!("shell", "Fresh follow-up", [])).toBe(true);
  });
  await settle();
  expect(commands.some((command) => command.type === "send")).toBe(true);
  expect(host?.session.providerSessionId).toBeUndefined();
});

it("rewinds a worktree chat through the conversation command without Git rewind support", async () => {
  conversationRewindSupported = true;
  openExistingChat({ authorityGeneration: 3 });
  host = {
    ...host!,
    session: {
      ...host!.session,
      workspaceId: "worktree-workspace",
      workspaceMode: "worktree",
      blocks: [
        { id: "old-user", role: "user", text: "Earlier message" },
        { id: "old-reply", role: "assistant", text: "Earlier reply" },
        { id: "selected-user", role: "user", text: "Edit this prompt" },
        { id: "latest-reply", role: "assistant", text: "Remove this reply" },
      ],
    },
  };
  await renderRemoteProbe();
  expect(remoteOverrides.onRewindMessage).toBeTypeOf("function");
  await act(async () => {
    expect(await remoteOverrides.onRewindMessage!("shell", "selected-user")).toBe(true);
  });
  expect(commands.filter((command) => command.type === "rewind")).toEqual([
    expect.objectContaining({
      type: "rewind",
      sessionId: "host-session",
      authorityGeneration: 3,
      blockId: "selected-user",
      expectedRevision: 1,
    }),
  ]);
  expect(remoteOverrides.session?.blocks.map((block) => block.id)).toEqual([
    "old-user",
    "old-reply",
  ]);
  expect(remoteOverrides.session?.workspaceId).toBe("worktree-workspace");
  expect(
    vi
      .mocked(invoke)
      .mock.calls.some((call) =>
        String((call[1] as { method?: string } | undefined)?.method).startsWith("sessions.rewind."),
      ),
  ).toBe(false);
});

it("exposes rewind only when supported and permits it after lazy history is fully loaded", async () => {
  openExistingChat();
  await renderRemoteProbe();
  expect(remoteOverrides.onRewindMessage).toBeUndefined();

  conversationRewindSupported = true;
  lazyHistorySupported = true;
  await act(async () => root.unmount());
  resetRemoteSessionCachesForTests();
  resetRemoteSessionReadsForTests();
  root = createRoot(container);
  openExistingChat();
  host = {
    ...host!,
    session: {
      ...host!.session,
      blocks: [
        { id: "old-user", role: "user", text: "Earlier message" },
        { id: "old-reply", role: "assistant", text: "Earlier reply" },
        { id: "latest-user", role: "user", text: "Remove this turn" },
      ],
    },
  };
  await renderRemoteProbe();
  expect(remoteOverrides.session?.historyPartial).toBe(true);
  await act(async () => {
    expect(await remoteOverrides.onRewindMessage!("shell", "latest-user")).toBe(false);
    await remoteOverrides.onLoadRemoteHistory?.();
  });
  expect(remoteOverrides.session?.historyPartial).toBe(false);
  await act(async () => {
    expect(await remoteOverrides.onRewindMessage!("shell", "latest-user")).toBe(true);
  });
  expect(commands.filter((command) => command.type === "rewind")).toHaveLength(1);
});

it.each([
  ["runs while only an agent's result waits in the queue", false, true],
  ["is refused while the owner's message waits in the queue", true, false],
] as const)("a rewind %s", async (_name, owned, rewound) => {
  conversationRewindSupported = true;
  sharedQueueSupported = true;
  openExistingChat();
  const result = {
    id: "result",
    text: "The shop check is done.",
    attachments: [],
    author: {
      kind: "delegation" as const,
      runId: "run",
      title: "Shop check",
      reason: "completion" as const,
    },
  };
  hostQueue = {
    messages: owned ? [result, { id: "mine", text: "Next", attachments: [] }] : [result],
    status: "paused",
    revision: 1,
  };
  await renderRemoteProbe();
  await vi.waitFor(() =>
    expect(remoteOverrides.session?.queuedMessages).toHaveLength(hostQueue.messages.length),
  );
  await act(async () => {
    expect(await remoteOverrides.onRewindMessage!("shell", "old-user")).toBe(rewound);
  });
  expect(commands.filter((command) => command.type === "rewind")).toHaveLength(rewound ? 1 : 0);
});

slow("keeps Send and the composer usable while an older remote page is loading", async () => {
  lazyHistorySupported = true;
  openExistingChat();
  let release!: () => void;
  historyReadDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  await render();
  const composer = container.querySelector("textarea")!;
  await vi.waitFor(() =>
    expect(
      vi.mocked(invoke).mock.calls.some((call) => {
        const input = call[1] as { method?: string; params?: { before?: number } } | undefined;
        return input?.method === "sessions.page" && input.params?.before === undefined;
      }),
    ).toBe(true),
  );
  await vi.waitFor(() =>
    expect(container.querySelector('[aria-label="Transcript"]')?.getAttribute("data-history")).toBe(
      "true",
    ),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Load earlier messages"]')!.click(),
  );
  await vi.waitFor(() =>
    expect(
      vi.mocked(invoke).mock.calls.some((call) => {
        const input = call[1] as { method?: string; params?: { before?: number } } | undefined;
        return input?.method === "sessions.page" && input.params?.before !== undefined;
      }),
    ).toBe(true),
  );
  await type("message during history load");
  await act(async () => byLabel("Send")!.click());
  expect(
    commands.some(
      (command) => command.type === "send" && command.text === "message during history load",
    ),
  ).toBe(true);
  expect(container.querySelector("textarea")).toBe(composer);
  await settle();
  expect(container.querySelector("ol[aria-label='Transcript']")?.textContent).toContain(
    "message during history load",
  );
  release();
  await settle();
  expect(container.querySelector("ol[aria-label='Transcript']")?.textContent).toContain(
    "message during history load",
  );
});

it("waits for visibility before reading a remote transcript and subscribing to its changes", async () => {
  lazyHistorySupported = true;
  openExistingChat();
  await render(shell(), { visible: false });
  expect(
    vi.mocked(invoke).mock.calls.some(([, input]) => {
      const method = (input as { method?: string } | undefined)?.method;
      return method === "sessions.sync" || method === "sessions.page" || method === "models.list";
    }),
  ).toBe(false);
  await render(shell(), { visible: true });
  await conversationLoaded();
  await vi.waitFor(() =>
    expect(
      vi.mocked(invoke).mock.calls.some(([, input]) => {
        const request = input as {
          method?: string;
          params?: { sessions?: { sessionId: string }[] };
        };
        return (
          request?.method === "machine.changes" &&
          request.params?.sessions?.some(({ sessionId }) => sessionId === "host-session")
        );
      }),
    ).toBe(true),
  );
});

it("uses ready models while discovery continues and stops catalog polling when hidden", async () => {
  catalog = { models: { codex: [gpt] }, errors: {}, pending: ["pi"] };
  await renderRemoteProbe();
  const requests = () =>
    vi
      .mocked(invoke)
      .mock.calls.filter(
        ([, input]) => (input as { method?: string } | undefined)?.method === "models.list",
      );
  expect(requests().at(-1)?.[1]).toMatchObject({ params: { progressive: true } });
  expect(remoteOverrides).toBeDefined();
  await renderRemoteProbe(false);
  const hidden = requests().length;
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1100));
  });
  expect(requests()).toHaveLength(hidden);
  catalog = { models: { codex: [gpt] }, errors: {} };
  await renderRemoteProbe(true);
  expect(requests().length).toBeGreaterThan(hidden);
  const completed = requests().length;
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1100));
  });
  expect(requests()).toHaveLength(completed);
});

it("shows loading until the initial owner tail is verified", async () => {
  lazyHistorySupported = true;
  openExistingChat();
  let release!: () => void;
  tailReadDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  await render();
  await vi.waitFor(() => expect(sessionLoading()).not.toBeNull(), {
    timeout: 3_000,
  });
  expect(document.body.textContent).not.toContain("Earlier reply");
  expectNoReadNotice();
  release();
  await conversationLoaded();
});

it("re-reads the owner tail when a reset arrives during its initial read", async () => {
  lazyHistorySupported = true;
  openExistingChat();
  let release!: () => void;
  tailReadDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  const published: HostSession[] = [];
  await render(shell(), {
    onRemoteSnapshot: (_shellId, snapshot) => {
      published.push(snapshot as HostSession);
    },
  });
  const tailReads = () =>
    vi.mocked(invoke).mock.calls.filter(([, input]) => {
      const request = input as { method?: string; params?: { before?: number } } | undefined;
      return request?.method === "sessions.page" && request.params?.before === undefined;
    }).length;
  await vi.waitFor(() => expect(tailReads()).toBe(1));
  // A replacement host can reuse the old revision. The one-shot reset, rather
  // than a later revision hint, must invalidate the old in-flight response.
  host = {
    ...host!,
    session: {
      ...host!.session,
      blocks: [
        { id: "fresh-user", role: "user", text: "Task prompt" },
        { id: "fresh-reply", role: "assistant", text: "Current task output" },
      ],
    },
  };
  machineChangesReset = true;
  await vi.waitFor(() => expect(machineChangesReset).toBe(false));
  await act(async () => {
    tailReadDelay = undefined;
    release();
  });
  await vi.waitFor(() => expect(document.body.textContent).toContain("Current task output"));
  expect(document.body.textContent).not.toContain("Earlier reply");
  expectNoReadNotice();
  expect(tailReads()).toBe(2);
  expect(
    published.some((snapshot) =>
      snapshot.session.blocks.some((block) => block.text === "Earlier reply"),
    ),
  ).toBe(false);
});

it("coalesces revision hints received during a tail read into one follow-up", async () => {
  lazyHistorySupported = true;
  openExistingChat();
  let release!: () => void;
  tailReadDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  await render();
  host = {
    ...host!,
    revision: host!.revision + 1,
    session: {
      ...host!.session,
      blocks: [
        { id: "task-user", role: "user", text: "Task prompt" },
        { id: "task-reply", role: "assistant", text: "Live task output" },
      ],
    },
  };
  machineSessionRevisionHint = host.revision;
  // Let several channel replies race with the same blocked owner read.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  machineSessionRevisionHint = undefined;
  inlineSyncSupported = false;
  inlineDelta = undefined;
  await act(async () => {
    tailReadDelay = undefined;
    release();
  });
  await vi.waitFor(() => expect(document.body.textContent).toContain("Live task output"));
  const contentReads = vi.mocked(invoke).mock.calls.filter(([, input]) => {
    const method = (input as { method?: string } | undefined)?.method;
    return method === "sessions.page" || method === "sessions.sync";
  });
  expect(contentReads).toHaveLength(2);
  expectNoReadNotice();
});

it("keeps the transcript on disconnect, shows one connection notice and reconnects to verified empty", async () => {
  explainAtOnce();
  lazyHistorySupported = true;
  openExistingChat();
  await render();
  await conversationLoaded();
  machineDown = unreachable;
  await act(async () => notifyRemoteRecovered("env"));
  await vi.waitFor(() => expect(document.body.textContent).toContain("Can’t reach Home server"));
  expect(document.body.textContent).toContain("Earlier reply");
  expectNoReadNotice();
  machineDown = undefined;
  host = { ...host!, revision: host!.revision + 1, session: { ...host!.session, blocks: [] } };
  await act(async () =>
    [...document.body.querySelectorAll("button")]
      .find((button) => button.textContent === "Reconnect")!
      .click(),
  );
  await vi.waitFor(() => {
    expect(document.body.textContent).not.toContain("Earlier reply");
    expect(document.body.textContent).not.toContain("Can’t reach Home server");
  });
  expect(sessionLoading()).toBeNull();
  expectNoReadNotice();
});

slow(
  "keeps the pane online and its transcript through one timed-out read, without a recovery reload",
  async () => {
    explainAtOnce();
    openExistingChat();
    await render();
    await conversationLoaded();
    const recovered = vi.fn();
    const unsubscribe = subscribeRemoteRecovered(recovered);
    const statusChanges = vi.fn();
    window.addEventListener("bycoda:remote-machine-status", statusChanges);
    const original = vi.mocked(invoke).getMockImplementation()!;
    let timedOut = 0;
    vi.mocked(invoke).mockImplementation(async (command, input) => {
      const method = (input as { method?: string } | undefined)?.method ?? "";
      if (!timedOut && ["sessions.get", "sessions.sync", "sessions.page"].includes(method)) {
        timedOut++;
        throw "[RPC_TIMEOUT] the Host did not answer in time";
      }
      return original(command, input);
    });
    // This chat has no change channel, so the pane reads it again by itself.
    await vi.waitFor(() => expect(timedOut).toBe(1), { timeout: 6_000 });
    await settle();
    await settle();
    expectNoReadNotice();
    expect(document.body.textContent).toContain("Earlier reply");
    expect(document.body.textContent).not.toContain("Can’t reach Home server");
    // No offline status was published, so nothing announces a recovery later.
    expect(statusChanges).not.toHaveBeenCalled();
    expect(recovered).not.toHaveBeenCalled();
    window.removeEventListener("bycoda:remote-machine-status", statusChanges);
    unsubscribe();
  },
);

it("uses one connection recovery for blocked conversation and queue reads without replaying messages", async () => {
  sharedQueueSupported = true;
  hostQueue = {
    messages: [{ id: "saved", text: "Retain the saved queue", attachments: [] }],
    revision: 1,
    status: "paused",
  };
  openExistingChat();
  await renderRemoteProbe();
  machineDown =
    "RPC_WS_BLOCKED: Native Host connection requires updated authentication, identity or protocol";
  await act(async () => notifyRemoteRecovered("env"));
  await vi.waitFor(() =>
    expect(remoteOverrides.sendBlockedReason).toContain("Could not load queued messages"),
  );
  // `submit` refuses every new message here, so Send says so before the action.
  expect(remoteOverrides.sendRefusedReason).toContain("Could not load queued messages");
  expectNoReadNotice();
  expect(document.body.textContent).not.toContain(
    "Could not load queued messages. Sending is held",
  );
  expect(
    [...document.body.querySelectorAll("button")].filter(
      (button) => button.textContent === "Reload queue",
    ),
  ).toHaveLength(0);
  // A refused connection leads with its settings; the retry sits with the technical details.
  await act(async () =>
    [...document.body.querySelectorAll("button")]
      .find((button) => button.textContent === "Details")!
      .click(),
  );
  const reconnect = [...document.body.querySelectorAll("button")].filter(
    (button) => button.textContent === "Reconnect",
  );
  expect(reconnect).toHaveLength(1);
  machineDown = undefined;
  await act(async () => reconnect[0].click());
  await vi.waitFor(() => expect(remoteOverrides.sendBlockedReason).toBeUndefined());
  expect(remoteOverrides.session?.queuedMessages?.map((row) => row.text)).toEqual([
    "Retain the saved queue",
  ]);
  expect(commands).toEqual([]);
});

it("suppresses duplicate queue and offline-refusal toasts during a plain unreachable outage", async () => {
  sharedQueueSupported = true;
  hostQueue = {
    messages: [{ id: "saved", text: "Retain the saved queue", attachments: [] }],
    revision: 1,
    status: "paused",
  };
  openExistingChat();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await renderRemoteProbe();
    machineDown = "Machine is unreachable";
    await act(async () => notifyRemoteRecovered("env"));
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(remoteOverrides.sendBlockedReason).toContain("Could not load queued messages");
    // Plain unreachable failures translate through presentRemoteError; the shared machine notice
    // must still suppress the duplicate queue toast and offline send-refusal toast.
    await act(async () => {
      expect(remoteOverrides.onSubmit!("shell", "Offline message", [])).toBe(false);
    });
    expectNoReadNotice();
    expect(document.body.textContent).not.toContain(
      "Could not load queued messages. Sending is held",
    );
    expect(document.body.querySelector("[data-toast-region]")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a timed-out shared queue read quiet through its full grace window before showing the timeout notice", async () => {
  sharedQueueSupported = true;
  openExistingChat();
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    if (
      command === "remote_request" &&
      (input as { method?: string } | undefined)?.method === "sessions.queue.get"
    ) {
      throw new Error(
        "RPC_WS_DEADLINE: Host request deadline elapsed. The operation outcome is unknown; refresh state before retrying.",
      );
    }
    return original(command, input);
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await renderRemoteProbe();
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(document.body.textContent).not.toContain(
      "Could not load queued messages. Sending is held",
    );
    await act(async () => vi.advanceTimersByTimeAsync(16_000));
    expect(document.body.textContent).toContain("Could not load queued messages. Sending is held");
    expect(document.body.textContent).toContain(
      "This computer didn’t answer in time. Try again in a moment.",
    );
  } finally {
    vi.useRealTimers();
  }
});

it("does not leak a conversation refresh toast from a hidden tab and merges concurrent transient queue failures into one retry", async () => {
  sharedQueueSupported = true;
  openExistingChat();
  const original = vi.mocked(invoke).getMockImplementation()!;
  let failTransient = true;
  let queueReads = 0;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const method = (input as { method?: string } | undefined)?.method;
    if (command === "remote_request" && method === "sessions.queue.get") {
      queueReads += 1;
      if (failTransient) throw new Error("RPC_WS_OVERLOAD: Host is busy; retry.");
    }
    if (
      command === "remote_request" &&
      (method === "sessions.get" || method === "sessions.sync" || method === "sessions.page") &&
      failTransient
    ) {
      throw new Error("RPC_WS_OVERLOAD: Host is busy; retry.");
    }
    return original(command, input);
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    // Hidden background tab must not portal its conversation refresh error into the shared stack.
    await renderRemoteProbe(false);
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expectNoReadNotice();
    expect(document.body.textContent).not.toContain(
      "Could not load queued messages. Sending is held",
    );

    // Once the tab is visible, only the conversation refresh toast shows while both fail
    // transiently for the same busy Host; sending stays held and Retry reloads both.
    await renderRemoteProbe(true);
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(document.body.textContent).toContain("Couldn’t refresh conversation");
    expect(document.body.textContent).not.toContain(
      "Could not load queued messages. Sending is held",
    );
    expect(remoteOverrides.sendBlockedReason).toContain("Could not load queued messages");

    const retry = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent === "Retry",
    );
    expect(retry).toBeDefined();
    failTransient = false;
    const readsBeforeRetry = queueReads;
    await act(async () => retry!.click());
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(queueReads).toBeGreaterThan(readsBeforeRetry);
    expectNoReadNotice();
    expect(remoteOverrides.sendBlockedReason).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it("propagates tab visibility and live activity to the shared queue in RemoteSession", async () => {
  sharedQueueSupported = true;
  openExistingChat();
  const queueReads = () =>
    vi
      .mocked(invoke)
      .mock.calls.filter(
        ([command, input]) =>
          command === "remote_request" &&
          (input as { method?: string } | undefined)?.method === "sessions.queue.get",
      ).length;
  const advance = startPollingClock();
  try {
    // Hidden idle tab performs no routine queue reads across 60 s or online events.
    await renderRemoteProbe(false);
    await advance(60_000);
    await act(async () => window.dispatchEvent(new Event("online")));
    expect(queueReads()).toBe(0);

    // Becoming visible loads the queue once.
    await renderRemoteProbe(true);
    expect(queueReads()).toBe(1);

    // Hiding the idle tab stops routine 15 s safety reads.
    const readsBeforeHide = queueReads();
    await renderRemoteProbe(false);
    await advance(60_000);
    expect(queueReads()).toBe(readsBeforeHide);

    // A live running session still reads its queue even while the tab is hidden.
    setHost({ status: "running", runId: "run-live", busy: true });
    await act(async () => notifyRemoteRecovered("env"));
    await advance(20_000);
    expect(queueReads()).toBeGreaterThan(readsBeforeHide);
  } finally {
    vi.useRealTimers();
  }
});

it("refreshes without remounting the composer or clearing its draft", async () => {
  lazyHistorySupported = true;
  openExistingChat();
  await render();
  await conversationLoaded();
  await type("keep this unsent draft");
  const composer = container.querySelector("textarea");
  let release!: () => void;
  syncDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = readResults().length;
  const answered = answeredReads();
  await act(async () => notifyRemoteRecovered("env"));
  await vi.waitFor(() => expect(readResults().length).toBeGreaterThan(started));
  expect(answeredReads(), readLog()).toBe(answered);
  expect(document.body.textContent).toContain("Earlier reply");
  expect(container.querySelector("textarea")).toBe(composer);
  expect(container.querySelector("textarea")!.value).toBe("keep this unsent draft");
  syncDelay = undefined;
  await act(async () => release());
  await vi.waitFor(() => expect(answeredReads()).toBeGreaterThan(answered));
  await settle();
  expectNoReadNotice();
  expect(container.querySelector("textarea")).toBe(composer);
  expect(container.querySelector("textarea")!.value).toBe("keep this unsent draft");
});

it("retries a failed content read when the healthy control channel has no revision hint", async () => {
  lazyHistorySupported = true;
  openExistingChat();
  await render();
  await conversationLoaded();
  await type("keep the draft while reconnecting");
  const composer = container.querySelector("textarea");
  const original = vi.mocked(invoke).getMockImplementation()!;
  let failed = false;
  vi.mocked(invoke).mockImplementation(async (command, input, ...rest) => {
    const method = (input as { method?: string } | undefined)?.method;
    if (!failed && command === "remote_request" && method === "sessions.sync") {
      failed = true;
      throw new Error("temporary transcript read failure");
    }
    return original(command, input, ...rest);
  });
  const answered = answeredReads();
  await act(async () => notifyRemoteRecovered("env"));
  await vi.waitFor(() => expect(failed).toBe(true));
  expect(machineSessionRevisionHint).toBeUndefined();
  await vi.waitFor(
    () => {
      expect(answeredReads()).toBeGreaterThan(answered);
      expectNoReadNotice();
    },
    { timeout: 4_000 },
  );
  expect(container.querySelector("textarea")).toBe(composer);
  expect(composer!.value).toBe("keep the draft while reconnecting");
});

it("shows no status control in the header of a running chat whose revision hints start refreshes", async () => {
  lazyHistorySupported = true;
  openExistingChat({ status: "running" });
  await render();
  await settle();
  host = { ...host!, revision: host!.revision + 1 };
  machineSessionRevisionHint = host.revision;
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  expectNoReadNotice();
  expect(byLabel("Refresh conversation")).toBeNull();
  expect(byLabel("Retry loading conversation")).toBeNull();
});

it("still shows a failed refresh as a notice with Retry", async () => {
  lazyHistorySupported = true;
  openExistingChat();
  await render();
  await settle();
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input, ...rest) => {
    const method = (input as { method?: string } | undefined)?.method;
    if (command === "remote_request" && (method === "sessions.sync" || method === "sessions.page"))
      throw new Error("unexpected host failure");
    return original(command, input, ...rest);
  });
  host = { ...host!, revision: host!.revision + 1 };
  machineSessionRevisionHint = host.revision;
  // A read problem is shown only after it has lasted the quiet window.
  await vi.waitFor(() => expect(document.body.textContent).toContain("Couldn’t refresh"), {
    timeout: 6_000,
  });
  expect(
    [...document.body.querySelectorAll("button")].some((button) =>
      /Retry|Refresh/.test(button.textContent ?? button.getAttribute("aria-label") ?? ""),
    ),
  ).toBe(true);
});

it("retries a failed one-off read of a hidden tab with back-off, and stops after one that succeeds", async () => {
  lazyHistorySupported = true;
  openExistingChat();
  await renderRemoteProbe(false);
  const original = vi.mocked(invoke).getMockImplementation()!;
  let failures = 1;
  const reads = () =>
    vi.mocked(invoke).mock.calls.filter(([command, input]) => {
      const method = (input as { method?: string } | undefined)?.method;
      return (
        command === "remote_request" && (method === "sessions.sync" || method === "sessions.page")
      );
    }).length;
  vi.mocked(invoke).mockImplementation(async (command, input, ...rest) => {
    const method = (input as { method?: string } | undefined)?.method;
    if (
      failures > 0 &&
      command === "remote_request" &&
      (method === "sessions.sync" || method === "sessions.page")
    ) {
      failures--;
      throw new Error("temporary transcript read failure");
    }
    return original(command, input, ...rest);
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await act(async () => requestRemoteStatusRead("shell"));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(failures).toBe(0);
    const afterFailure = reads();
    // Back-off, not a tight loop: nothing is read again right away.
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(reads()).toBe(afterFailure);
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(reads()).toBeGreaterThan(afterFailure);
    // The retry succeeded: the hidden tab stays quiet again.
    const afterSuccess = reads();
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(reads()).toBe(afterSuccess);
  } finally {
    vi.useRealTimers();
  }
});

describe("one-off reads of a hidden tab", () => {
  /** Counts transcript reads, and lets a test fail or hold them. */
  function watchReads() {
    const original = vi.mocked(invoke).getMockImplementation()!;
    const reads = { count: 0, fail: false, hold: undefined as Promise<void> | undefined };
    vi.mocked(invoke).mockImplementation(async (command, input) => {
      const method = (input as { method?: string } | undefined)?.method;
      if (
        command === "remote_request" &&
        (method === "sessions.sync" || method === "sessions.page")
      ) {
        reads.count += 1;
        if (reads.fail) throw new Error("temporary transcript read failure");
        if (reads.hold) await reads.hold;
      }
      return original(command, input);
    });
    return reads;
  }

  it("keeps an unanswered request when the pane's connection restarts", async () => {
    lazyHistorySupported = true;
    openExistingChat();
    await renderRemoteProbe(false);
    const reads = watchReads();
    reads.fail = true;
    await act(async () => requestRemoteStatusRead("shell"));
    await settle();
    expect(reads.count).toBeGreaterThan(0);
    reads.fail = false;
    const failed = reads.count;
    // Only the kept request makes a hidden tab read again.
    await act(async () => notifyRemoteRecovered("env"));
    await vi.waitFor(() => expect(reads.count).toBeGreaterThan(failed));
    await settle();
    const answered = reads.count;
    await act(async () => notifyRemoteRecovered("env"));
    await settle();
    expect(reads.count).toBe(answered);
  });

  it("reads again for a request that arrives during a read", async () => {
    lazyHistorySupported = true;
    openExistingChat();
    await renderRemoteProbe(false);
    const reads = watchReads();
    let release!: () => void;
    reads.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await act(async () => requestRemoteStatusRead("shell"));
    await vi.waitFor(() => expect(reads.count).toBeGreaterThan(0));
    const first = reads.count;
    await act(async () => requestRemoteStatusRead("shell"));
    expect(reads.count).toBe(first);
    reads.hold = undefined;
    await act(async () => release());
    await vi.waitFor(() => expect(reads.count).toBeGreaterThan(first));
  });

  it("keeps one retry waiting when several requests arrive during an outage", async () => {
    lazyHistorySupported = true;
    openExistingChat();
    await renderRemoteProbe(false);
    const reads = watchReads();
    reads.fail = true;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      for (const _request of [1, 2]) {
        await act(async () => requestRemoteStatusRead("shell"));
        await act(async () => vi.advanceTimersByTimeAsync(0));
      }
      // Each request is tried at once.
      expect(reads.count).toBe(2);
      for (let second = 0; second < 60 && reads.count === 2; second += 1)
        await act(async () => vi.advanceTimersByTimeAsync(1_000));
      expect(reads.count).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

it("reopens a cached conversation with its messages, without a loading view or a notice", async () => {
  openExistingChat();
  await render();
  await conversationLoaded();
  await act(async () => root.unmount());
  // A follow-up read of the first view can still be in flight on a slow runner; count from
  // after it settles so only the reopened view's reads are measured.
  await vi.waitFor(() => expect(readResults()).not.toContain("incomplete"));
  root = createRoot(container);
  let release!: () => void;
  syncDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  const answered = answeredReads();
  await render();
  // Long enough for the loading view, which waits a moment before it shows.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 550));
  });
  expect(answeredReads(), readLog()).toBe(answered);
  expect(document.body.textContent).toContain("Earlier reply");
  expect(sessionLoading()).toBeNull();
  expectNoReadNotice();
  syncDelay = undefined;
  await act(async () => release());
  await vi.waitFor(() => expect(answeredReads()).toBeGreaterThan(answered));
  await conversationLoaded();
});

it("keeps the messages it has while it reads a known update, then shows the update", async () => {
  lazyHistorySupported = true;
  openExistingChat();
  await render();
  await conversationLoaded();
  let release!: () => void;
  syncDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  host = {
    ...host!,
    revision: host!.revision + 1,
    session: {
      ...host!.session,
      blocks: [
        ...host!.session.blocks,
        { id: "update-user", role: "user", text: "Updated on host" },
      ],
    },
  };
  const started = readResults().length;
  machineSessionRevisionHint = host!.revision;
  await vi.waitFor(() => expect(readResults().length).toBeGreaterThan(started));
  expect(document.body.textContent).toContain("Earlier reply");
  expect(document.body.textContent).not.toContain("Updated on host");
  expectNoReadNotice();
  release();
  await vi.waitFor(() => expect(document.body.textContent).toContain("Updated on host"));
  expectNoReadNotice();
});

it("releases transcript demand and stops polling when the host deletes a session", async () => {
  const onToast = vi.fn();
  lazyHistorySupported = true;
  openExistingChat();
  await render(shell(), {}, onToast);
  await vi.waitFor(() =>
    expect(container.querySelector('[aria-label="Transcript"]')?.getAttribute("data-history")).toBe(
      "true",
    ),
  );
  machineSessionDeleted = true;
  await vi.waitFor(() =>
    expect(onToast).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "This conversation was deleted on the computer.",
        tone: "info",
      }),
    ),
  );
  expectNoReadNotice();
  await vi.waitFor(() =>
    expect(
      vi.mocked(invoke).mock.calls.some((call) => {
        const input = call[1] as { method?: string; params?: { sessions?: unknown[] } } | undefined;
        return input?.method === "machine.changes" && input.params?.sessions?.length === 0;
      }),
    ).toBe(true),
  );
  const contentReads = vi.mocked(invoke).mock.calls.filter((call) => {
    const input = call[1] as { method?: string } | undefined;
    return input?.method === "sessions.sync" || input?.method === "sessions.page";
  }).length;
  const sessionDemands = vi.mocked(invoke).mock.calls.filter((call) => {
    const input = call[1] as { method?: string; params?: { sessions?: unknown[] } } | undefined;
    return input?.method === "machine.changes" && (input.params?.sessions?.length ?? 0) > 0;
  }).length;
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await act(async () => notifyRemoteRecovered("env"));
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await settle();
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(
    vi.mocked(invoke).mock.calls.filter((call) => {
      const input = call[1] as { method?: string } | undefined;
      return input?.method === "sessions.sync" || input?.method === "sessions.page";
    }),
  ).toHaveLength(contentReads);
  expect(
    vi.mocked(invoke).mock.calls.filter((call) => {
      const input = call[1] as { method?: string; params?: { sessions?: unknown[] } } | undefined;
      return input?.method === "machine.changes" && (input.params?.sessions?.length ?? 0) > 0;
    }),
  ).toHaveLength(sessionDemands);
});

it.each([
  { deletedIds: ["host-session"], reason: "This conversation was deleted on the computer." },
  { deletedIds: [], reason: "Queued messages could not be read, so sending is held." },
])(
  "explains a queue the host does not know with $deletedIds confirmed deleted",
  async ({ deletedIds, reason }) => {
    sharedQueueSupported = true;
    openExistingChat();
    await renderRemoteProbe();
    await vi.waitFor(() => expect(remoteOverrides.sendBlockedReason).toBeUndefined());
    const original = vi.mocked(invoke).getMockImplementation()!;
    const asked: unknown[] = [];
    vi.mocked(invoke).mockImplementation(async (command, input) => {
      const { method, params } = (input ?? {}) as { method?: string; params?: unknown };
      if (command === "remote_request" && method === "sessions.deletedIds") {
        asked.push(params);
        return deletedIds;
      }
      if (command === "remote_request" && method === "sessions.queue.get")
        throw new Error("Host rejected request: Session not found on this machine");
      return original(command, input);
    });
    await act(async () => notifyRemoteRecovered("env"));
    await vi.waitFor(() => expect(asked).toContainEqual({ sessionIds: ["host-session"] }));
    await vi.waitFor(() => expect(remoteOverrides.sendBlockedReason).toContain(reason));
  },
);

function startPollingClock() {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  return (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
}

it("uses the tail baseline when the control channel recovers with a reset", async () => {
  const advance = startPollingClock();
  lazyHistorySupported = true;
  openExistingChat();
  await render();
  expectConversationLoaded();
  const tailReads = () =>
    vi.mocked(invoke).mock.calls.filter((call) => {
      const input = call[1] as { method?: string; params?: { before?: number } } | undefined;
      return input?.method === "sessions.page" && input.params?.before === undefined;
    }).length;
  const previousTailReads = tailReads();

  machineChangesFailure = "control channel unavailable";
  machineChangesReset = true;
  await advance(300);
  expect(machineChangesFailure).toBeUndefined();
  expectNoReadNotice();
  await advance(7_500);
  expect(tailReads()).toBeGreaterThan(previousTailReads);
  expect(document.body.textContent).toContain("Earlier reply");
  expectNoReadNotice();
});

it("does not start a content read when a recovered control channel reports deletion", async () => {
  const advance = startPollingClock();
  lazyHistorySupported = true;
  openExistingChat();
  await render();
  expectConversationLoaded();
  machineChangesFailure = "control channel unavailable";
  machineSessionDeleted = true;
  await advance(300);
  expect(machineChangesFailure).toBeUndefined();
  expectNoReadNotice();
  const contentReads = vi.mocked(invoke).mock.calls.filter((call) => {
    const input = call[1] as { method?: string } | undefined;
    return input?.method === "sessions.sync" || input?.method === "sessions.page";
  }).length;

  await advance(7_500);
  expect(document.body.textContent).toContain("This conversation was deleted on the computer.");
  await advance(150);
  expect(
    vi.mocked(invoke).mock.calls.filter((call) => {
      const input = call[1] as { method?: string } | undefined;
      return input?.method === "sessions.sync" || input?.method === "sessions.page";
    }),
  ).toHaveLength(contentReads);

  // A deleted conversation refuses every message: Send says so first and keeps the draft.
  await type("Still here");
  expect(byLabel("Send")!.getAttribute("aria-disabled")).toBe("true");
  expect(byLabel("Send")!.getAttribute("aria-description")).toContain("deleted on the computer");
  const sent = commands.length;
  await act(async () => byLabel("Send")!.click());
  await act(async () => {
    container
      .querySelector("textarea")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(commands).toHaveLength(sent);
  expect(container.querySelector("textarea")!.value).toBe("Still here");
});

/** Shows only the saved preview: the Host answers, but its page does not arrive. */
function holdAtSavedPreview() {
  lazyHistorySupported = true;
  openExistingChat();
  const cached = {
    ...host!,
    history: { revision: host!.revision, totalBlocks: 2, before: 1 },
    session: { ...host!.session, blocks: [host!.session.blocks.at(-1)!] },
  };
  vi.mocked(readRemotePageCache).mockResolvedValue(cached as unknown as RemotePageSnapshot);
  tailReadDelay = new Promise<void>(() => {});
}
const savedPreviewShown = () =>
  vi.waitFor(() =>
    expect(remoteOverrides.session?.blocks.map((block) => block.id)).toContain("old-reply"),
  );

describe("a new chat from a reply", () => {
  const reply: Block = { id: "old-reply", role: "assistant", text: "Earlier reply" };
  const branch = () => captureRemoteSessionActions("shell")!.actions.branch!([reply]);
  const wait = "Wait for this conversation to load, then try again.";
  /** The Host's answers with the branch capability, and the branch commands it received. */
  function branchHost(supported = true) {
    const sent: unknown[] = [];
    const answer = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, input) => {
      const request = input as { method?: string; params?: { type?: string } } | undefined;
      if (request?.method === "commands.dispatch" && request.params?.type === "branch") {
        sent.push(request.params);
        const { commandId } = request.params as { commandId?: string };
        return { commandId, sessionId: "new-chat", revision: 1 };
      }
      const value = await answer(command, input);
      if (command !== "remote_request" || request?.method !== "environment.describe") return value;
      const descriptor = value as HostDescriptor;
      const others = descriptor.capabilities.filter((name) => name !== "sessions.branch.v1");
      return {
        ...descriptor,
        capabilities: supported ? [...others, "sessions.branch.v1"] : others,
      };
    });
    return sent;
  }

  it("names the Host conversation, the reply and the revision that is shown", async () => {
    const sent = branchHost();
    openExistingChat({ revision: 12 });
    await renderRemoteProbe();
    const attempt = branch();
    expect(sent).toEqual([]);
    await expect(attempt.run()).resolves.toMatchObject({
      machineId: machine.id,
      environmentId: machine.environmentId,
      projectId: "project",
      sessionId: "new-chat",
    });
    expect(sent).toEqual([
      expect.objectContaining({
        type: "branch",
        sessionId: "host-session",
        blockId: "old-reply",
        expectedRevision: 12,
      }),
    ]);
  });

  it("is refused before the conversation is loaded", async () => {
    const sent = branchHost();
    await renderRemoteProbe();
    expect(branch).toThrow(wait);
    expect(sent).toEqual([]);
  });

  it("is refused while only the saved transcript preview is shown", async () => {
    const sent = branchHost();
    holdAtSavedPreview();
    await renderRemoteProbe();
    await savedPreviewShown();
    expect(branch).toThrow(wait);
    expect(sent).toEqual([]);
  });

  it("asks for an update of a Host that cannot branch", async () => {
    const sent = branchHost(false);
    openExistingChat();
    await renderRemoteProbe();
    expect(branch).toThrow("Update bycoda on the computer that owns this conversation.");
    expect(sent).toEqual([]);
  });
});

describe("a message to a subagent", () => {
  const message = {
    blockId: "old-reply",
    agentId: "agent",
    messageId: "8ca190f8-9e1b-477d-9565-2fb1283ac578",
    text: "Check the shop",
  };
  const ask = () => captureRemoteSessionActions("shell")!.actions.subagentMessage!(message);
  const wait = {
    state: "refused",
    reason: "Wait for this conversation to load, then try again.",
  };
  function subagentHost(state: "queued" | "held" = "queued") {
    const answer = vi.fn((_params: unknown) => ({ messageId: message.messageId, state }));
    extendHost(["sessions.subagentMessage.v1"], { "sessions.subagentMessage": answer });
    return answer;
  }

  it.each(["queued", "held"] as const)(
    "goes to the Host's own conversation, and says that it is %s",
    async (state) => {
      const answer = subagentHost(state);
      openExistingChat();
      await renderRemoteProbe();
      await expect(ask()).resolves.toEqual({ state });
      expect(answer).toHaveBeenCalledExactlyOnceWith({ sessionId: "host-session", ...message });
      // It is not a message of the owner in the main chat.
      expect(commands).toHaveLength(0);
    },
  );

  it("is refused before the conversation is loaded", async () => {
    const answer = subagentHost();
    await renderRemoteProbe();
    await expect(ask()).resolves.toEqual(wait);
    expect(answer).not.toHaveBeenCalled();
  });

  it("is refused while only the saved transcript preview is shown", async () => {
    const answer = subagentHost();
    holdAtSavedPreview();
    await renderRemoteProbe();
    await savedPreviewShown();
    await expect(ask()).resolves.toEqual(wait);
    expect(answer).not.toHaveBeenCalled();
  });

  it("is refused by a Host without the ability", async () => {
    openExistingChat();
    await renderRemoteProbe();
    await expect(ask()).resolves.toEqual({
      state: "refused",
      reason: "Update bycoda on the computer that owns this conversation.",
    });
  });
});

describe("side questions", () => {
  it("are only there when the Host keeps them", async () => {
    openExistingChat();
    await renderRemoteProbe();
    expect(remoteOverrides.onBtwSubmit).toBeUndefined();
    expect(remoteOverrides.onBtwStop).toBeUndefined();
    expect(remoteOverrides.btwThreads).toBeUndefined();
  });

  it("wait for the owner's usage budget, and Retry then sends the question once", async () => {
    const change = vi.fn((_params: unknown) => ({ status: "ready" }));
    const empty = { epoch: "host", revision: 1, ids: [], threads: [], live: [] };
    extendHost(["sessions.sideThreads.v1"], {
      "sessions.sideThreads.read": () => empty,
      "sessions.sideThreads.change": change,
    });
    openExistingChat();
    await renderRemoteProbe();
    await vi.waitFor(() => expect(remoteOverrides.onBtwSubmit).toBeTypeOf("function"));
    expect(remoteOverrides.onBtwStop).toBeTypeOf("function");
    const threadId = crypto.randomUUID();
    const turn = host!.session.blocks;
    budgetGate.rules = [{ label: "App" }];
    budgetGate.check = async () => ({ exceeded: { label: "App" } });
    // The app keeps a preview tab open on this signal.
    const asked = vi.fn();
    const unsubscribe = subscribeSideQuestionAsked(asked);
    try {
      expect(remoteOverrides.onBtwSubmit!("shell", turn, threadId, "empty", "  ")).toBe(false);
      expect(asked).not.toHaveBeenCalled();
      await act(async () => {
        expect(
          remoteOverrides.onBtwSubmit!(
            "shell",
            turn,
            threadId,
            crypto.randomUUID(),
            "What changed in the shop?",
          ),
        ).toBe(true);
      });
      await vi.waitFor(() =>
        expect(remoteOverrides.btwThreads).toMatchObject([
          { id: threadId, status: "error", error: expect.stringContaining("App") },
        ]),
      );
      expect(change).not.toHaveBeenCalled();
      expect(asked).toHaveBeenCalledExactlyOnceWith("shell");
    } finally {
      unsubscribe();
      budgetGate.rules = undefined;
      budgetGate.check = undefined;
    }
    await act(async () => remoteOverrides.onBtwRetry!("shell", turn, threadId));
    await vi.waitFor(() => expect(remoteOverrides.btwThreads).toEqual([]));
    expect(change).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        action: "ask",
        sessionId: "host-session",
        threadId,
        turnId: "old-user",
        text: "What changed in the shop?",
      }),
    );
    expect(commands).toHaveLength(0);
  });
});

it("shows a saved tail offline but requires a fresh tail page before sending", async () => {
  lazyHistorySupported = true;
  openExistingChat();
  machineDown = unreachable;
  const cached = {
    ...host!,
    history: { revision: host!.revision, totalBlocks: 4, before: 3 },
    session: { ...host!.session, blocks: [host!.session.blocks.at(-1)!] },
  };
  vi.mocked(readRemotePageCache).mockResolvedValue(cached as unknown as RemotePageSnapshot);
  await render();
  await vi.waitFor(() => expect(document.body.textContent).toContain("Earlier reply"));
  expect(await tooltipText(byLabel("Send")!)).toContain("saved transcript preview");
  await type("verified against host");
  await act(async () => byLabel("Send")!.click());
  expect(commands.some((command) => command.type === "send")).toBe(false);
  expect(container.querySelector("textarea")!.value).toBe("verified against host");

  machineDown = undefined;
  await act(async () => notifyRemoteRecovered("env"));
  await vi.waitFor(() =>
    expect(
      vi.mocked(invoke).mock.calls.some((call) => {
        const input = call[1] as { method?: string; params?: { before?: number } } | undefined;
        return input?.method === "sessions.page" && input.params?.before === undefined;
      }),
    ).toBe(true),
  );
  await vi.waitFor(() => expect(byLabel("Send")!.title).not.toContain("saved transcript preview"));
  await act(async () => byLabel("Send")!.click());
  await settle();
  expect(
    commands.some((command) => command.type === "send" && command.text === "verified against host"),
  ).toBe(true);
});
const setHost = (patch: Partial<HostSession> & { busy?: boolean }) => {
  const { busy, ...rest } = patch;
  host = {
    ...host!,
    ...rest,
    revision: host!.revision + 1,
    session: { ...host!.session, ...(busy === undefined ? {} : { busy }) },
  };
};
const endTurn = () => setHost({ status: "idle", runId: undefined, busy: false });
const sends = () => commands.filter((command) => command.type === "send");
const sentTexts = () => sends().map((command) => (command as { text: string }).text);
const queueCard = () => container.querySelector("[data-message-queue]");
const openRunningChat = () => {
  openExistingChat({ status: "running", runId: "run-1" });
  host!.session.busy = true;
};

it("shows a host turn as running from its status without requiring the transcript busy flag", async () => {
  openExistingChat({ status: "running", runId: "run-1" });
  host!.session.busy = false;
  await render();
  expect(document.body.textContent).not.toContain("Working on Home server.");
  expect(container.querySelector('[aria-label="Transcript"]')?.getAttribute("data-busy")).toBe(
    "true",
  );
  expect(byLabel("Stop")).not.toBeNull();
  setHost({ status: "idle", busy: true });
  await act(async () => notifyRemoteRecovered());
  await settle();
  expect(container.querySelector('[aria-label="Transcript"]')?.getAttribute("data-busy")).toBe(
    "false",
  );
});

const whenStopShown = () =>
  vi.waitFor(() => expect(byLabel("Stop")).not.toBeNull(), { timeout: 4_000 });

slow("runs a !command on the host instead of sending it as a message, even mid-turn", async () => {
  shellSupported = true;
  try {
    openRunningChat();
    await render();
    await whenStopShown();
    await type("!git status");
    await act(async () => {
      container
        .querySelector("textarea")!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await vi.waitFor(() => expect(commands).toHaveLength(1), {
      timeout: 4_000,
    });
    expect(commands[0]).toMatchObject({
      type: "shell",
      sessionId: "host-session",
      line: "git status",
    });
    // The staged shell-followup behavior queues the agent's continuation while
    // its current turn is busy; the shell command itself was dispatched once.
    if (queueCard()) expect(queueCard()!.textContent).toContain(SHELL_FOLLOW_UP_PROMPT);
    expect(container.querySelector("textarea")!.value).toBe("");
    // The host's block reaches the transcript with the next sync.
    await vi.waitFor(
      () => expect(container.querySelectorAll("ol[aria-label='Transcript'] li")).toHaveLength(3),
      { timeout: 4_000 },
    );
  } finally {
    shellSupported = false;
  }
});

slow(
  "keeps an unconfirmed shell command under its original ID without replay on remount",
  async () => {
    shellSupported = true;
    shellFailure = "Connection lost before receipt";
    openExistingChat();
    await render();
    await send("!git status");
    const held = (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell"))
      .command;
    expect(held).toMatchObject({ type: "shell", line: "git status" });
    const attempts = () =>
      vi
        .mocked(invoke)
        .mock.calls.map(
          ([, args]) =>
            args as {
              method?: string;
              params?: { type?: string; commandId?: string };
            },
        )
        .filter(
          (request) => request?.method === "commands.dispatch" && request.params?.type === "shell",
        );
    expect(attempts().length).toBeGreaterThan(0);
    expect(attempts().every((request) => request.params?.commandId === held?.commandId)).toBe(true);
    await act(async () => root.render(null));
    await render();
    expect(attempts().every((request) => request.params?.commandId === held?.commandId)).toBe(true);
  },
);

slow("retains a shell draft when durable admission fails", async () => {
  shellSupported = true;
  openExistingChat();
  await render();
  outboxFixture.failWrites = true;
  await send("!git status");
  expect(container.querySelector("textarea")?.value).toBe("!git status");
  expect(
    vi.mocked(invoke).mock.calls.some(([, args]) => {
      const request = args as { method?: string; params?: { type?: string } };
      return request?.method === "commands.dispatch" && request.params?.type === "shell";
    }),
  ).toBe(false);
});

slow("keeps a !command in the composer when the host is too old to run it", async () => {
  openExistingChat();
  await render();
  await send("!git status");
  expect(commands).toHaveLength(0);
  expect(container.querySelector("textarea")!.value).toBe("!git status");
  expect(document.body.textContent).toContain("Update bycoda");
  // The draft is remembered across mounts; leave the composer empty.
  await type("");
});

describe("text that starts with ! but is no typed command", () => {
  const noteCard = { id: "note-a", slug: "review", title: "Review", body: "Check the totals" };

  it.each<[string, string, AgentTextOptions]>([
    ["a quote", "!why? [quote1]", {}],
    ["a message with a note", "!see note", { noteCard }],
    ["a Plan request", "!x", { intent: "plan" }],
    ["a retry with a steer", "!check\n\nls", {}],
    ["a saved draft, even if marked", "!check", { shell: true, draftBlockId: "draft" }],
  ])("sends %s as a message", async (_name, text, options) => {
    shellSupported = true;
    openExistingChat();
    await renderRemoteProbe();
    await act(async () => expect(remoteOverrides.onSubmit!("shell", text, [], options)).toBe(true));
    await vi.waitFor(() => expect(sends()).toMatchObject([{ text }]));
    expect(commands.some((command) => command.type === "shell")).toBe(false);
  });

  it("is never run by Try again, and a typed command still runs", async () => {
    hostDrafts.rows = new Map();
    shellSupported = true;
    openExistingChat();
    await renderRemoteProbe();
    sendFailure = "Host rejected request: Not now";
    await act(async () => void remoteOverrides.onSubmit!("shell", "!check", []));
    await vi.waitFor(() => expect(unsentButton("Try again", "!check")?.disabled).toBe(false));
    sendFailure = undefined;
    await act(async () => unsentButton("Try again", "!check")!.click());
    await vi.waitFor(() => expect(sends()).toMatchObject([{ text: "!check" }]));
    expect(commands.some((command) => command.type === "shell")).toBe(false);
    await vi.waitFor(async () => {
      let taken: boolean | void = false;
      await act(async () => {
        taken = remoteOverrides.onSubmit!("shell", "!ls", [], { shell: true });
      });
      expect(taken).toBe(true);
    });
    await vi.waitFor(() =>
      expect(commands.find((command) => command.type === "shell")).toMatchObject({ line: "ls" }),
    );
  });
});

describe("Stop while a !command starts a chat", () => {
  const start = (onSendRejected: () => boolean) =>
    act(async () => {
      expect(remoteOverrides.onSubmit!("shell", "!dir", [], { shell: true, onSendRejected })).toBe(
        true,
      );
    });

  it("runs nothing and keeps the text while the workspace is prepared", async () => {
    shellSupported = true;
    workspaceDefaultMode = "worktree";
    const original = vi.mocked(invoke).getMockImplementation()!;
    const preparing = vi.fn();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(invoke).mockImplementation(async (command, input) => {
      if ((input as { method?: string } | undefined)?.method === "workspaces.prepare") {
        preparing();
        await held;
      }
      return original(command, input);
    });
    await renderRemoteProbe();
    const onSendRejected = vi.fn(() => true);
    await start(onSendRejected);
    await vi.waitFor(() => expect(preparing).toHaveBeenCalled());
    await act(async () => remoteOverrides.onStop!("shell"));
    await act(async () => release());
    await vi.waitFor(() => expect(unsentButton("Put in message box", "!dir")).toBeDefined());
    await settle();
    expect(onSendRejected).not.toHaveBeenCalled();
    expect(unsentButton("Try again", "!dir")).toBeUndefined();
    expect(commands).toHaveLength(0);
  });

  it("does not run it once the chat is created, and offers only Put in message box", async () => {
    shellSupported = true;
    await renderRemoteProbe();
    let release!: () => void;
    dispatchDelay = new Promise<void>((resolve) => {
      release = resolve;
    });
    const dispatching = () =>
      vi
        .mocked(invoke)
        .mock.calls.some(
          ([, input]) => (input as { method?: string })?.method === "commands.dispatch",
        );
    const onSendRejected = vi.fn(() => true);
    await start(onSendRejected);
    await vi.waitFor(() => expect(dispatching()).toBe(true));
    await act(async () => remoteOverrides.onStop!("shell"));
    await act(async () => {
      dispatchDelay = undefined;
      release();
    });
    await vi.waitFor(() => expect(unsentButton("Put in message box", "!dir")).toBeDefined());
    await settle();
    expect(commands.map((command) => command.type)).toEqual(["create"]);
    expect(remoteSessionFor("shell")).toBeDefined();
    expect(onSendRejected).not.toHaveBeenCalled();
    expect(unsentButton("Try again", "!dir")).toBeUndefined();
  });
});

slow("queues a plain Send while the host turn runs, and sends the messages in order", async () => {
  openRunningChat();
  await render();
  await whenStopShown();
  // While a turn runs, a queueing follow-up is the primary action, labelled "Queue message".
  await type("first follow-up");
  await act(async () => byLabel("Queue message")!.click());
  await type("second follow-up");
  await act(async () => byLabel("Queue message")!.click());
  await settle();
  expect(commands).toHaveLength(0);
  expect(queueCard()?.textContent).toContain("first follow-up");
  expect(queueCard()?.textContent).toContain("second follow-up");

  endTurn();
  // The stub finishes a turn at once, so the second goes out after the first, never with it.
  await vi.waitFor(() => expect(sends()).toHaveLength(2), { timeout: 8_000 });
  expect(sentTexts()).toEqual(["first follow-up", "second follow-up"]);
});

slow("queues a message behind the running subagents of an idle host chat", async () => {
  openExistingChat();
  const child: Session = {
    ...shell(),
    id: "child",
    busy: true,
    modelSettings: {
      [DELEGATION_PARENT_KEY]: JSON.stringify({
        kind: "subagent",
        parentSessionId: "host-session",
        runId: "run",
        model: "claude:sonnet-5",
        startedAt: 1,
      }),
    },
  };
  rememberRemoteSession("child", "host-child");
  await act(async () => setSessions([shell(), child]));
  await render();
  await settle();
  await type("after the subagents");
  await act(async () => byLabel("Queue message")!.click());
  await settle();
  expect(sends()).toHaveLength(0);
  expect(queueCard()?.textContent).toContain("after the subagents");

  await act(async () => setSessions([shell(), { ...child, busy: false }]));
  await vi.waitFor(() => expect(sentTexts()).toEqual(["after the subagents"]), { timeout: 6_000 });
});

slow("holds the queue while the machine is unreachable and sends after it reconnects", async () => {
  explainAtOnce();
  openRunningChat();
  await render();
  await whenStopShown();
  await type("when you are back");
  await act(async () => byLabel("Queue message")!.click());
  await settle();

  // The turn ends while the app cannot see the host.
  endTurn();
  machineDown = unreachable;
  await vi.waitFor(() => expect(document.body.textContent).toContain("Can’t reach Home server"), {
    timeout: 6_000,
  });
  await settle();
  expect(commands).toHaveLength(0);
  expect(queueCard()?.textContent).toContain("when you are back");

  machineDown = undefined;
  await act(async () => notifyRemoteRecovered("env"));
  await vi.waitFor(() => expect(sends()).toHaveLength(1), { timeout: 6_000 });
  expect(sentTexts()[0]).toBe("when you are back");
});

slow(
  "Resume on an unconfirmed delivery asks for the owner's choice, which then decides through the shared queue",
  async () => {
    sharedQueueSupported = true;
    hostQueue = {
      messages: [
        { id: "unknown", text: "maybe sent", attachments: [], deliveryUnknown: true },
        { id: "next", text: "after it", attachments: [] },
      ],
      revision: 3,
      status: "paused",
    };
    openRunningChat();
    await renderRemoteProbe();
    await settle();
    const revision = hostQueue.revision;
    await act(async () => {
      expect(await remoteOverrides.onResumeQueue!("shell")).toMatchObject({
        kind: "waiting",
        message: expect.stringContaining("Choose what happened"),
      });
    });
    // Nothing was released: the host would never send the unconfirmed head anyway.
    expect(hostQueue.revision).toBe(revision);
    expect(hostQueue.status).toBe("paused");
    const resolve = deliveryResolverFor(host!.session.id);
    expect(resolve).toBeDefined();
    await act(async () => resolve!("unknown", "retry"));
    expect(hostQueue.messages.map((row) => row.id)).toEqual(["unknown", "next"]);
    expect(hostQueue.messages[0].deliveryUnknown).toBeUndefined();
    expect(hostQueue.status).toBe("active");
  },
);

it("steers a running host turn", async () => {
  steerSupported = true;
  openRunningChat();
  await renderRemoteProbe();
  expect(remoteOverrides.remoteFeatures.steer).toBe(true);
  await act(async () => {
    expect(remoteOverrides.onSubmit!("shell", "Redirect the host turn", [])).toBe(true);
  });
  await settle();
  expect(commands.filter((command) => command.type === "steer")).toHaveLength(1);
  expect(remoteOverrides.session?.queuedMessages ?? []).toHaveLength(0);
});

const pendingChoices: [string, () => void][] = [
  ["permission mode", () => remoteOverrides.onRuntimeModeChange!("shell", "auto")],
  ["effort", () => remoteOverrides.onModelSettingsChange!("shell", { effort: "low" })],
];

it.each(pendingChoices)(
  "steers the running turn while a new %s waits for the next turn",
  async (_, change) => {
    steerSupported = true;
    openRunningChat();
    await renderRemoteProbe();
    await act(async () => change());
    expect(remoteOverrides.remoteFeatures.steer).toBe(true);
    await act(async () => {
      expect(
        remoteOverrides.onSubmit!("shell", "Continue with this", [], {
          followUpBehavior: "steer",
        }),
      ).toBe(true);
    });
    await settle();
    expect(commands.filter((command) => command.type === "steer")).toMatchObject([
      { runId: "run-1", text: "Continue with this" },
    ]);
    // The choice itself still waits: a running turn is never reconfigured.
    expect(commands.filter((command) => command.type === "configure")).toHaveLength(0);
  },
);

it.each(pendingChoices)(
  "steers a queued row while a new %s waits for the next turn",
  async (_, change) => {
    sharedQueueSupported = true;
    steerSupported = true;
    hostQueue = {
      messages: [{ id: "later", text: "Do this now", attachments: [] }],
      revision: 2,
      status: "active",
    };
    openRunningChat();
    await renderRemoteProbe();
    await vi.waitFor(() => expect(remoteOverrides.session?.queuedMessages).toHaveLength(1));
    await act(async () => change());
    await act(async () => {
      expect(await remoteOverrides.onSteerQueuedMessage!("shell", "later")).toBe(true);
    });
    expect(commands.filter((command) => command.type === "steer")).toMatchObject([
      { runId: "run-1", queued: { id: "later" } },
    ]);
    expect(commands.filter((command) => command.type === "configure")).toHaveLength(0);
  },
);

it("sends delegation-only configure while busy and defers runtimeMode/effort until idle", async () => {
  openRunningChat();
  await renderRemoteProbe();

  // Pending non-delegation changes wait while busy.
  await act(async () => {
    remoteOverrides.onRuntimeModeChange!("shell", "auto");
  });
  await act(async () => {
    remoteOverrides.onModelSettingsChange!("shell", { effort: "low" });
  });
  await settle();
  expect(commands.filter((command) => command.type === "configure")).toHaveLength(0);

  // Changing crossSubagents while busy dispatches a delegation-only configure immediately,
  // keeping the saved runtimeMode and omitting the deferred effort change.
  const subagents = JSON.stringify([{ harness: "codex", model: "codex:gpt-5" }]);
  await act(async () => {
    remoteOverrides.onModelSettingsChange!("shell", {
      effort: "low",
      crossSubagents: subagents,
    });
  });
  await settle();
  const busyConfigures = commands.filter((command) => command.type === "configure");
  expect(busyConfigures).toHaveLength(1);
  expect(busyConfigures[0]).toMatchObject({
    type: "configure",
    runtimeMode: host!.session.runtimeMode,
    model: host!.session.model,
    modelSettings: { crossSubagents: subagents },
  });
  expect(
    (busyConfigures[0] as { modelSettings?: Record<string, string> }).modelSettings?.effort,
  ).toBeUndefined();

  // Once the turn finishes, the remaining deferred runtimeMode + effort changes are sent.
  host!.session.modelSettings = { crossSubagents: subagents };
  setHost({ status: "idle", busy: false });
  await act(async () => notifyRemoteRecovered());
  await settle();
  const allConfigures = commands.filter((command) => command.type === "configure");
  expect(allConfigures).toHaveLength(2);
  expect(allConfigures[1]).toMatchObject({
    type: "configure",
    runtimeMode: "auto",
    modelSettings: { effort: "low", crossSubagents: subagents },
  });
});

it("shows a follow-up being prepared as its message, refuses repeated Send and keeps Queue", async () => {
  steerSupported = true;
  openRunningChat();
  await renderRemoteProbe();
  let release!: () => void;
  attachmentReadDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  await act(async () => {
    expect(
      remoteOverrides.onSubmit!("shell", "Follow-up with file", [
        {
          id: "preparing-file",
          name: "note.txt",
          kind: "file",
          mimeType: "text/plain",
          size: 1,
          path: "C:/fictional/note.txt",
        },
      ]),
    ).toBe(true);
  });
  expect(document.body.textContent).not.toContain("Preparing the message and attachments");
  expect(remoteOverrides.sendingLabel).toBe("Sending…");
  const prompt = remoteOverrides.session!.blocks.find((block) => block.role === "user")!;
  expect(
    remoteOverrides.session?.blocks.filter((block) => block.text === "Follow-up with file"),
  ).toEqual([expect.objectContaining({ followUpDelivery: "pending", continuationOf: prompt.id })]);
  await act(async () => {
    expect(remoteOverrides.onSubmit!("shell", "Follow-up with file", [])).toBe(false);
    expect(
      remoteOverrides.onSubmit!("shell", "Explicitly queued", [], {
        followUpBehavior: "queue",
      }),
    ).toBe(true);
  });
  expect(commands.filter((command) => command.type === "steer")).toHaveLength(0);
  try {
    await act(async () => setLanguagePreference("tr"));
    machineDown = unreachable;
    await act(async () => notifyRemoteRecovered("env"));
    await settle();
    await act(async () => remoteOverrides.onSubmit!("shell", "New unsent text", []));
    const refusal = t("The previous message is still being sent. Your message is kept.");
    const notice = [...document.querySelectorAll("[data-toast-tone]")].find((entry) =>
      entry.textContent?.includes(refusal),
    );
    const dismiss = [...notice!.querySelectorAll("button")].find(
      (entry) => entry.getAttribute("aria-label") === t("Dismiss notice"),
    )!;
    expect(dismiss).toBeTruthy();
    expect(dismiss.disabled).toBe(false);
    await act(async () => dismiss.click());
    expect(document.body.textContent).not.toContain(refusal);
  } finally {
    await act(async () => setLanguagePreference("en"));
    machineDown = undefined;
    await act(async () => notifyRemoteRecovered("env"));
  }
  await act(async () => {
    attachmentReadDelay = undefined;
    release();
  });
  await settle();
  expect(remoteOverrides.sendingLabel).toBeUndefined();
  expect(remoteOverrides.session?.blocks.some((block) => block.followUpDelivery)).toBe(false);
  expect(commands.filter((command) => command.type === "steer")).toHaveLength(1);
  expect(remoteOverrides.session?.queuedMessages?.map((row) => row.text)).toEqual([
    "Explicitly queued",
  ]);
});

describe("commands the app handles itself", () => {
  const sent = () =>
    commands.filter((command) => ["send", "create", "steer"].includes(command.type));
  const buttonNamed = (name: string) =>
    [...document.querySelectorAll("button")].find((button) => button.textContent === name);
  beforeEach(() => {
    hostDrafts.rows = new Map();
    appWork.createSessionTask.mockReset();
    appWork.openAutomationProposal.mockReset().mockReturnValue(true);
    appWork.openWorkBoardAt.mockReset();
  });
  const submitTask = async (text = "/task Fix the label") => {
    await act(async () => void remoteOverrides.onSubmit!("shell", text, []));
    await settle();
  };
  const toastNamed = (text: string) =>
    [...document.querySelectorAll("[data-toast-tone]")].find((toast) =>
      toast.textContent?.includes(text),
    );
  const created = {
    kind: "created",
    title: "Fix the label",
    machineId: machine.id,
    taskId: "task",
  };
  const createdTask = { source: "all", task: { machineId: machine.id, taskId: "task" } };
  const answer = { kind: "answer" };

  it("replaces the creation toast when the new task is visible in this conversation", async () => {
    let linked = false;
    extendHost(["work.session.v1"], {
      "work.forSession": () =>
        linked
          ? [
              {
                kind: "task",
                id: created.taskId,
                title: created.title,
                status: "todo",
                updatedAt: 1,
              },
            ]
          : [],
    });
    appWork.createSessionTask.mockResolvedValue(created);
    openExistingChat();
    await renderRemoteProbe(true, shell(), createAppQueryClient());
    linked = true;
    await submitTask();
    await vi.waitFor(() => expect(buttonNamed(created.title)).toBeDefined());
    expect(toastNamed("Task created: Fix the label")).toBeUndefined();
  });

  it("shows a new task as a success, and opens it also while offline", async () => {
    appWork.createSessionTask.mockResolvedValue(created);
    openExistingChat();
    await renderRemoteProbe();
    await submitTask();
    const notice = "Task created: Fix the label";
    expect(toastNamed(notice)?.getAttribute("data-toast-tone")).toBe("success");
    expect(buttonNamed("Create new task")).toBeUndefined();
    try {
      machineDown = unreachable;
      await act(async () => notifyRemoteRecovered("env"));
      await settle();
      expect(buttonNamed("Open")?.disabled).toBe(false);
      await act(async () => buttonNamed("Open")!.click());
      expect(appWork.openWorkBoardAt).toHaveBeenCalledExactlyOnceWith(createdTask);
    } finally {
      machineDown = undefined;
      await act(async () => notifyRemoteRecovered("env"));
    }
  });

  it("offers to open an existing task or create another, also while offline", async () => {
    // Its title reads like a connection failure, which must not hide the question.
    appWork.createSessionTask.mockResolvedValueOnce({
      ...created,
      kind: "existing",
      title: unreachable,
      answer,
    });
    openExistingChat();
    await renderRemoteProbe();
    await submitTask();
    const notice = "This task already exists";
    expect(toastNamed(notice)?.getAttribute("data-toast-tone")).toBe("info");
    try {
      machineDown = unreachable;
      await act(async () => notifyRemoteRecovered("env"));
      await vi.waitFor(() => expect(readRemoteConnection("env").status).not.toBe("connected"));
      await settle();
      expect(toastNamed(notice)).toBeDefined();
      expect(buttonNamed("Open")?.disabled).toBe(false);
      expect(buttonNamed("Create new task")?.disabled).toBe(false);
      await act(async () => buttonNamed("Open")!.click());
      expect(appWork.openWorkBoardAt).toHaveBeenCalledExactlyOnceWith(createdTask);
      expect(appWork.createSessionTask).toHaveBeenCalledOnce();
      // The answer to a question can be a question again, and that one has its button too.
      appWork.createSessionTask.mockResolvedValueOnce({ kind: "ask", reason: "unknown", answer });
      await act(async () => buttonNamed("Create new task")!.click());
      await settle();
      expect(appWork.createSessionTask.mock.calls[1]![2]).toMatchObject({ createNew: answer });
      expect(buttonNamed("Open")).toBeUndefined();
      expect(buttonNamed("Create new task")?.disabled).toBe(false);
    } finally {
      machineDown = undefined;
      await act(async () => notifyRemoteRecovered("env"));
    }
  });

  it("shows the notice of another task with the same title after the first one was closed", async () => {
    appWork.createSessionTask.mockResolvedValue(created);
    await renderRemoteProbe();
    await submitTask();
    const notice = "Task created: Fix the label";
    const dismiss = [...toastNamed(notice)!.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === "Dismiss notice",
    )!;
    await act(async () => dismiss.click());
    expect(toastNamed(notice)).toBeUndefined();
    await submitTask();
    expect(toastNamed(notice)).toBeDefined();
  });

  it.each([
    ["unknown", "This message may already have created a task."],
    ["deleted", "This message’s earlier task was deleted."],
  ])("asks before it creates another task (%s)", async (reason, question) => {
    appWork.createSessionTask.mockResolvedValueOnce({ kind: "ask", reason, answer });
    await renderRemoteProbe();
    const onSendRejected = vi.fn(() => true);
    await act(async () => {
      remoteOverrides.onSubmit!("shell", "/task Fix the label", [], { onSendRejected });
    });
    await settle();
    expect(toastNamed(question)?.getAttribute("data-toast-tone")).toBe("warning");
    expect(buttonNamed("Open")).toBeUndefined();
    expect(onSendRejected).toHaveBeenCalledOnce();
    expect(appWork.createSessionTask).toHaveBeenCalledOnce();
    appWork.createSessionTask.mockResolvedValueOnce(created);
    await act(async () => buttonNamed("Create new task")!.click());
    await settle();
    expect(appWork.createSessionTask.mock.calls[1]![2]).toMatchObject({ createNew: answer });
    expect(toastNamed("Task created: Fix the label")).toBeDefined();
    expect(sent()).toHaveLength(0);
  });

  it("creates a task from /task during a running turn and starts no turn", async () => {
    steerSupported = true;
    openRunningChat();
    appWork.createSessionTask.mockResolvedValue(created);
    await renderRemoteProbe();
    await act(async () =>
      expect(
        remoteOverrides.onSubmit!("shell", "/task Fix the label", [], {
          followUpBehavior: "steer",
        }),
      ).toBe(true),
    );
    await settle();
    expect(appWork.createSessionTask).toHaveBeenCalledOnce();
    const [session, request] = appWork.createSessionTask.mock.calls[0]!;
    expect(request).toBe("Fix the label");
    expect(session).toMatchObject({ cwd: shell().cwd });
    expect(sent()).toHaveLength(0);
    expect(document.body.textContent).toContain("Task created: Fix the label");
  });

  it("gives the text of a task that was not created back to the composer", async () => {
    appWork.createSessionTask.mockRejectedValue(new Error("Task store is closed"));
    await renderRemoteProbe();
    const onSendRejected = vi.fn(() => true);
    await act(async () =>
      expect(
        remoteOverrides.onSubmit!("shell", "/task Fix the label", [], { onSendRejected }),
      ).toBe(true),
    );
    await settle();
    expect(onSendRejected).toHaveBeenCalledOnce();
    expect(document.body.textContent).toContain("Couldn’t create the task.");
    expect(buttonNamed("Try again")).toBeUndefined();
  });

  it("keeps the request and offers Try again when the composer has newer text", async () => {
    const text = "/task Fix the label";
    const retries = () =>
      [...document.querySelectorAll("button")].filter(
        (button) =>
          button.textContent === "Try again" && button.getAttribute("aria-description") === text,
      );
    appWork.createSessionTask.mockRejectedValueOnce(new Error("Task store is closed"));
    await renderRemoteProbe();
    await act(async () => {
      remoteOverrides.onSubmit!("shell", "/task Fix the label", [], {
        onSendRejected: () => false,
      });
    });
    await settle();
    expect(sent()).toHaveLength(0);
    expect(document.body.textContent).toContain("Task store is closed");
    await vi.waitFor(() => expect(retries()[0]?.disabled).toBe(false));
    // It stays in the list until its result is known, and a new reason replaces the old one.
    let fail!: (reason: Error) => void;
    appWork.createSessionTask.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (fail = reject)),
    );
    await act(async () => retries()[0]!.click());
    await vi.waitFor(() => expect(appWork.createSessionTask).toHaveBeenCalledTimes(2));
    expect(retries()).toHaveLength(1);
    await act(async () => fail(new Error("The shop is closed")));
    await vi.waitFor(() => expect(document.body.textContent).toContain("The shop is closed"));
    expect(document.body.textContent).not.toContain("Task store is closed");
    expect(retries()).toHaveLength(1);
    // The mock also replaces the code that removes the message.
    appWork.createSessionTask.mockImplementation(
      async (
        _session: unknown,
        _request: string,
        options: { clearUnsent?: () => Promise<void> | undefined },
      ) => {
        await options.clearUnsent?.();
        return created;
      },
    );
    await vi.waitFor(() => expect(retries()[0]?.disabled).toBe(false));
    await act(async () => retries()[0]!.click());
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("Task created: Fix the label"),
    );
    await vi.waitFor(() => expect(retries()).toHaveLength(0));
    expect(appWork.createSessionTask).toHaveBeenCalledTimes(3);
    for (const [, request, options] of appWork.createSessionTask.mock.calls) {
      expect(request).toBe("Fix the label");
      expect(options.createNew).toBeUndefined();
    }
    expect(sent()).toHaveLength(0);
  });

  it("opens an automation proposal and keeps the draft", async () => {
    await renderRemoteProbe();
    await act(async () =>
      expect(remoteOverrides.onSubmit!("shell", "/automation daily report", [])).toBe(false),
    );
    expect(appWork.openAutomationProposal).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: shell().cwd }),
      "daily report",
      [],
    );
    appWork.openAutomationProposal.mockReturnValue(false);
    await act(async () =>
      expect(remoteOverrides.onSubmit!("shell", "/automation daily report", [])).toBe(false),
    );
    await settle();
    expect(document.body.textContent).toContain(
      "Finish or cancel the open automation proposal first.",
    );
    expect(sent()).toHaveLength(0);
  });

  it("says why a work command cannot run in Plan mode and keeps the draft", async () => {
    await renderRemoteProbe();
    await act(async () =>
      expect(
        remoteOverrides.onSubmit!("shell", "/epic Build a report", [], { intent: "plan" }),
      ).toBe(false),
    );
    await settle();
    expect(document.body.textContent).toContain("Use work commands outside Plan mode.");
    expect(sent()).toHaveLength(0);
  });
});

describe("CI evidence sent with a message", () => {
  const ciContext = "Checked commit: abc123\nFailed check: tests";

  it("goes out with the first message of a new conversation", async () => {
    await renderRemoteProbe();
    await act(async () =>
      expect(remoteOverrides.onSubmit!("shell", "Fix 1 failed CI check", [], { ciContext })).toBe(
        true,
      ),
    );
    await settle();
    expect(sends().at(-1)).toMatchObject({ text: "Fix 1 failed CI check", ciContext });
  });

  slow("shows at once, and reports the end of its own turn once", async () => {
    openExistingChat();
    await renderRemoteProbe();
    const onTurnEnded = vi.fn();
    let release!: () => void;
    dispatchDelay = new Promise<void>((resolve) => {
      release = resolve;
    });
    receiptRunId = "repair-run";
    await act(async () => {
      remoteOverrides.onSubmit!("shell", "Fix 1 failed CI check", [], { ciContext, onTurnEnded });
    });
    await settle();
    expect(remoteOverrides.session?.blocks.at(-1)).toMatchObject({ role: "user", ciContext });

    expect(onTurnEnded).not.toHaveBeenCalled();
    await act(async () => {
      dispatchDelay = undefined;
      release();
    });
    await vi.waitFor(() => expect(onTurnEnded).toHaveBeenCalledExactlyOnceWith("completed"), {
      timeout: 8_000,
    });
    setHost({ status: "interrupted" });
    await act(async () => notifyRemoteRecovered());
    await settle();
    expect(onTurnEnded).toHaveBeenCalledOnce();
  });

  it("never joins or waits behind a running turn", async () => {
    steerSupported = true;
    openRunningChat();
    await renderRemoteProbe();
    for (const followUpBehavior of ["steer", "queue"] as const)
      await act(async () =>
        expect(
          remoteOverrides.onSubmit!("shell", "Fix CI", [], { ciContext, followUpBehavior }),
        ).toBe(false),
      );
    await settle();
    expect(commands).toHaveLength(0);
    expect(remoteOverrides.session?.queuedMessages ?? []).toHaveLength(0);
    expect(document.body.textContent).toContain("This conversation is busy.");
  });

  it("is not sent to a Host that cannot take it", async () => {
    ciContextSupported = false;
    await renderRemoteProbe();
    await act(async () =>
      expect(remoteOverrides.onSubmit!("shell", "Fix CI", [], { ciContext })).toBe(false),
    );
    expect(commands.some((command) => command.type === "create")).toBe(false);
    expect(document.body.textContent).toContain("Update bycoda");
  });
});

describe("a message that an AI wrote", () => {
  const submitMarked = async (text: string, options: AgentTextOptions = {}) => {
    const marked: AgentTextOptions = { ...options, agentText: true };
    let taken: boolean | void = undefined;
    await act(async () => {
      taken = captureRemoteSessionActions("shell")!.actions.submit(text, [], marked);
    });
    await settle();
    return taken;
  };

  it("keeps its mark, and the owner's next message has none", async () => {
    openExistingChat();
    await renderRemoteProbe();
    expect(await submitMarked("Check the shop")).toBe(true);
    await act(async () => void remoteOverrides.onSubmit!("shell", "The owner's message", []));
    await settle();
    expect(sends()).toMatchObject([
      { text: "Check the shop", agentText: true },
      { text: "The owner's message" },
    ]);
    expect(sends()[1]).not.toHaveProperty("agentText");
  });

  it("never runs a shell, chat or app command", async () => {
    shellSupported = true;
    openExistingChat();
    await renderRemoteProbe();
    expect(await submitMarked("/compact")).toBe(false);
    expect(await submitMarked("/clear")).toBe(false);
    expect(commands).toHaveLength(0);
    expect(await submitMarked("!dir")).toBe(true);
    await vi.waitFor(() => expect(sends()).toMatchObject([{ text: "!dir", agentText: true }]));
    await vi.waitFor(async () => expect(await submitMarked("/task Fix the shop")).toBe(true));
    expect(sends()[1]).toMatchObject({ text: "/task Fix the shop", agentText: true });
    expect(commands.every((command) => command.type === "send")).toBe(true);
    expect(appWork.createSessionTask).not.toHaveBeenCalled();
  });

  it("never joins or waits behind a running turn, and says why", async () => {
    steerSupported = true;
    sharedQueueSupported = true;
    openRunningChat();
    await renderRemoteProbe();
    for (const followUpBehavior of ["steer", "queue"] as const) {
      const onRefused = vi.fn();
      expect(await submitMarked("Check the shop", { followUpBehavior, onRefused })).toBe(false);
      expect(onRefused).toHaveBeenCalledExactlyOnceWith(
        "This conversation is busy. Your message is kept.",
      );
    }
    expect(commands).toHaveLength(0);
    expect(hostQueue.messages).toHaveLength(0);
  });

  it("is never sent, with or without its mark, to a Host that cannot keep it", async () => {
    agentTextSupported = false;
    openExistingChat();
    await renderRemoteProbe();
    const onRefused = vi.fn();
    expect(await submitMarked("Check the shop", { onRefused })).toBe(false);
    expect(onRefused).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("messages written by an AI"),
    );
    expect(commands).toHaveLength(0);
  });

  it("keeps its mark after a refusal, a restart and Try again, and never reaches a composer", async () => {
    hostDrafts.rows = new Map();
    openExistingChat();
    await renderRemoteProbe();
    sendFailure = "Host rejected request: try later";
    const onSendRejected = vi.fn(() => true);
    await submitMarked("Check the shop", { onSendRejected });
    expect(onSendRejected).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(unsentButton("Try again", "Check the shop")).toBeDefined());
    resetUnsentMessagesForTests();
    await reopenPane();
    sendFailure = undefined;
    await vi.waitFor(() =>
      expect(unsentButton("Try again", "Check the shop")?.disabled).toBe(false),
    );
    await act(async () => unsentButton("Try again", "Check the shop")!.click());
    await vi.waitFor(() =>
      expect(sends()).toMatchObject([{ text: "Check the shop", agentText: true }]),
    );
  }, 15_000);

  it("does not send a saved message after a restart to a Host that cannot keep its mark", async () => {
    agentTextSupported = false;
    openExistingChat();
    await admitDurableRemoteCommand(
      projectKey,
      "env",
      {
        type: "send",
        commandId: "saved-agent-text",
        sessionId: "host-session",
        text: "Check the shop",
        agentText: true,
      },
      "shell",
    );
    await renderRemoteProbe();
    await settle();
    expect(sends()).toHaveLength(0);
    expect(outboxFixture.entries.size).toBe(1);
  });

  it("takes the mark from the pane, and says whether the Host keeps it", async () => {
    openExistingChat();
    await renderRemoteProbe();
    expect(remoteOverrides.remoteFeatures.agentText).toBe(true);
    const retry: AgentTextOptions = { agentText: true };
    await act(async () => void remoteOverrides.onSubmit!("shell", "Check the shop", [], retry));
    await settle();
    expect(sends()).toMatchObject([{ text: "Check the shop", agentText: true }]);
  });

  it("says that an older Host cannot keep the mark", async () => {
    agentTextSupported = false;
    openExistingChat();
    await renderRemoteProbe();
    expect(remoteOverrides.remoteFeatures.agentText).toBe(false);
  });

  it("tells its sender that it could not be saved, but keeps the text on screen", async () => {
    hostDrafts.rows = new Map();
    openExistingChat();
    await renderRemoteProbe();
    outboxFixture.failWrites = true;
    const onSendRejected = vi.fn(() => true);
    await submitMarked("Check the shop", { onSendRejected });
    await vi.waitFor(() => expect(onSendRejected).toHaveBeenCalledOnce(), { timeout: 8_000 });
    expect(shownTexts()).toContain("Check the shop");
    expect(commands).toHaveLength(0);
  }, 15_000);

  it("marks a saved draft, also in a new chat", async () => {
    await renderRemoteProbe();
    const { saveDraft } = captureRemoteSessionActions("shell")!.actions;
    await act(async () => void saveDraft("Check the shop", [], { agentText: true }));
    await settle();
    expect(commands.filter((command) => command.type === "draft")).toMatchObject([
      { text: "Check the shop", agentText: true },
    ]);
  });
});

describe("a handoff attached to a message", () => {
  const handoffCard = {
    from: "claude" as const,
    to: "codex" as const,
    brief: "Search works; the shop filters are left.",
    source: { sessionId: "source-chat", blockId: "reply", title: "Shop search" },
  };
  afterEach(() => resetSessionsStore([]));

  it("shows its card and goes out once with the first message", async () => {
    await renderRemoteProbe(true, { ...shell(), handoffCard });
    expect(remoteOverrides.session).toMatchObject({ handoffCard });
    // The app's handler stays in place: the pane does not switch handoff off.
    expect(remoteOverrides).not.toHaveProperty("onHandoff");
    await act(async () =>
      expect(remoteOverrides.onSubmit!("shell", "", [], { handoffCard })).toBe(true),
    );
    await settle();
    expect(sends().filter((send) => "handoffCard" in send)).toHaveLength(1);
    expect(sends().at(-1)).toMatchObject({ text: "", handoffCard });
  });

  it("is kept with the draft when the Host cannot take it", async () => {
    handoffCardSupported = false;
    await renderRemoteProbe();
    await act(async () =>
      expect(remoteOverrides.onSubmit!("shell", "Keep my draft", [], { handoffCard })).toBe(false),
    );
    expect(commands.some((command) => command.type === "send" || command.type === "create")).toBe(
      false,
    );
    expect(document.body.textContent).toContain("Update bycoda");
  });

  it("returns as a copy when the composer takes its message back", async () => {
    openExistingChat();
    resetSessionsStore([shell()]);
    await renderRemoteProbe();
    outboxFixture.failWrites = true;
    const onSendRejected = vi.fn(() => true);
    await act(async () => {
      remoteOverrides.onSubmit!("shell", "Start", [], { handoffCard, onSendRejected });
    });
    await vi.waitFor(() => expect(onSendRejected).toHaveBeenCalled(), { timeout: 8_000 });
    const returned = getSessions().find((session) => session.id === "shell")?.handoffCard;
    expect(returned).toEqual(handoffCard);
    expect(returned).not.toBe(handoffCard);
  });
});

describe("an Inbox item sent with a message", () => {
  const inboxCard: NonNullable<Session["inboxCard"]> = {
    provider: "github",
    kind: "issue",
    identifier: "shop#12",
    title: "Filters",
    url: "https://example.com/shop/issues/12",
    source: "shop",
    labels: [],
    prompt: "Work on this issue",
  };
  beforeEach(() => extendHost(["sessions.inboxCard.v1"]));
  afterEach(() => resetSessionsStore([]));

  it("stays on screen with the message until the Host confirms it", async () => {
    openExistingChat();
    await renderRemoteProbe();
    let release!: () => void;
    dispatchDelay = new Promise<void>((resolve) => {
      release = resolve;
    });
    await act(async () => {
      expect(remoteOverrides.onSubmit!("shell", "Start", [], { inboxCard })).toBe(true);
    });
    await settle();
    expect(remoteOverrides.session?.blocks.at(-1)).toMatchObject({ text: "Start", inboxCard });
    await act(async () => {
      dispatchDelay = undefined;
      release();
    });
    await vi.waitFor(() => expect(sends()).toMatchObject([{ text: "Start", inboxCard }]));
  });

  it("returns as a copy when the composer takes its message back", async () => {
    openExistingChat();
    resetSessionsStore([shell()]);
    await renderRemoteProbe();
    outboxFixture.failWrites = true;
    const onSendRejected = vi.fn(() => true);
    await act(async () => {
      remoteOverrides.onSubmit!("shell", "Start", [], { inboxCard, onSendRejected });
    });
    await vi.waitFor(() => expect(onSendRejected).toHaveBeenCalled(), { timeout: 8_000 });
    const returned = getSessions().find((session) => session.id === "shell")?.inboxCard;
    expect(returned).toEqual(inboxCard);
    expect(returned).not.toBe(inboxCard);
  });
});

describe("a second opinion", () => {
  const secondOpinion = {
    from: "claude" as const,
    to: "codex" as const,
    files: 1,
    source: { sessionId: "source-chat", blockId: "reply", title: "Shop search" },
  };

  it("goes out once with the first message of a new conversation", async () => {
    await renderRemoteProbe();
    // The app's handler stays in place: the pane does not switch second opinions off.
    expect(remoteOverrides).not.toHaveProperty("onSecondOpinion");
    await act(async () =>
      expect(remoteOverrides.onSubmit!("shell", "Review this", [], { secondOpinion })).toBe(true),
    );
    await settle();
    expect(sends().filter((send) => "secondOpinion" in send)).toHaveLength(1);
    expect(sends().at(-1)).toMatchObject({ text: "Review this", secondOpinion });
  });

  it("never joins or waits behind a running turn", async () => {
    steerSupported = true;
    openRunningChat();
    await renderRemoteProbe();
    for (const followUpBehavior of ["steer", "queue"] as const)
      await act(async () =>
        expect(
          remoteOverrides.onSubmit!("shell", "Review this", [], {
            secondOpinion,
            followUpBehavior,
          }),
        ).toBe(false),
      );
    await settle();
    expect(commands).toHaveLength(0);
    expect(remoteOverrides.session?.queuedMessages ?? []).toHaveLength(0);
    expect(document.body.textContent).toContain("This conversation is busy.");
  });

  it("is not sent to a Host that would read it as the owner's words", async () => {
    secondOpinionSupported = false;
    await renderRemoteProbe();
    await act(async () =>
      expect(remoteOverrides.onSubmit!("shell", "Review this", [], { secondOpinion })).toBe(false),
    );
    expect(commands.some((command) => command.type === "create")).toBe(false);
    expect(document.body.textContent).toContain("Update bycoda");
  });

  it("is saved once, without a second notice, when its pane closes during the budget check", async () => {
    const rows = new Map<string, object>();
    hostDrafts.rows = rows;
    await renderRemoteProbe();
    let release: ((value: unknown) => void) | undefined;
    budgetGate.rules = [{ label: "App" }];
    budgetGate.check = () => new Promise((resolve) => (release = resolve));
    // `useSecondOpinion` shows its notice with Retry when this is called.
    const onSendRejected = vi.fn(() => true);
    try {
      await act(async () =>
        expect(
          remoteOverrides.onSubmit!("shell", "Review this", [], { secondOpinion, onSendRejected }),
        ).toBe(true),
      );
      await vi.waitFor(() => expect(release).toBeDefined());
      await act(async () => root.unmount());
      await act(async () => release!({}));
      const saved = () =>
        [...rows.values()].flatMap((row) => (row as { message?: object }).message ?? []);
      await vi.waitFor(() => expect(saved()).toHaveLength(1));
      expect(saved()).toMatchObject([{ text: "Review this", secondOpinion }]);
      // Nor is it in a composer draft, where the quoted text would become the owner's.
      expect(JSON.stringify([...rows.values()]).split("Review this")).toHaveLength(2);
      expect(onSendRejected).not.toHaveBeenCalled();
      expect(commands).toHaveLength(0);
    } finally {
      budgetGate.rules = undefined;
      budgetGate.check = undefined;
      // The shared cleanup unmounts this one.
      root = createRoot(container);
    }
  });

  it("asks the provider the owner picked while the message waited", async () => {
    providers = ["codex", "cursor"];
    catalog = { models: { codex: [gpt], cursor: [cursor] }, errors: {} };
    let release!: (value: unknown) => void;
    const check = vi.fn((_session: Session) => new Promise((resolve) => (release = resolve)));
    saveDraftTarget("shell", {
      harness: "codex",
      model: gpt.id,
      settings: {},
      mode: "supervised",
      chosen: "model",
    });
    await renderRemoteProbe();
    budgetGate.rules = [{ label: "App" }];
    budgetGate.check = check;
    try {
      await act(async () =>
        expect(remoteOverrides.onSubmit!("shell", "Review this", [], { secondOpinion })).toBe(true),
      );
      await vi.waitFor(() => expect(check).toHaveBeenCalledOnce());
      await act(async () => remoteOverrides.onModelChange!("shell", "cursor", cursor.id));
      await act(async () => release({}));
      // The check was for another target, so the new one is checked too.
      await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(2));
      await act(async () => release({}));
      await vi.waitFor(() => expect(sends()).toHaveLength(1));
      expect(commands.find((command) => command.type === "create")).toMatchObject({
        harness: "cursor",
        model: cursor.id,
      });
      expect(sends()[0]).toMatchObject({
        secondOpinion: { ...secondOpinion, to: "cursor", model: cursor.id },
      });
    } finally {
      budgetGate.rules = undefined;
      budgetGate.check = undefined;
    }
  });

  it("asks the other model of the same provider that the owner picked meanwhile", async () => {
    const other: AgentModel = { ...gpt, id: "codex:gpt-other", nativeId: "gpt-other" };
    catalog = { models: { codex: [gpt, other] }, errors: {} };
    const releases: ((value: unknown) => void)[] = [];
    await renderRemoteProbe();
    budgetGate.rules = [{ label: "App" }];
    budgetGate.check = () => new Promise((resolve) => releases.push(resolve));
    try {
      await act(async () => {
        remoteOverrides.onSubmit!("shell", "Review this", [], {
          secondOpinion: { ...secondOpinion, model: gpt.id },
        });
      });
      await vi.waitFor(() => expect(releases).toHaveLength(1));
      await act(async () => remoteOverrides.onModelChange!("shell", "codex", other.id));
      await act(async () => releases[0]!({}));
      await vi.waitFor(() => expect(releases).toHaveLength(2));
      await act(async () => releases[1]!({}));
      await vi.waitFor(() => expect(sends()).toHaveLength(1));
      expect(sends()[0]).toMatchObject({
        secondOpinion: { ...secondOpinion, model: other.id },
      });
    } finally {
      budgetGate.rules = undefined;
      budgetGate.check = undefined;
    }
  });
});

describe("the saved draft a message sends", () => {
  const file = (id: string, over: object = {}) => ({
    id,
    name: `${id}.txt`,
    kind: "file" as const,
    mimeType: "text/plain",
    size: 1,
    ...over,
  });
  const openDraft = async (over: Partial<Block> = {}) => {
    openExistingChat();
    // The Host's preview names its files, without a path or their bytes.
    const draft: Block = {
      id: "saved",
      role: "user",
      text: "Look at the shop",
      draft: true,
      attachments: [file("11111111-1111-4111-8111-111111111111")],
      ...over,
    };
    host = { ...host!, session: { ...host!.session, blocks: [...host!.session.blocks, draft] } };
    await renderRemoteProbe();
    return draft;
  };
  const sentFiles = () =>
    (sends().at(-1) as { attachments?: { id: string }[] }).attachments?.map(({ id }) => id);
  const uploads = () =>
    vi
      .mocked(invoke)
      .mock.calls.filter(([command]) => command === "read_attachment_chunk")
      .map(([, input]) => (input as { path: string }).path);
  const local = file("22222222-2222-4222-8222-222222222222", { path: "C:/fictional/new.txt" });

  it.each([
    { sameMachine: true, directory: true },
    { sameMachine: false, directory: true },
    { sameMachine: true, directory: false },
  ])(
    "keeps paths local (local=$sameMachine, directory=$directory)",
    async ({ sameMachine, directory }) => {
      const original = { name: machine.name, endpoint: machine.endpoint };
      try {
        if (sameMachine)
          Object.assign(machine, {
            name: "This computer (local sync)",
            endpoint: "http://127.0.0.1:3776",
          });
        openExistingChat();
        await renderRemoteProbe();
        const path = directory ? "/Users/me/poems" : "/Users/me/poems.docx";
        const reference = directory
          ? file("folder", { path, mimeType: "inode/directory" })
          : file("document", {
              path,
              name: "poems.docx",
              mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              size: 21 * 1024 * 1024,
            });
        await act(async () => {
          expect(remoteOverrides.onSubmit!("shell", "Read this", [reference])).toBe(sameMachine);
        });
        if (sameMachine) {
          await vi.waitFor(() =>
            expect(sends()).toMatchObject([{ text: expect.stringContaining(path) }]),
          );
          expect(sentFiles() ?? []).toEqual([]);
        } else expect(sends()).toEqual([]);
        expect(uploads()).toEqual([]);
      } finally {
        Object.assign(machine, original);
      }
    },
  );

  it.each(["kept", "added", "removed", "replaced"] as const)(
    "goes out with the files of the message box: %s",
    async (how) => {
      const draft = await openDraft();
      const kept = draft.attachments!;
      const files: NonNullable<Block["attachments"]> = {
        kept,
        added: [...kept, local],
        removed: [],
        replaced: [local],
      }[how];
      await act(async () =>
        expect(
          remoteOverrides.onSubmit!("shell", "Look now", files, { draftBlockId: "saved" }),
        ).toBe(true),
      );
      await vi.waitFor(() => expect(sends()).toMatchObject([{ draftBlockId: "saved" }]));
      expect(sentFiles()).toEqual(files.map(({ id }) => id));
      // Only a new file is read. The Host has the others.
      expect(uploads().filter((path) => !path)).toEqual([]);
      expect(uploads()).toEqual(files.includes(local) ? ["C:/fictional/new.txt"] : []);
    },
  );

  it("stays when the message has a card, which goes out with that message", async () => {
    await openDraft();
    const card = { id: "note-a", slug: "review", title: "Review", body: "Check the shop" };
    await act(async () =>
      expect(
        remoteOverrides.onSubmit!("shell", "With a note", [], {
          draftBlockId: "saved",
          noteCard: card,
        }),
      ).toBe(true),
    );
    await vi.waitFor(() => expect(sends()).toMatchObject([{ noteCard: card }]));
    expect(sends()[0]).not.toHaveProperty("draftBlockId");
    await vi.waitFor(() =>
      expect(host!.session.blocks.filter((block) => block.draft)).toMatchObject([{ id: "saved" }]),
    );
  });

  it("leaves an agent's draft sent from its card as the Host has it", async () => {
    await openDraft({ agentText: true });
    await act(async () =>
      expect(
        remoteOverrides.onSubmit!("shell", "Look at the shop", [], { draftBlockId: "saved" }),
      ).toBe(true),
    );
    await vi.waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]).not.toHaveProperty("attachments");
  });

  it("is not confirmed while only this pane has it", async () => {
    openExistingChat();
    await renderRemoteProbe();
    expect(remoteOverrides.draftUnconfirmed).toBe(false);
    let release!: () => void;
    dispatchDelay = new Promise<void>((resolve) => {
      release = resolve;
    });
    await act(async () => void remoteOverrides.onSaveDraft!("shell", "Later", []));
    expect(remoteOverrides.draftUnconfirmed).toBe(true);
    await act(async () => release());
    await settle();
    expect(remoteOverrides.draftUnconfirmed).toBe(false);
    expect(remoteOverrides.session?.blocks.filter((block) => block.draft)).toHaveLength(1);
  });
});

describe("a note attached to a message", () => {
  const noteCard = { id: "note-a", slug: "review", title: "Review", body: "Check the totals" };
  const sentNote = () => sends().at(-1);
  afterEach(() => resetSessionsStore([]));

  it("shows what the app attached to a new conversation", async () => {
    const inboxCard = { title: "Filters", prompt: "Work on this issue" } as Session["inboxCard"];
    const linkedWorkItemUpdateCard = { updatedAt: 1 } as Session["linkedWorkItemUpdateCard"];
    await renderRemoteProbe(true, {
      ...shell(),
      noteCard,
      inboxCard,
      composerSeed: "> quoted text",
      linkedWorkItemUpdateCard,
    });
    expect(remoteOverrides.session).toMatchObject({
      noteCard,
      inboxCard,
      composerSeed: "> quoted text",
      linkedWorkItemUpdateCard,
    });
  });

  it("goes out as the first message without text, and only with that message", async () => {
    await renderRemoteProbe();
    await act(async () =>
      expect(remoteOverrides.onSubmit!("shell", "", [], { noteCard })).toBe(true),
    );
    await settle();
    expect(sentNote()).toMatchObject({ text: "", noteCard });
  });

  it("is not added to a message that does not carry it", async () => {
    openExistingChat();
    await renderRemoteProbe(true, { ...shell(), noteCard });
    await act(async () =>
      expect(remoteOverrides.onSubmit!("shell", "Continue", [], { noteCard: undefined })).toBe(
        true,
      ),
    );
    await settle();
    expect(sentNote()).toMatchObject({ text: "Continue" });
    expect(sentNote()).not.toHaveProperty("noteCard");
  });

  it("is kept with the draft when the Host cannot take it", async () => {
    noteContextSupported = false;
    await renderRemoteProbe();
    await act(async () =>
      expect(remoteOverrides.onSubmit!("shell", "Keep my draft", [], { noteCard })).toBe(false),
    );
    expect(commands.some((command) => command.type === "send" || command.type === "create")).toBe(
      false,
    );
    expect(document.body.textContent).toContain("Update bycoda");
  });

  it("returns to the conversation when the composer takes its message back", async () => {
    openExistingChat();
    resetSessionsStore([shell()]);
    await renderRemoteProbe();
    outboxFixture.failWrites = true;
    const onSendRejected = vi.fn(() => true);
    await act(async () =>
      expect(
        remoteOverrides.onSubmit!("shell", "Look at this", [], { noteCard, onSendRejected }),
      ).toBe(true),
    );
    await settle();
    outboxFixture.failWrites = false;
    expect(sends()).toHaveLength(0);
    expect(onSendRejected).toHaveBeenCalledOnce();
    const returned = getSessions().find((session) => session.id === "shell")?.noteCard;
    expect(returned).toEqual(noteCard);
    // A new object: the composer remembers the one it already handed over.
    expect(returned).not.toBe(noteCard);
  });

  slow("stays with a refused message and goes out again with Try again", async () => {
    hostDrafts.rows = new Map();
    openExistingChat();
    await renderRemoteProbe();
    sendFailure = "Host rejected request: try later";
    await act(async () =>
      expect(remoteOverrides.onSubmit!("shell", "Look at this", [], { noteCard })).toBe(true),
    );
    await settle();
    expect(remoteOverrides.session?.blocks.at(-1)).toMatchObject({
      text: "Look at this",
      noteCard: { id: "note-a", slug: "review", title: "Review" },
    });
    expect(remoteOverrides.session?.blocks.at(-1)?.noteCard).not.toHaveProperty("body");
    sendFailure = undefined;
    const retry = () => unsentButton("Try again", "Look at this");
    await vi.waitFor(() => expect(retry()?.disabled).toBe(false));
    await act(async () => retry()!.click());
    await vi.waitFor(() => expect(sentNote()).toMatchObject({ text: "Look at this", noteCard }));
  });

  it("stays unsent with its card when the chat has another note by then", async () => {
    openExistingChat();
    await renderRemoteProbe();
    const newer = { ...noteCard, id: "note-b" };
    outboxFixture.failWrites = true;
    const onSendRejected = vi.fn(() => true);
    // The upload is still running when the other note arrives.
    let release!: () => void;
    attachmentReadDelay = new Promise<void>((resolve) => {
      release = resolve;
    });
    await act(async () => {
      remoteOverrides.onSubmit!(
        "shell",
        "Look at this",
        [
          {
            id: "note-file",
            name: "note.txt",
            kind: "file",
            mimeType: "text/plain",
            size: 1,
            path: "C:/fictional/note.txt",
          },
        ],
        { noteCard, onSendRejected },
      );
    });
    await renderRemoteProbe(true, { ...shell(), noteCard: newer });
    await act(async () => release());
    await vi.waitFor(() => expect(unsentButton("Try again", "Look at this")).toBeDefined(), {
      timeout: 8_000,
    });
    outboxFixture.failWrites = false;
    expect(onSendRejected).not.toHaveBeenCalled();
    expect(JSON.stringify([...hostDrafts.rows!.values()])).toContain("note-a");
    expect(remoteOverrides.session?.noteCard).toEqual(newer);
  }, 15_000);

  it("goes to the unsent list, not to the draft, when its pane closes during a check", async () => {
    openExistingChat();
    await renderRemoteProbe();
    let release: ((value: unknown) => void) | undefined;
    budgetGate.rules = [{ label: "App" }];
    budgetGate.check = () => new Promise((resolve) => (release = resolve));
    try {
      await act(async () => {
        remoteOverrides.onSubmit!("shell", "Look at this", [], { noteCard });
      });
      await vi.waitFor(() => expect(release).toBeDefined());
      await act(async () => root.unmount());
      await act(async () => release!({}));
      await vi.waitFor(() =>
        expect(JSON.stringify([...hostDrafts.rows!.values()])).toContain("note-a"),
      );
      expect(sends()).toHaveLength(0);
    } finally {
      budgetGate.rules = undefined;
      budgetGate.check = undefined;
      root = createRoot(container);
    }
  });

  slow(
    "waits in the queue instead of joining the running turn, and goes out after it",
    async () => {
      steerSupported = true;
      openRunningChat();
      await renderRemoteProbe();
      await act(async () =>
        expect(
          remoteOverrides.onSubmit!("shell", "", [], { noteCard, followUpBehavior: "steer" }),
        ).toBe(true),
      );
      await settle();
      expect(commands).toHaveLength(0);
      const [row] = remoteOverrides.session!.queuedMessages!;
      expect(row).toMatchObject({ text: "", noteCard });

      // Steer cannot put the note into the running turn: it says why and leaves the row alone.
      let outcome: unknown;
      await act(async () => {
        outcome = await remoteOverrides.onSteerQueuedMessage!("shell", row.id);
      });
      expect(outcome).toMatchObject({ kind: "waiting", message: expect.stringContaining("note") });
      expect(commands).toHaveLength(0);

      endTurn();
      await vi.waitFor(() => expect(sentNote()).toMatchObject({ text: "", noteCard }), {
        timeout: 8_000,
      });
    },
  );
});

slow("steers an implicit remote follow-up despite the retired queue preference", async () => {
  localStorage.setItem("bycoda.followUpBehavior", "queue");
  steerSupported = true;
  openRunningChat();
  await renderRemoteProbe();
  await act(async () => {
    expect(remoteOverrides.onSubmit!("shell", "Please change direction", [])).toBe(true);
  });
  await settle();
  expect(commands.filter((command) => command.type === "steer")).toHaveLength(1);
  expect(queueWrites).toEqual([]);
});

slow("redirects a running host turn when steering is supported", async () => {
  steerSupported = true;
  openRunningChat();
  await render();
  await whenStopShown();
  await type("Please change direction");
  await act(async () => byLabel("Steer")!.click());
  await settle();
  expect(commands.filter((command) => command.type === "steer")).toHaveLength(1);
  expect(commands.find((command) => command.type === "steer")).toMatchObject({
    text: "Please change direction",
    sessionId: "host-session",
    runId: host!.runId,
  });
  expect(sends()).toHaveLength(0);
  expect(queueCard()).toBeNull();
});

/** The text of the transcript messages (a delivered steer shows here, never twice). */
const transcriptTexts = () =>
  (remoteOverrides.session?.blocks ?? []).filter((block) => block.role === "user" && !block.draft);

/** A steer sent while the turn is starting or thinking: the Host parks it, the app shows it queued. */
const steerEarly = async (text: string) => {
  const rejected = vi.fn(() => true);
  await act(async () => {
    expect(
      remoteOverrides.onSubmit!("shell", text, [], {
        followUpBehavior: "steer",
        onSendRejected: rejected,
      }),
    ).toBe(true);
  });
  return rejected;
};

it("keeps a steer sent while the turn starts as one queued row until the Host delivers it", async () => {
  sharedQueueSupported = true;
  steerSupported = true;
  openRunningChat();
  await renderRemoteProbe();
  const rejected = await steerEarly("Redirect early");
  // The receipt only says the Host holds the message: it shows as one queued row right away.
  await vi.waitFor(() =>
    expect(remoteOverrides.session?.queuedMessages?.map((row) => row.text)).toEqual([
      "Redirect early",
    ]),
  );
  const rowId = remoteOverrides.session!.queuedMessages![0].id;
  expect(remoteOverrides.session?.queuedSteerIds).toEqual([rowId]);
  expect(transcriptTexts().map((block) => block.text)).not.toContain("Redirect early");
  // Nothing sends it from here, and it never goes back to the composer.
  await settle();
  expect(sends()).toHaveLength(0);
  expect(rejected).not.toHaveBeenCalled();
  expect(remoteOverrides.session?.queuedMessages?.map((row) => row.id)).toEqual([rowId]);
  // The Host steers the turn: the row leaves and the message joins the transcript exactly once.
  deliverSteer(rowId);
  await act(async () => notifyRemoteRecovered("env"));
  await vi.waitFor(() =>
    expect(transcriptTexts().filter((block) => block.text === "Redirect early")).toHaveLength(1),
  );
  await vi.waitFor(() => expect(remoteOverrides.session?.queuedMessages ?? []).toHaveLength(0));
  expect(remoteOverrides.session?.queuedSteerIds ?? []).toHaveLength(0);
  expect(sends()).toHaveLength(0);
  expect(rejected).not.toHaveBeenCalled();
});

it("drops a queued row when the Host starts it without the app seeing the chat idle", async () => {
  const advance = startPollingClock();
  sharedQueueSupported = true;
  openRunningChat();
  const rowId = "next-row";
  hostQueue = {
    messages: [
      { id: rowId, text: "Queued follow-up", attachments: [], authorityGeneration: undefined },
    ],
    status: "active",
    revision: 1,
  };
  await renderRemoteProbe();
  expect(remoteOverrides.session?.queuedMessages?.map((row) => row.id)).toEqual([rowId]);
  // Opening the chat reads the queue and, as a message waits, once more 4 s later. After that only
  // the new run can bring a read before the 15 s safety pass.
  await advance(4_500);
  // The Host ends run-1 and starts the queued row as run-2 at once: the chat stays "running", and the
  // transcript block carries the Host's drain command id, not the row id.
  hostQueue = { ...hostQueue, messages: [], revision: hostQueue.revision + 1 };
  host = {
    ...host!,
    status: "running",
    runId: "run-2",
    revision: host!.revision + 1,
    session: {
      ...host!.session,
      blocks: [
        ...host!.session.blocks,
        {
          id: `queue-drain:${host!.session.id}:${rowId}`,
          role: "user",
          text: "Queued follow-up",
        },
      ],
    },
  };
  await advance(4_000);
  expect(transcriptTexts().map((block) => block.text)).toContain("Queued follow-up");
  // The started message must not also wait in the queue.
  await advance(5_000);
  expect(remoteOverrides.session?.queuedMessages ?? []).toHaveLength(0);
});

it("shows a steer once while the Host writes it, then once as the delivered message", async () => {
  sharedQueueSupported = true;
  steerSupported = true;
  openRunningChat();
  await renderRemoteProbe();
  await steerEarly("Being written");
  await vi.waitFor(() => expect(remoteOverrides.session?.queuedMessages).toHaveLength(1));
  const rowId = remoteOverrides.session!.queuedMessages![0].id;
  // The Host saved the transcript block (pending, then uncertain) while the row still exists: the
  // message shows in the chat while it is sent, and as the queue row once that is in doubt.
  for (const followUpDelivery of ["pending", "uncertain"] as const) {
    host = {
      ...host!,
      revision: host!.revision + 1,
      session: {
        ...host!.session,
        blocks: [
          ...host!.session.blocks.filter((block) => block.id !== rowId),
          { id: rowId, role: "user", text: "Being written", draft: true, followUpDelivery },
        ],
      },
    };
    await act(async () => notifyRemoteRecovered("env"));
    await settle();
    const shown = [
      ...(remoteOverrides.session?.queuedMessages ?? []),
      ...(remoteOverrides.session?.blocks ?? []).filter(
        (block) => block.role === "user" && block.id === rowId,
      ),
    ];
    expect(shown.map((entry) => entry.id)).toEqual([rowId]);
    expect(remoteOverrides.session?.queuedMessages ?? []).toHaveLength(
      followUpDelivery === "pending" ? 0 : 1,
    );
  }
  deliverSteer(rowId);
  host = {
    ...host!,
    session: { ...host!.session, blocks: host!.session.blocks.filter((b) => !b.draft) },
  };
  await act(async () => notifyRemoteRecovered("env"));
  await vi.waitFor(() =>
    expect(transcriptTexts().filter((block) => block.text === "Being written")).toHaveLength(1),
  );
  expect(remoteOverrides.session?.queuedMessages ?? []).toHaveLength(0);
});

it("releases a waiting steer to the queue as an ordinary row when the turn ends first", async () => {
  sharedQueueSupported = true;
  steerSupported = true;
  openRunningChat();
  await renderRemoteProbe();
  const rejected = await steerEarly("Runs next");
  await vi.waitFor(() => expect(remoteOverrides.session?.queuedMessages).toHaveLength(1));
  const rowId = remoteOverrides.session!.queuedMessages![0].id;
  // The Host clears the mark with the turn's settle save; the row keeps its place and its id.
  endTurnBeforeSteer();
  await act(async () => notifyRemoteRecovered("env"));
  await vi.waitFor(() => expect(remoteOverrides.session?.queuedSteerIds ?? []).toHaveLength(0));
  expect(remoteOverrides.session?.queuedMessages?.map((row) => row.id)).toEqual([rowId]);
  // Whoever drains it sends it once; this window is not the drainer, so it never steers or sends it.
  await settle();
  expect(commands.filter((command) => command.type === "steer")).toHaveLength(1);
  expect(sends()).toHaveLength(0);
  expect(rejected).not.toHaveBeenCalled();
});

it("queues a steer whose turn ended before the Host got it, and never hands the text back", async () => {
  sharedQueueSupported = true;
  steerSupported = true;
  openRunningChat();
  await renderRemoteProbe();
  // The turn ends on the Host before this window hears about it.
  endTurnBeforeSteer();
  const rejected = await steerEarly("Lost the race");
  await vi.waitFor(() =>
    expect(remoteOverrides.session?.queuedMessages?.map((row) => row.text)).toEqual([
      "Lost the race",
    ]),
  );
  expect(remoteOverrides.session?.queuedSteerIds ?? []).toHaveLength(0);
  expect(commands.filter((command) => command.type === "steer")).toHaveLength(1);
  expect(rejected).not.toHaveBeenCalled();
});

it("keeps a waiting steer's row editable and removable, and never offers to send it", async () => {
  sharedQueueSupported = true;
  steerSupported = true;
  openRunningChat();
  await renderRemoteProbe();
  await steerEarly("Original wording");
  await vi.waitFor(() => expect(remoteOverrides.session?.queuedMessages).toHaveLength(1));
  const rowId = remoteOverrides.session!.queuedMessages![0].id;
  await act(async () => {
    expect(remoteOverrides.onEditQueuedMessage!("shell", rowId, "New wording", [])).not.toBe(false);
  });
  await vi.waitFor(() =>
    expect(remoteOverrides.session?.queuedMessages?.map((row) => row.text)).toEqual([
      "New wording",
    ]),
  );
  expect(hostQueue.steerWhenReady).toEqual({ [rowId]: "run-1" });
  await act(async () => {
    expect(remoteOverrides.onDeleteQueuedMessage!("shell", rowId)).not.toBe(false);
  });
  await vi.waitFor(() => expect(remoteOverrides.session?.queuedMessages ?? []).toHaveLength(0));
  expect(sends()).toHaveLength(0);
});

it("keeps the draft when the Host refuses the steer, with no queued copy", async () => {
  sharedQueueSupported = true;
  steerSupported = true;
  steerFailure = "Host rejected request: This turn was stopped";
  openRunningChat();
  await renderRemoteProbe();
  const rejected = await steerEarly("Refused for real");
  await vi.waitFor(() => expect(rejected).toHaveBeenCalledTimes(1));
  expect(hostQueue.messages).toHaveLength(0);
  expect(remoteOverrides.session?.queuedMessages ?? []).toHaveLength(0);
  expect(commands.filter((command) => command.type === "steer")).toHaveLength(0);
});

const shownTexts = () => transcriptTexts().map((block) => block.text);
/** The notice's button for one unsent message. */
const unsentButton = (label: string, text: string) =>
  [...document.body.querySelectorAll("button")].find(
    (button) => button.textContent === label && button.getAttribute("aria-description") === text,
  );
const reopenPane = async () => {
  await act(async () => root.unmount());
  root = createRoot(container);
  await renderRemoteProbe();
};
/** Steers while the composer already holds newer text, so it cannot take the message back. */
const steerOverNewerText = async (text: string) => {
  const rejected = vi.fn(() => false);
  await vi.waitFor(async () => {
    let taken = false;
    await act(async () => {
      taken = remoteOverrides.onSubmit!("shell", text, [], {
        followUpBehavior: "steer",
        onSendRejected: rejected,
      }) as boolean;
    });
    expect(taken).toBe(true);
  });
  return rejected;
};

it("keeps every steer of a burst the Host refuses, each with its reason, and sends each once", async () => {
  hostDrafts.rows = new Map();
  sharedQueueSupported = true;
  steerSupported = true;
  openRunningChat();
  await renderRemoteProbe();
  const texts = ["Refused one", "Refused two", "Refused three"];
  const shown = () => shownTexts().filter((text) => texts.includes(text));
  for (const [index, text] of texts.entries()) {
    steerFailure = `Host rejected request: Reason ${index + 1}`;
    const rejected = await steerOverNewerText(text);
    await vi.waitFor(() => expect(rejected).toHaveBeenCalledTimes(1));
    await settle();
  }
  expect(shown()).toEqual(texts);
  for (const index of texts.keys())
    expect(document.body.textContent).toContain(`Reason ${index + 1}`);
  // They are saved: a closed pane and a restarted app both bring them back.
  resetUnsentMessagesForTests();
  await reopenPane();
  await vi.waitFor(() => expect(shown()).toEqual(texts));
  steerFailure = undefined;
  for (const text of texts) {
    await vi.waitFor(() => expect(unsentButton("Try again", text)?.disabled).toBe(false));
    await act(async () => unsentButton("Try again", text)!.click());
    await vi.waitFor(() => expect(unsentButton("Try again", text)).toBeUndefined());
    await settle();
  }
  expect(commands.flatMap((command) => (command.type === "steer" ? [command.text] : []))).toEqual(
    texts,
  );
  expect(sends()).toHaveLength(0);
  expect(hostDrafts.rows.size).toBe(0);
}, 30_000);

it("holds a steer whose outcome is unknown when the outbox cannot be read afterwards", async () => {
  hostDrafts.rows = new Map();
  sharedQueueSupported = true;
  steerSupported = true;
  openRunningChat();
  await renderRemoteProbe();
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const request = input as { method?: string; params?: HostCommand } | undefined;
    if (request?.method === "commands.dispatch" && request.params?.type === "steer") {
      outboxFixture.unavailable = true;
      throw new Error("The host did not confirm the request");
    }
    return original(command, input);
  });
  const rejected = await steerOverNewerText("Maybe delivered");
  await vi.waitFor(() => expect(outboxFixture.unavailable).toBe(true));
  await settle();
  expect(rejected).not.toHaveBeenCalled();
  expect(unsentButton("Try again", "Maybe delivered")).toBeUndefined();
  expect(hostDrafts.rows.size).toBe(0);
  expect(outboxFixture.entries.size).toBe(1);
});

it("brings back a saved message with its reason when the Host refuses it after a restart", async () => {
  hostDrafts.rows = new Map();
  commandStatusSupported = true;
  openExistingChat();
  localStorage.removeItem("bycoda.remote-tabs.v2");
  const create: HostCommand = {
    type: "create",
    commandId: "saved-create",
    projectId: "project",
    harness: "codex",
    model: gpt.id,
    runtimeMode: "supervised",
  };
  await admitDurableRemoteCommand(projectKey, "env", create, "shell", {
    type: "send",
    commandId: "saved-send",
    sessionId: "",
    text: "Check the shop totals",
  });
  sendFailure = "Host rejected request: The account was removed";
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const request = input as { method?: string; params?: { commandId?: string } } | undefined;
    if (request?.method === "commands.status" && request.params?.commandId === "saved-create")
      return { commandId: "saved-create", sessionId: "host-session", revision: 1 };
    return original(command, input);
  });
  await renderRemoteProbe();
  await vi.waitFor(() => expect(shownTexts()).toContain("Check the shop totals"), {
    timeout: 8_000,
  });
  expect(document.body.textContent).toContain("The account was removed");
  expect(JSON.stringify([...hostDrafts.rows])).toContain("Check the shop totals");
  expect(outboxFixture.entries.size).toBe(0);
  expect(sends()).toHaveLength(0);
}, 15_000);

it("keeps a message stopped during its budget check, and a later send does not replace it", async () => {
  hostDrafts.rows = new Map();
  openExistingChat();
  await renderRemoteProbe();
  let release!: (value: unknown) => void;
  budgetGate.rules = [{ label: "App" }];
  budgetGate.check = () => new Promise((resolve) => (release = resolve));
  try {
    await act(async () => {
      expect(remoteOverrides.onSubmit!("shell", "Stopped in the check", [])).toBe(true);
    });
    await vi.waitFor(() => expect(release).toBeDefined());
    await act(async () => remoteOverrides.onStop!("shell"));
    budgetGate.rules = [];
    await act(async () => release!({}));
    await settle();
    expect(shownTexts().filter((text) => text === "Stopped in the check")).toHaveLength(1);
    expect(document.body.textContent).toContain(
      "The turn was stopped before this message was sent.",
    );
    await act(async () => {
      expect(remoteOverrides.onSubmit!("shell", "Newer message", [])).toBe(true);
    });
    await settle();
    expect(sentTexts()).toEqual(["Newer message"]);
    expect(shownTexts()).toContain("Stopped in the check");
    await vi.waitFor(() =>
      expect(unsentButton("Delete message", "Stopped in the check")).toBeDefined(),
    );
    await act(async () => unsentButton("Delete message", "Stopped in the check")!.click());
    await settle();
    expect(shownTexts()).not.toContain("Stopped in the check");
    await vi.waitFor(() => expect(hostDrafts.rows!.size).toBe(0));
  } finally {
    budgetGate.rules = undefined;
    budgetGate.check = undefined;
  }
});

it("retries a steer whose reply was lost under the same id and finds one row, not two", async () => {
  sharedQueueSupported = true;
  steerSupported = true;
  commandStatusSupported = true;
  // The Host stored the steer, but the reply never arrived.
  steerFailure = "The host did not confirm the request";
  openRunningChat();
  await renderRemoteProbe();
  const rejected = await steerEarly("Reply lost");
  await vi.waitFor(async () =>
    expect(
      (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
    ).toMatchObject({ type: "steer", text: "Reply lost" }),
  );
  const held = (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell"))
    .command!;
  expect(rejected).not.toHaveBeenCalled();
  expect(remoteOverrides.session?.queuedMessages ?? []).toHaveLength(0);
  // The Host did accept it: asking for the receipt settles the same command.
  steerFailure = undefined;
  hostQueue = {
    ...hostQueue,
    messages: [{ id: held.commandId, text: "Reply lost", attachments: [] }],
    steerWhenReady: { [held.commandId]: "run-1" },
    revision: hostQueue.revision + 1,
  };
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const request = input as { method?: string; params?: { commandId?: string } };
    if (request?.method === "commands.status")
      return {
        commandId: held.commandId,
        sessionId: "host-session",
        revision: 1,
      };
    return original(command, input);
  });
  await act(async () => notifyRemoteRecovered("env"));
  await vi.waitFor(
    async () =>
      expect(
        (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
      ).toBeFalsy(),
    { timeout: 12_000 },
  );
  await vi.waitFor(
    () =>
      expect(remoteOverrides.session?.queuedMessages?.map((row) => row.id)).toEqual([
        held.commandId,
      ]),
    { timeout: 12_000 },
  );
  expect(
    commands.filter((command) => command.type === "steer" && command.commandId !== held.commandId),
  ).toHaveLength(0);
  expect(rejected).not.toHaveBeenCalled();
}, 30_000);

it("shows an uncertain delivery as one held queued row, not again in the transcript", async () => {
  sharedQueueSupported = true;
  steerSupported = true;
  openRunningChat();
  await renderRemoteProbe();
  await steerEarly("Maybe sent");
  await vi.waitFor(() => expect(remoteOverrides.session?.queuedMessages).toHaveLength(1));
  const rowId = remoteOverrides.session!.queuedMessages![0].id;
  hostQueue = {
    ...hostQueue,
    messages: hostQueue.messages.map((row) => ({ ...row, deliveryUnknown: true })),
    steerWhenReady: undefined,
    status: "paused",
    revision: hostQueue.revision + 1,
  };
  host = {
    ...host!,
    revision: host!.revision + 1,
    session: {
      ...host!.session,
      blocks: [
        ...host!.session.blocks,
        { id: rowId, role: "user", text: "Maybe sent", draft: true, followUpDelivery: "uncertain" },
      ],
    },
  };
  await act(async () => notifyRemoteRecovered("env"));
  await settle();
  expect(remoteOverrides.session?.queuedMessages?.map((row) => row.id)).toEqual([rowId]);
  expect(remoteOverrides.session?.blocks.filter((block) => block.id === rowId)).toHaveLength(0);
  expect(sends()).toHaveLength(0);
});

it("steers an existing queued row through the Host and keeps it queued until delivery", async () => {
  sharedQueueSupported = true;
  steerSupported = true;
  hostQueue = {
    messages: [{ id: "later", text: "Do this now", attachments: [] }],
    revision: 2,
    status: "active",
  };
  openRunningChat();
  await renderRemoteProbe();
  await vi.waitFor(() => expect(remoteOverrides.session?.queuedMessages).toHaveLength(1));
  await act(async () => {
    await remoteOverrides.onSteerQueuedMessage!("shell", "later");
  });
  const steer = commands.find((command) => command.type === "steer");
  expect(steer).toMatchObject({
    type: "steer",
    runId: "run-1",
    text: "Do this now",
    queued: expect.objectContaining({ id: "later" }),
  });
  await vi.waitFor(() => expect(remoteOverrides.session?.queuedSteerIds).toEqual(["later"]));
  expect(remoteOverrides.session?.queuedMessages?.map((row) => row.id)).toEqual(["later"]);
  expect(sends()).toHaveLength(0);
  // A paused queue would keep the row from running next when the turn ends before the steer.
  expect(hostQueue?.status).toBe("active");
  deliverSteer("later");
  await act(async () => notifyRemoteRecovered("env"));
  await vi.waitFor(() => expect(remoteOverrides.session?.queuedMessages ?? []).toHaveLength(0));
  expect(transcriptTexts().filter((block) => block.text === "Do this now")).toHaveLength(1);
});

it.each(["active", "paused"] as const)(
  "never stops the turn when Steer is pressed on a queued row for another model (%s queue)",
  async (status) => {
    sharedQueueSupported = true;
    steerSupported = true;
    const otherModel = { harness: "codex" as const, model: "another-model", modelSettings: {} };
    hostQueue = {
      messages: [
        { id: "first", text: "First", attachments: [] },
        { id: "other", text: "Other model", attachments: [], modelTarget: otherModel },
        { id: "last", text: "Last", attachments: [] },
      ],
      revision: 2,
      status,
    };
    openRunningChat();
    await renderRemoteProbe();
    await vi.waitFor(() => expect(remoteOverrides.session?.queuedMessages).toHaveLength(3));
    // Pressed twice: the row only waits. Nothing is stopped, steered or sent, and no row moves.
    for (let press = 0; press < 2; press++)
      await act(async () => {
        expect(await remoteOverrides.onSteerQueuedMessage!("shell", "other")).toMatchObject({
          kind: "waiting",
          message: expect.stringContaining("waits for the turn to end"),
        });
      });
    await settle();
    expect(cancels()).toHaveLength(0);
    expect(commands.filter((command) => command.type === "steer")).toHaveLength(0);
    expect(sends()).toHaveLength(0);
    expect(remoteOverrides.session?.queuedMessages?.map((row) => row.id)).toEqual([
      "first",
      "other",
      "last",
    ]);
    expect(remoteOverrides.session?.queuedMessages?.[1].modelTarget).toEqual(otherModel);
    expect(hostQueue?.status).toBe(status);
    // The turn ends: a paused queue still starts nothing by itself.
    if (status === "paused") {
      endTurn();
      await settle();
      expect(sends()).toHaveLength(0);
      expect(remoteOverrides.session?.queuedMessages).toHaveLength(3);
    }
  },
);

it("queues a send the host refuses with LEASE_HELD while the desktop runs a turn: not paused, no error, no failed message", async () => {
  // Only a queue the Host keeps can confirm that it has the message.
  sharedQueueSupported = true;
  sendFailure =
    "Host rejected request: LEASE_HELD: This session is running in bycoda on that computer. Wait for it to finish.";
  openExistingChat({ status: "idle" });
  await renderRemoteProbe();
  await act(async () => {
    expect(remoteOverrides.onSubmit!("shell", "Typed while the desktop was busy", [])).toBe(true);
  });
  await settle();
  expect(remoteOverrides.session?.queuedMessages?.map((row) => row.text)).toEqual([
    "Typed while the desktop was busy",
  ]);
  expect(remoteOverrides.session?.queueStatus).not.toBe("paused");
  expect(document.body.textContent).not.toContain("LEASE_HELD");
  expect(document.body.textContent).not.toContain("Try again");
  // It is offered again only after a wait, not in a loop against the host.
  const attempts = commands.length;
  await settle();
  expect(commands.length).toBe(attempts);
  // The desktop's turn is visible, then ends. The Host has the message as one row and sends it
  // itself (queue-drainer.test.ts): this window never sends it a second time.
  sendFailure = undefined;
  setHost({ status: "running", runId: "run-9", busy: true });
  await settle();
  expect(sends()).toHaveLength(0);
  endTurn();
  await settle();
  expect(hostQueue.messages.map((row) => row.text)).toEqual(["Typed while the desktop was busy"]);
  expect(hostQueue.status).not.toBe("paused");
  expect(sends()).toHaveLength(0);
  expect(hostDrafts.rows!.size).toBe(0);
  expect(outboxFixture.entries.size).toBe(0);
}, 30_000);

slow("starts a new conversation with Try again after the Host refused to create it", async () => {
  hostDrafts.rows = new Map();
  const creates = () =>
    vi
      .mocked(invoke)
      .mock.calls.map(([, input]) => input as { method?: string; params?: HostCommand } | undefined)
      .filter((input) => input?.method === "commands.dispatch" && input.params?.type === "create")
      .map((input) => input!.params as Extract<HostCommand, { type: "create" }>);
  createFailure = "Host rejected request: try later";
  await renderRemoteProbe();
  await act(async () => expect(remoteOverrides.onSubmit!("shell", "First", [])).toBe(true));
  await settle();
  expect(remoteOverrides.session).toMatchObject({ busy: false });
  expect(remoteOverrides.session?.blocks.at(-1)?.text).toBe("First");
  createFailure = undefined;
  const retry = () => unsentButton("Try again", "First");
  await vi.waitFor(() => expect(retry()?.disabled).toBe(false));
  await act(async () => retry()!.click());
  await vi.waitFor(() => expect(sentTexts()).toEqual(["First"]));
  const [refused, created] = creates();
  // The settled request is not repeated; the conversation it reserved is the same one.
  expect(created.commandId).not.toBe(refused.commandId);
  expect(created.sessionId).toBe(refused.sessionId);
});

slow(
  "keeps the first message when Stop comes during the create on a Host without firstTurn",
  async () => {
    hostDrafts.rows = new Map();
    const original = vi.mocked(invoke).getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let createStarted = false;
    vi.mocked(invoke).mockImplementation(async (command, input) => {
      const request = input as { method?: string; params?: HostCommand } | undefined;
      if (request?.method === "commands.dispatch" && request.params?.type === "create") {
        createStarted = true;
        await gate;
      }
      return original(command, input);
    });
    await renderRemoteProbe();
    await act(async () =>
      expect(remoteOverrides.onSubmit!("shell", "Stopped first", [])).toBe(true),
    );
    await vi.waitFor(() => expect(createStarted).toBe(true));
    await act(async () => remoteOverrides.onStop!("shell"));
    release();
    await settle();
    await vi.waitFor(() => expect(unsentButton("Delete message", "Stopped first")).toBeDefined());
    expect(sentTexts()).toEqual([]);
  },
);

slow(
  "keeps a queued message queued and frees the conversation when the Host refuses it",
  async () => {
    sharedQueueSupported = true;
    steerSupported = true;
    hostQueue = {
      messages: [{ id: "refused", text: "Not now", attachments: [] }],
      revision: 1,
      status: "active",
    };
    openExistingChat();
    sendFailure = "Host rejected request: try later";
    await renderRemoteProbe();
    await vi.waitFor(() => expect(remoteOverrides.session?.queuedMessages).toHaveLength(1));
    await act(async () => {
      expect(await remoteOverrides.onSteerQueuedMessage!("shell", "refused")).toBe(false);
    });
    await vi.waitFor(() => expect(hostQueue.status).toBe("paused"), { timeout: 6_000 });
    await settle();
    expect(hostQueue.messages.map((row) => row.text)).toEqual(["Not now"]);
    // The refused attempt no longer holds the conversation, and nothing offers it again.
    expect(remoteOverrides.session?.busy).toBe(false);
    expect(remoteOverrides.session?.blocks.some((block) => block.text === "Not now")).toBe(false);
    const attempts = () =>
      vi
        .mocked(invoke)
        .mock.calls.filter(
          ([, input]) =>
            (input as { method?: string; params?: HostCommand } | undefined)?.method ===
              "commands.dispatch" && (input as { params: HostCommand }).params.type === "send",
        ).length;
    const before = attempts();
    expect(before).toBeGreaterThan(0);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 1_500)));
    expect(attempts()).toBe(before);
  },
);

slow("returns a refused steer's text to the composer with the reason", async () => {
  sharedQueueSupported = true;
  steerSupported = true;
  steerFailure = "Host rejected request: This turn was stopped";
  openRunningChat();
  await render();
  await whenStopShown();
  await type("Do not lose me");
  await act(async () => byLabel("Steer")!.click());
  await vi.waitFor(() => expect(container.querySelector("textarea")!.value).toBe("Do not lose me"));
  expect(hostQueue.messages).toHaveLength(0);
  expect(document.body.textContent).toContain("This turn was stopped");
});

slow(
  "keeps ambiguous steering under its original outbox ID without creating a second queued send",
  async () => {
    steerSupported = true;
    steerFailure = "The host did not confirm the request";
    openRunningChat();
    await render();
    await whenStopShown();
    await type("Verify before sending again");
    await act(async () => byLabel("Steer")!.click());
    await settle();
    expect(queueCard()).toBeNull();
    const held = (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell"))
      .command;
    expect(held).toMatchObject({
      type: "steer",
      text: "Verify before sending again",
      runId: "run-1",
    });
    expect(sends()).toHaveLength(0);
    const attempts = () =>
      vi
        .mocked(invoke)
        .mock.calls.map(
          ([, args]) =>
            args as {
              method?: string;
              params?: { type?: string; commandId?: string };
            },
        )
        .filter(
          (request) => request?.method === "commands.dispatch" && request.params?.type === "steer",
        );
    expect(attempts().length).toBeGreaterThan(0);
    expect(attempts().every((request) => request.params?.commandId === held?.commandId)).toBe(true);
    await act(async () => root.render(null));
    await render();
    expect(attempts().every((request) => request.params?.commandId === held?.commandId)).toBe(true);
  },
);

slow(
  "holds host-owned pending follow-up drafts and lets the owner resend an uncertain one once the run settles",
  async () => {
    steerSupported = true;
    openRunningChat();
    const followup: Block = {
      id: "pending-redirect",
      role: "user",
      text: "Accepted follow-up",
      draft: true,
      followUpDelivery: "pending",
    };
    host = { ...host!, session: { ...host!.session, blocks: [...host!.session.blocks, followup] } };
    await renderRemoteProbe();
    await act(async () => {
      expect(
        remoteOverrides.onSubmit!("shell", followup.text, [], { draftBlockId: followup.id }),
      ).toBe(false);
      expect(remoteOverrides.onRemoveDraft!("shell", followup.id)).toBe(false);
    });
    expect(remoteOverrides.session?.queuedMessages).toBeUndefined();
    expect(commands).toHaveLength(0);
    host = {
      ...host!,
      status: "idle",
      runId: undefined,
      revision: host!.revision + 1,
      session: {
        ...host!.session,
        busy: false,
        blocks: host!.session.blocks.map((block) =>
          block.id === followup.id ? { ...block, followUpDelivery: "uncertain" } : block,
        ),
      },
    };
    await act(async () => notifyRemoteRecovered("env"));
    await settle();
    expect(remoteOverrides.session?.busy).toBe(false);
    await act(async () => {
      expect(
        remoteOverrides.onSubmit!("shell", followup.text, [], { draftBlockId: followup.id }),
      ).toBe(true);
    });
    await settle();
    expect(sends()).toEqual([
      expect.objectContaining({ text: followup.text, draftBlockId: followup.id }),
    ]);
    expect(remoteOverrides.session?.queuedMessages).toBeUndefined();
  },
);

slow(
  "Stop invalidates attachment preparation and old cleanup cannot discard a newer manual send",
  async () => {
    let releaseOld!: () => void;
    attachmentReadDelay = new Promise<void>((resolve) => {
      releaseOld = resolve;
    });
    await renderRemoteProbe();
    await act(async () => {
      expect(
        remoteOverrides.onSubmit!("shell", "Stopped during upload", [
          {
            id: "preparing-file",
            name: "note.txt",
            kind: "file",
            mimeType: "text/plain",
            size: 1,
            path: "C:/fictional/note.txt",
          },
        ]),
      ).toBe(true);
    });
    expect(remoteOverrides.session?.busy).toBe(true);
    await act(async () => remoteOverrides.onStop!("shell"));
    attachmentReadDelay = undefined;
    await act(async () => {
      expect(remoteOverrides.onSubmit!("shell", "New manual message", [])).toBe(true);
    });
    await settle();
    await act(async () => releaseOld());
    await settle();
    expect(sentTexts()).toEqual(["New manual message"]);
    expect(commands.filter((command) => command.type === "create")).toHaveLength(1);
    // The stopped message was never sent, so it is kept with its reason, also after the newer one.
    expect(document.body.textContent).toContain("Couldn’t send the message");
    expect(document.body.textContent).toContain(
      "The turn was stopped before this message was sent.",
    );
    expect(unsentButton("Try again", "Stopped during upload")).toBeDefined();
    expect(unsentButton("Try again", "New manual message")).toBeUndefined();
  },
);

slow(
  "transport: Stop invalidates reconnect preparation before any conversation or turn is launched",
  async () => {
    let release!: () => void;
    describeDelay = new Promise<void>((resolve) => {
      release = resolve;
    });
    await render();
    await type("Stopped while reconnecting");
    await sendTransport("Stopped while reconnecting");
    await whenStopShown();
    await act(async () => byLabel("Stop")!.click());
    await act(async () => {
      describeDelay = undefined;
      release();
    });
    for (let i = 0; i < 4; i++) await settle();
    expect(commands).toHaveLength(0);
    expect(document.body.textContent).toContain("Stopped while reconnecting");
  },
);

slow("Stop cancels a late accepted send by its exact receipt run ID", async () => {
  openExistingChat();
  await render();
  let release!: () => void;
  dispatchDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  receiptRunId = "accepted-run";
  await type("Acknowledgment arrives after Stop");
  await act(async () => byLabel("Send")!.click());
  await whenStopShown();
  await act(async () => byLabel("Stop")!.click());
  // An unrelated snapshot run must not become the cancellation target.
  host = { ...host!, status: "running", runId: "newer-run" };
  await act(async () => {
    dispatchDelay = undefined;
    release();
  });
  await settle();
  expect(commands.filter((command) => command.type === "cancel")).toEqual([
    expect.objectContaining({ sessionId: "host-session", runId: "accepted-run" }),
  ]);
  expect(
    (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
  ).toBeUndefined();
});

slow("Stop reaches an acknowledged run while its first host snapshot is still unseen", async () => {
  openExistingChat();
  await render();
  let release!: () => void;
  syncDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  receiptRunId = "acknowledged-run";
  await send("Awaiting host transcript");
  await whenStopShown();
  expect(
    (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
  ).toBeUndefined();
  await act(async () => byLabel("Stop")!.click());
  expect(commands.filter((command) => command.type === "cancel")).toEqual([
    expect.objectContaining({ sessionId: "host-session", runId: "acknowledged-run" }),
  ]);
  await act(async () => {
    syncDelay = undefined;
    release();
  });
  await settle();
});

slow("sends Stop while a steering acknowledgement is pending", async () => {
  steerSupported = true;
  openRunningChat();
  await render();
  await whenStopShown();
  let release!: () => void;
  dispatchDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  await type("Please change direction");
  await act(async () => byLabel("Steer")!.click());
  await settle();
  await act(async () => byLabel("Stop")!.click());
  await settle();
  expect(commands.some((command) => command.type === "cancel")).toBe(true);
  release();
  dispatchDelay = undefined;
  await settle();
});

const stopButton = () => container.querySelector<HTMLButtonElement>('button[aria-label="Stop"]');
const stoppingButton = () =>
  container.querySelector<HTMLButtonElement>('button[aria-label="Stopping…"]');
const cancels = () => commands.filter((command) => command.type === "cancel");
const COULD_NOT_STOP = "Could not stop the turn";
const UNCONFIRMED =
  "RPC_WS_REMOTE: The Host operation could not be confirmed. Refresh its state before retrying.";

describe("Stop on a host turn", () => {
  slow("sends one Stop for a run however many times Stop is pressed", async () => {
    openRunningChat();
    await render();
    await whenStopShown();
    const stopControl = () =>
      container.querySelector<HTMLButtonElement>('[data-usage-guide="stop-button"]')!;
    await act(async () => stopControl().click());
    await act(async () => stopControl().click());
    await act(async () => stopControl().click());
    await settle();
    expect(cancels()).toHaveLength(1);
    expect(cancels()[0]).toMatchObject({ sessionId: "host-session", runId: "run-1" });
  });

  slow("shows the loading Stop button in place until the turn ends", async () => {
    openRunningChat();
    await render();
    await whenStopShown();
    const before = stopButton()!;
    const size = before.getBoundingClientRect();
    await act(async () => before.click());
    await settle();
    const loading = stoppingButton();
    expect(loading).not.toBeNull();
    expect(loading!.hasAttribute("data-button-loading")).toBe(true);
    expect(loading!.disabled || loading!.getAttribute("aria-disabled") === "true").toBe(true);
    // The same control, not a second one beside it.
    expect(container.querySelectorAll('[data-usage-guide="stop-button"]')).toHaveLength(1);
    expect(loading!.getBoundingClientRect().width).toBe(size.width);
    // The turn ends: Stop is gone with the turn, not left spinning.
    setHost({ status: "idle", busy: false });
    await vi.waitFor(() => expect(stoppingButton()).toBeNull(), { timeout: 4_000 });
    expect(document.body.textContent).not.toContain(COULD_NOT_STOP);
  });

  slow("is no error when the Host cannot confirm a Stop for a run that already ended", async () => {
    openRunningChat();
    await render();
    await whenStopShown();
    // The first Stop ended the run; this one reaches the Host a moment later.
    cancelFailure = {
      message: UNCONFIRMED,
      before: () => setHost({ status: "idle", busy: false }),
    };
    await act(async () => stopButton()!.click());
    await settle();
    await settle();
    expect(cancels()).toHaveLength(1);
    expect(document.body.textContent).not.toContain(COULD_NOT_STOP);
    expect(document.body.textContent).not.toContain("could not be confirmed");
  });

  slow("is no error for a late Stop, and the newer run is never stopped for it", async () => {
    openRunningChat();
    await render();
    await whenStopShown();
    cancelFailure = {
      message: UNCONFIRMED,
      before: () => setHost({ status: "running", runId: "run-2", busy: true }),
    };
    await act(async () => stopButton()!.click());
    await settle();
    await settle();
    expect(document.body.textContent).not.toContain(COULD_NOT_STOP);
    // Only the Stop for the run the user saw was sent; nothing was aimed at run-2.
    expect(cancels().map((command) => (command as { runId: string }).runId)).toEqual(["run-1"]);
    // The newer turn keeps its own working Stop.
    await vi.waitFor(() => expect(stopButton()).not.toBeNull(), { timeout: 4_000 });
  });

  slow("shows a real failure and offers Stop again", async () => {
    openRunningChat();
    await render();
    await whenStopShown();
    cancelFailure = { message: UNCONFIRMED };
    await act(async () => stopButton()!.click());
    await settle();
    await settle();
    // The turn is still running on the Host: the owner must see that, not a quiet button.
    expect(document.body.textContent).toContain(COULD_NOT_STOP);
    await vi.waitFor(() => expect(stopButton()).not.toBeNull(), { timeout: 4_000 });
    expect(stoppingButton()).toBeNull();
    cancelFailure = undefined;
    await act(async () => stopButton()!.click());
    await settle();
    expect(cancels()).toHaveLength(2);
    expect(cancels()[0].commandId).not.toBe(cancels()[1].commandId);
  });

  slow(
    "stops a send still waiting for the Host without a loading line beside the composer",
    async () => {
      openExistingChat();
      await render();
      let release!: () => void;
      dispatchDelay = new Promise<void>((resolve) => {
        release = resolve;
      });
      receiptRunId = "accepted-run";
      await type("Stopped before the Host answers");
      await act(async () => byLabel("Send")!.click());
      await whenStopShown();
      expect(byLabel("Sending…")).not.toBeNull();
      await act(async () => stopButton()!.click());
      await settle();
      // Stop owns the feedback now: the button loads, the waiting line goes.
      expect(stoppingButton()).not.toBeNull();
      expect(byLabel("Sending…")).toBeNull();
      await act(async () => {
        dispatchDelay = undefined;
        release();
      });
      await settle();
      expect(cancels()).toEqual([expect.objectContaining({ runId: "accepted-run" })]);
      await vi.waitFor(() => expect(stoppingButton()).toBeNull(), { timeout: 4_000 });
    },
  );
});

slow("pauses the queue when the user stops the turn", async () => {
  openRunningChat();
  await render();
  await whenStopShown();
  await type("after the stop");
  await act(async () => byLabel("Queue message")!.click());
  await settle();
  await act(async () => byLabel("Stop")!.click());
  endTurn();
  await settle();
  await settle();
  expect(queueCard()?.textContent).toContain("Queue paused");
  expect(sends()).toHaveLength(0);
});

slow("re-attaches to a turn still running on the host: working, nothing sent", async () => {
  openRunningChat();
  watchRun(watchKey("env", "host-session"), "run-1");
  await render();
  await whenStopShown();
  expect(container.querySelector("ol[aria-label='Transcript']")?.getAttribute("data-busy")).toBe(
    "true",
  );
  expect(commands).toHaveLength(0);
  expect(container.querySelector("[data-interrupted-turn]")).toBeNull();
  // Output produced while the app was away arrives with the next sync, in order.
  host = {
    ...host!,
    revision: host!.revision + 1,
    session: {
      ...host!.session,
      blocks: [
        ...host!.session.blocks,
        { id: "while-away", role: "assistant", text: "Edited three files" },
      ],
    },
  };
  await vi.waitFor(() => expect(document.body.textContent).toContain("Edited three files"), {
    timeout: 4_000,
  });
  expect(commands).toHaveLength(0);
});

slow("shows a turn that finished while the app was away, and sends nothing", async () => {
  openExistingChat({ status: "idle" });
  watchRun(watchKey("env", "host-session"), "run-1");
  await render();
  await settle();
  expect(document.body.textContent).toContain("Earlier reply");
  expect(byLabel("Stop")).toBeNull();
  expect(commands).toHaveLength(0);
  expect(container.querySelector("[data-interrupted-turn]")).toBeNull();
  expect(watchedRun(watchKey("env", "host-session"))).toBeUndefined();
});

const lostTurn = () => {
  openExistingChat({ status: "interrupted", runId: "run-1" });
  host!.session.blocks = [
    { id: "old-user", role: "user", text: "Earlier message" },
    {
      id: "note",
      role: "system",
      text: "Host restarted. This turn was interrupted; inspect its work before continuing.",
    },
  ];
};
const continues = () =>
  sentTexts().filter((text) => text.startsWith("Continue where you left off."));

slow("continues a turn the host lost, once, when this app was watching it", async () => {
  lostTurn();
  watchRun(watchKey("env", "host-session"), "run-1");
  await render();
  await vi.waitFor(() => expect(continues()).toHaveLength(1), {
    timeout: 5_000,
  });
  await settle();
  await settle();
  expect(continues()).toHaveLength(1);
  expect(watchedRun(watchKey("env", "host-session"))).toBeUndefined();
});

slow("offers Continue instead of sending when the setting is off", async () => {
  localStorage.setItem("bycoda.autoContinueInterrupted", "0");
  lostTurn();
  watchRun(watchKey("env", "host-session"), "run-1");
  await render();
  await settle();
  await settle();
  expect(commands).toHaveLength(0);
  const notice = container.querySelector("[data-interrupted-turn]");
  expect(notice?.textContent).toContain("bycoda stopped this turn before it finished");
  await act(async () =>
    [...notice!.querySelectorAll("button")]
      .find((button) => button.textContent?.includes("Continue"))!
      .click(),
  );
  await vi.waitFor(() => expect(continues()).toHaveLength(1), {
    timeout: 5_000,
  });
});

slow("does not continue a lost turn it never saw running, only offers Continue", async () => {
  lostTurn();
  await render();
  await settle();
  await settle();
  expect(commands).toHaveLength(0);
  expect(container.querySelector("[data-interrupted-turn]")).not.toBeNull();
});

it.each(["window", "pane"] as const)(
  "keeps %s-hidden running-session control hints without applying in-flight inline transcript data",
  async (mode) => {
    inlineSyncSupported = true;
    openExistingChat();
    const published = vi.fn();
    const currentShell = shell();
    await render(currentShell, { onRemoteSnapshot: published });
    await conversationLoaded();
    if (mode === "window") {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    } else await render(currentShell, { visible: false, onRemoteSnapshot: published });
    const before = published.mock.calls.length;
    const cacheBefore = vi.mocked(writeRemotePageCache).mock.calls.length;
    const base = host!.revision;
    host = {
      ...host!,
      revision: base + 1,
      status: "running",
      session: {
        ...host!.session,
        blocks: [
          ...host!.session.blocks,
          { id: "hidden-inline", role: "assistant", text: "Hidden tail" },
        ],
      },
    };
    const {
      session: { blocks, ...session },
      blockRevisions: _revisions,
      ...value
    } = host;
    inlineDelta = {
      kind: "delta",
      base,
      value: { ...value, session },
      blocks: [blocks.at(-1)!],
      blockIds: blocks.map((block) => block.id),
    };
    machineSessionRevisionHint = host.revision;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_200));
    });
    expect(published).toHaveBeenCalledTimes(before);
    expect(writeRemotePageCache).toHaveBeenCalledTimes(cacheBefore);
    const demand = vi
      .mocked(invoke)
      .mock.calls.filter(
        ([, input]) => (input as { method?: string })?.method === "machine.changes",
      )
      .at(-1)?.[1] as { params: { inlineSync?: boolean; sessions: unknown[] } };
    expect(demand.params.inlineSync).not.toBe(true);
    expect(demand.params.sessions).toHaveLength(1);
    const contentReads = () =>
      vi
        .mocked(invoke)
        .mock.calls.filter(([, input]) =>
          ["sessions.get", "sessions.sync", "sessions.page"].includes(
            (input as { method?: string })?.method ?? "",
          ),
        ).length;
    const readsBeforeActivation = contentReads();
    if (mode === "window") {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    } else await render(currentShell, { visible: true, onRemoteSnapshot: published });
    await vi.waitFor(() => expect(document.body.textContent).toContain("Hidden tail"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(contentReads()).toBe(readsBeforeActivation + 1);
  },
);

it.each(["inline", "mismatched", "legacy"] as const)(
  "uses %s change delivery with a verified full snapshot",
  async (mode) => {
    inlineSyncSupported = true;
    openExistingChat();
    await render();
    await conversationLoaded();
    const syncReads = () =>
      vi
        .mocked(invoke)
        .mock.calls.filter(
          ([, input]) => (input as { method?: string })?.method === "sessions.sync",
        ).length;
    const before = syncReads();
    const base = host!.revision;
    host = {
      ...host!,
      revision: base + 1,
      session: {
        ...host!.session,
        blocks: [
          ...host!.session.blocks,
          { id: "inline-reply", role: "assistant", text: "Inline host update" },
        ],
      },
    };
    const {
      session: { blocks, ...session },
      blockRevisions: _blockRevisions,
      ...value
    } = host;
    inlineDelta =
      mode === "legacy"
        ? undefined
        : {
            kind: "delta",
            base: mode === "mismatched" ? base + 10 : base,
            value: { ...value, session },
            blocks: [blocks.at(-1)!],
            blockIds: blocks.map((block) => block.id),
          };
    machineSessionRevisionHint = host.revision;
    await vi.waitFor(() => expect(document.body.textContent).toContain("Inline host update"));
    expect(syncReads()).toBe(mode === "inline" ? before : before + 1);
    if (mode === "inline") {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
      });
      expect(syncReads()).toBe(before);
    }
  },
);

it("updates the Host transcript without replacing pane props for streamed words", async () => {
  inlineSyncSupported = true;
  openExistingChat({ status: "running", runId: "run" });
  host!.session.blocks[1] = { ...host!.session.blocks[1], streaming: true };
  const currentShell = shell();
  await render(currentShell);
  await conversationLoaded();
  await settle();
  expect(streamRenders.pane).toBeGreaterThan(0);
  expect(streamRenders.composer).toBeGreaterThan(0);
  const rendersBeforeDelta = { ...streamRenders };
  const before = transportProbe.current!;
  const base = host!.revision;
  const reply = { ...host!.session.blocks[1], text: "Earlier reply with more words" };
  const {
    session: { blocks, ...session },
    blockRevisions: _revisions,
    ...value
  } = host!;
  host = {
    ...host!,
    revision: base + 1,
    session: { ...session, blocks: [blocks[0], reply] },
  };
  inlineDelta = {
    kind: "delta",
    base,
    value: { ...value, revision: host.revision, session },
    blockIds: host.session.blocks.map((block) => block.id),
    blocks: [reply],
  };
  machineSessionRevisionHint = host.revision;

  await vi.waitFor(() => expect(container.textContent).toContain(reply.text));
  expect(streamRenders).toEqual(rendersBeforeDelta);
  expect(transportProbe.current?.session).toBe(before.session);
  expect(transportProbe.current?.onSubmit).toBe(before.onSubmit);
  expect(before.session?.blocks.at(-1)?.text).toBe("Earlier reply");

  await render(currentShell, { focused: false });
  expect(transportProbe.current?.onSubmit).toBe(before.onSubmit);
  expect(transportProbe.current?.remoteFeatures).toBe(before.remoteFeatures);
  expect(container.textContent).toContain(reply.text);
});

function attachmentClaimsFor(id: string) {
  return vi.mocked(invoke).mock.calls.filter(([command, input]) => {
    const request = input as { method?: string; params?: { ids?: string[] } };
    return (
      command === "remote_request" &&
      request.method === "attachments.claim" &&
      request.params?.ids?.includes(id)
    );
  });
}

it("keeps an attachment claimed while typing and claims it again after removal and re-add", async () => {
  hostDrafts.rows = new Map();
  attachmentOwnershipSupported = true;
  openExistingChat();
  await renderRemoteProbe();
  const file = {
    id: "typing-file",
    name: "a.txt",
    kind: "file" as const,
    mimeType: "text/plain",
    size: 1,
  };
  const claims = () => attachmentClaimsFor(file.id);
  await act(async () => {
    setComposerAttachments("shell", [file]);
    for (let i = 1; i <= 20; i++) setComposerDraft("shell", "x".repeat(i));
  });
  await settle();
  await vi.waitFor(() => expect(claims()).toHaveLength(1));
  await act(async () => {
    setComposerAttachments("shell", []);
    setComposerAttachments("shell", [{ ...file }]);
  });
  await vi.waitFor(() => expect(claims()).toHaveLength(2));
});

it("retries a failed draft claim on the next edit with unchanged attachments", async () => {
  hostDrafts.rows = new Map();
  attachmentOwnershipSupported = true;
  openExistingChat();
  await renderRemoteProbe();
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    machineDown = "Claim unavailable";
    await act(async () => {
      setComposerAttachments("shell", [
        { id: "retry-file", name: "a.txt", kind: "file", mimeType: "text/plain", size: 1 },
      ]);
    });
    await vi.waitFor(() => expect(warning).toHaveBeenCalled());
    machineDown = undefined;
    await act(async () => setComposerDraft("shell", "retry"));
    await vi.waitFor(() => expect(attachmentClaimsFor("retry-file")).toHaveLength(2));
  } finally {
    machineDown = undefined;
    warning.mockRestore();
  }
});

it("releases desktop attachment ownership only after a successful host handoff", async () => {
  attachmentOwnershipSupported = true;
  openExistingChat();
  await renderRemoteProbe();
  await act(async () => {
    expect(
      remoteOverrides.onSubmit!("shell", "managed attachment", [
        {
          id: "managed-handoff-file",
          name: "note.txt",
          kind: "file",
          mimeType: "text/plain",
          size: 1,
          data: "eA==",
        },
      ]),
    ).toBe(true);
  });
  await vi.waitFor(() => expect(sends()).toHaveLength(1));
  await settle();
  const requests = vi
    .mocked(invoke)
    .mock.calls.filter(([method]) => method === "remote_request")
    .map(([, input]) => input as { method: string; params: Record<string, unknown> });
  const claim = requests.find(
    (request) =>
      request.method === "attachments.claim" &&
      (request.params.ids as string[])?.includes("managed-handoff-file"),
  );
  const upload = requests.find((request) => request.method === "attachments.upload");
  const release = requests.find(
    (request) =>
      request.method === "attachments.release" &&
      (request.params.ids as string[])?.includes("managed-handoff-file"),
  );
  expect(claim).toBeDefined();
  expect(upload?.params).toMatchObject({
    ownerId: claim!.params.ownerId,
    claimId: claim!.params.claimId,
  });
  expect(release?.params).toMatchObject({
    ownerId: claim!.params.ownerId,
    claimId: claim!.params.claimId,
  });
  expect(requests.indexOf(claim!)).toBeLessThan(requests.indexOf(upload!));
  expect(requests.indexOf(release!)).toBeGreaterThan(
    requests.findIndex((request) => request.method === "commands.dispatch"),
  );
});

/** Fake provider/Host over the actual desktop request adapter. No live profile. */
function localExecutionHost(options: { loseCreateReceipt?: boolean } = {}) {
  vi.mocked(isTauri).mockReturnValue(true);
  const original = vi.mocked(invoke).getMockImplementation()!;
  const receipts = new Map<
    string,
    {
      payload: string;
      receipt: {
        commandId: string;
        sessionId: string;
        revision: number;
        authorityGeneration?: number;
        runId?: string;
      };
    }
  >();
  const local = {
    ...machine,
    localHost: true,
    name: "This computer",
    endpoint: "http://127.0.0.1:3776",
  };
  let lost = false;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    if (command === "local_host_connect") return local;
    if (command === "list_project_files" || command === "list_claude_commands") return [];
    if (command === "remote_machines") return [local];
    const request = input as { method?: string; params?: HostCommand } | undefined;
    if (request?.method === "projects.open")
      return { id: "project", cwd: "/home/me/repo", name: "repo" };
    if (request?.method === "environment.describe") {
      const descriptor = (await original(command, input)) as HostDescriptor;
      return {
        ...descriptor,
        capabilities: [
          ...descriptor.capabilities,
          "sessions.createFirstTurn",
          "commands.status",
          "sessions.configure.providerAccount.v1",
        ],
      };
    }
    if (request?.method === "models.list") {
      const models = (await original(command, input)) as HostModelCatalog;
      return {
        ...models,
        accounts: {
          codex: [
            { id: "default", label: "Host default" },
            { id: "host-work", label: "Host work" },
            { id: "work-account", label: "Work account" },
          ],
          claude: [{ id: "default", label: "Host default" }],
        },
      };
    }
    if (request?.method === "commands.status") {
      statusRequests.push(request.params!.commandId);
      return receipts.get(request.params!.commandId)?.receipt ?? null;
    }
    if (request?.method === "commands.dispatch") {
      if (machineDown) throw new Error(machineDown);
      const intent = request.params!;
      const payload = JSON.stringify(intent);
      const prior = receipts.get(intent.commandId);
      if (prior) {
        if (prior.payload !== payload) throw new Error("same ID with different payload");
        return prior.receipt;
      }
      if (dispatchDelay && intent.type !== "cancel") await dispatchDelay;
      const receipt = dispatch(intent);
      if (intent.type === "configure" && intent.providerAccountId !== undefined && host)
        host = {
          ...host,
          session: { ...host.session, providerAccountId: intent.providerAccountId ?? undefined },
        };
      if (intent.type === "create" && host) {
        host = {
          ...host,
          session: {
            ...host.session,
            id: intent.sessionId!,
            providerAccountId: intent.providerAccountId,
            blocks: intent.firstTurn
              ? [
                  {
                    id: intent.firstTurn.commandId,
                    role: "user",
                    text: intent.firstTurn.text,
                    ...(intent.firstTurn.type === "draft" ? { draft: true } : {}),
                  },
                ]
              : [],
          },
        };
      }
      const accepted = {
        ...receipt,
        sessionId: host!.session.id,
        ...(intent.type === "create" || intent.type === "send" ? { runId: "local-run" } : {}),
      };
      receipts.set(intent.commandId, { payload, receipt: accepted });
      if (intent.type === "create" && options.loseCreateReceipt && !lost) {
        lost = true;
        throw new Error("Receipt lost after atomic create and first turn");
      }
      return accepted;
    }
    return original(command, input);
  });
  return { receipts };
}

it("local Host opt-in: real creation and first send preserve local cwd, account and durable owner", async () => {
  localExecutionHost();
  const session = await newLocalHostSession("/home/me/repo", "supervised");
  session.harness = "codex";
  session.model = gpt.id;
  session.providerAccountId = "work-account";
  session.workspaceMode = "current";
  await render(session);
  await sendTransport("First local Host message");
  await vi.waitFor(() => expect(commands, document.body.textContent ?? "").toHaveLength(1));
  expect(commands[0]).toMatchObject({
    type: "create",
    sessionId: session.id,
    projectId: "project",
    workspaceMode: "current",
    providerAccountId: "work-account",
    firstTurn: { type: "send", text: "First local Host message" },
  });
  expect(hostSessionBinding(session)).toMatchObject({
    sessionId: session.id,
    authorityGeneration: null,
    created: true,
  });
  expect(transportProbe.current?.session?.cwd).toBe("/home/me/repo");
  expect(
    vi
      .mocked(invoke)
      .mock.calls.some(([method]) => method === "session_upsert" || method === "harness_send"),
  ).toBe(false);
  await sendTransport("Second local Host message");
  expect(commands.at(-1)).toMatchObject({
    type: "send",
    sessionId: session.id,
    text: "Second local Host message",
  });
});

it("starts a chat without a project on this computer's Host and loads its models", async () => {
  localExecutionHost();
  const local = vi.mocked(invoke).getMockImplementation()!;
  const modelReads: unknown[] = [];
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const request = input as
      | { method?: string; params?: { projectId?: string; cwd?: string } }
      | undefined;
    const result = () => local(command, input);
    if (request?.method === "models.list") modelReads.push(request.params?.projectId);
    if (request?.method === "projects.open") throw new Error("There is no folder to open.");
    if (request?.method === "environment.describe") {
      const descriptor = (await result()) as HostDescriptor;
      return {
        ...descriptor,
        capabilities: [...descriptor.capabilities, "sessions.projectless.v1"],
      };
    }
    return result();
  });
  await ensureLocalHost();
  const session = { ...shell(), id: crypto.randomUUID(), cwd: "~" };
  await render(session);
  await vi.waitFor(() => expect(modelReads.length).toBeGreaterThan(0));
  // The Host refuses the reserved projectless id here: no project folder belongs to it.
  expect(new Set(modelReads)).toEqual(new Set([undefined]));
  await sendTransport("Run in scratch");
  await vi.waitFor(() => expect(commands, document.body.textContent ?? "").toHaveLength(1));
  expect(commands[0]).toMatchObject({ type: "create", projectId: "bycoda-projectless-sessions" });
  for (const field of ["workspaceId", "worktreeCwd", "workspaceMode"])
    expect(commands[0]).not.toHaveProperty(field);
});

it("shows a prefetched local page once and holds sends until its owner verifies it", async () => {
  localExecutionHost();
  adoptRemoteMachineInventory(await invoke<RemoteMachine[]>("remote_machines"));
  lazyHistorySupported = true;
  const shell = await newLocalHostSession("/home/me/repo");
  openExistingChat();
  host!.session.id = shell.id;
  const owner = { ...hostSessionBinding(shell)!, created: true };
  const session = saveHostSessionBinding(shell, owner);
  const saved = {
    ...host!,
    history: { totalBlocks: host!.session.blocks.length, revision: host!.revision },
  };
  vi.mocked(readRemotePageCache).mockResolvedValue(saved);
  prefetchLocalSessionPage(session.id, owner, () => true);
  expect(await localSessionPagePreview(session.id, owner)!.read).toBe(saved);
  let release!: () => void;
  tailReadDelay = new Promise<void>((done) => (release = done));
  try {
    await render(session);
    expect(document.body.textContent).toContain("Earlier reply");
    await send("Wait for the owner");
    expect(commands.some((command) => command.type === "send")).toBe(false);
    expect(container.querySelector("textarea")!.value).toBe("Wait for the owner");
    expect(
      vi.mocked(readRemotePageCache).mock.calls.filter(([key]) => key.sessionId === session.id),
    ).toHaveLength(1);
    const pages = () =>
      vi
        .mocked(invoke)
        .mock.calls.filter(
          ([, args]) => (args as { method?: string } | undefined)?.method === "sessions.page",
        );
    expect(pages()).toHaveLength(1);
    release();
    await settle();
    await act(async () => byLabel("Send")!.click());
    await vi.waitFor(() => expect(commands.some((command) => command.type === "send")).toBe(true));
    expect(pages()).toHaveLength(1);
  } finally {
    release();
  }
});

it("local Host opt-in: lost atomic first-turn receipt survives restart and reconciles the same ID", async () => {
  localExecutionHost({ loseCreateReceipt: true });
  const session = await newLocalHostSession("/home/me/repo");
  await render(session);
  await sendTransport("Preserve exactly once");
  // The receipt was lost, so the pending check asks the Host and settles the same ID.
  await settle();
  await settle();
  expect(statusRequests).toContain(session.id);
  expect(
    (await readDurableRemoteCommand(session.cwd, "env", null, session.id)).command,
  ).toBeUndefined();
  await act(async () => root.unmount());
  resetRemoteSessionCachesForTests();
  root = createRoot(container);
  // The owner is derived from the Host project, so the same shell reopens on the same Host.
  const restored = session;
  await render(restored);
  await settle();
  expect(commands).toHaveLength(1);
  expect(hostSessionBinding(restored)).toMatchObject({ authorityGeneration: null, created: true });
  expect(
    host!.session.blocks.filter((block) => block.text === "Preserve exactly once"),
  ).toHaveLength(1);
  expect(
    (await readDurableRemoteCommand(session.cwd, "env", null, session.id)).command,
  ).toBeUndefined();
});

it("local Host opt-in: offline owners keep the original intent and cannot execute through Native", async () => {
  localExecutionHost();
  const session = await newLocalHostSession("/home/me/repo");
  await render(session);
  machineDown = "Host offline";
  await sendTransport("Hold on this Host");
  expect(commands).toHaveLength(0);
  expect(hostSessionBinding(session)?.sessionId).toBe(session.id);
  expect(
    vi
      .mocked(invoke)
      .mock.calls.some(([method]) => method === "session_upsert" || method === "harness_send"),
  ).toBe(false);
});

it("local Host opt-in: first send keeps an existing selected worktree separate from project cwd", async () => {
  localExecutionHost();
  const session = await newLocalHostSession("/home/me/repo");
  session.workspaceMode = "current";
  session.worktreeCwd = "/home/me/repo-existing-worktree";
  await render(session);
  await sendTransport("Use selected checkout");
  expect(commands[0]).toMatchObject({
    type: "create",
    projectId: "project",
    workspaceMode: "current",
    worktreeCwd: session.worktreeCwd,
  });
  expect(transportProbe.current?.session).toMatchObject({
    cwd: session.cwd,
    worktreeCwd: session.worktreeCwd,
  });
  expect(transportProbe.current?.session?.worktreeCwd).not.toContain("remote://");
});

it("local Host opt-in: Stop fences stale attachment completion and a newer manual send survives", async () => {
  localExecutionHost();
  const session = await newLocalHostSession("/home/me/repo");
  await render(session);
  let release!: () => void;
  attachmentReadDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  await act(async () => {
    expect(
      transportProbe.current!.onSubmit!(session.id, "Stale upload", [
        {
          id: "old-file",
          name: "note.txt",
          kind: "file",
          mimeType: "text/plain",
          size: 1,
          path: "C:/fixture/note.txt",
        },
      ]),
    ).toBe(true);
  });
  await settle();
  await act(async () => transportProbe.current!.onStop!(session.id));
  attachmentReadDelay = undefined;
  await sendTransport("Newer manual send");
  await act(async () => release());
  await settle();
  const creates = commands.filter((command) => command.type === "create");
  expect(creates).toHaveLength(1);
  expect(creates[0]).toMatchObject({ firstTurn: { text: "Newer manual send" } });
  expect(commands.some((command) => "text" in command && command.text === "Stale upload")).toBe(
    false,
  );
});

async function handOverRequest(session: Session, admit: () => Promise<void> = async () => {}) {
  const commandId = await appRequestCommandId(session.id, crypto.randomUUID());
  let entry: ReturnType<typeof handOverFirstRequest>;
  await vi.waitFor(async () => {
    const { submitRequest } = captureRemoteSessionActions(session.id)!.actions;
    await act(async () => {
      entry = handOverFirstRequest(
        { commandId, text: "Check the shop", draft: false, agentText: true, admit },
        submitRequest!,
      );
    });
    expect(entry).toBeDefined();
  });
  return entry!;
}
const creates = () => commands.filter((command) => command.type === "create");

describe("a new chat whose account is not known yet", () => {
  const target = {
    harness: "codex" as const,
    model: gpt.id,
    settings: {},
    mode: "supervised" as const,
    chosen: "model" as const,
  };
  const projectAccount = (account: string): MachineProviderDefaults => ({
    ...structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS),
    projects: {
      "/home/me/repo": { defaultHarness: "claude", accounts: { codex: account } },
    },
  });
  const file = {
    id: "slow-file",
    name: "note.txt",
    kind: "file" as const,
    mimeType: "text/plain",
    size: 1,
    path: "C:/fictional/note.txt",
  };
  let answer!: (document: MachineProviderDefaults) => void;
  const submit = (text: string, options?: AgentTextOptions) =>
    act(async () => {
      expect(remoteOverrides.onSubmit!("shell", text, [], options)).toBe(true);
    });

  beforeEach(() => {
    hostDrafts.rows = new Map();
    offerRemoteAccounts();
    saveDraftTarget("shell", target);
    hostDefaults = () => new Promise((resolve) => (answer = resolve));
  });
  afterEach(() => {
    budgetGate.rules = undefined;
    budgetGate.check = undefined;
  });

  it("starts once with the chosen model and the account that arrived late, and cannot move", async () => {
    await renderRemoteProbe();
    await submit("Check the shop");
    expect(creates()).toHaveLength(0);
    expect(sendInProgress("shell")).toBe(true);
    expect(remoteOverrides.remoteSessionRetargetBlocked).toBe(true);
    await act(async () => answer(projectAccount("remote-work")));
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).toMatchObject({
      harness: "codex",
      model: gpt.id,
      providerAccountId: "remote-work",
    });
    await vi.waitFor(() => expect(sendInProgress("shell")).toBe(false));
  });

  it("uses the account the owner picks while the send waits", async () => {
    await renderRemoteProbe();
    await submit("Use my account");
    expect(creates()).toHaveLength(0);
    await act(async () => remoteOverrides.onModelChange!("shell", "codex", gpt.id, "remote-work"));
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).toMatchObject({ providerAccountId: "remote-work" });
    await act(async () => answer(projectAccount("default")));
    expect(creates()).toHaveLength(1);
  });

  it("sends nothing when the account cannot be read, and Try again sends it once", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // Try again first asks whether the saved id was used.
    commandStatusSupported = true;
    let fail = true;
    hostDefaults = async () => {
      if (fail) throw new Error("unavailable");
      return projectAccount("remote-work");
    };
    await renderRemoteProbe();
    await submit("Check the shop");
    await vi.waitFor(() => expect(unsentButton("Try again", "Check the shop")).toBeDefined());
    expect(creates()).toHaveLength(0);
    expect(sendInProgress("shell")).toBe(false);
    fail = false;
    await vi.waitFor(() =>
      expect(unsentButton("Try again", "Check the shop")?.disabled).toBe(false),
    );
    await act(async () => unsentButton("Try again", "Check the shop")!.click());
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).toMatchObject({ providerAccountId: "remote-work" });
  });

  it("sends nothing after Stop, even when the account still arrives", async () => {
    await renderRemoteProbe();
    await submit("Stop this");
    await act(async () => remoteOverrides.onStop!("shell"));
    expect(sendInProgress("shell")).toBe(false);
    await act(async () => answer(projectAccount("remote-work")));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(creates()).toHaveLength(0);
    expect(shownTexts().filter((text) => text === "Stop this")).toHaveLength(1);
  });

  const advisorRef = { harness: "codex" as const, model: gpt.id };
  const sentAdvisor = () =>
    JSON.parse(
      (creates()[0] as { modelSettings: Record<string, string> }).modelSettings.crossAdvisor!,
    );

  it("sends the project's advisor, not the tab's, when it is sent before the defaults arrive", async () => {
    localStorage.removeItem("bycoda.draftTarget:shell");
    const elsewhere = JSON.stringify({ ...advisorRef, providerAccountId: "elsewhere" });
    await renderRemoteProbe(true, { ...shell(), modelSettings: { crossAdvisor: elsewhere } });
    await submit("Check the shop");
    expect(creates()).toHaveLength(0);
    await act(async () => answer(projectAccount("remote-work")));
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
    expect(sentAdvisor()).toEqual({ ...advisorRef, providerAccountId: "remote-work" });
  });

  it.each<[string, Record<string, string>]>([
    ["helpers nobody named", {}],
    ["Off", { crossAdvisor: "null" }],
  ])("starts a launch with %s", async (_name, settings) => {
    saveDraftTarget("shell", {
      ...target,
      settings,
      helpersOpen: true,
      ...(settings.crossAdvisor ? { helpersChosen: ["crossAdvisor", "advisor"] } : {}),
    });
    hostDefaults = async () => projectAccount("remote-work");
    await renderRemoteProbe();
    await submit("Check the shop");
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
    expect(sentAdvisor()).toEqual(
      settings.crossAdvisor ? null : { ...advisorRef, providerAccountId: "remote-work" },
    );
  });

  it.each([true, false])("sends a moved advisor only with a clear account (%s)", async (clear) => {
    // No profile is marked, so only a listed `default` names the Host's account clearly.
    accountSwitchSupported = true;
    catalog = {
      models: { codex: [gpt] },
      errors: {},
      accounts: {
        codex: [
          ...(clear ? [{ id: "default", label: "Host default" }] : []),
          { id: "remote-work", label: "Remote work" },
        ],
      },
    };
    hostDefaults = async () => structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS);
    saveDraftTarget("shell", {
      ...target,
      settings: { crossAdvisor: JSON.stringify(advisorRef) },
      helperAccountsOpen: true,
    });
    await renderRemoteProbe();
    if (!clear) {
      await vi.waitFor(() =>
        expect(document.body.textContent).toContain("It is not clear which account"),
      );
      // Closing the notice does not let the message through.
      await act(async () => void remoteOverrides.onSubmit!("shell", "Check the shop", []));
      await settle();
      expect(creates()).toHaveLength(0);
      return;
    }
    await submit("Check the shop");
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
    expect(sentAdvisor()).toEqual({ ...advisorRef, providerAccountId: "default" });
  });

  it.each([
    ["crossAdvisor", "remote-work"],
    ["reasoningEffort", "project-work"],
  ])("a repeat pick of %s decides whose advisor is sent (%s)", async (repicked, account) => {
    catalog = {
      models: { codex: [gpt] },
      errors: {},
      accounts: { codex: ["remote-work", "project-work"].map((id) => ({ id, label: id })) },
    };
    const settings = {
      crossAdvisor: JSON.stringify({ ...advisorRef, providerAccountId: "remote-work" }),
    };
    saveDraftTarget("shell", { ...target, settings, helpersOpen: true });
    hostDefaults = async () => projectAccount("remote-work");
    await renderRemoteProbe();
    await vi.waitFor(() =>
      expect(remoteOverrides.session?.modelSettings?.crossAdvisor).toContain("remote-work"),
    );
    const shown = remoteOverrides.session!.modelSettings!;
    await act(async () => remoteOverrides.onModelSettingsChange!("shell", shown, repicked));
    await act(async () => root.unmount());
    root = createRoot(container);
    forgetMachineProviderDefaults("env");
    hostDefaults = async () => projectAccount("project-work");
    await renderRemoteProbe();
    await submit("Check the shop");
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
    expect(sentAdvisor()).toMatchObject({ providerAccountId: account });
  });

  it("is saved before its first wait, and after its pane closed only the owner sends it", async () => {
    commandStatusSupported = true;
    await renderRemoteProbe();
    await submit("Check the shop");
    await vi.waitFor(() =>
      expect(JSON.stringify([...hostDrafts.rows!.values()])).toContain("Check the shop"),
    );
    await act(async () => root.unmount());
    // The closed pane's attempt ends here, and keeps the message.
    await act(async () => answer(projectAccount("remote-work")));
    await settle();
    resetUnsentMessagesForTests();
    root = createRoot(container);
    hostDefaults = async () => projectAccount("remote-work");
    forgetMachineProviderDefaults("env");
    await renderRemoteProbe();
    await vi.waitFor(() =>
      expect(unsentButton("Try again", "Check the shop")?.disabled).toBe(false),
    );
    expect(creates()).toHaveLength(0);
    await act(async () => unsentButton("Try again", "Check the shop")!.click());
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
    await vi.waitFor(() =>
      expect(JSON.stringify([...hostDrafts.rows!.values()])).not.toContain("Check the shop"),
    );
    expect(creates()).toHaveLength(1);
  }, 15_000);

  it("refuses a chosen model the machine does not offer", async () => {
    saveDraftTarget("shell", { ...target, model: "codex:gone" });
    await renderRemoteProbe();
    await act(async () => {
      expect(remoteOverrides.onSubmit!("shell", "Check the shop", [])).toBe(false);
    });
    expect(creates()).toHaveLength(0);
  });

  it("holds a !command that starts the chat, and then uses the project's account", async () => {
    shellSupported = true;
    await renderRemoteProbe();
    await submit("!dir", { shell: true });
    expect(commands).toHaveLength(0);
    await act(async () => answer(projectAccount("remote-work")));
    // Once the command ends, the agent carries on with it. The text itself is never a message.
    await vi.waitFor(() =>
      expect(commands.map((command) => command.type)).toEqual(["create", "shell", "send"]),
    );
    expect(creates()[0]).toMatchObject({ providerAccountId: "remote-work" });
    expect(creates()[0]).not.toHaveProperty("firstTurn");
    expect(commands[1]).toMatchObject({ line: "dir" });
    expect(commands[2]).toMatchObject({ text: SHELL_FOLLOW_UP_PROMPT });
  });

  it.each(["shell", "draft"] as const)(
    "shows what the create used until the first snapshot, not a newer choice (%s)",
    async (kind) => {
      shellSupported = true;
      hostDefaults = async () => projectAccount("remote-work");
      await renderRemoteProbe();
      let release!: () => void;
      dispatchDelay = new Promise<void>((resolve) => {
        release = resolve;
      });
      const dispatching = () =>
        vi
          .mocked(invoke)
          .mock.calls.some(
            ([, input]) => (input as { method?: string })?.method === "commands.dispatch",
          );
      if (kind === "shell") await submit("!dir", { shell: true });
      else
        await act(async () => void remoteOverrides.onSaveDraft!("shell", "Review this later", []));
      await vi.waitFor(() => expect(dispatching()).toBe(true));
      const newer = { reasoningEffort: "low" };
      await act(async () => remoteOverrides.onModelSettingsChange!("shell", newer));
      expect(remoteOverrides.session?.modelSettings).toMatchObject(newer);
      // The chat's first snapshot does not arrive during this check.
      let releaseSync!: () => void;
      syncDelay = new Promise<void>((resolve) => {
        releaseSync = resolve;
      });
      await act(async () => {
        dispatchDelay = undefined;
        release();
      });
      await vi.waitFor(() =>
        expect(commands.map((command) => command.type)).toEqual(["create", kind]),
      );
      await settle();
      const [create] = creates();
      expect(create).toMatchObject({ providerAccountId: "remote-work" });
      expect(remoteOverrides.session).toMatchObject({
        model: create!.model,
        providerAccountId: "remote-work",
      });
      expect(remoteOverrides.session?.modelSettings).toEqual(create!.modelSettings ?? {});
      syncDelay = undefined;
      await act(async () => releaseSync());
    },
  );

  it("checks the budgets of the account that arrived late", async () => {
    const check = vi.fn(async (_session: Session) => ({}));
    budgetGate.rules = [{ label: "App" }];
    budgetGate.check = check;
    await renderRemoteProbe();
    await submit("Check the shop");
    expect(check).not.toHaveBeenCalled();
    await act(async () => answer(projectAccount("remote-work")));
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
    expect(check).toHaveBeenCalledOnce();
    expect(check.mock.calls[0]![0]).toMatchObject({
      harness: "codex",
      model: gpt.id,
      providerAccountId: "remote-work",
    });
  });

  it("checks the budgets again when the machine was lost during the check", async () => {
    hostDefaults = async () => projectAccount("remote-work");
    let release!: (value: unknown) => void;
    const check = vi.fn((_session: Session) => new Promise((resolve) => (release = resolve)));
    budgetGate.rules = [{ label: "App" }];
    budgetGate.check = check;
    await renderRemoteProbe();
    await submit("Check the shop");
    await vi.waitFor(() => expect(check).toHaveBeenCalledOnce());
    machineDown = unreachable;
    await act(async () => notifyRemoteRecovered("env"));
    await settle();
    await act(async () => release({}));
    await settle();
    expect(creates()).toHaveLength(0);
    expect(check).toHaveBeenCalledOnce();
    machineDown = undefined;
    await act(async () => notifyRemoteRecovered("env"));
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(2));
    expect(check.mock.calls[1]![0].providerAccountId).toBe("remote-work");
    expect(creates()).toHaveLength(0);
    await act(async () => release({}));
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
  }, 15_000);

  it("keeps the sent model, also as the recent one, when the model changes during an upload", async () => {
    hostDefaults = async () => projectAccount("remote-work");
    const other: AgentModel = {
      ...gpt,
      id: "codex:gpt-other",
      name: "GPT Other",
      nativeId: "gpt-other",
    };
    catalog = { ...(catalog as HostModelCatalog), models: { codex: [gpt, other] } };
    let release!: () => void;
    attachmentReadDelay = new Promise<void>((resolve) => {
      release = resolve;
    });
    await renderRemoteProbe();
    await act(async () => {
      expect(remoteOverrides.onSubmit!("shell", "Check the shop", [file])).toBe(true);
    });
    await settle();
    await act(async () => remoteOverrides.onModelChange!("shell", "codex", other.id));
    attachmentReadDelay = undefined;
    await act(async () => release());
    await vi.waitFor(() => expect(sends()).toHaveLength(1));
    expect(creates()).toMatchObject([{ model: gpt.id }]);
    await vi.waitFor(() =>
      expect(loadRecentModelChoices()[0]).toEqual({ harness: "codex", model: gpt.id }),
    );
    expect(loadRecentModelChoices()).not.toContainEqual({ harness: "codex", model: other.id });
  });

  it("takes the account of the computer it moved to, with the same model", async () => {
    saveDraftTarget("shell", { ...target, helpersOpen: true });
    hostDefaults = async () => projectAccount("remote-work");
    const second = { ...machine, id: "second", environmentId: "env-2", name: "Second" };
    const moved = rememberRemoteProject("env-2", {
      id: "project",
      name: "repo",
      cwd: "/home/me/repo",
    }).key;
    localStorage.setItem(`bycoda.managedCreate:env-2:shell:${moved}`, "host-session");
    forgetMachineProviderDefaults("env-2");
    const first = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, input) => {
      if (command === "remote_machines") return [machine, second];
      const request = input as { method?: string; machineId?: string } | undefined;
      if (command !== "remote_request" || request?.machineId !== "second")
        return first(command, input);
      if (request.method === "providerDefaults.get")
        return { state: { version: 1, document: projectAccount("second-work") } };
      const value = await first(command, input);
      if (request.method === "environment.describe")
        return { ...(value as HostDescriptor), environmentId: "env-2", name: "second" };
      if (request.method === "models.list")
        return {
          ...(value as HostModelCatalog),
          accounts: { codex: [{ id: "second-work", label: "Second work" }] },
        };
      return value;
    });
    await renderRemoteProbe();
    await vi.waitFor(() => expect(remoteOverrides.session?.providerAccountId).toBe("remote-work"));
    await act(async () => root.unmount());
    root = createRoot(container);
    await renderRemoteProbe(true, { ...shell(), cwd: moved });
    await vi.waitFor(() => expect(remoteOverrides.session?.providerAccountId).toBe("second-work"));
    await submit("Check the shop");
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).toMatchObject({
      harness: "codex",
      model: gpt.id,
      providerAccountId: "second-work",
    });
    expect(sentAdvisor()).toEqual({ ...advisorRef, providerAccountId: "second-work" });
  });

  it("starts a request with the account that arrived late", async () => {
    localExecutionHost();
    const session = await newLocalHostSession("/home/me/repo");
    saveDraftTarget(session.id, target);
    await render(session);
    const entry = await handOverRequest(session);
    await settle();
    expect(creates()).toHaveLength(0);
    await act(async () => answer(projectAccount("host-work")));
    await vi.waitFor(() => expect(entry.finished).toBe(true));
    expect(creates()).toMatchObject([
      { harness: "codex", model: gpt.id, providerAccountId: "host-work" },
    ]);
    expect(entry.refusal).toBeUndefined();
  });

  it("refuses a request whose account cannot be read, and starts nothing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    hostDefaults = async () => {
      throw new Error("unavailable");
    };
    localExecutionHost();
    const session = await newLocalHostSession("/home/me/repo");
    saveDraftTarget(session.id, target);
    await render(session);
    const entry = await handOverRequest(session);
    await vi.waitFor(() => expect(entry.refusal).toContain("could not be read"));
    expect(creates()).toHaveLength(0);
    expect(sendInProgress(session.id)).toBe(false);
  });
});

describe("the app's actions for a chat", () => {
  const actions = ["onManageWorktrees", "onArchiveSession", "onDeleteSession"];

  it("stay off for a chat on another machine", async () => {
    openExistingChat();
    await renderRemoteProbe();
    for (const action of actions)
      expect(Object.entries(remoteOverrides)).toContainEqual([action, undefined]);
    expect(Object.keys(remoteOverrides)).toContain("onPlaceSessionInFolder");
  });

  it("stay the app's own for a chat on this computer", async () => {
    localExecutionHost();
    await render(await newLocalHostSession("/home/me/repo"));
    await vi.waitFor(() => expect(transportProbe.current?.onSubmit).toBeTypeOf("function"));
    for (const action of [...actions, "onPlaceSessionInFolder"])
      expect(Object.keys(transportProbe.current!)).not.toContain(action);
  });
});

it("starts a chat for a request under its fixed id with its mark, and takes no second one", async () => {
  localExecutionHost();
  const session = await newLocalHostSession("/home/me/repo");
  await render(session);
  const entry = await handOverRequest(session);
  await vi.waitFor(() => expect(entry.finished).toBe(true));
  expect(creates()).toMatchObject([
    {
      sessionId: session.id,
      firstTurn: { type: "send", commandId: entry.commandId, agentText: true },
    },
  ]);
  expect(creates()[0]).toMatchObject({ firstTurn: { appRequest: true } });
  const { submitRequest } = captureRemoteSessionActions(session.id)!.actions;
  expect(submitRequest!({ ...entry, commandId: "second" })).toBeUndefined();
});

it.each([
  ["before", 0],
  ["after", 1],
])(
  "sends nothing and offers no retry when a request loses its authority %s the save",
  async (_when, allowed) => {
    hostDrafts.rows = new Map();
    localExecutionHost();
    const session = await newLocalHostSession("/home/me/repo");
    await render(session);
    let checks = 0;
    const entry = await handOverRequest(session, async () => {
      checks += 1;
      if (checks > allowed) throw new Error("authority lost");
    });
    await vi.waitFor(() => expect(entry.finished).toBe(true));
    await settle();
    // Before the save it is a refusal. After the save another window may have sent it.
    expect(entry.refusal).toBe(allowed ? undefined : "authority lost");
    expect(creates()).toHaveLength(0);
    expect(outboxFixture.entries.size).toBe(0);
    expect(hostDrafts.rows.size).toBe(0);
    expect(document.body.textContent).not.toContain("Try again");
    // The owner can still start the chat.
    await sendTransport("The owner's message");
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).toMatchObject({ firstTurn: { text: "The owner's message" } });
    expect(creates()[0]).not.toHaveProperty("firstTurn.agentText");
    expect(creates()[0]).not.toHaveProperty("firstTurn.appRequest");
  },
);

it("offers no retry when Stop ends a request before its save", async () => {
  localExecutionHost();
  const session = await newLocalHostSession("/home/me/repo");
  await render(session);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const admit = vi.fn(() => held);
  const entry = await handOverRequest(session, admit);
  await vi.waitFor(() => expect(admit).toHaveBeenCalledOnce());
  await act(async () => transportProbe.current!.onStop!(session.id));
  await act(async () => release());
  await vi.waitFor(() => expect(entry.finished).toBe(true));
  await settle();
  expect(entry.offered).toBe(false);
  expect(creates()).toHaveLength(0);
  expect(document.body.textContent).not.toContain("Try again");
});

it("records a request once, with its mark, when the reply to its create is lost", async () => {
  localExecutionHost({ loseCreateReceipt: true });
  const session = await newLocalHostSession("/home/me/repo");
  await render(session);
  const entry = await handOverRequest(session);
  await vi.waitFor(() => expect(entry.finished).toBe(true));
  await vi.waitFor(() => expect(hostSessionBinding(session)?.created).toBe(true), {
    timeout: 8_000,
  });
  expect(creates()).toMatchObject([{ firstTurn: { agentText: true } }]);
  expect(entry.refusal).toBeUndefined();
}, 15_000);

it("records a request whose save failed as refused, and takes it again", async () => {
  localExecutionHost();
  const session = await newLocalHostSession("/home/me/repo");
  await render(session);
  outboxFixture.failWrites = true;
  const entry = await handOverRequest(session);
  await vi.waitFor(() => expect(entry.finished).toBe(true), { timeout: 8_000 });
  expect(entry.refusal).toContain("Cannot save remote requests.");
  expect(handedOverRequest(entry.commandId)).toBeUndefined();
  expect(creates()).toHaveLength(0);
  outboxFixture.failWrites = false;
  let again: ReturnType<typeof handOverFirstRequest>;
  await vi.waitFor(async () => {
    const { submitRequest } = captureRemoteSessionActions(session.id)!.actions;
    await act(async () => {
      again = handOverFirstRequest(
        {
          commandId: entry.commandId,
          text: "Check the shop",
          draft: false,
          agentText: true,
          admit: async () => {},
        },
        submitRequest!,
      );
    });
    expect(again).toBeDefined();
  });
  await vi.waitFor(() => expect(again!.finished).toBe(true));
  expect(creates()).toMatchObject([{ firstTurn: { commandId: entry.commandId } }]);
}, 15_000);

it("keeps a request unknown when the outbox cannot be read after its save failed", async () => {
  localExecutionHost();
  const session = await newLocalHostSession("/home/me/repo");
  await render(session);
  let checks = 0;
  const entry = await handOverRequest(session, async () => {
    checks += 1;
    if (checks === 1) outboxFixture.unavailable = true;
  });
  await vi.waitFor(() => expect(entry.finished).toBe(true), { timeout: 8_000 });
  expect(entry.refusal).toBeUndefined();
  expect(handedOverRequest(entry.commandId)).toBeDefined();
  expect(creates()).toHaveLength(0);
}, 15_000);

describe("what the app sends by itself", () => {
  const automatic = "sessions.automaticSend.v1";

  it.each([
    [true, "marks", true],
    [false, "does not mark", undefined],
  ])("with the capability %s, %s an automatic message", async (supported, _word, mark) => {
    openExistingChat();
    if (supported) extendHost([automatic]);
    await renderRemoteProbe();
    await act(async () => {
      remoteOverrides.onSubmit!("shell", "Continue the shop", [], { automatic: true });
    });
    await vi.waitFor(() => expect(sends()).toHaveLength(1));
    expect((sends()[0] as { automatic?: true }).automatic).toBe(mark);
    endTurn();
    await act(async () => notifyRemoteRecovered("env"));
    await settle();
    await act(async () => void remoteOverrides.onSubmit!("shell", "My own words", []));
    await vi.waitFor(() => expect(sends()).toHaveLength(2));
    expect(sends()[1]).not.toHaveProperty("automatic");
  });

  it("sends a refused automatic message again as the owner's", async () => {
    openExistingChat();
    extendHost([automatic]);
    await renderRemoteProbe();
    sendFailure = "Host rejected request: try later";
    await act(async () => {
      remoteOverrides.onSubmit!("shell", "Continue the shop", [], { automatic: true });
    });
    const retry = () => unsentButton("Try again", "Continue the shop");
    await vi.waitFor(() => expect(retry()?.disabled).toBe(false));
    sendFailure = undefined;
    await act(async () => retry()!.click());
    await vi.waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]).not.toHaveProperty("automatic");
  });

  it("waits while the owner's message is being checked, and not for queued rows", async () => {
    sharedQueueSupported = true;
    hostQueue = {
      messages: [{ id: "row", text: "Later", attachments: [] }],
      revision: 1,
      status: "paused",
    };
    openExistingChat();
    await renderRemoteProbe();
    const acting = () => captureRemoteSessionActions("shell")!.actions.ownerActing!();
    await vi.waitFor(() => expect(remoteOverrides.session?.queuedMessages).toHaveLength(1));
    expect(acting()).toBe(false);
    let release: ((value: unknown) => void) | undefined;
    budgetGate.rules = [{ label: "App" }];
    budgetGate.check = () => new Promise((resolve) => (release = resolve));
    try {
      await act(async () => void remoteOverrides.onSubmit!("shell", "Check the shop", []));
      expect(acting()).toBe(true);
      await vi.waitFor(() => expect(release).toBeDefined());
      await act(async () => release!({}));
      await vi.waitFor(() => expect(sends()).toHaveLength(1));
      await vi.waitFor(() => expect(acting()).toBe(false));
    } finally {
      budgetGate.rules = undefined;
      budgetGate.check = undefined;
    }
  });

  it("makes the Resume button wait for an automatic resume, then sends as the owner", async () => {
    openExistingChat();
    extendHost([automatic]);
    host!.session.usageLimit = { resetsAt: Date.now() + 10_000 };
    await renderRemoteProbe();
    const done = beginResume("shell")!;
    try {
      await act(async () => remoteOverrides.onUsageLimitResume!("shell"));
      await settle();
      expect(sends()).toHaveLength(0);
      expect(document.body.textContent).toContain("This chat is already resuming.");
    } finally {
      done();
    }
    await act(async () => remoteOverrides.onUsageLimitResume!("shell"));
    await vi.waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]).not.toHaveProperty("automatic");
  });
});

describe("a message that was saved before its request", () => {
  it("goes back to the message list when the owner takes it back while waiting", async () => {
    openExistingChat();
    let release!: (value: unknown) => void;
    budgetGate.rules = [{ label: "App" }];
    budgetGate.check = () => new Promise((resolve) => (release = resolve));
    try {
      await render();
      await send("Fix the tests");
      expect(container.querySelector("textarea")?.value).toBe("");
      machineDown = unreachable;
      await act(async () => notifyRemoteRecovered("env"));
      const takeBack = () =>
        [...document.body.querySelectorAll("button")].find(
          (button) => button.textContent === "Take back",
        );
      await vi.waitFor(() => expect(takeBack()).toBeDefined(), { timeout: 6_000 });
      await act(async () => takeBack()!.click());
      await vi.waitFor(() =>
        expect(container.querySelector("textarea")?.value).toContain("Fix the tests"),
      );
      await act(async () => release({}));
      machineDown = undefined;
      await act(async () => notifyRemoteRecovered("env"));
      for (let i = 0; i < 4; i++) await settle();
      expect(commands).toHaveLength(0);
    } finally {
      budgetGate.rules = undefined;
      budgetGate.check = undefined;
    }
  }, 15_000);

  it.each(["the check", "the owner"])(
    "with both copies left by a crash is sent once, and only by the owner (%s)",
    async (who) => {
      commandStatusSupported = true;
      openExistingChat();
      const commandId = crypto.randomUUID();
      await admitDurableRemoteCommand(
        projectKey,
        "env",
        { type: "send", commandId, sessionId: "host-session", text: "Check the shop" },
        "shell",
      );
      await keepUnsentMessage(
        "env",
        "host-session",
        {
          commandId,
          text: "Check the shop",
          attachments: [],
          intent: "default",
          startedAt: 1,
          turnModel: { harness: "codex", id: gpt.id, name: gpt.name },
        },
        "The send did not finish, so this message was not sent.",
      );
      resetUnsentMessagesForTests();
      await renderRemoteProbe();
      await act(async () => notifyRemoteRecovered("env"));
      await settle();
      expect(sends()).toHaveLength(0);
      expect(unsentButton("Delete message", "Check the shop")).toBeUndefined();
      if (who === "the check") return;
      const retry = () =>
        [...document.body.querySelectorAll("button")].find(
          (button) => button.textContent === "Retry",
        );
      await vi.waitFor(() => expect(retry()?.disabled).toBe(false));
      await act(async () => retry()!.click());
      await vi.waitFor(() => expect(sends()).toMatchObject([{ commandId }]));
      await vi.waitFor(() =>
        expect(JSON.stringify([...hostDrafts.rows!.values()])).not.toContain("Check the shop"),
      );
    },
  );
});

it("takes no marked request when the Host cannot keep the mark", async () => {
  agentTextSupported = false;
  localExecutionHost();
  const session = await newLocalHostSession("/home/me/repo");
  await render(session);
  await settle();
  const { submitRequest } = captureRemoteSessionActions(session.id)!.actions;
  const request = { commandId: "request", text: "Check", draft: false, admit: async () => {} };
  expect(submitRequest!({ ...request, agentText: true })).toBeUndefined();
  expect(creates()).toHaveLength(0);
});

it("does not send a request's saved create by itself after a reload", async () => {
  localExecutionHost();
  const session = await newLocalHostSession("/home/me/repo");
  const commandId = await appRequestCommandId(session.id, "reload");
  await admitDurableRemoteCommand(
    session.cwd,
    hostSessionBinding(session)!.environmentId,
    {
      type: "create",
      commandId: session.id,
      sessionId: session.id,
      projectId: "project",
      harness: "codex",
      model: gpt.id,
      runtimeMode: "supervised",
      firstTurn: { type: "send", commandId, text: "Check the shop", agentText: true },
    },
    session.id,
  );
  await render(session);
  await settle();
  expect(creates()).toHaveLength(0);
  const { submitRequest } = captureRemoteSessionActions(session.id)!.actions;
  expect(
    submitRequest!({ commandId, text: "Check the shop", draft: false, admit: async () => {} }),
  ).toBeUndefined();
});

it("local Host opt-in: named account selection and default clearing configure only the owning Host", async () => {
  localExecutionHost();
  const session = await newLocalHostSession("/home/me/repo");
  session.harness = "codex";
  session.model = gpt.id;
  session.providerAccountId = "default";
  await render(session);
  await sendTransport("Start on default");
  await act(async () =>
    transportProbe.current!.onModelChange!(session.id, "codex", gpt.id, "host-work"),
  );
  await settle();
  expect(commands.at(-1)).toMatchObject({
    type: "configure",
    sessionId: session.id,
    providerAccountId: "host-work",
  });
  await act(async () =>
    transportProbe.current!.onSelectProviderAccount!(session.id, "codex", "default"),
  );
  await settle();
  expect(commands.at(-1)).toMatchObject({ type: "configure", providerAccountId: null });
  const before = commands.length;
  await act(async () =>
    transportProbe.current!.onSelectProviderAccount!(session.id, "codex", "native-only"),
  );
  await settle();
  expect(commands).toHaveLength(before);
  expect(vi.mocked(invoke).mock.calls.some(([method]) => method.startsWith("harness_"))).toBe(
    false,
  );
  const requests = vi
    .mocked(invoke)
    .mock.calls.filter(
      ([method, input]) =>
        method === "remote_request" &&
        (input as { method?: string })?.method === "commands.dispatch",
    );
  expect(
    requests.every(
      ([, input]) => (input as { expectedEnvironmentId?: string }).expectedEnvironmentId === "env",
    ),
  ).toBe(true);
});

it("never sends or queues an Orchestrator message as a normal one", async () => {
  openExistingChat();
  await renderRemoteProbe();
  for (const followUpBehavior of [undefined, "queue"] as const)
    await act(async () =>
      expect(
        remoteOverrides.onSubmit!("shell", "Plan the shop", [], {
          intent: "orchestrate",
          followUpBehavior,
        }),
      ).toBe(false),
    );
  await settle();
  expect(commands).toHaveLength(0);
  expect(remoteOverrides.session?.queuedMessages ?? []).toHaveLength(0);
  expect(document.body.textContent).toContain("Orchestrator is off.");
});

it.each([false, true])(
  "keeps the /task record of a discarded chat that has its tab's id (delete fails: %s)",
  async (fails) => {
    localExecutionHost();
    const session = await newLocalHostSession("/home/me/repo");
    await render(session);
    await act(async () => void transportProbe.current!.onSaveDraft!(session.id, "Later", []));
    await settle();
    const key = await receiptKey(session.id, "Fix the label");
    saveReceipt(key, { id: "request", target: "shop", environmentId: "env" });
    const draft = host!.session.blocks[0]!;
    let deletes = 0;
    const original = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, input) => {
      if ((input as { method?: string } | undefined)?.method === "sessions.delete") {
        deletes += 1;
        if (fails && deletes === 1) throw new Error("Host rejected request: The disk is full");
      }
      return original(command, input);
    });
    await act(async () => {
      expect(captureRemoteSessionActions(session.id)!.actions.removeDraft!(draft.id)).toBe(true);
    });
    await vi.waitFor(() => expect(deletes).toBe(1));
    await settle();
    expect(localStorage.getItem(key)).not.toBeNull();
    if (!fails) return;
    // The record is no longer held after the failed delete.
    const { projectId } = hostSessionBinding(session)!;
    // As every place that deletes a chat does it.
    await sessionAccessForMachine(machine.id, false, true, machine.environmentId).delete(
      session.id,
      projectId,
    );
    expect(localStorage.getItem(key)).toBeNull();
  },
);

it("removes the last draft of a rewound chat without deleting the chat", async () => {
  openExistingChat();
  host = {
    ...host!,
    session: {
      ...host!.session,
      rewindHistory: [
        { id: "rewind", createdAt: 1, fromBlockId: "one", blocks: host!.session.blocks },
      ],
      blocks: [{ id: "saved", role: "user", text: "Later", draft: true }],
    },
  };
  await renderRemoteProbe();
  await act(async () => expect(remoteOverrides.onRemoveDraft!("shell", "saved")).toBe(true));
  await vi.waitFor(() =>
    expect(commands).toMatchObject([{ type: "removeDraft", draftBlockId: "saved" }]),
  );
  await settle();
  expect(deletedSessions).toEqual([]);
});

describe("discarding a local chat, which has its tab's id", () => {
  const savedDraftChat = async () => {
    localExecutionHost();
    const session = await newLocalHostSession("/home/me/repo");
    await render(session);
    await act(async () => void transportProbe.current!.onSaveDraft!(session.id, "Later", []));
    await vi.waitFor(() => expect(host?.session.blocks).toHaveLength(1));
    await settle();
    const { environmentId } = hostSessionBinding(session)!;
    const remove = async () => {
      let taken: boolean | undefined;
      await act(async () => {
        const { removeDraft } = captureRemoteSessionActions(session.id)!.actions;
        taken = removeDraft!(host!.session.blocks[0]!.id);
      });
      return taken;
    };
    return { session, environmentId, remove };
  };

  it("keeps an unsent message with its file in the tab", async () => {
    const { session, environmentId, remove } = await savedDraftChat();
    const file = {
      id: "file",
      name: "note.txt",
      kind: "file" as const,
      mimeType: "text/plain",
      size: 1,
      path: "C:/fictional/note.txt",
    };
    await act(() =>
      keepUnsentMessage(
        environmentId,
        session.id,
        {
          commandId: "unsent",
          text: "Check the shop",
          attachments: [file],
          intent: "default",
          startedAt: 1,
          turnModel: { harness: "codex", id: gpt.id, name: gpt.name },
          refused: true,
        },
        "Stopped",
      ),
    );
    expect(await remove()).toBe(true);
    await vi.waitFor(() => expect(deletedSessions).toEqual([session.id]));
    await settle();
    // Only what the Host's rows hold survives this.
    resetUnsentMessagesForTests();
    await syncUnsentMessages();
    expect(unsentMessages(environmentId, session.id)).toMatchObject([
      { turn: { text: "Check the shop", attachments: [{ id: "file" }] } },
    ]);
  });

  it("is refused while a message waits for its budget check, which then goes out", async () => {
    const { session, environmentId, remove } = await savedDraftChat();
    let release: ((value: unknown) => void) | undefined;
    budgetGate.rules = [{ label: "App" }];
    budgetGate.check = () => new Promise((resolve) => (release = resolve));
    try {
      await act(async () => {
        transportProbe.current!.onSubmit!(session.id, "Check the shop", []);
      });
      await vi.waitFor(() => expect(release).toBeDefined());
      expect(await remove()).toBe(false);
      expect(deletedSessions).toEqual([]);
      expect(unsentMessages(environmentId, session.id)).toMatchObject([
        { turn: { text: "Check the shop" } },
      ]);
      await act(async () => release!({}));
      await vi.waitFor(() => expect(sentTexts()).toContain("Check the shop"));
      await vi.waitFor(() => expect(unsentMessages(environmentId, session.id)).toEqual([]));
    } finally {
      budgetGate.rules = undefined;
      budgetGate.check = undefined;
    }
  });

  it("is refused while a message is being sent", async () => {
    const { session, remove } = await savedDraftChat();
    let release!: () => void;
    dispatchDelay = new Promise<void>((resolve) => {
      release = resolve;
    });
    await act(async () => {
      transportProbe.current!.onSubmit!(session.id, "Check the shop", []);
    });
    expect(await remove()).toBe(false);
    expect(deletedSessions).toEqual([]);
    dispatchDelay = undefined;
    await act(async () => release());
    await vi.waitFor(() => expect(sentTexts()).toContain("Check the shop"));
  });
});

describe("a new chat about an item", () => {
  const capability = "sessions.inboxAsk.v1";
  const inboxAsk = {
    key: "github:shop/app:issue:7",
    title: "Slow search",
    url: "https://github.com/shop/app/issues/7",
    provider: "github" as const,
  };
  const linkedWorkItem = {
    kind: "issue" as const,
    repo: "shop/app",
    number: 7,
    url: "https://github.com/shop/app/issues/7#comment",
  };
  const exact = { ...linkedWorkItem, url: inboxAsk.url };

  it.each(["message", "command"])("starts with its item and exact link (%s)", async (kind) => {
    extendHost([capability]);
    shellSupported = true;
    await renderRemoteProbe(true, { ...shell(), inboxAsk, linkedWorkItem });
    const text = kind === "command" ? "!dir" : "Check it";
    await act(async () => {
      remoteOverrides.onSubmit!("shell", text, [], { shell: kind === "command" || undefined });
    });
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).toMatchObject({ inboxAsk, linkedWorkItem: exact });
    expect(remoteOverrides.session?.inboxAsk).toMatchObject({ key: inboxAsk.key });
  });

  it("leaves out a link that cannot be read", async () => {
    extendHost([capability]);
    const broken = { ...linkedWorkItem, url: "shop/app#7" };
    await renderRemoteProbe(true, { ...shell(), linkedWorkItem: broken });
    await act(async () => void remoteOverrides.onSubmit!("shell", "Check it", []));
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).not.toHaveProperty("linkedWorkItem");
  });

  it.each([
    ["an older Host", [], inboxAsk, "Update bycoda"],
    ["only its key known", [capability], { ...inboxAsk, fromList: true as const }, "Try again"],
  ])("refuses a discussion with %s and keeps the text", async (_case, supported, about, reason) => {
    extendHost(supported);
    shellSupported = true;
    await renderRemoteProbe(true, { ...shell(), inboxAsk: about });
    for (const [text, options] of [
      ["Check it", {}],
      ["!dir", { shell: true as const }],
    ] as const)
      await act(async () =>
        expect(remoteOverrides.onSubmit!("shell", text, [], options)).toBe(false),
      );
    await settle();
    expect(commands).toHaveLength(0);
    expect(document.body.textContent).toContain(reason);
  });

  it("starts a linked chat without its link on an older Host", async () => {
    await renderRemoteProbe(true, { ...shell(), linkedWorkItem });
    await act(async () => void remoteOverrides.onSubmit!("shell", "Check it", []));
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).not.toHaveProperty("linkedWorkItem");
  });

  it("shows and continues a started discussion with the Host's whole item", async () => {
    openExistingChat();
    host!.session.inboxAsk = inboxAsk;
    extendHost([capability]);
    const listed = { ...inboxAsk, title: "", url: "", fromList: true as const };
    await renderRemoteProbe(true, { ...shell(), inboxAsk: listed });
    expect(remoteOverrides.session?.inboxAsk).toEqual(inboxAsk);
    await act(async () => void remoteOverrides.onSubmit!("shell", "Check it", []));
    await vi.waitFor(() => expect(sends()).toMatchObject([{ text: "Check it" }]));
  });
});
