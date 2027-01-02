import { dirname } from "node:path";
import { invokeProviderCommand } from "../../src/integrations/harness/core/child";
import { AssistantDraftBackups } from "../drafts/assistant-draft-backups";
import { ComposerDrafts } from "../drafts/composer-drafts";
import { EditorDrafts } from "../editor-drafts/editor-drafts";
import { HarnessCommandService } from "../harness-command/harness-command-service";
import { readProviderBinaryOverrides } from "../providers/provider-binary";
import { OrchestrationRuns } from "../orchestration/run-state";
import { deliverSessionReminders, ReminderDelivery } from "../reminders/reminder-delivery";
import { SessionReminders } from "../reminders/session-reminders";
import { SessionImport } from "../session-import/session-import";
import { SessionSearch } from "../search/session-search";
import { SideThreads } from "../side-chat/side-threads";
import { suggestionTargets } from "../side-chat/suggestion-target";
import { DesktopImport } from "../storage/desktop-import/service";
import type { ServerBindings } from "./bindings";
import { SessionFeed } from "./session-feed";

/** Host-owned homes of the records the desktop app used to keep in its own database. */
export function createDesktopRecordsRuntime(
  dependencies: Pick<
    ServerBindings,
    "engine" | "pushNotifications" | "sessionQueues" | "models" | "providers"
  >,
) {
  const { engine } = dependencies;
  const store = engine.store;
  const dataDir = dirname(store.attachmentDir);
  // The overrides the provider backend started with: read once, like the backend did.
  let activeBinaries: Awaited<ReturnType<typeof readProviderBinaryOverrides>> = {};
  void readProviderBinaryOverrides(dataDir).then(
    (value) => {
      activeBinaries = value;
    },
    () => undefined,
  );
  const sessionSearch = new SessionSearch(store);
  const sessionReminders = new SessionReminders(store);
  return {
    composerDrafts: new ComposerDrafts(store),
    assistantDraftBackups: new AssistantDraftBackups(store),
    editorDrafts: new EditorDrafts(store),
    sessionReminders,
    // Due reminders fire here, without a desktop window: the desktop re-reads on its next
    // heartbeat (`remindersRevision`) and phones get a push while nobody uses the desktop.
    reminderDelivery: new ReminderDelivery(sessionReminders, (due) =>
      deliverSessionReminders(due, store, dependencies.pushNotifications),
    ),
    orchestrationRuns: new OrchestrationRuns(store),
    sideThreads: new SideThreads(store, {
      suggestionTarget: suggestionTargets({
        store,
        catalog: async (harness) => {
          const provider = dependencies.providers.find((id) => id === harness);
          if (!provider) return [];
          const { models } = await dependencies.models(undefined, false, false, {
            waitFor: [provider],
            waitMs: 8_000,
          });
          return models[provider] ?? [];
        },
      }),
    }),
    sessionImport: new SessionImport(store, (ids) => engine.bindImported(ids)),
    sessionSearch,
    sessionFeed: new SessionFeed(store),
    harnessCommands: new HarnessCommandService({
      backend: { invoke: invokeProviderCommand },
      directory: dataDir,
      activeBinaries: () => activeBinaries as never,
    }),
    desktopImport: new DesktopImport(store, {
      dataDir,
      queues: () => dependencies.sessionQueues,
      onSessionsWritten: (ids) => engine.bindImported(ids),
    }),
  };
}
