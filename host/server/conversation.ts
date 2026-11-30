import { ConversationWorkspaceTools } from "../conversation/conversation-workspace-tools";
import { dirname } from "node:path";
import type { askCrewMember } from "../crews/crew-member-ask";
import { HostNotes } from "../notes/host-notes";
import { hostInbox } from "../notes/host-inbox";
import { ProviderInboxBridge } from "../providers/provider-inbox";
import { createMessageReferences } from "../sessions/owner-message";
import { indexHostFiles } from "../workspaces/workspace";
import type { ServerBindings } from "./bindings";
import { sessionFullAccessCoversInbox } from "./management";
import { isRemoteJiraOperation } from "../../src/features/inbox/model/jiraBoardProtocol";
export function createConversationRuntime(
  dependencies: Pick<
    ServerBindings,
    | "engine"
    | "automations"
    | "projectSessionList"
    | "tasks"
    | "epics"
    | "social"
    | "conversationDesktop"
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
  dependencies.engine.messageReferences = createMessageReferences({
    noteBySlug: (slug) => hostNotes.bySlug(slug),
    files: indexHostFiles,
    crewLibrary: async (projectId) => {
      const { agents = [], definitions } = await dependencies.crews.list(projectId);
      return { agents, definitions };
    },
    delegate: async (target, { projectId, sessionId, prompt, requestId }) => {
      if (target.kind === "member") {
        const input = { requestId, memberId: target.id, prompt, parentSessionId: sessionId };
        const asked = (await dependencies.crews.call(
          "crews.member.ask",
          input,
          projectId,
        )) as Awaited<ReturnType<typeof askCrewMember>>;
        return asked.taskId;
      }
      const run = await dependencies.crews.startRun(
        projectId,
        target.id,
        prompt,
        requestId,
        undefined,
        undefined,
        true,
      );
      if (run.error) throw new Error(run.error);
      return run.id;
    },
  });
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
    async (operation, cwd, principal, authorized) => {
      // Native skips its prompt only on this answer; the session mode is the Host's own record.
      const fullAccess = async () =>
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
