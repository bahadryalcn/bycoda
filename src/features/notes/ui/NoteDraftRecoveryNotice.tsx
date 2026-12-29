import { errorText } from "../../../shared/lib/errors";
import { Text } from "../../../shared/ui/Text";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { t, useLocale } from "../../../shared/i18n";
import { useEffect, useState } from "react";
import {
  closeDraftNotice,
  drafts,
  DRAFT_CHANGED_EVENT,
  enqueueNoteSave,
  notifyDrafts,
  isNotesViewOpen,
  pruneDraft,
  setDraftError,
  type Draft,
  draftInputOwner,
} from "../noteDrafts";
import { getNote, NOTES_CHANGED_EVENT, noteTitle, noteTitleError, upsertNote } from "../notes";
import { TextareaField } from "../../../shared/ui/TextareaField";
import { ToastCard } from "../../../shared/ui/ToastCard";
import { Toast, ToastSlot } from "../../../shared/ui/ToastRegion";
import {
  getNotePrivateRecoveries,
  discardNotePrivateRecovery,
  notePrivateInputCapacityUnavailable,
  subscribeNotePrivateRecoveries,
  type NotePrivateRecovery,
} from "../notesInputOwners";
import { requestOpenNoteLibrary } from "../noteNavigation";
import { CopyButton } from "../../../shared/ui/CopyButton";

const retryingDrafts = new Set<string>();

async function retryDraft(id: string, draft: Draft) {
  const draftTitle = (draft.edits.current.title ?? draft.saved?.title ?? draft.base.title).trim();
  if (retryingDrafts.has(id) || draft.unadmittedInputs?.length || noteTitleError(draftTitle))
    return;
  const work = draftInputOwner(draft).operation("recovery-retry");
  if (!work) return;
  retryingDrafts.add(id);
  notifyDrafts();
  try {
    await enqueueNoteSave(
      id,
      async (latest, queued) => {
        if (draft.skipSave.current) return;
        const current = latest ?? draft.saved ?? draft.base;
        const changes = draft.edits.current;
        const project = draft.project.current;
        try {
          const body = changes.body ?? current.body;
          const saved = await upsertNote(
            {
              id,
              expectedUpdatedAt: current.updatedAt,
              title: (changes.title ?? current.title).trim() || noteTitle(body),
              body,
              tags: changes.tags ?? current.tags,
              ...(project ? { sourceCwd: project.path } : {}),
            },
            queued,
          );
          const remaining = { ...draft.edits.current };
          if (remaining.title === changes.title) delete remaining.title;
          if (remaining.body === changes.body) delete remaining.body;
          if (remaining.tags === changes.tags) delete remaining.tags;
          draft.edits.current = remaining;
          if (draft.project.current === project) draft.project.current = null;
          draft.saved = saved;
          setDraftError(draft, null);
          window.dispatchEvent(new Event(NOTES_CHANGED_EVENT));
          return saved;
        } catch (error: unknown) {
          setDraftError(draft, errorText(error));
        }
      },
      work,
    );
  } finally {
    retryingDrafts.delete(id);
    pruneDraft(id, draft);
    notifyDrafts();
    work();
  }
}

/** Mounted with the app so an unmount-time save failure stays discoverable. */
export function NoteDraftRecoveryNotice() {
  useLocale();
  const [, update] = useState(0);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- listens for draft and private input changes, which live outside React, while mounted
  useEffect(() => {
    const changed = () => update((value) => value + 1);
    window.addEventListener(DRAFT_CHANGED_EVENT, changed);
    const privateChanged = subscribeNotePrivateRecoveries(changed);
    return () => {
      window.removeEventListener(DRAFT_CHANGED_EVENT, changed);
      privateChanged();
    };
  }, []);
  const failed = [...drafts].filter(
    ([id, draft]) => (draft.error || retryingDrafts.has(id)) && !draft.noticeClosed,
  );
  const privateInputs = getNotePrivateRecoveries();
  const capacityUnavailable = notePrivateInputCapacityUnavailable();
  // Closing lasts until capacity returns, so the next shortage shows the notice again.
  const [capacityClosed, setCapacityClosed] = useState(false);
  if (capacityClosed && !capacityUnavailable) setCapacityClosed(false);
  const capacityNotice = capacityUnavailable && !capacityClosed;
  const visibleFailed = isNotesViewOpen() ? [] : failed;
  if (!visibleFailed.length && !privateInputs.length && !capacityNotice) return null;
  return (
    <>
      {capacityNotice ? (
        <Toast
          tone="info"
          durationMs={null}
          title={t("Input capacity is unavailable")}
          message={t("Existing input is kept. Copy retained text to keep a separate copy.")}
          onDismiss={() => setCapacityClosed(true)}
        />
      ) : null}
      {privateInputs.map((input) => (
        <PrivateInputRecovery key={input.id} input={input} />
      ))}
      {visibleFailed.map(([id, draft]) => {
        const rawTitle = draft.edits.current.title ?? draft.saved?.title ?? draft.base.title;
        const titleBlocked = noteTitleError(rawTitle);
        const unadmitted = Boolean(draft.unadmittedInputs?.length);
        return (
          <Toast
            key={id}
            tone="danger"
            title={t("Could not save note")}
            detail={draft.error ?? undefined}
            onDismiss={() => closeDraftNotice(draft)}
            action={{
              label: t("Retry save"),
              pending: retryingDrafts.has(id),
              disabled: unadmitted || Boolean(titleBlocked),
              disabledReason: unadmitted
                ? t("Edit the unadmitted text before retrying.")
                : (titleBlocked ?? undefined),
              onClick: () => void retryDraft(id, draft),
            }}
          >
            <Text as="p" size="secondary" tone="inherit" weight="medium" className="wrap-anywhere">
              {rawTitle.trim() || t("Untitled")}
            </Text>
          </Toast>
        );
      })}
    </>
  );
}

function PrivateInputRecovery({ input }: { input: NotePrivateRecovery }) {
  return (
    <ToastSlot>
      <div data-note-private-recovery={input.id}>
        <ToastCard
          tone="info"
          title={t("Review changes")}
          durationMs={null}
          onDismiss={() => discardNotePrivateRecovery(input.id)}
        >
          <Text as="p" size="inherit" tone="inherit" weight="medium" className="wrap-anywhere">
            {input.title || t("Untitled")}
          </Text>
          <Text as="p" size="caption" tone="inherit">
            {t("Your draft is retained for this app session.")}
          </Text>
          {input.text === null ? (
            <p>{t("The original input could not be read.")}</p>
          ) : (
            <Disclosure size="sm" summary={t("View retained input")}>
              {input.text === "" ? <p>{t("Empty input")}</p> : null}
              <TextareaField label={t("Retained input")} value={input.text} readOnly rows={2} />
            </Disclosure>
          )}
          <div className="mt-2 flex items-center justify-end gap-1">
            <CopyButton
              variant="ghost"
              size="sm"
              label={t("Copy exact text")}
              copiedLabel={t("Exact text copied")}
              resetKeys={[input.id, input.text]}
              disabled={input.text === null}
              text={() => input.text ?? ""}
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                requestOpenNoteLibrary({ id: input.noteId });
                void getNote(input.noteId)
                  .then((note) => {
                    const field = input.field === "source" ? "body" : input.field;
                    if (
                      note &&
                      input.text !== null &&
                      (field === "title" || field === "body") &&
                      note[field] === input.text
                    )
                      discardNotePrivateRecovery(input.id);
                  })
                  .catch(() => {
                    // Navigation still works; a failed read leaves exact input available.
                  });
              }}
            >
              {t("Open note")}
            </Button>
          </div>
        </ToastCard>
      </div>
    </ToastSlot>
  );
}
