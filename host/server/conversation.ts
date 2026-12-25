import { ConversationWorkspaceTools } from "../conversation/conversation-workspace-tools";
import { dirname } from "node:path";
import { memberAskTaskId, type askCrewMember } from "../crews/crew-member-ask";
import { HostNotes } from "../notes/host-notes";
import { noteImageFile } from "../notes/note-assets";
import { hostInbox } from "../notes/host-inbox";
import { ProviderInboxBridge } from "../providers/provider-inbox";
import { createOwnerCrews } from "../sessions/owner-crews";
import { validateWorkFiles } from "../attachments/work-attachments";
import { REFERENCE_LIMITS } from "../sessions/message-references";
import { createMessageReferences } from "../sessions/owner-message";
import { messageSkillText } from "../sessions/message-context";
import { recordOwnerWords } from "../sessions/saved-words";
import { isProjectlessScope } from "../sessions/projectless-scope";
import { readGithubWorkItems } from "../work-items/github";
import { readMentionDetails } from "../work-items/mention-details";
import { listAllHostFiles } from "../workspaces/workspace";
import type { ServerBindings } from "./bindings";
import { sessionFullAccessCoversInbox } from "./management";
import { isRemoteJiraOperation } from "../../src/features/inbox/model/jiraBoardProtocol";
import { errorText } from "../../src/shared/lib/errors";
import { withTimeout } from "../../src/shared/lib/withTimeout";
export function createConversationRuntime(
  dependencies: Pick<
    ServerBindings,
    | "engine"
    | "attachmentOwnership"
    | "automations"
    | "projectSessionList"
    | "tasks"
    | "epics"
    | "social"
    | "conversationDesktop"
    | "workspace"
    | "featureMeta"
    | "assistant"
    | "crews"
  >,
) {
  const hostNotes = new HostNotes(
    dependencies.engine.store,
    Date.now,
    dirname(dependencies.engine.store.attachmentDir),
  );
  const crews = createOwnerCrews({
    library: async (projectId) => {
      const { agents = [], definitions } = await dependencies.crews.list(projectId);
      return { agents, definitions };
    },
    blocks: async (id) => (await dependencies.engine.store.session(id)).session.blocks,
    files: async (cwd) => {
      const { paths, complete } = await listAllHostFiles(cwd);
      // An incomplete list cannot prove that a name is not a file.
      if (!complete) throw new Error("The file list is not complete");
      return paths;
    },
    delegate: async (target, { projectId, sessionId, prompt, requestId, attachments }) => {
      if (attachments?.length) await validateWorkFiles(dependencies, { attachments });
      // Only the owner's message gets here. Recorded first, because the call can start the run.
      await recordOwnerWords(
        dependencies.engine.store.db,
        "task",
        target.kind === "member" ? memberAskTaskId(projectId, requestId) : `crew-${requestId}`,
        [messageSkillText(prompt)],
      );
      if (target.kind === "member") {
        const input = {
          requestId,
          memberId: target.id,
          prompt,
          attachments,
          parentSessionId: sessionId,
        };
        const asked = (await dependencies.crews.call(
          "crews.member.ask",
          input,
          projectId,
        )) as Awaited<ReturnType<typeof askCrewMember>>;
        return { id: asked.taskId };
      }
      const run = await dependencies.crews.startRun(
        projectId,
        target.id,
        prompt,
        requestId,
        undefined,
        undefined,
        true,
        undefined,
        attachments,
      );
      // A run that waits for a model starts by itself later, so it did not fail.
      if (run.routingWait) return { id: run.id, waiting: run.error };
      if (run.error) throw new Error(`${run.error} (run ${run.id} is on the Work board)`);
      return { id: run.id };
    },
    notify: (id, text) => dependencies.engine.showNotice(id, text),
  });
  dependencies.engine.messageReferences = {
    ...createMessageReferences({
      noteBySlug: (slug) => hostNotes.bySlug(slug),
      files: listAllHostFiles,
      // The saved servers live with the desktop app of this Host's computer. Only whether the
      // id exists is kept; the record itself never reaches the message.
      checkServer: async (id, { id: sessionId, cwd }, stop) => {
        // Leaves the relay at the time limit or on Stop, so a late desktop finds it closed.
        const done = new AbortController();
        const signal = AbortSignal.any([stop, done.signal]);
        try {
          const { session, projectId } = await dependencies.engine.store.session(sessionId);
          const server = (await withTimeout(
            dependencies.conversationDesktop.call(
              "servers.get",
              { id },
              cwd,
              { kind: "session", sessionId, projectId, provider: session.harness },
              undefined,
              undefined,
              signal,
            ),
            REFERENCE_LIMITS.serverCheckMs,
            "Saved servers",
          )) as { kind?: unknown } | null;
          return server?.kind === "ssh" ? "saved" : "missing";
        } catch (error) {
          return errorText(error).includes("Server no longer exists") ? "missing" : "unknown";
        } finally {
          done.abort();
        }
      },
      readMail: async (refs, { id: sessionId, cwd, projectId, harness }, stop) => {
        const signal = AbortSignal.any([stop, AbortSignal.timeout(15_000)]);
        return withTimeout(
          dependencies.conversationDesktop.call(
            "mailMentions.read",
            { refs },
            cwd,
            { kind: "session", sessionId, projectId, provider: harness },
            undefined,
            undefined,
            signal,
          ),
          15_000,
          "Selected mail",
        );
      },
      // The Host reads GitHub itself. The app reads the rest with its own sign-ins, which never
      // leave it.
      readWorkItems: async (mentions, { id: sessionId, cwd, projectId, harness }, stop) => {
        const { store } = dependencies.engine;
        const project = isProjectlessScope(projectId) ? null : await store.project(projectId);
        return readMentionDetails(
          mentions,
          project,
          {
            github: (id, number, signal) =>
              readGithubWorkItems(
                (wanted) => store.project(wanted),
                dependencies.workspace.gh,
                "workItems.get",
                { projectId: id, number },
                signal,
              ),
            desktop: async (input, signal) =>
              dependencies.conversationDesktop.call(
                "workItems.read",
                input,
                cwd,
                { kind: "session", sessionId, projectId, provider: harness },
                undefined,
                undefined,
                signal,
              ),
          },
          stop,
        );
      },
      noteImage: (asset) => noteImageFile(dirname(dependencies.engine.store.attachmentDir), asset),
    }),
    crews,
  };
  const providerInbox = new ProviderInboxBridge(dependencies.engine.store.db);
  const conversationWorkspace = new ConversationWorkspaceTools(
    dependencies.engine.store,
    hostNotes,
    dependencies.automations,
    providerInbox,
    async (projectId, principal) =>
      hostInbox(
        {
          sessions: (await dependencies.projectSessionList(projectId)).list,
          tasks: await dependencies.tasks.list(),
          epics: await dependencies.epics.list(),
          automations: await dependencies.automations.list(),
          threads: (
            await dependencies.social.snapshot({
              ...principal,
              actorId:
                principal.kind === "assistant-thread"
                  ? `thread:${principal.threadId}`
                  : `session:${principal.sessionId}`,
            })
          ).threads,
        },
        projectId,
      ).items,
    async (operation, cwd, principal, authorized, review) => {
      // Native skips its prompt only on this answer; the session mode is the Host's own record.
      const fullAccess = async () =>
        review !== "explicit" &&
        principal.kind === "session" &&
        (await dependencies.featureMeta(principal.sessionId)).session.runtimeMode ===
          "full-access" &&
        (await sessionFullAccessCoversInbox(operation, () => dependencies.assistant.profile()));
      // A Jira board change is reviewed by the desktop itself; native is asked only for the
      // permit that replaces that review.
      if (isRemoteJiraOperation({ action: String(operation.action) }) && !(await fullAccess()))
        return { approved: false };
      return await dependencies.conversationDesktop.call(
        "inbox.write.authorize",
        { operation },
        cwd,
        principal,
        authorized,
        fullAccess,
      );
    },
  );
  return { hostNotes, providerInbox, conversationWorkspace };
}
