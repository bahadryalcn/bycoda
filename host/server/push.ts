import {
  deduplicateProjects,
  resolveCanonicalProjectId,
  workVisibility,
} from "../domains/projects/work-visibility";
import { ApprovalRegistry } from "../approvals/approval-registry";
import { ownerAtComputer } from "../desktop/owner-at-computer";
import { ApprovalStore } from "../approvals/approval-store";
import { AssistantPushLedger, withoutHeardFollowedWork } from "../push/push-assistant";
import { PushNotifications } from "../push/push-service";
import { createPushSessionInventory, pushInventoryScopes } from "../push/push-session-inventory";
import { PushDeviceStore } from "../push/push-store";
import { tickAssistantTelegram } from "../push/push-telegram";
import { waitingDelegatedRows } from "../sessions/session-row-extras";
import type { SocialAccount } from "../../src/features/social/model/social";
import type { ServerBindings } from "./bindings";

export function createPushRuntime(
  dependencies: Pick<
    ServerBindings,
    | "assistant"
    | "desktop"
    | "engine"
    | "projectSessionList"
    | "projectSessionTree"
    | "social"
    | "assistantPorts"
    | "executeBackgroundEffect"
    | "assistantBackgroundEffect"
  >,
) {
  const store = new PushDeviceStore(dependencies.engine.store.db);
  // Lazy DDL on the first push read would count as a data mutation in the middle of a read-only call.
  store.prepare().catch((error) => console.error("Push device table is unavailable:", error));
  const assistantLedger = new AssistantPushLedger(dependencies.engine.store.db);
  assistantLedger
    .prepare()
    .catch((error) => console.error("Assistant push ledger is unavailable:", error));
  const approvals = new ApprovalRegistry(Date.now, new ApprovalStore(dependencies.engine.store.db));
  const canonicalProjectId = async (projectId: string) =>
    resolveCanonicalProjectId(dependencies.engine.store, projectId).catch(() => projectId);
  // Project lists are re-read only after a store change or the safety interval.
  // Deduplicate legacy folder aliases to their canonical project id so a folder is scanned once
  // and session pushes always carry the canonical id.
  const sessionInventory = createPushSessionInventory({
    projectIds: async () =>
      pushInventoryScopes(
        deduplicateProjects(await dependencies.engine.store.projects()).map(
          (project) => project.id,
        ),
      ),
    list: async (projectId) => {
      const { list } = await dependencies.projectSessionList(projectId);
      const waiting = waitingDelegatedRows(await dependencies.projectSessionTree(projectId));
      return [...list, ...waiting].map((session) =>
        session.projectId === projectId ? session : { ...session, projectId },
      );
    },
    watch: (changed) => dependencies.engine.store.subscribeChanges(changed),
  });
  const pushNotifications = new PushNotifications({
    store,
    assistantLedger,
    // Social media management is desktop-only; Social waiting items are not pushed to phones.
    approvals,
    canonicalProjectId,
    ownerAtComputer: async () => (await ownerAtComputer.where()) !== undefined,
    projectVisible: async (projectId) => {
      const visible = workVisibility(
        dependencies.desktop.live.projectDirectory(
          await dependencies.engine.store.directoryProjects(),
          dependencies.engine.store.environmentId,
        ),
      );
      return visible.projectIds.has(projectId);
    },
    telegram: () =>
      tickAssistantTelegram({
        assistant: dependencies.assistant,
        social: dependencies.social,
        ledger: assistantLedger,
        execute: (input) => dependencies.executeBackgroundEffect(input),
        status: (source) => dependencies.assistantBackgroundEffect.status(source),
        withSources: async (notification, threadId, accountId, effect) => {
          const disclose = dependencies.assistantPorts.withSummarySourceDisclosure;
          if (!disclose) throw new Error("Native notification source disclosure is unavailable.");
          const account = await dependencies.social.get<SocialAccount>("account", accountId);
          if (!account.assistantGrant)
            throw new Error("Telegram Assistant account access is unavailable.");
          const projects = await Promise.all(
            [
              ...new Set([
                ...(notification.projectIds ?? []),
                ...(notification.projectId ? [notification.projectId] : []),
              ]),
            ].map(async (projectId) => ({
              projectId,
              cwd: (await dependencies.engine.store.project(projectId)).cwd,
            })),
          );
          return disclose(
            threadId,
            projects,
            [{ accountId, version: account.assistantGrant.version }],
            effect,
          );
        },
      }),
    assistant: async () => {
      const assistant = dependencies.assistant;
      const pending = await assistant.notifications(await assistant.profile());
      return withoutHeardFollowedWork(pending, (id) => assistant.narrationHeard(id));
    },
    environmentId: dependencies.engine.store.environmentId,
    sessions: () => sessionInventory.read(),
    onStop: () => sessionInventory.close(),
  });
  pushNotifications.start();
  return { pushDevices: store, pushNotifications, approvals };
}
