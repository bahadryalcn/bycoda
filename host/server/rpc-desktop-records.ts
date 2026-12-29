import { dirname } from "node:path";
import {
  ASSISTANT_DRAFT_BACKUPS_LIST_METHOD,
  ASSISTANT_DRAFT_BACKUPS_READ_METHOD,
  ASSISTANT_DRAFT_BACKUPS_SAVE_METHOD,
  AssistantDraftBackupsListParamsSchema,
  AssistantDraftBackupsReadParamsSchema,
  AssistantDraftBackupsSaveParamsSchema,
} from "../../src/shared/model/host-contracts/assistant-draft-backups";
import {
  COMPOSER_DRAFTS_CLEAR_METHOD,
  COMPOSER_DRAFTS_LIST_METHOD,
  COMPOSER_DRAFTS_SET_METHOD,
  ComposerDraftsClearParamsSchema,
  ComposerDraftsListParamsSchema,
  ComposerDraftsSetParamsSchema,
} from "../../src/shared/model/host-contracts/composer-drafts";
import { DESKTOP_IMPORT_STATUS_METHOD } from "../../src/shared/model/host-contracts/desktop-import";
import {
  QUEUES_ATTACHMENT_IDS_METHOD,
  QueuesAttachmentIdsParamsSchema,
} from "../../src/shared/model/host-contracts/session-queue";
import {
  NOTES_IMAGES_DISCARD_METHOD,
  NOTES_IMAGES_READ_METHOD,
  NOTES_IMAGES_SAVE_METHOD,
  NOTES_SEARCH_METHOD,
  NotesImageDiscardParamsSchema,
  NotesImageReadParamsSchema,
  NotesImageSaveParamsSchema,
  NotesSearchParamsSchema,
} from "../../src/shared/model/host-contracts/notes-assets";
import {
  SESSION_REMINDERS_CLEAR_METHOD,
  SESSION_REMINDERS_LIST_METHOD,
  SESSION_REMINDERS_SET_METHOD,
  SESSION_REMINDERS_TAKE_DUE_METHOD,
  SessionRemindersClearParamsSchema,
  SessionRemindersListParamsSchema,
  SessionRemindersSetParamsSchema,
  SessionRemindersTakeDueParamsSchema,
} from "../../src/shared/model/host-contracts/session-reminders";
import {
  EDITOR_DRAFTS_CLEAR_METHOD,
  EDITOR_DRAFTS_HIDE_METHOD,
  EDITOR_DRAFTS_INVENTORY_METHOD,
  EDITOR_DRAFTS_PUT_METHOD,
  EDITOR_DRAFTS_READ_METHOD,
  EditorDraftsClearParamsSchema,
  EditorDraftsHideParamsSchema,
  EditorDraftsInventoryParamsSchema,
  EditorDraftsPutParamsSchema,
  EditorDraftsReadParamsSchema,
} from "../../src/shared/model/host-contracts/editor-drafts";
import {
  PROJECTS_REBASE_METHOD,
  ProjectsRebaseParamsSchema,
  SESSIONS_DELETED_IDS_METHOD,
  SESSIONS_FEED_METHOD,
  SessionsDeletedIdsParamsSchema,
  SessionsFeedParamsSchema,
} from "../../src/shared/model/host-contracts/session-feed";
import {
  SESSIONS_SEARCH_CONTENT_METHOD,
  SESSIONS_SEARCH_METHOD,
  SessionsSearchContentParamsSchema,
  SessionsSearchParamsSchema,
} from "../../src/shared/model/host-contracts/session-search";
import { assertDomainAuthority } from "../domains/context";
import { discardNoteImages, readNoteImage, saveNoteImage } from "../notes/note-assets";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";

/** Every method of this file is served to the owner only, like the rest of owner RPC. */
export const DESKTOP_RECORD_METHODS = [
  COMPOSER_DRAFTS_LIST_METHOD,
  COMPOSER_DRAFTS_SET_METHOD,
  COMPOSER_DRAFTS_CLEAR_METHOD,
  SESSION_REMINDERS_LIST_METHOD,
  ASSISTANT_DRAFT_BACKUPS_LIST_METHOD,
  ASSISTANT_DRAFT_BACKUPS_READ_METHOD,
  ASSISTANT_DRAFT_BACKUPS_SAVE_METHOD,
  SESSION_REMINDERS_SET_METHOD,
  SESSION_REMINDERS_CLEAR_METHOD,
  SESSION_REMINDERS_TAKE_DUE_METHOD,
  NOTES_SEARCH_METHOD,
  NOTES_IMAGES_SAVE_METHOD,
  NOTES_IMAGES_READ_METHOD,
  NOTES_IMAGES_DISCARD_METHOD,
  DESKTOP_IMPORT_STATUS_METHOD,
  EDITOR_DRAFTS_PUT_METHOD,
  EDITOR_DRAFTS_READ_METHOD,
  EDITOR_DRAFTS_CLEAR_METHOD,
  EDITOR_DRAFTS_INVENTORY_METHOD,
  EDITOR_DRAFTS_HIDE_METHOD,
  SESSIONS_SEARCH_METHOD,
  SESSIONS_SEARCH_CONTENT_METHOD,
  SESSIONS_DELETED_IDS_METHOD,
  SESSIONS_FEED_METHOD,
  PROJECTS_REBASE_METHOD,
  QUEUES_ATTACHMENT_IDS_METHOD,
] as const;

/**
 * Composer and editor drafts, session reminders, note search and images, the import status,
 * transcript search, and the session feed, deleted ids and project rebase the desktop client uses.
 */
export async function handleDesktopRecordsRpc(
  dependencies: Pick<
    ServerBindings,
    | "composerDrafts"
    | "assistantDraftBackups"
    | "editorDrafts"
    | "sessionReminders"
    | "sessionQueues"
    | "sessionSearch"
    | "sessionFeed"
    | "hostNotes"
    | "desktopImport"
    | "engine"
  >,
  request: OwnerRpcRequest,
): Promise<void> {
  await assertDomainAuthority(request.domainContext);
  const params = request.params ?? {};
  const dataDir = () => dirname(dependencies.engine.store.attachmentDir);
  switch (request.input.method) {
    case COMPOSER_DRAFTS_LIST_METHOD:
      request.result = await dependencies.composerDrafts.list(
        ComposerDraftsListParamsSchema.parse(params),
      );
      break;
    case COMPOSER_DRAFTS_SET_METHOD: {
      const parsed = ComposerDraftsSetParamsSchema.parse(params);
      request.result =
        "textPatch" in parsed
          ? await dependencies.composerDrafts.patchText(
              parsed.sessionId,
              parsed.textPatch.text,
              parsed.textPatch.baseToken,
            )
          : await dependencies.composerDrafts.set(parsed.sessionId, parsed.draft);
      break;
    }
    case COMPOSER_DRAFTS_CLEAR_METHOD:
      request.result = await dependencies.composerDrafts.clear(
        ComposerDraftsClearParamsSchema.parse(params).sessionId,
      );
      break;
    case ASSISTANT_DRAFT_BACKUPS_LIST_METHOD:
      request.result = await dependencies.assistantDraftBackups.list(
        AssistantDraftBackupsListParamsSchema.parse(params),
      );
      break;
    case ASSISTANT_DRAFT_BACKUPS_READ_METHOD:
      request.result = await dependencies.assistantDraftBackups.read(
        AssistantDraftBackupsReadParamsSchema.parse(params),
      );
      break;
    case ASSISTANT_DRAFT_BACKUPS_SAVE_METHOD:
      request.result = await dependencies.assistantDraftBackups.save(
        AssistantDraftBackupsSaveParamsSchema.parse(params),
      );
      break;
    case SESSION_REMINDERS_LIST_METHOD:
      SessionRemindersListParamsSchema.parse(params);
      request.result = await dependencies.sessionReminders.list();
      break;
    case SESSION_REMINDERS_SET_METHOD: {
      const { sessionIds, dueAt } = SessionRemindersSetParamsSchema.parse(params);
      request.result = await dependencies.sessionReminders.set(sessionIds, dueAt);
      break;
    }
    case SESSION_REMINDERS_CLEAR_METHOD: {
      const { sessionIds, expectedDueAt } = SessionRemindersClearParamsSchema.parse(params);
      request.result = await dependencies.sessionReminders.clear(sessionIds, expectedDueAt);
      break;
    }
    case SESSION_REMINDERS_TAKE_DUE_METHOD:
      SessionRemindersTakeDueParamsSchema.parse(params);
      request.result = await dependencies.sessionReminders.takeDue();
      break;
    case NOTES_SEARCH_METHOD:
      request.result = {
        ids: await dependencies.hostNotes.search(NotesSearchParamsSchema.parse(params).query),
      };
      break;
    case NOTES_IMAGES_SAVE_METHOD: {
      const { noteId, fileName, dataBase64 } = NotesImageSaveParamsSchema.parse(params);
      request.result = await saveNoteImage(dataDir(), noteId, fileName, dataBase64);
      break;
    }
    case NOTES_IMAGES_READ_METHOD:
      request.result = await readNoteImage(
        dataDir(),
        NotesImageReadParamsSchema.parse(params).asset,
      );
      break;
    case NOTES_IMAGES_DISCARD_METHOD: {
      const { noteId } = NotesImageDiscardParamsSchema.parse(params);
      // A saved note owns its images; only a note that was never saved may be discarded here.
      if (await dependencies.hostNotes.get(noteId))
        throw new Error("The note exists; delete the note instead.");
      await discardNoteImages(dataDir(), noteId);
      request.result = { discarded: true };
      break;
    }
    case DESKTOP_IMPORT_STATUS_METHOD:
      request.result = dependencies.desktopImport.status();
      break;
    case EDITOR_DRAFTS_PUT_METHOD:
      request.result = await dependencies.editorDrafts.put(
        EditorDraftsPutParamsSchema.parse(params),
      );
      break;
    case EDITOR_DRAFTS_READ_METHOD:
      request.result = await dependencies.editorDrafts.read(
        EditorDraftsReadParamsSchema.parse(params).documentId,
      );
      break;
    case EDITOR_DRAFTS_CLEAR_METHOD: {
      const { documentId, revision, payloadDigest } = EditorDraftsClearParamsSchema.parse(params);
      request.result = await dependencies.editorDrafts.clear(documentId, revision, payloadDigest);
      break;
    }
    case EDITOR_DRAFTS_INVENTORY_METHOD: {
      const { hidden } = EditorDraftsInventoryParamsSchema.parse(params);
      request.result = await dependencies.editorDrafts.inventory(
        hidden ? { hidden: true } : undefined,
      );
      break;
    }
    case EDITOR_DRAFTS_HIDE_METHOD: {
      const { documentId, revision, payloadDigest } = EditorDraftsHideParamsSchema.parse(params);
      request.result = await dependencies.editorDrafts.hide(documentId, revision, payloadDigest);
      break;
    }
    case SESSIONS_SEARCH_METHOD:
      request.result = await dependencies.sessionSearch.search(
        SessionsSearchParamsSchema.parse(params),
      );
      break;
    case SESSIONS_SEARCH_CONTENT_METHOD:
      request.result = await dependencies.sessionSearch.searchContent(
        SessionsSearchContentParamsSchema.parse(params),
        request.domainContext.signal,
      );
      break;
    case SESSIONS_DELETED_IDS_METHOD:
      request.result = await dependencies.engine.store.deletedSessionIds(
        SessionsDeletedIdsParamsSchema.parse(params).sessionIds,
      );
      break;
    case SESSIONS_FEED_METHOD:
      request.result = await dependencies.sessionFeed.read(
        SessionsFeedParamsSchema.parse(params).known,
      );
      break;
    case PROJECTS_REBASE_METHOD: {
      const { fromCwd, toCwd } = ProjectsRebaseParamsSchema.parse(params);
      await dependencies.engine.store.rebaseProject(fromCwd, toCwd);
      request.result = {};
      break;
    }
    case QUEUES_ATTACHMENT_IDS_METHOD:
      request.result = {
        queues: await dependencies.sessionQueues.attachmentIds(
          QueuesAttachmentIdsParamsSchema.parse(params).sessionIds,
        ),
      };
      break;
    default:
      throw new Error("Unsupported desktop record method");
  }
}
