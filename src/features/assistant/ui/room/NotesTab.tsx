import { EmptyState } from "../../../../shared/ui/EmptyState";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { useState } from "react";
import type {
  AssistantNote,
  AssistantSnapshot,
} from "../../../../shared/model/host-contracts/assistant";
import { formatDate, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Heading } from "../../../../shared/ui/Heading";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { SubTabs } from "../../../../shared/ui/SubTabs";
import { deleteNotesInOrder } from "./noteBulkDelete";
import { matches } from "./assistantRoomHelpers";
import { dailyNoteDay, sortNotesForDisplay } from "./assistantNoteDisplay";
import { useAssistantRoom } from "./assistantRoomContext";
import { NotesList } from "./NotesList";
import { NotesReader } from "./NotesReader";
import { NoteEditor } from "../AssistantNoteEditor";
import {
  assistantRequest as ownerRequest,
  finishAssistantNoteDeletion,
} from "../../model/assistantClient";
import styles from "./NotesTab.module.css";

export function NotesTab({ snapshot }: { snapshot: AssistantSnapshot }) {
  const room = useAssistantRoom();
  const {
    environmentId,
    assistantRequest,
    privacy,
    canReadBriefing,
    view,
    query,
    dailySummary,
    setConfirm,
    setUndo,
    setDeletedNoteWithoutReceipt,
    setNoteEdit,
    noteEdit,
    refresh,
    pending,
    errorFor,
    setQuery,
  } = room;

  const [selectedId, setSelectedId] = useState<string>();
  const [kindFilter, setKindFilter] = useState<"all" | "briefings" | "notes">("all");
  const sorted = sortNotesForDisplay(snapshot.notes);
  const hasBriefings = sorted.some((note) => dailyNoteDay(note) !== undefined);
  const hasRegularNotes = sorted.some((note) => dailyNoteDay(note) === undefined);
  const showKindFilter = hasBriefings && hasRegularNotes;
  const activeKind = showKindFilter ? kindFilter : "all";
  const visible = sorted.filter((note) => {
    if (activeKind === "briefings" && dailyNoteDay(note) === undefined) return false;
    if (activeKind === "notes" && dailyNoteDay(note) !== undefined) return false;
    return matches(query, note.title, note.body);
  });
  // The selection follows search and deletion: a missing id falls back to the first visible note.
  const selected = visible.find((note) => note.id === selectedId) ?? visible[0];
  // Keep selection across search; deleted notes leave it when the snapshot changes.
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<string>>(new Set());
  const checkedNotes = snapshot.notes.filter((note) => checkedIds.has(note.id));
  const checked = new Set(checkedNotes.map((note) => note.id));
  const visibleChecked = visible.filter((note) => checked.has(note.id)).length;
  const allChecked = visible.length > 0 && visibleChecked === visible.length;
  const setChecked = (id: string, value: boolean) => {
    const next = new Set(checked);
    if (value) next.add(id);
    else next.delete(id);
    setCheckedIds(next);
  };
  const confirmBulkDelete = (notes: AssistantNote[]) =>
    setConfirm({
      title: t("Delete {p0} notes?", { p0: notes.length }),
      message: t("You can restore these notes from Recently deleted for seven days."),
      confirmLabel: t("Delete"),
      onConfirm: async () => {
        const outcome = await deleteNotesInOrder(notes, (note) =>
          assistantRequest(
            { op: "notes.delete", id: note.id, expectedUpdatedAt: note.updatedAt },
            environmentId,
            { deferNoteRefresh: true },
          ),
        );
        const deleted = notes.slice(0, outcome.deleted);
        finishAssistantNoteDeletion(environmentId, deleted);
        // Confirmed deletions leave selection even if the next snapshot is delayed.
        setCheckedIds((current) => {
          const next = new Set(current);
          for (const note of deleted) next.delete(note.id);
          return next;
        });
        if (outcome.trashIds.length) {
          setUndo({
            id: outcome.trashIds[0]!,
            ids: outcome.trashIds,
            label:
              outcome.trashIds.length === 1
                ? t("{p0} note", { p0: outcome.trashIds.length })
                : t("{p0} notes", { p0: outcome.trashIds.length }),
            environmentId,
          });
        } else if (outcome.deleted) setUndo(null);
        setDeletedNoteWithoutReceipt(
          outcome.withoutReceipt.length ? outcome.withoutReceipt.join(", ") : null,
        );
        if (outcome.error)
          throw new Error(
            t("{p0} of {p1} notes were deleted. Review the Room before retrying.", {
              p0: outcome.deleted,
              p1: notes.length,
            }),
          );
      },
    });
  const confirmDelete = (note: AssistantNote) =>
    setConfirm({
      title: t("Delete note?"),
      message: note.title,
      confirmLabel: t("Delete"),
      onConfirm: async () => {
        const result = await assistantRequest({
          op: "notes.delete",
          id: note.id,
          expectedUpdatedAt: note.updatedAt,
        });
        if (result.ok !== true)
          throw new Error(
            t("Note deletion could not be confirmed. Review the Room before retrying."),
          );
        if (result.trashId?.startsWith("notetrash:")) {
          setDeletedNoteWithoutReceipt(null);
          setUndo({ id: result.trashId, label: note.title, environmentId });
        } else {
          setUndo(null);
          setDeletedNoteWithoutReceipt(note.title);
        }
      },
    });

  if (noteEdit) {
    return (
      <NoteEditor
        key={noteEdit === "new" ? `new:${environmentId}` : `${environmentId}:${noteEdit.id}`}
        request={ownerRequest}
        environmentId={environmentId}
        note={noteEdit}
        onSaved={refresh}
        onClose={() => setNoteEdit((current) => (current === noteEdit ? null : current))}
      />
    );
  }

  return (
    <>
      {view === "Notes" && (
        <section className={styles.container}>
          {errorFor("notes.summary")}
          {dailySummary &&
            dailySummary.environmentId === environmentId &&
            dailySummary.scopeKey === privacy.key && (
              <div
                {...surfaceAttributes(
                  { variant: "card", frame: "card", radius: "card" },
                  styles.summary,
                )}
              >
                {dailySummary.snapshot.briefing && canReadBriefing(dailySummary.snapshot) ? (
                  <>
                    <Heading size="item" level={3}>
                      {t("Daily summary")}
                    </Heading>
                    <Text as="p" size="secondary" tone="inherit" leading="normal">
                      {dailySummary.snapshot.briefing.text}
                    </Text>
                    <Text as="p" size="caption" tone="muted" leading="inherit">
                      {formatDate(dailySummary.snapshot.briefing.createdAt, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </Text>
                  </>
                ) : (
                  <EmptyState
                    size="inline"
                    kind="empty"
                    description={t("Nothing new to report.")}
                  />
                )}
              </div>
            )}
          {!snapshot.capabilities.notes && (
            <Text
              as="p"
              size="secondary"
              tone="secondary"
              leading="inherit"
              className={styles.unavailable}
            >
              {t("Global notes are unavailable on this Host.")}
            </Text>
          )}
          {showKindFilter && (
            <div className={styles.kindFilter}>
              <SubTabs
                id="assistant-notes-kind"
                label={t("Note categories")}
                wrap
                value={activeKind}
                onValueChange={setKindFilter}
                items={[
                  { value: "all", label: t("All") },
                  { value: "briefings", label: t("Briefings") },
                  { value: "notes", label: t("Notes") },
                ]}
              />
            </div>
          )}
          {(visible.length > 0 || checkedNotes.length > 0) && (
            <div className={styles.layout}>
              <div
                {...surfaceAttributes({ frame: "pane", edge: "responsive-end" }, styles.listPane)}
              >
                <Text
                  as="div"
                  size="caption"
                  tone="secondary"
                  leading="inherit"
                  {...surfaceAttributes({ frame: "pane", edge: "block-end" }, styles.listHead)}
                >
                  <Checkbox
                    size="inherit"
                    label={
                      checkedNotes.length
                        ? t("{p0} selected", { p0: checkedNotes.length })
                        : t("Select all")
                    }
                    checked={allChecked}
                    disabled={visible.length === 0}
                    disabledReason={t("There are no notes to select.")}
                    indeterminate={visibleChecked > 0 && !allChecked}
                    onChange={(event) => {
                      const value = event.currentTarget.checked;
                      setCheckedIds((current) => {
                        const next = new Set(current);
                        for (const note of visible) {
                          if (value) next.add(note.id);
                          else next.delete(note.id);
                        }
                        return next;
                      });
                    }}
                  />
                  {checkedNotes.length > 0 && (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => setCheckedIds(new Set())}>
                        {t("Clear selection")}
                      </Button>
                      <Button
                        size="sm"
                        tone="danger"
                        disabled={Boolean(pending)}
                        disabledReason={t("Wait for the current action to finish.")}
                        onClick={() => confirmBulkDelete(checkedNotes)}
                      >
                        {t("Delete")}
                      </Button>
                    </>
                  )}
                </Text>
                <NotesList
                  notes={visible}
                  selectedId={selected?.id}
                  onSelect={setSelectedId}
                  checked={checked}
                  onCheck={setChecked}
                  onEdit={setNoteEdit}
                  onDelete={confirmDelete}
                />
              </div>
              {selected && (
                <NotesReader
                  key={selected.id}
                  note={selected}
                  onEdit={() => setNoteEdit(selected)}
                  onDelete={() => confirmDelete(selected)}
                />
              )}
            </div>
          )}
          {snapshot.capabilities.notes &&
            visible.length === 0 &&
            (query || activeKind !== "all" ? (
              <EmptyState
                context="panel"
                kind="filtered"
                title={t("No results")}
                description={
                  activeKind !== "all"
                    ? t("Try a different search or reset the filters.")
                    : t("Try a different search.")
                }
                onReset={() => {
                  setQuery("");
                  setKindFilter("all");
                }}
              />
            ) : (
              <EmptyState
                context="panel"
                kind="empty"
                illustration="no-notes"
                title={t("No notes yet")}
                description={t("Notes the assistant takes and notes you add appear here.")}
              />
            ))}
        </section>
      )}
    </>
  );
}
