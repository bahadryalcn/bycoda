// @vitest-environment happy-dom
import { act, createElement, Fragment, useCallback, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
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
import { rewindConversationBeforeMessage } from "../../sessions/model/conversationRewind";
import { SHELL_FOLLOW_UP_PROMPT } from "../../sessions/model/shellRun";
import type { AgentModel } from "../../sessions/model/models";
import {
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
  preloadRemoteSession,
  resetRemoteSessionCachesForTests,
} from "../model/remoteSessionSnapshotCache";
import {
  REMOTE_CAPABILITIES_TTL_MS,
  adoptRemoteMachineInventory,
  recordRemoteCapabilities,
  rememberRemoteSession,
  remoteSessionFor,
  resetRemoteSessionReadsForTests,
} from "../model/connections";
import { invalidateConnection } from "../model/remoteLifecycle";
import "../model/remoteCommands";
import { remoteCreateIntent, resetRemoteCreateIntentsForTests } from "../model/remoteCreateIntent";
import {
  notifyRemoteRecovered,
  readRemoteConnection,
  resetRemoteHealth,
  subscribeRemoteRecovered,
} from "../model/remoteHealth";
import { resetAutoContinueForTests } from "../../sessions/model/autoContinue";
import {
  admitDurableRemoteCommand,
  readDurableRemoteCommand,
  readDurableRemoteEntry,
  savePendingRemoteCommand,
} from "../model/remoteOutbox";
import { DESKTOP_CONTROL_RECEIPTS_CAPABILITY } from "../model/desktopControlCapability";
import { resetRemoteQueuesForTests } from "../model/useRemoteQueue";
import { resetRemoteMachineChannelsForTests } from "../model/remoteMachineChannel";
import {
  readRemotePageCache,
  writeRemotePageCache,
  type RemotePageSnapshot,
} from "../model/remotePageCache";
import { watchKey, watchRun, watchedRun } from "../model/remoteTurnWatch";
import { clearComposerDraft } from "../../sessions/model/draftCache";
import { captureApprovalRequest, readApprovalIntent } from "../../sessions/model/approvalIntents";
import { captureRemoteSessionActions } from "../model/remoteSessionActions";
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
import { newLocalHostSession } from "../model/newLocalHostSession";
import {
  prefetchLocalSessionPage,
  localSessionPagePreview,
} from "../model/localSessionPagePreview";
import {
  flushHostSessionBindings,
  hostSessionBinding,
  restoreHostSessionShell,
  saveHostSessionBinding,
} from "../model/sessionExecutionBinding";
import { shouldPersistSession, upsertSession } from "../../sessions/data/sessionStore";

const transportProbe = vi.hoisted(() => ({
  current: undefined as RemoteSessionOverrides | undefined,
}));
vi.mock("../model/sessionExecutionBinding", async (original) => ({
  ...(await original<typeof import("../model/sessionExecutionBinding")>()),
  // Real owner hydration/publication is exercised by the Chromium storage suite.
  flushHostSessionBindings: vi.fn().mockResolvedValue(undefined),
}));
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
  isTauri: () => false,
  invoke: vi.fn(),
}));
vi.mock("../../../app/shell/WindowControls", () => ({ WindowControls: () => null }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "main", setTitle: async () => {} }),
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
let steerSupported = false;
let lazyHistorySupported = false;
let inlineSyncSupported = false;
let inlineDelta: SessionSync | undefined;
let conversationRewindSupported = false;
let managedCreationSupported = true;
let contextReplaySupported = true;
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
  answerFailure = undefined;
  receiptRunId = undefined;
  sharedQueueSupported = false;
  hostQueue = { messages: [], revision: 0 };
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
          "workspaces.managed.v1",
          "workspaces.policy.v1",
          ...(creationV2Supported ? ["workspaces.creation.v2"] : []),
          ...(additionalDirsSupported ? ["sessions.additionalDirs.v1", "git.worktreeCreate"] : []),
          ...(managedCreationSupported ? ["sessions.managedCreation.v1"] : []),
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
      if (params.type === "answer" && answerFailure) throw new Error(answerFailure);
      return dispatch(params);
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
    host = {
      ...host,
      revision: host.revision + 1,
      session: {
        ...host.session,
        blocks: [
          ...host.session.blocks,
          { id: command.commandId, role: "user", text: command.text },
        ],
      },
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
    expected.innerHTML = renderToStaticMarkup(
      createElement(HarnessIcon, { harness, className: "size-3.5 shrink-0" }),
    );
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
async function renderRemoteProbe(visible = true, session = shell()) {
  await act(async () =>
    root.render(
      createElement(RemoteSession, {
        shell: session,
        visible,
        onOpenFile: vi.fn(),
        onOpenDiff: vi.fn(),
        onOpenPlan: vi.fn(),
        render: (overrides: RemoteSessionOverrides) => {
          remoteOverrides = overrides;
          return null;
        },
      }),
    ),
  );
  await settle();
}
outputTest(
  openExistingChat,
  () => host!,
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
  expect(document.body.textContent).toContain("Update the Host");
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
        error: expect.stringContaining("Update bycoda Host"),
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

it("allows Host-owned controls on a Host without desktop receipt capability", async () => {
  desktopControlReceiptsSupported = false;
  seedQuestionHost();
  await renderRemoteProbe();
  await act(async () => remoteOverrides.onQuestionReply!("shell", 3, { kind: "skipped" }));
  await settle();
  expect(commands.filter((command) => command.type === "answer")).toHaveLength(1);
});
const remoteDataPhase = () =>
  document.body.querySelector("[data-remote-data-state]")?.getAttribute("data-remote-data-state");
const type = (text: string) => typeText(container, text);
async function send(text: string) {
  await type(text);
  await act(async () => byLabel("Send")!.click());
  await settle();
}

/** Exercise transport admission/recovery below the separately tested UI gate. */
async function sendTransport(text: string) {
  expect(transportProbe.current?.onSubmit).toBeTypeOf("function");
  await act(async () => transportProbe.current!.onSubmit!("shell", text, []));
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
  await render();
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
  expect(byLabel("Add files or skills")?.closest(".hidden")).toBeNull();
  expect(byLabel("Mode")?.closest(".hidden")).toBeNull();
  await act(async () => byLabel("Add files or skills")!.click());
  expect(document.body.textContent).toContain("Upload file");
  // Skills are local-only; the remote add menu offers files alone.
  expect(document.body.textContent).not.toContain("Skills");
  await act(async () => byLabel("Add files or skills")!.click());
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
        { id: "project", cwd: "/home/me/repo" },
        { id: "canonical-project", cwd: "/home/me/repo/" },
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
  expect(composer?.classList.contains("max-w-4xl")).toBe(true);
  // Says it is loading instead of a blank pane, and never offers a new chat.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 550));
  });
  expect(document.body.textContent).toContain("Loading session…");
  expect(document.body.textContent).not.toContain("Work on repo.");

  await act(async () => {
    releaseSync();
    syncDelay = undefined;
  });
  await settle();
  expect(document.body.textContent).toContain("Earlier message");
  expect(document.body.textContent).not.toContain("Loading session…");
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
  expect(flushHostSessionBindings).toHaveBeenCalledWith("shell");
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

  it("describes again after the connection generation changes", async () => {
    await openExisting();
    await act(async () => root.render(null));
    invalidateConnection("env");
    await reopen();
    expect(sessionDescribes()).toBe(1);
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
  branchFailure = "fatal: not a git repository";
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
    "Update bycoda to create managed sessions on this remote Host.",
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
    else await sendTransport(kind === "shell" ? "!git status" : "Keep this message");
    expect(commands).toEqual([]);
    expect(remoteSessionFor("shell")).toBeUndefined();
    expect(await detailsText()).toContain(
      "Update bycoda to create managed sessions on this remote Host.",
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
  const destinations = vi.mocked(invoke).mock.calls.flatMap(([command, input]) => {
    const request = input as { method?: string; machineId?: string } | undefined;
    return command === "remote_request" && request?.method === "commands.dispatch"
      ? [request.machineId]
      : [];
  });
  expect(destinations).toEqual([machine.id, machine.id]);
  expect(remoteSessionFor("shell")).toBe("host-session");
});

it("keeps the projectless draft when its Host does not advertise projectless sessions", async () => {
  await render({ ...shell(), cwd: "~", remoteExecutionEnvironmentId: machine.environmentId });
  await sendTransport("Keep my draft");
  expect(commands).toEqual([]);
  expect(remoteSessionFor("shell")).toBeUndefined();
  expect(document.body.textContent).toContain(
    "This host cannot start sessions without a project. Update it and try again.",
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
  expect(options.map((option) => option.textContent)).toEqual(["Sonnet", "Opus 4.6"]);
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
  await act(async () => byLabel("Remove remote draft")!.click());
  expect(transcriptItems("Review this later")).toHaveLength(0);
  await settle();
  expect(deletedSessions).toEqual([sessionId]);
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

it("transport: shows confirmation progress while an ordinary message is in flight", async () => {
  await render();
  await sendTransport("First");
  let releaseDispatch = () => {};
  dispatchDelay = new Promise<void>((resolve) => {
    releaseDispatch = resolve;
  });

  await type("Second");
  await act(async () => byLabel("Send")!.click());
  expect(document.body.textContent).toContain("Second");
  expect(document.body.textContent).toContain("Waiting for the host to confirm");

  await act(async () => {
    releaseDispatch();
    dispatchDelay = undefined;
  });
  await settle();
  expect(commands.at(-1)).toMatchObject({ type: "send", text: "Second" });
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
  branchActionFailure = "Commit or stash changes on the host before switching branches";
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

it("explains a dropped connection above the session and reconnects from there", async () => {
  explainAtOnce();
  machineDown = unreachable;
  await render();
  expect(document.body.textContent).toContain("Can’t reach Home server");
  // The transport text stays behind Details instead of filling the bar.
  expect(document.body.textContent).not.toContain("The machine did not answer");
  const details = [...document.body.querySelectorAll("button")].find(
    (button) => button.textContent === "Details",
  )!;
  await act(async () => details.click());
  expect(document.querySelector('[aria-label="Error details"]')?.textContent).toContain(
    "The machine did not answer",
  );
  await act(async () => details.click());
  expect(document.body.querySelector("[data-remote-data-state]")).toBeNull();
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

it("keeps a message sent while disconnected in the outbox and sends it once the machine answers", async () => {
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
  expect(await tooltipText(byLabel("Send")!)).toContain("Can’t reach Home server");
  await act(async () => byLabel("Send")!.click());
  await settle();
  await settle();
  // The composer lets go of the message; the view has not loaded its snapshot, so the
  // send waits for the machine instead of failing, and nothing is sent while down.
  expect(container.querySelector("textarea")!.value).toBe("");
  expect(commands).toHaveLength(0);
  machineDown = undefined;
  await act(async () => notifyRemoteRecovered("env"));
  await settle();
  await settle();
  expect(commands.map((command) => command.type)).toEqual(["send"]);
  expect(commands[0]).toMatchObject({ text: "Fix the tests", sessionId: "host-session" });
  expect(
    (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
  ).toBeUndefined();
});

it("transport: keeps a first message visible while disconnected, and sends it once the machine answers", async () => {
  machineDown = unreachable;
  await render();
  await type("Fix the tests");
  await sendTransport("Fix the tests");
  await settle();
  await settle();
  expect(commands).toHaveLength(0);
  expect(container.querySelector("ol[aria-label='Transcript']")?.textContent).toContain(
    "Fix the tests",
  );
  // Waiting for the machine is not a failure: no failed bubble and no Try again.
  expect(document.body.textContent).not.toContain("Couldn’t send the message on Home server");
  expect(
    [...document.body.querySelectorAll("button")].some(
      (button) => button.textContent === "Try again",
    ),
  ).toBe(false);
  machineDown = undefined;
  await act(async () => notifyRemoteRecovered("env"));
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

it("transport: reconnects first and then sends when Send is pressed while disconnected", async () => {
  machineDown = unreachable;
  await render();
  machineDown = undefined;
  await sendTransport("Fix the tests");
  for (let i = 0; i < 4; i++) await settle();
  expect(commands.map((command) => command.type)).toEqual(["create", "send"]);
  expect(commands[1]).toMatchObject({ text: "Fix the tests" });
  expect(container.querySelector("textarea")!.value).toBe("");
});

it("asks to connect the machine when it is not set up on this computer", async () => {
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "remote_machines" ? [] : undefined,
  );
  await render();
  // The reason sits behind the info button; the page states the title and offers Connections.
  expect(document.body.textContent).toContain("This project’s machine isn’t available");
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

function offerRemoteAccounts(includeDefault = true) {
  accountSwitchSupported = true;
  catalog = {
    models: { codex: [gpt] },
    errors: {},
    accounts: {
      codex: [
        ...(includeDefault ? [{ id: "default", label: "Host default" }] : []),
        { id: "remote-work", label: "Remote work" },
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
      const accounts = container.ownerDocument.querySelector(
        '[role="radiogroup"][aria-label="Account"]',
      );
      expect(accounts?.textContent).toContain("Remote work");
      expect(accounts?.textContent).not.toContain("Windows account");
      expect(picker.getAttribute("aria-label")).not.toContain("Unavailable Host account");
    });
    const account = [
      ...container.ownerDocument.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    ].find((button) => button.textContent?.includes("Remote work"))!;
    await act(async () => account.click());
    expect(picker.getAttribute("aria-label")).toContain("Remote work");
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
      else remoteOverrides.onSubmit!("shell", kind === "shell" ? "!echo fixture" : "new send", []);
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

it.each([undefined, 2])(
  "authority intent: keeps old queued generation %s held instead of inheriting the displayed floor",
  async (authorityGeneration) => {
    openExistingChat({ authorityGeneration: 3 });
    const row = {
      id: "old-row",
      text: "retained queue text",
      attachments: [],
      ...(authorityGeneration === undefined ? {} : { authorityGeneration }),
    };
    savedQueue = [row];
    await renderRemoteProbe();
    await expect(remoteOverrides.onResumeQueue!("shell")).rejects.toThrow(
      "earlier session authority",
    );
    expect(remoteOverrides.session?.queuedMessages).toEqual([row]);
    expect(commands).toEqual([]);
  },
);

it("authority intent: new queued rows retain their displayed generation before persistence", async () => {
  openRunningChat();
  host = { ...host!, authorityGeneration: 3 };
  await renderRemoteProbe();
  await act(async () => {
    remoteOverrides.onSubmit!("shell", "new queued intent", [], { followUpBehavior: "queue" });
  });
  await settle();
  expect(remoteOverrides.session?.queuedMessages?.[0]).toMatchObject({
    authorityGeneration: 3,
    text: "new queued intent",
  });
  expect(queueWrites.at(-1)).toMatchObject({
    queue: [expect.objectContaining({ authorityGeneration: 3 })],
  });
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
    ).toThrow(failure === "capability" ? /Update the Host/ : /cannot be verified/);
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

it("does not poll transcript content for a hidden machine.changes session", async () => {
  lazyHistorySupported = true;
  await render(shell(), { visible: false });
  expect(
    vi.mocked(invoke).mock.calls.some(([, input]) => {
      const method = (input as { method?: string } | undefined)?.method;
      return method === "sessions.sync" || method === "sessions.page" || method === "models.list";
    }),
  ).toBe(false);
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
  await vi.waitFor(() => expect(remoteDataPhase()).toBe("loading"));
  release();
  await vi.waitFor(() => expect(remoteDataPhase()).toBe("ready"));
  expect(
    await tooltipText(container.querySelector<HTMLElement>("[data-remote-data-state] button")!),
  ).toContain("Last verified");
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
  expect(remoteDataPhase()).toBe("ready");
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
  expect(remoteDataPhase()).toBe("ready");
});

it("keeps the transcript on disconnect, shows one connection notice and reconnects to verified empty", async () => {
  explainAtOnce();
  lazyHistorySupported = true;
  openExistingChat();
  await render();
  await vi.waitFor(() => expect(remoteDataPhase()).toBe("ready"));
  machineDown = unreachable;
  await act(async () => byLabel("Refresh conversation")!.click());
  await vi.waitFor(() => expect(document.body.textContent).toContain("Can’t reach Home server"));
  expect(document.body.textContent).toContain("Earlier reply");
  expect(document.body.querySelector("[data-remote-data-state]")).toBeNull();
  expect(document.body.textContent).not.toContain("Couldn’t refresh conversation");
  machineDown = undefined;
  host = { ...host!, revision: host!.revision + 1, session: { ...host!.session, blocks: [] } };
  await act(async () =>
    [...document.body.querySelectorAll("button")]
      .find((button) => button.textContent === "Reconnect")!
      .click(),
  );
  await vi.waitFor(() => expect(remoteDataPhase()).toBe("empty"));
  expect(document.body.textContent).not.toContain("Earlier reply");
});

it("keeps the pane online and its transcript through one timed-out read, without a recovery reload", async () => {
  explainAtOnce();
  openExistingChat();
  await render();
  await vi.waitFor(() => expect(remoteDataPhase()).toBe("ready"));
  const recovered = vi.fn();
  const unsubscribe = subscribeRemoteRecovered(recovered);
  const statusChanges = vi.fn();
  window.addEventListener("bycoda:remote-machine-status", statusChanges);
  machineDown = "[RPC_TIMEOUT] the Host did not answer in time";
  await act(async () => byLabel("Refresh conversation")!.click());
  await settle();
  await settle();
  // The manual refresh stays pending until the retry answers; it is not an error.
  expect(remoteDataPhase()).not.toBe("error");
  expect(document.body.textContent).toContain("Earlier reply");
  expect(document.body.textContent).not.toContain("Can’t reach Home server");
  // No offline status was published, so nothing announces a recovery later.
  expect(statusChanges).not.toHaveBeenCalled();
  expect(recovered).not.toHaveBeenCalled();
  window.removeEventListener("bycoda:remote-machine-status", statusChanges);
  unsubscribe();
});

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
  expect(document.body.querySelector("[data-remote-data-state]")).toBeNull();
  expect(document.body.textContent).not.toContain(
    "Could not load queued messages. Sending is held",
  );
  expect(
    [...document.body.querySelectorAll("button")].filter(
      (button) => button.textContent === "Reload queue",
    ),
  ).toHaveLength(0);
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

it("keeps an independent queue-storage retry available beside a connection problem", async () => {
  explainAtOnce();
  queueReadFailed = true;
  machineDown = unreachable;
  openExistingChat();
  await renderRemoteProbe();
  await vi.waitFor(() => {
    expect(document.body.textContent).toContain("queue storage unavailable");
    expect(
      [...document.body.querySelectorAll("button")].filter(
        (button) => button.textContent === "Reconnect",
      ),
    ).toHaveLength(1);
  });
  const queueNotice = [...document.querySelectorAll("[data-toast-tone]")].find((notice) =>
    notice.textContent?.includes("queue storage unavailable"),
  );
  expect(
    [...queueNotice!.querySelectorAll("button")].filter(
      (button) => button.textContent === "Reload queue",
    ),
  ).toHaveLength(1);
});

it("refreshes without remounting the composer or clearing its draft", async () => {
  lazyHistorySupported = true;
  openExistingChat();
  await render();
  await vi.waitFor(() => expect(remoteDataPhase()).toBe("ready"));
  await type("keep this unsent draft");
  const composer = container.querySelector("textarea");
  let release!: () => void;
  syncDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  await act(async () => byLabel("Refresh conversation")!.click());
  await vi.waitFor(() => expect(remoteDataPhase()).toBe("refreshing"));
  expect(container.querySelector("textarea")).toBe(composer);
  expect(container.querySelector("textarea")!.value).toBe("keep this unsent draft");
  release();
  await vi.waitFor(() => expect(remoteDataPhase()).toBe("ready"));
  expect(container.querySelector("textarea")).toBe(composer);
  expect(container.querySelector("textarea")!.value).toBe("keep this unsent draft");
});

it("retries a failed content read when the healthy control channel has no revision hint", async () => {
  lazyHistorySupported = true;
  openExistingChat();
  await render();
  await vi.waitFor(() => expect(remoteDataPhase()).toBe("ready"));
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
  await act(async () => byLabel("Refresh conversation")!.click());
  await vi.waitFor(() => expect(failed).toBe(true));
  expect(machineSessionRevisionHint).toBeUndefined();
  await vi.waitFor(() => expect(remoteDataPhase()).toBe("ready"), { timeout: 4_000 });
  expect(container.querySelector("textarea")).toBe(composer);
  expect(composer!.value).toBe("keep the draft while reconnecting");
});

it("reopens a cached conversation as refreshing, not as an unverified notice", async () => {
  openExistingChat();
  await render();
  await vi.waitFor(() => expect(remoteDataPhase()).toBe("ready"));
  await act(async () => root.unmount());
  root = createRoot(container);
  let release!: () => void;
  syncDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  await render();
  expect(remoteDataPhase()).toBe("refreshing");
  expect(document.body.textContent).not.toContain("Updates have not been verified");
  syncDelay = undefined;
  await act(async () => release());
  await vi.waitFor(() => expect(remoteDataPhase()).toBe("ready"));
});

it("marks known revision updates refreshing and settles on the new owner snapshot", async () => {
  lazyHistorySupported = true;
  openExistingChat();
  await render();
  await vi.waitFor(() => expect(remoteDataPhase()).toBe("ready"));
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
  machineSessionRevisionHint = host!.revision;
  await vi.waitFor(() => expect(remoteDataPhase()).toBe("refreshing"));
  release();
  await vi.waitFor(() => expect(document.body.textContent).toContain("Updated on host"));
  expect(remoteDataPhase()).toBe("ready");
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
        message: "This conversation was deleted on the host.",
        tone: "info",
      }),
    ),
  );
  expect(container.querySelector("[data-remote-data-state]")).toBeNull();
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

slow("uses the tail baseline when the control channel recovers with a reset", async () => {
  lazyHistorySupported = true;
  openExistingChat();
  await render();
  await vi.waitFor(() => expect(remoteDataPhase()).toBe("ready"));
  const tailReads = () =>
    vi.mocked(invoke).mock.calls.filter((call) => {
      const input = call[1] as { method?: string; params?: { before?: number } } | undefined;
      return input?.method === "sessions.page" && input.params?.before === undefined;
    }).length;
  const previousTailReads = tailReads();

  await act(async () => {
    machineChangesFailure = "control channel unavailable";
    machineChangesReset = true;
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  expect(remoteDataPhase()).toBe("stale");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 7_500));
  });
  expect(tailReads()).toBeGreaterThan(previousTailReads);
  expect(remoteDataPhase()).toBe("ready");
});

slow(
  "does not start a content read when a recovered control channel reports deletion",
  async () => {
    lazyHistorySupported = true;
    openExistingChat();
    await render();
    await vi.waitFor(() => expect(remoteDataPhase()).toBe("ready"));
    await act(async () => {
      machineChangesFailure = "control channel unavailable";
      machineSessionDeleted = true;
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(remoteDataPhase()).toBe("stale");
    const contentReads = vi.mocked(invoke).mock.calls.filter((call) => {
      const input = call[1] as { method?: string } | undefined;
      return input?.method === "sessions.sync" || input?.method === "sessions.page";
    }).length;

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 7_500));
    });
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("This conversation was deleted on the host."),
    );
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 150)));
    expect(
      vi.mocked(invoke).mock.calls.filter((call) => {
        const input = call[1] as { method?: string } | undefined;
        return input?.method === "sessions.sync" || input?.method === "sessions.page";
      }),
    ).toHaveLength(contentReads);
  },
);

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

slow("configures the restored queued model and effort before dispatch", async () => {
  openExistingChat();
  providers = ["codex", "cursor"];
  harnessSwitchSupported = true;
  catalog = { models: { codex: [gpt], cursor: [cursor] }, errors: {} };
  host!.session = { ...host!.session, harness: "cursor", model: cursor.id };
  savedQueue = [
    {
      id: "saved-target",
      text: "use my original effort",
      attachments: [],
      modelTarget: {
        harness: "codex",
        model: gpt.id,
        modelSettings: { reasoningEffort: "high" },
      },
    },
  ];
  await render();
  await vi.waitFor(() => expect(queueCard()?.textContent).toContain("restored"));
  await act(async () =>
    [...queueCard()!.querySelectorAll("button")]
      .find((button) => button.textContent?.includes("Send next"))!
      .click(),
  );
  await vi.waitFor(() => expect(sends()).toHaveLength(1), { timeout: 8_000 });
  expect(commands[0]).toMatchObject({
    type: "configure",
    harness: "codex",
    model: gpt.id,
    modelSettings: { reasoningEffort: "high" },
  });
  expect(commands[1]).toMatchObject({
    type: "send",
    text: "use my original effort",
  });
  expect(host!.session.modelSettings).toEqual({ reasoningEffort: "high" });
});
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

it("shows host activity alongside a preserved local conversation conflict", async () => {
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input) =>
    command === "list_claude_commands" ? [] : original(command, input),
  );
  const session = {
    ...shell(),
    cwd: "/repo",
    continuingElsewhere: true,
    adoptedSyncConflict: true,
    blocks: [{ id: "u", role: "user", text: "local edit" } as Block],
  };
  await render(session);
  expect(
    Array.from(container.querySelectorAll('[role="status"]')).some((node) =>
      node.textContent?.includes("This conversation is running in the background"),
    ),
  ).toBe(true);
  // Sending is not refused: the message waits in the shared queue instead.
  expect(container.querySelector('button[aria-label^="Send."]')).toBeNull();
  expect(
    Array.from(container.querySelectorAll('[role="status"]'))
      .map((node) => node.textContent)
      .join(" "),
  ).toContain("catching up with the local Host");
  expect(document.body.textContent).toContain("local edit");
  expect(byLabel("Stop")).not.toBeNull();
  await render({ ...session, continuingElsewhere: undefined });
  expect(byLabel("Stop")).toBeNull();
  expect(document.body.textContent).not.toContain("running in the background");
  expect(
    Array.from(container.querySelectorAll('[role="status"]'))
      .map((node) => node.textContent)
      .join(" "),
  ).toContain("catching up with the local Host");
});

it("refreshes an adopted conversation without remounting or clearing its unsent composer", async () => {
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, input) =>
    command === "list_claude_commands" ? [] : original(command, input),
  );
  const session = {
    ...shell(),
    cwd: "/repo",
    continuingElsewhere: true,
    adoptedSyncConflict: true,
    blocks: [{ id: "u", role: "user", text: "local edit" } as Block],
  };
  const onRefreshAdoptedSession = vi.fn(async () => true);
  await render(session, { onRefreshAdoptedSession });
  await type("my unsent draft");
  const composer = container.querySelector("textarea")!;
  const refreshButton = [...document.body.querySelectorAll("button")].find(
    (button) => button.textContent === "Sync conversation",
  )!;
  await act(async () => refreshButton.click());
  expect(onRefreshAdoptedSession).toHaveBeenCalledExactlyOnceWith(session.id);
  await render(
    {
      ...session,
      continuingElsewhere: undefined,
      adoptedSyncConflict: undefined,
      blocks: [{ id: "u", role: "user", text: "latest host conversation" } as Block],
    },
    { onRefreshAdoptedSession },
  );
  expect(container.querySelector("textarea")).toBe(composer);
  expect(composer.value).toBe("my unsent draft");
  expect(document.body.textContent).toContain("latest host conversation");
  // A plain sync never makes a copy: two changed versions are the user's to answer.
  expect(document.body.textContent).toContain("Conversation synced.");
  expect(document.body.textContent).not.toContain("(local copy)");
  // Composer drafts survive mounts; leave the next test an empty composer.
  await type("");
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
  expect(document.body.textContent).toContain("Update bycoda Host");
  // The draft is remembered across mounts; leave the composer empty.
  await type("");
});

slow("queues a message sent during a host turn and sends it when the turn ends", async () => {
  openRunningChat();
  await render();
  await whenStopShown();
  await type("Also update the docs");
  await act(async () => byLabel("Queue message")!.click());
  await settle();
  expect(commands).toHaveLength(0);
  expect(queueCard()?.textContent).toContain("Also update the docs");
  // A host turn cannot be steered.
  expect(queueCard()?.textContent).not.toContain("Steer");
  expect(container.querySelector("textarea")!.value).toBe("");
  expect(queueWrites.at(-1)).toMatchObject({
    sessionId: "host-session",
    queue: [
      expect.objectContaining({
        text: "Also update the docs",
        modelTarget: {
          harness: "codex",
          model: gpt.id,
          modelSettings: { ...host!.session.modelSettings },
        },
      }),
    ],
  });

  endTurn();
  await vi.waitFor(() => expect(sends()).toHaveLength(1), { timeout: 5_000 });
  expect(sends()[0]).toMatchObject({
    text: "Also update the docs",
    sessionId: "host-session",
  });
  await settle();
  expect(queueCard()).toBeNull();
  expect(queueWrites.at(-1)).toMatchObject({ queue: null });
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

slow("brings a saved queue back after a restart and waits for Send next", async () => {
  savedQueue = [
    { id: "q1", text: "saved one", attachments: [] },
    { id: "q2", text: "saved two", attachments: [] },
  ];
  openExistingChat();
  await render();
  await settle();
  expect(queueCard()?.textContent).toContain("2 queued messages restored");
  expect(queueCard()?.textContent).toContain("saved one");
  // The chat is idle, yet nothing is sent on its own.
  await settle();
  expect(commands).toHaveLength(0);

  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>("[data-message-queue] button")]
      .find((button) => button.textContent?.includes("Send next"))!
      .click(),
  );
  await vi.waitFor(() => expect(sends()).toHaveLength(2), { timeout: 5_000 });
  expect(sentTexts()).toEqual(["saved one", "saved two"]);
});

slow("dispatches only the selected idle queue row and keeps the other rows paused", async () => {
  steerSupported = true;
  savedQueue = [
    { id: "a", text: "saved one", attachments: [] },
    { id: "b", text: "selected two", attachments: [] },
  ];
  openExistingChat();
  await renderRemoteProbe();
  await settle();
  expect(sends()).toHaveLength(0);
  await act(async () => remoteOverrides.onSteerQueuedMessage!("shell", "b"));
  await vi.waitFor(() => expect(sends()).toHaveLength(1));
  await settle();
  expect(sentTexts()).toEqual(["selected two"]);
  expect(remoteOverrides.session?.queuedMessages?.map((row) => row.id)).toEqual(["a"]);
  expect(remoteOverrides.session?.queueStatus).toBe("paused");
});

slow(
  "keeps a selected row and its action pending until the host acknowledges steering",
  async () => {
    steerSupported = true;
    savedQueue = [{ id: "selected", text: "steer this task", attachments: [] }];
    openRunningChat();
    await renderRemoteProbe();
    await settle();
    let release!: () => void;
    dispatchDelay = new Promise<void>((resolve) => {
      release = resolve;
    });
    let action!: ReturnType<NonNullable<SessionPaneProps["onSteerQueuedMessage"]>>;
    let finished = false;
    await act(async () => {
      action = remoteOverrides.onSteerQueuedMessage!("shell", "selected");
      void Promise.resolve(action).then(() => {
        finished = true;
      });
    });
    await settle();
    expect(finished).toBe(false);
    expect(remoteOverrides.session?.queuedMessages?.map((row) => row.id)).toEqual(["selected"]);
    await act(async () => {
      dispatchDelay = undefined;
      release();
      expect(await action).toBe(true);
    });
    await settle();
    expect(remoteOverrides.session?.queuedMessages ?? []).toEqual([]);
    expect(commands.filter((command) => command.type === "steer")).toHaveLength(1);
  },
);

slow("resumes a restored queue during a busy turn without sending another turn", async () => {
  savedQueue = [{ id: "next", text: "after this turn", attachments: [] }];
  openRunningChat();
  await renderRemoteProbe();
  await settle();
  await act(async () => {
    expect(await remoteOverrides.onResumeQueue!("shell")).toMatchObject({ kind: "waiting" });
  });
  expect(commands).toHaveLength(0);
  expect(remoteOverrides.session?.queueStatus).toBe("active");
  expect(remoteOverrides.session?.queuedMessages).toHaveLength(1);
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

slow("keeps one chat's queue from showing on another", async () => {
  savedQueue = [{ id: "q1", text: "belongs to the first", attachments: [] }];
  openExistingChat();
  await render();
  await settle();
  expect(queueCard()?.textContent).toContain("belongs to the first");
  savedQueue = null;
  host = { ...host!, session: { ...host!.session, id: "other-session" } };
  await act(async () => rememberRemoteSession("shell", "other-session"));
  await settle();
  expect(queueCard()).toBeNull();
});

slow(
  "holds sends after a queue read failure and retries the saved queue without overwriting it",
  async () => {
    savedQueue = [{ id: "saved", text: "Keep this stored message", attachments: [] }];
    queueReadFailed = true;
    openExistingChat();
    await renderRemoteProbe();
    await vi.waitFor(() =>
      expect(remoteOverrides.sendBlockedReason).toContain("Could not load queued messages"),
    );
    await act(async () => {
      expect(remoteOverrides.onSubmit!("shell", "New message", [])).toBe(false);
    });
    expect(queueWrites).toEqual([]);
    expect(commands).toEqual([]);
    queueReadFailed = false;
    const retry = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent === "Reload queue",
    )!;
    await act(async () => retry.click());
    await settle();
    expect(remoteOverrides.session?.queuedMessages).toEqual(savedQueue);
    expect(remoteOverrides.session?.queueStatus).toBe("restored");
    expect(remoteOverrides.sendBlockedReason).toBeUndefined();
    expect(queueWrites).toEqual([]);
  },
);

it.each([undefined, "host" as const])(
  "steers a host-owned remote turn with desktop sync provenance (owner=%s)",
  async (executionOwner) => {
    steerSupported = true;
    openRunningChat();
    host = { ...host!, desktop: { updatedAt: 0 }, executionOwner };
    await renderRemoteProbe();
    expect(remoteOverrides.remoteFeatures.steer).toBe(true);
    await act(async () => {
      expect(remoteOverrides.onSubmit!("shell", "Redirect the host turn", [])).toBe(true);
    });
    await settle();
    expect(commands.filter((command) => command.type === "steer")).toHaveLength(1);
    expect(remoteOverrides.session?.queuedMessages ?? []).toHaveLength(0);
  },
);

it.each([undefined, "desktop" as const])(
  "queues remote follow-ups behind a desktop-owned turn without a notice row (owner=%s)",
  async (executionOwner) => {
    steerSupported = true;
    openRunningChat();
    host = { ...host!, desktop: { updatedAt: 1 }, runId: "desktop", executionOwner };
    await renderRemoteProbe();
    expect(remoteOverrides.remoteFeatures.steer).toBe(false);
    expect(document.body.textContent).not.toContain("running in the desktop app");
    await act(async () => {
      expect(remoteOverrides.onSubmit!("shell", "After the desktop turn", [])).toBe(true);
    });
    await settle();
    expect(commands.filter((command) => command.type === "steer")).toHaveLength(0);
    expect(remoteOverrides.session?.queuedMessages?.map((row) => row.text)).toEqual([
      "After the desktop turn",
    ]);
  },
);

it("shows follow-up attachment preparation and refuses repeated Send while keeping explicit Queue", async () => {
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
  expect(document.body.textContent).toContain("Preparing the message and attachments");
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
  expect(document.body.textContent).not.toContain("Preparing the message and attachments");
  expect(commands.filter((command) => command.type === "steer")).toHaveLength(1);
  expect(remoteOverrides.session?.queuedMessages?.map((row) => row.text)).toEqual([
    "Explicitly queued",
  ]);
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
  await act(async () => byLabel("Send")!.click());
  await settle();
  expect(commands.filter((command) => command.type === "steer")).toHaveLength(1);
  expect(commands.find((command) => command.type === "steer")).toMatchObject({
    text: "Please change direction",
    sessionId: "host-session",
    runId: host!.runId,
  });
  expect(sends()).toHaveLength(0);
  expect(queueCard()).toBeNull();
  expect(container.querySelector("[data-composer-tips]")).not.toBeNull();
});

slow(
  "retains rejected steering once in a paused queue with its attachment and model target",
  async () => {
    steerSupported = true;
    steerFailure = "Host rejected request: The turn ended before steering arrived";
    openRunningChat();
    await renderRemoteProbe();
    await act(async () => {
      expect(
        remoteOverrides.onSubmit!("shell", "Keep this follow-up", [
          {
            id: "rejected-file",
            name: "note.txt",
            kind: "file",
            mimeType: "text/plain",
            size: 1,
            data: "eA==",
          },
        ]),
      ).toBe(true);
    });
    await settle();
    expect(remoteOverrides.session?.queueStatus).toBe("paused");
    expect(remoteOverrides.session?.queuedMessages).toHaveLength(1);
    expect(queueWrites.at(-1)).toMatchObject({
      queue: [
        {
          text: "Keep this follow-up",
          attachments: [{ id: "rejected-file", name: "note.txt" }],
          modelTarget: { harness: "codex", model: gpt.id },
        },
      ],
    });
    expect(
      (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
    ).toBeUndefined();
    endTurn();
    await settle();
    expect(sends()).toHaveLength(0);
  },
);

it("queues a follow-up refused because a desktop owns the turn without pausing the queue", async () => {
  steerSupported = true;
  steerFailure =
    "Host rejected request: This desktop-owned turn cannot be redirected through the host. Queue the message or stop it first.";
  openRunningChat();
  await renderRemoteProbe();
  await act(async () => {
    expect(remoteOverrides.onSubmit!("shell", "Send this after the turn", [])).toBe(true);
  });
  await settle();
  expect(remoteOverrides.session?.queuedMessages?.map((row) => row.text)).toEqual([
    "Send this after the turn",
  ]);
  expect(remoteOverrides.session?.queueStatus).toBe("active");
}, 20_000);

it("queues a send the host refuses with LEASE_HELD while the desktop runs a turn: not paused, no error, no failed message", async () => {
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
  // The desktop's turn is visible, then ends: the same message goes out, once.
  sendFailure = undefined;
  setHost({ status: "running", runId: "run-9", busy: true });
  await settle();
  expect(sends()).toHaveLength(0);
  endTurn();
  await vi.waitFor(() => expect(sentTexts()).toEqual(["Typed while the desktop was busy"]), {
    timeout: 8_000,
  });
}, 30_000);

slow(
  "keeps a refused follow-up in the shared queue while the desktop is claiming one of its rows",
  async () => {
    sharedQueueSupported = true;
    steerSupported = true;
    steerFailure = "Host rejected request: steering unavailable";
    hostQueue = {
      messages: [{ id: "claimed", text: "being sent", attachments: [] }],
      revision: 3,
      status: "active",
      claim: { id: "claimed", clientId: "desktop:win", token: "t" },
    };
    openRunningChat();
    await renderRemoteProbe();
    await act(async () => {
      expect(remoteOverrides.onSubmit!("shell", "Keep this follow-up", [])).toBe(true);
    });
    // The composer let go of the text. The queue is busy for a moment: it is not lost.
    setTimeout(() => {
      hostQueue = {
        ...hostQueue,
        messages: hostQueue.messages.slice(1),
        claim: undefined,
        revision: 4,
      };
    }, 300);
    await vi.waitFor(
      () => expect(hostQueue.messages.map((row) => row.text)).toEqual(["Keep this follow-up"]),
      { timeout: 8_000 },
    );
    expect(hostQueue.status).toBe("paused");
  },
);

slow(
  "shows a follow-up the queue could not keep, with a reason and Try again, instead of dropping it",
  async () => {
    sharedQueueSupported = true;
    steerSupported = true;
    steerFailure = "Host rejected request: steering unavailable";
    hostQueue = {
      messages: [{ id: "claimed", text: "being sent", attachments: [] }],
      revision: 3,
      status: "active",
      claim: { id: "claimed", clientId: "desktop:win", token: "t" },
    };
    openRunningChat();
    await render();
    await whenStopShown();
    await type("Do not lose me");
    await act(async () => byLabel("Send")!.click());
    await vi.waitFor(
      () => expect(document.body.textContent).toContain("could not be saved to the queue"),
      {
        timeout: 12_000,
      },
    );
    expect(container.querySelector("ol[aria-label='Transcript']")?.textContent).toContain(
      "Do not lose me",
    );
    expect(
      [...document.body.querySelectorAll("button")].some((button) =>
        button.textContent?.includes("Try again"),
      ),
    ).toBe(true);
    expect(hostQueue.messages.map((row) => row.text)).toEqual(["being sent"]);
  },
);

slow(
  "reserves queue space for a rejected follow-up while its attachment is uploading",
  async () => {
    steerSupported = true;
    steerFailure = "Host rejected request: steering unavailable";
    savedQueue = Array.from({ length: 99 }, (_, index) => ({
      id: `saved-${index}`,
      text: `saved ${index}`,
      attachments: [],
    }));
    openRunningChat();
    await renderRemoteProbe();
    let release!: () => void;
    attachmentReadDelay = new Promise<void>((resolve) => {
      release = resolve;
    });
    await act(async () => {
      expect(
        remoteOverrides.onSubmit!("shell", "Preserve the refused follow-up", [
          {
            id: "reserved-file",
            name: "note.txt",
            kind: "file",
            mimeType: "text/plain",
            size: 1,
            path: "C:/fictional/note.txt",
          },
        ]),
      ).toBe(true);
    });
    await act(async () => {
      expect(remoteOverrides.onSubmit!("shell", "No room for this message", [])).toBe(false);
    });
    await act(async () => {
      attachmentReadDelay = undefined;
      release();
    });
    await settle();
    expect(remoteOverrides.session?.queuedMessages).toHaveLength(100);
    expect(remoteOverrides.session?.queuedMessages?.at(-1)?.text).toBe(
      "Preserve the refused follow-up",
    );
    expect(remoteOverrides.session?.queueStatus).toBe("paused");
  },
);

slow(
  "retires a pending steer on recovered pre-write refusal without sending it again",
  async () => {
    steerSupported = true;
    commandStatusSupported = true;
    steerFailure = "The host did not confirm the request";
    openRunningChat();
    const original = vi.mocked(invoke).getMockImplementation()!;
    let attempts = 0;
    vi.mocked(invoke).mockImplementation(async (command, input) => {
      const request = input as { method?: string; params?: HostCommand };
      if (request?.method === "commands.dispatch" && request.params?.type === "steer") attempts++;
      if (request?.method === "commands.status") {
        statusRequests.push(request.params!.commandId);
        throw new Error("Host rejected request: The active turn is not ready for steering.");
      }
      return original(command, input);
    });
    await render();
    await whenStopShown();
    await send("Keep my follow-up");
    await vi.waitFor(async () => {
      expect(statusRequests.length).toBeGreaterThan(0);
      expect(
        (await readDurableRemoteCommand(projectKey, "env", "host-session", "shell")).command,
      ).toBeFalsy();
    });
    expect(attempts).toBe(1);
  },
);

slow(
  "keeps ambiguous steering under its original outbox ID without creating a second queued send",
  async () => {
    steerSupported = true;
    steerFailure = "The host did not confirm the request";
    openRunningChat();
    await render();
    await whenStopShown();
    await send("Verify before sending again");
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
  "holds host-owned pending follow-up drafts and retries an undelivered draft once after the run settles",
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
          block.id === followup.id ? { ...block, followUpDelivery: "undelivered" } : block,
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
    expect(document.body.textContent).not.toContain("Couldn’t send the message");
  },
);

slow(
  "transport: Stop invalidates reconnect preparation before any conversation or turn is launched",
  async () => {
    machineDown = unreachable;
    await render();
    let release!: () => void;
    describeDelay = new Promise<void>((resolve) => {
      release = resolve;
    });
    machineDown = undefined;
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
  await act(async () => byLabel("Send")!.click());
  await settle();
  await act(async () => byLabel("Stop")!.click());
  await settle();
  expect(commands.some((command) => command.type === "cancel")).toBe(true);
  release();
  dispatchDelay = undefined;
  await settle();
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
  expect(notice?.textContent).toContain("The host stopped this turn before it finished");
  await act(async () =>
    [...notice!.querySelectorAll("button")]
      .find((button) => button.textContent?.includes("Continue"))!
      .click(),
  );
  await vi.waitFor(() => expect(continues()).toHaveLength(1), {
    timeout: 5_000,
  });
});

slow("never continues on its own when messages are queued; it offers Continue", async () => {
  savedQueue = [{ id: "q1", text: "queued already", attachments: [] }];
  lostTurn();
  watchRun(watchKey("env", "host-session"), "run-1");
  await render();
  await settle();
  await settle();
  expect(commands).toHaveLength(0);
  expect(container.querySelector("[data-interrupted-turn]")).not.toBeNull();
  expect(queueCard()?.textContent).toContain("1 queued message restored");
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
    await vi.waitFor(() => expect(remoteDataPhase()).toBe("ready"));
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
    await vi.waitFor(() => expect(remoteDataPhase()).toBe("ready"));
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
              ? [{ id: intent.firstTurn.commandId, role: "user", text: intent.firstTurn.text }]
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
  expect(shouldPersistSession({ ...session, blocks: host!.session.blocks })).toBe(false);
  await upsertSession({ ...session, blocks: host!.session.blocks });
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
  const restored = restoreHostSessionShell(session.id)!;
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
