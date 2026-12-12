import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { Text } from "../../../../../shared/ui/Text";
import { t } from "../../../../../shared/i18n";
import { useEffect } from "react";
import { pickFolders } from "../../../../../platform/tauri/fs";
import { ASSISTANT_FOLDERS_MAX } from "../../../../../shared/model/assistantFolders";
import { Alert } from "../../../../../shared/ui/Alert";
import { Button } from "../../../../../shared/ui/Button";
import { InlineError } from "../../../../../shared/ui/InlineError";
import { SkeletonList } from "../../../../../shared/ui/SkeletonList";
import { FolderPlus, X } from "../../../../../shared/ui/icons";
import { Row, Toggle } from "../../../../../shared/ui/settings";
import type { assistantRequest } from "../../../model/assistantClient";
import { useAssistantFolders, type FoldersDraftState } from "./useAssistantFolders";
import styles from "./assistantFolders.module.css";

/**
 * Assistant Room folder scope and separate command/file-change grants.
 * Owner-only choices are saved with the dialog's Save (`saveRef`), under their own version.
 * Reads need no approval; commands and changes ask unless their explicit grant is enabled.
 */
export function AssistantFoldersSettings({
  request,
  saveRef,
  onDraftStateChange,
  accessRef,
  showPermissionControls = true,
}: {
  showPermissionControls?: boolean;
  request: typeof assistantRequest;
  saveRef?: { current: (() => Promise<void>) | null };
  onDraftStateChange?: (state: FoldersDraftState) => void;
  /** Commands, then file changes; file changes follow commands when omitted. */
  accessRef?: {
    current: ((runWithoutAsking: boolean, allowChangesWithoutAsking?: boolean) => void) | null;
  };
}) {
  const state = useAssistantFolders(request, saveRef, onDraftStateChange);
  const { draft } = state;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Synchronizes the shell access callback with this unsaved folder draft owner.
  useEffect(() => {
    // The settings owner changes this draft only after an explicit access choice.
    if (!accessRef) return;
    accessRef.current =
      state.saved && !state.pending
        ? (runWithoutAsking, allowChangesWithoutAsking = runWithoutAsking) =>
            state.change({ runWithoutAsking, allowChangesWithoutAsking })
        : null;
    return () => {
      accessRef.current = null;
    };
  });
  if (state.loading && !state.saved)
    return (
      <SkeletonList
        label={t("Loading folders…")}
        rows={showPermissionControls ? 3 : 1}
        lines={2}
        trailing={showPermissionControls ? "switch" : "none"}
        density="comfortable"
      />
    );
  if (!state.saved)
    return (
      <Row label={t("Assistant folders")} stacked>
        <InlineError
          details={state.loadError || undefined}
          retry={{ onRetry: () => void state.reload(), label: t("Reload") }}
        >
          {t("The folder list could not be read.")}
        </InlineError>
      </Row>
    );

  async function add() {
    const picked = await pickFolders(t("Choose folders for the assistant"), true);
    const next = [...draft.paths];
    for (const path of picked) if (!next.includes(path)) next.push(path);
    state.change({ paths: next.slice(0, ASSISTANT_FOLDERS_MAX) });
  }

  return (
    <>
      <Row
        label={t("Assistant folders")}
        description={
          !showPermissionControls
            ? t("Choose the folders the assistant can use.")
            : draft.allowChangesWithoutAsking
              ? t("The assistant can read and change these folders without asking.")
              : t(
                  "The assistant can read these folders without asking. Changes need your approval.",
                )
        }
        stacked
      >
        <div className={styles.list}>
          {draft.paths.length === 0 && (
            <EmptyState size="inline" kind="empty" description={t("No folders added yet.")} />
          )}
          {draft.paths.map((path) => (
            <div key={path} {...surfaceAttributes({ separator: "pane-block" }, styles.item)}>
              <Text
                as="span"
                size="secondary"
                tone="inherit"
                leading="inherit"
                wrap="anywhere"
                className={styles.path}
              >
                {path}
              </Text>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                iconOnly
                label={t("Remove {p0}", { p0: path })}
                startIcon={<X className="icon-sm" />}
                disabled={state.pending}
                onClick={() => state.change({ paths: draft.paths.filter((item) => item !== path) })}
              />
            </div>
          ))}
          <div>
            <Button
              type="button"
              size="sm"
              startIcon={<FolderPlus className="icon-sm" />}
              disabled={state.pending || draft.paths.length >= ASSISTANT_FOLDERS_MAX}
              disabledReason={
                draft.paths.length >= ASSISTANT_FOLDERS_MAX
                  ? t("The folder limit is reached. Remove a folder first.")
                  : undefined
              }
              onClick={() => void add()}
            >
              {t("Add folder…")}
            </Button>
          </div>
        </div>
      </Row>
      {showPermissionControls && (
        <>
          <Row label={t("Allow file changes without asking")}>
            <Toggle
              label={t("Allow file changes without asking")}
              on={draft.allowChangesWithoutAsking}
              disabled={state.pending}
              onChange={(allowChangesWithoutAsking) => state.change({ allowChangesWithoutAsking })}
            />
          </Row>
          <Row
            label={t("Run commands without asking")}
            descriptionVisible
            description={t(
              "Skip the confirmation for each command the assistant runs in these folders and in your projects.",
            )}
            feedback={
              draft.runWithoutAsking && !accessRef ? (
                <Alert tone="warning">
                  {t(
                    "A command can do anything you can do on this computer. With this on, a mistaken or manipulated request can change or delete files or send data before you see it.",
                  )}
                </Alert>
              ) : undefined
            }
          >
            <Toggle
              label={t("Run commands without asking")}
              on={draft.runWithoutAsking}
              disabled={state.pending}
              onChange={(runWithoutAsking) => state.change({ runWithoutAsking })}
            />
          </Row>
        </>
      )}
      {state.problem && (
        <InlineError
          details={state.problem.details}
          retry={
            state.conflict ? { onRetry: () => void state.reload(), label: t("Reload") } : undefined
          }
        >
          {state.problem.message}
        </InlineError>
      )}
    </>
  );
}
