import { Text } from "../../../shared/ui/Text";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { Select } from "../../../shared/ui/Select";
import { SearchInput, SearchInputGroup } from "../../../shared/ui/SearchInput";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { LiveText } from "../../../shared/ui/LiveText";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Check, EyeOff, File, RefreshCw, Search, Trash2 } from "../../../shared/ui/icons";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { MiddleTruncate } from "../../../shared/ui/MiddleTruncate";
import { useT } from "../../../shared/i18n";
import { formatRelative } from "../../../features/sessions/model/recentSessions";
import { basename } from "../../../platform/tauri/fs";
import {
  editorDraftRecoveryKey,
  type EditorDraftRecoveryInventoryError,
  type EditorDraftRecoveryRowError,
  type useEditorDraftRecovery,
} from "../files/useEditorDraftRecovery";
import type { EditorDraftRecoveryMetadata } from "../../../features/files/data/editorDraftRecovery";
import { HOST_WINDOW_LABEL } from "../../../features/files/model/editorDraftRecovery";
import { errorText } from "../../../shared/lib/errors";
import { useMinuteNow } from "../../../shared/hooks/useMinuteNow";
import { surfaceAttributes } from "../../../shared/ui/Surface";

function inventoryErrorMessage(
  reason: EditorDraftRecoveryInventoryError | string,
  t: ReturnType<typeof useT>,
): string {
  switch (reason) {
    case "transient":
      return t("Bycoda could not reach the recovery service yet. Try refreshing in a moment.");
    case "invalid-response":
      return t("The recovery list response could not be read. Refresh to try again.");
    case "unsupported":
      return t("File draft recovery is not available in this session.");
    case "inventory-changed":
      return t("The recovery list changed while loading. Refresh to try again.");
    default:
      return t("Bycoda could not reach the recovery service yet. Try refreshing in a moment.");
  }
}

function rowErrorMessage(reason: EditorDraftRecoveryRowError, t: ReturnType<typeof useT>): string {
  switch (reason) {
    case "capacity":
      return t("Too many recovered drafts are open. Close a recovered tab and try again.");
    case "memory":
      return t(
        "Not enough recovery memory is available right now. Wait for other copies to finish or close unused recovered tabs and try again.",
      );
    case "busy-queue":
      return t("Too many recovery operations are running at once. Wait a moment and try again.");
    case "busy":
      return t(
        "Another action is in progress for this copy. Wait for it to finish, then try again.",
      );
    case "stale":
      return t("This copy changed or is no longer available. Refresh the list and try again.");
    case "deadline":
      return t("Opening this copy timed out. Retry uses the same prepared copy.");
    case "failed":
      return t(
        "The copy could not be opened. Retry uses the same prepared copy; refresh if the source changed.",
      );
  }
}

export type EditorDraftRecoverySectionProps = {
  recovery: ReturnType<typeof useEditorDraftRecovery>;
  records: readonly EditorDraftRecoveryMetadata[];
};
export function EditorDraftRecoverySection({ recovery, records }: EditorDraftRecoverySectionProps) {
  const t = useT();
  const { confirm, dialog } = useConfirm();
  const searchRef = useRef<HTMLInputElement>(null);
  const [announcement, setAnnouncement] = useState("");
  const now = useMinuteNow();
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<"unsaved" | "all">("unsaved");
  const [showHidden, setShowHidden] = useState(false);
  const { refresh } = recovery;
  // Refresh when opening the recovery view so later captures appear automatically.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- refreshes the native draft journal when recovery opens
  useEffect(() => {
    void refresh().catch(console.error);
  }, [refresh]);
  const candidates = records;
  const hiddenCandidates = recovery.hiddenRecords ?? [];
  const canManageHidden = typeof recovery.refreshHidden === "function";
  const unsaved = candidates.filter(
    (row) => row.state === "retained" && row.serializedTextDigest !== row.baselineDigest,
  );
  const canFilter = !showHidden && unsaved.length !== candidates.length;
  const scoped = showHidden ? hiddenCandidates : mode === "all" ? candidates : unsaved;
  const activeLoading = showHidden ? Boolean(recovery.hiddenLoading) : recovery.loading;
  const activeError = showHidden ? (recovery.hiddenError ?? null) : recovery.error;
  const needle = query.trim().toLocaleLowerCase();
  const rows = scoped
    .filter((row) =>
      (row.windowLabel === HOST_WINDOW_LABEL ? row.path : `${row.path} ${row.windowLabel}`)
        .toLocaleLowerCase()
        .includes(needle),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt || a.path.localeCompare(b.path));
  const confirmHide = async (row: EditorDraftRecoveryMetadata) => {
    const hidden = await confirm({
      title: t("Hide recovery copy?"),
      message: t("The copy stays saved and will disappear from this list."),
      details: row.path,
      confirmLabel: t("Hide from list"),
      danger: false,
      onConfirm: async () => {
        try {
          await recovery.hide(row);
        } catch (error) {
          if (errorText(error) === "NATIVE_EDITOR_DRAFT_REVISION_CONFLICT")
            throw new Error(t("This copy changed. Refresh the list before hiding it."));
          throw new Error(t("Could not hide the recovery copy. Try again."));
        }
      },
    });
    if (hidden) {
      setAnnouncement(t("Recovery copy hidden."));
      requestAnimationFrame(() => searchRef.current?.focus());
    }
  };
  const confirmRemove = async (row: EditorDraftRecoveryMetadata) => {
    const removed = await confirm({
      title: t("Delete hidden recovery copy?"),
      message: t(
        "This permanently deletes the saved recovery copy and frees space for new drafts. This cannot be undone.",
      ),
      details: row.path,
      confirmLabel: t("Delete permanently"),
      danger: true,
      onConfirm: async () => {
        try {
          await recovery.remove(row);
        } catch (error) {
          if (errorText(error) === "NATIVE_EDITOR_DRAFT_REVISION_CONFLICT")
            throw new Error(t("This copy changed. Refresh the list before deleting it."));
          throw new Error(t("Could not delete the recovery copy. Try again."));
        }
      },
    });
    if (removed) {
      setAnnouncement(t("Hidden recovery copy deleted."));
      requestAnimationFrame(() => searchRef.current?.focus());
    }
  };
  return (
    <section className="recovery-pane" aria-label={t("File recovery copies")}>
      <div className="recovery-toolbar">
        {canFilter ? (
          <Select
            hideLabel
            label={t("File recovery filters")}
            value={mode}
            onValueChange={(value) => setMode(value as "unsaved" | "all")}
            options={[
              {
                value: "unsaved",
                label: t("{p0} ({p1})", { p0: t("Unsaved drafts"), p1: unsaved.length }),
              },
              {
                value: "all",
                label: t("{p0} ({p1})", { p0: t("All copies"), p1: candidates.length }),
              },
            ]}
          />
        ) : null}
        {scoped.length > 8 || query ? (
          <SearchInputGroup appearance="field" className="recovery-toolbar-search">
            <Search className="icon-sm shrink-0" aria-hidden="true" />
            <SearchInput
              ref={searchRef}
              focusOwner="group"
              aria-label={t("Search file recovery copies")}
              placeholder={t("Filter by file name or window")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </SearchInputGroup>
        ) : null}
        {canManageHidden ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={recovery.pendingKeys.size > 0 || activeLoading}
            disabledReason={t("A recovery operation is in progress")}
            onClick={() => {
              const next = !showHidden;
              setShowHidden(next);
              setQuery("");
              if (next) void recovery.refreshHidden?.();
            }}
          >
            {showHidden ? t("Visible copies") : t("Hidden copies")}
          </Button>
        ) : null}
        <Button
          variant="ghost"
          iconOnly
          label={t("Refresh copies")}
          disabled={recovery.pendingKeys.size > 0 || activeLoading}
          disabledReason={t("A recovery operation is in progress")}
          loading={activeLoading && rows.length > 0 && !activeError}
          onClick={() => void (showHidden ? recovery.refreshHidden?.() : recovery.refresh())}
        >
          <RefreshCw className="icon-sm" strokeWidth={1.5} />
        </Button>
      </div>
      {activeError ? (
        <InlineError
          retry={{
            pending: activeLoading,
            onRetry: () => void (showHidden ? recovery.refreshHidden?.() : recovery.refresh()),
          }}
        >
          {showHidden
            ? t("Couldn’t load hidden recovery copies")
            : t("Couldn’t load file recovery copies")}
          {". "}
          {inventoryErrorMessage(activeError, t)}
        </InlineError>
      ) : null}
      {announcement ? <LiveText text={announcement} className="sr-only" /> : null}
      <div className="recovery-body file-recovery-body">
        {rows.length ? (
          <ul {...surfaceAttributes({ dividers: "pane" })}>
            {rows.map((row) => {
              const key = editorDraftRecoveryKey(row);
              const pending = recovery.pendingKeys.has(key);
              const rowError =
                recovery.errorReasons?.get(key) ??
                (recovery.errors.has(key) ? "failed" : undefined);
              const failed = rowError !== undefined;
              const fileName = basename(row.path);
              const directory = row.path.slice(0, -fileName.length).replace(/[\\/]$/, "");
              return (
                <li key={key} className="file-recovery-row">
                  <div className="file-recovery-detail">
                    <File className="file-recovery-icon icon-sm" aria-hidden="true" />
                    <div className="min-w-0">
                      <Text as="p" size="secondary" tone="inherit" weight="medium">
                        <MiddleTruncate>{fileName}</MiddleTruncate>
                      </Text>
                      <Text as="p" size="caption" tone="secondary" className="select-text">
                        <MiddleTruncate mode="path">{directory}</MiddleTruncate>
                      </Text>
                      <Text as="p" size="caption" tone="secondary">
                        {row.state === "save-reported" ||
                        row.serializedTextDigest === row.baselineDigest ? (
                          <Check
                            className="icon-xs me-(--ui-space-1) inline"
                            role="img"
                            aria-label={
                              row.state === "save-reported"
                                ? t("Save reported")
                                : t("Matches disk snapshot")
                            }
                          />
                        ) : null}
                        {row.windowLabel === HOST_WINDOW_LABEL ? null : `${row.windowLabel} · `}
                        {formatRelative(row.updatedAt, now)}
                      </Text>
                      {rowError ? <InlineError>{rowErrorMessage(rowError, t)}</InlineError> : null}
                    </div>
                  </div>
                  <div className="file-recovery-actions">
                    <Button
                      variant="secondary"
                      aria-label={failed ? t("Retry opening copy") : t("Open copy in new tab")}
                      loading={pending}
                      onClick={() => void recovery.restore(row).catch(() => {})}
                    >
                      {failed ? t("Retry") : t("Open")}
                    </Button>
                    {showHidden ? (
                      <Button
                        variant="ghost"
                        iconOnly
                        label={t("Delete permanently")}
                        disabled={pending || activeLoading}
                        disabledReason={t("A recovery operation is in progress")}
                        onClick={() => void confirmRemove(row).catch(() => {})}
                      >
                        <Trash2 className="icon-sm" />
                      </Button>
                    ) : (
                      <Button
                        variant="ghost"
                        iconOnly
                        label={t("Hide from list")}
                        disabled={pending || activeLoading}
                        disabledReason={t("A recovery operation is in progress")}
                        onClick={() => void confirmHide(row).catch(() => {})}
                      >
                        <EyeOff className="icon-sm" />
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : activeLoading ? (
          <div className="py-3">
            <LoadingText size="secondary" tone="secondary">
              {showHidden
                ? t("Checking hidden recovery copies…")
                : t("Checking file recovery copies…")}
            </LoadingText>
          </div>
        ) : query ? (
          <EmptyState
            context="panel"
            kind="filtered"
            title={t("No matching file copies")}
            description={t("No file recovery copy matches “{p0}”.", { p0: query.trim() })}
            action={{ label: t("Clear search"), onClick: () => setQuery("") }}
            secondaryAction={
              !showHidden && mode === "unsaved" && candidates.length > unsaved.length
                ? { label: t("Search all copies"), onClick: () => setMode("all") }
                : undefined
            }
          />
        ) : showHidden ? (
          <EmptyState
            context="panel"
            kind="empty"
            illustration="success"
            title={t("No hidden recovery copies.")}
            description={t("Hidden copies stay saved until you delete them permanently.")}
          />
        ) : mode === "unsaved" && candidates.length > 0 ? (
          <EmptyState
            context="panel"
            kind="filtered"
            title={t("No unsaved file drafts.")}
            description={t("{p0} other recovery copies are available.", {
              p0: candidates.length,
            })}
            action={{ label: t("Show all copies"), onClick: () => setMode("all") }}
          />
        ) : (
          <EmptyState
            context="panel"
            kind="empty"
            illustration="success"
            title={t("No file recovery copies.")}
            description={t("Recovery copies of unsaved editor text appear here.")}
          />
        )}
      </div>
      {dialog}
    </section>
  );
}
