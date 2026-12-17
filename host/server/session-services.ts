import {
  type HostSession,
  type HostSessionSummary,
  type SessionSync,
  type SessionSyncResponse,
} from "../../src/features/connections/model/protocol";
import { resolveAttachments } from "../attachments/attachments";
import { deferMissingPreviews } from "../attachments/attachment-ingest";
import { queueMergeFailure } from "../../src/features/connections/model/sharedQueue";
import { browseHostDirectories, createHostDirectory } from "../browser/browse";
import { initializeEmptyProjectRepository } from "../git/git-init";
import { hostGitExec } from "../git/git-exec-pool";
import { dirname } from "node:path";
import { mkdir, rm, stat } from "node:fs/promises";
import { createProjectsService } from "../domains/projects/service";
import {
  createSessionQueueService,
  type SessionQueueAction,
} from "../domains/sessions/queue-service";
import { createSessionReadService } from "../domains/sessions/service";
import { assertSessionReference } from "../sessions/session-reference";
import {
  partialSessionSync,
  previewRewindHistory,
  previewSession,
  transcriptPage,
  withHead,
} from "../sessions/transcriptPage";
import type { ServerBindings } from "./bindings";
import { clientMessageQueue } from "../sessions/client-message-queue";
import { parseQueueAttachments } from "../sessions/session-queue";
import { assertDomainAuthority } from "../domains/context";
import { readInlineVisual } from "../conversation/inline-visual-store";
import { inlineVisualIds } from "../conversation/inline-visual-retention";
export function createSessionServicesRuntime(
  dependencies: Pick<
    ServerBindings,
    | "namedProjects"
    | "desktop"
    | "engine"
    | "projectSessionList"
    | "readSessionView"
    | "transcriptPages"
    | "transfers"
    | "revisionWaits"
    | "sessionSourceEpoch"
    | "queueSessionKnown"
    | "sessionQueues"
    | "attachmentOwnership"
    | "localSessionReference"
  > & { mcpHub: Pick<ServerBindings["mcpHub"], "warmProject"> },
) {
  const projectsService = createProjectsService({
    list: dependencies.namedProjects,
    clonePorts: {
      exec: hostGitExec.exec.bind(hostGitExec),
      folders: {
        exists: (path) =>
          stat(path).then(
            () => true,
            () => false,
          ),
        // mkdir without recursion fails when anything already exists, so a true result is a folder this call created.
        claim: (path) =>
          mkdir(path).then(
            () => true,
            (error: NodeJS.ErrnoException) => {
              if (error.code === "EEXIST") return false;
              throw error;
            },
          ),
        remove: (path) => rm(path, { recursive: true, force: true }),
      },
    },
    directoryPorts: {
      directory: async (context) =>
        dependencies.desktop.live.projectDirectory(
          await dependencies.engine.store.directoryProjects(),
          dependencies.engine.store.environmentId,
          dependencies.desktop.live.groupLock.access(context.principalId),
        ),
      icons: async (context) =>
        dependencies.desktop.live.projectIcons(
          await dependencies.engine.store.directoryProjects(),
          dependencies.engine.store.environmentId,
          dependencies.desktop.live.groupLock.access(context.principalId),
        ),
      browse: browseHostDirectories,
      createDirectory: createHostDirectory,
      open: async (cwd, authorized, context) => {
        const authority = context.principalId
          ? await dependencies.engine.store.deviceAuthorityByHash(context.principalId)
          : undefined;
        const project = await dependencies.engine.store.db.withAuthorization(authorized, () =>
          dependencies.engine.openProject(
            cwd,
            authority?.kind === "phone" && !authority.localDesktop,
          ),
        );
        // Assistant, crew and remote clients all create a project as a new folder.
        await initializeEmptyProjectRepository(project.cwd);
        dependencies.mcpHub?.warmProject(project.cwd);
        return project;
      },
    },
  });
  const sessionService = createSessionReadService<
    HostSession,
    Extract<SessionSync, { kind: "delta" }>["value"],
    HostSessionSummary,
    SessionSyncResponse
  >({
    repository: {
      projectList: dependencies.projectSessionList,
      session: (id, signal) => dependencies.engine.store.session(id, signal),
      revision: async (id) => {
        const store = dependencies.engine.store;
        const metadata = await store.sessionReadMetadata(id);
        return metadata?.revision ?? (await store.session(id)).revision;
      },
      sessionSync: (id, revision, signal) =>
        dependencies.engine.store.sessionSync(id, revision, signal),
      readView: dependencies.readSessionView,
    },
    visuals: {
      contains: (blocks, id) => inlineVisualIds({ blocks }).includes(id),
      read: (id) => readInlineVisual(dirname(dependencies.engine.store.attachmentDir), id),
    },
    transcript: {
      prepareAttachments: (blocks) => deferMissingPreviews(dependencies.engine.store, blocks),
      page: (read, id, before, revision, preview, digests) =>
        dependencies.transcriptPages.page(
          read,
          id,
          before,
          revision,
          preview,
          digests,
          (blocks, start, end) =>
            deferMissingPreviews(dependencies.engine.store, blocks, start, end),
        ),
      preview: previewSession,
      summaryPage: (value) => transcriptPage(value, undefined, undefined, true),
      partial: partialSessionSync,
      withHead,
      previewRewindHistory,
    },
    transfers: dependencies.transfers,
    revisionWaits: dependencies.revisionWaits,
    sourceEpoch: dependencies.sessionSourceEpoch,
    assertReference: (id, reference) =>
      assertSessionReference(
        {
          environmentId: dependencies.engine.store.environmentId,
          database: dependencies.engine.store.db,
          localReference: dependencies.localSessionReference,
        },
        id,
        reference,
      ),
  });
  const sessionQueueService = createSessionQueueService({
    environmentId: dependencies.engine.store.environmentId,
    transaction: (work) => dependencies.engine.store.transaction(work, "critical"),
    sessionStatus: dependencies.queueSessionKnown,
    queues: {
      get: (id) => dependencies.sessionQueues.get(id),
      serve: (...args) => dependencies.sessionQueues.serve(...args),
      mergeFailure: queueMergeFailure,
    },
    attachments: {
      validateExposure: (params) => dependencies.attachmentOwnership.validateExposure(params),
      normalize: (raw) => resolveAttachments(dependencies.engine.store, parseQueueAttachments(raw)),
    },
  });
  const queueOperation =
    (action: SessionQueueAction) =>
    async (
      params: Record<string, unknown>,
      context: import("../domains/context").HostDomainContext,
    ) => {
      const exposeAttachments = context.exposeQueueAttachments;
      if (!exposeAttachments)
        throw new Error("Authenticated queue attachment grant is unavailable.");
      const execute = () => sessionQueueService[action](params, { ...context, exposeAttachments });
      return action === "change"
        ? clientMessageQueue(dependencies.engine.store, params, execute, () =>
            assertDomainAuthority(context),
          )
        : execute();
    };
  const questionBinding = async (sessionId: string, runId: string, requestId: number) => {
    const view = await dependencies.readSessionView(sessionId);
    const question = view.session.pendingQuestion;
    if (view.runId !== runId || question?.requestId !== requestId || !question.occurrenceId)
      throw new Error("The original question is no longer available");
    return question.occurrenceId;
  };
  const bindQuestionUpload = async (principal: string, params: Record<string, unknown>) => {
    if (
      params.questionSessionId === undefined &&
      params.questionRequestId === undefined &&
      params.questionRunId === undefined
    ) {
      await dependencies.attachmentOwnership.assertUnboundUpload(String(params.id ?? ""));
      return;
    }
    const sessionId = String(params.questionSessionId ?? "");
    const runId = String(params.questionRunId ?? "");
    const requestId = params.questionRequestId;
    if (!sessionId || !runId || !Number.isSafeInteger(requestId) || Number(requestId) < 0)
      throw new Error("Invalid question attachment binding");
    const occurrence = await questionBinding(sessionId, runId, Number(requestId));
    await dependencies.attachmentOwnership.bindQuestion(
      principal,
      String(params.id ?? ""),
      sessionId,
      runId,
      Number(requestId),
      occurrence,
    );
  };
  return {
    projectsService,
    sessionService,
    sessionQueueService,
    queueOperation,
    questionBinding,
    bindQuestionUpload,
  };
}
