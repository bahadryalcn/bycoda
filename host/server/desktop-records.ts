import { dirname } from "node:path";
import { invokeProviderCommand } from "../../src/integrations/harness/core/child";
import { AssistantDraftBackups } from "../drafts/assistant-draft-backups";
import { ComposerDrafts } from "../drafts/composer-drafts";
import { EditorDrafts } from "../editor-drafts/editor-drafts";
import { HarnessCommandService } from "../harness-command/harness-command-service";
import { readProviderBinaryOverrides } from "../providers/provider-binary";
import { OrchestrationRuns } from "../orchestration/run-state";
import { ReminderDelivery } from "../reminders/reminder-delivery";
import { SessionReminders } from "../reminders/session-reminders";
import { SessionImport } from "../session-import/session-import";
import { SessionSearch } from "../search/session-search";
import { SideThreads } from "../side-chat/side-threads";
import { DesktopImport } from "../storage/desktop-import/service";
import type { ServerBindings } from "./bindings";
import { SessionFeed } from "./session-feed";

/** Host-owned homes of the records the desktop app used to keep in its own database. */
export function createDesktopRecordsRuntime(
  dependencies: Pick<ServerBindings, "engine" | "pushNotifications" | "sessionQueues">,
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
    reminderDelivery: new ReminderDelivery(sessionReminders, async (due) => {
      const rows: { sessionId: string; projectId: string; title: string }[] = [];
      for (const reminder of due) {
        const value = await store.session(reminder.sessionId).catch(() => undefined);
        if (value)
          rows.push({
            sessionId: reminder.sessionId,
            projectId: value.projectId,
            title: value.session.title ?? "",
          });
      }
      await dependencies.pushNotifications.remind(rows);
    }),
    orchestrationRuns: new OrchestrationRuns(store),
    sideThreads: new SideThreads(store),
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
