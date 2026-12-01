import { EmptyState } from "../../../../shared/ui/EmptyState";
import { formatDate, t } from "../../../../shared/i18n";
import { formatBytes } from "../../../../shared/i18n/format";
import { Button } from "../../../../shared/ui/Button";
import { CollectionFooter } from "../../../../shared/ui/ContinuousList";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../../shared/ui/Modal";
import { SearchableSelect } from "../../../../shared/ui/SearchableSelect";
import { TextareaField } from "../../../../shared/ui/TextareaField";
import styles from "./Conversation.module.css";
import type { ConversationDraftRecoveryState } from "./useConversationDraftRecovery";

/** Saved-draft picker. Nothing reaches the composer until the owner restores a draft. */
export function ConversationDraftRecovery({ c }: { c: ConversationDraftRecoveryState }) {
  const {
    draftRecovery,
    closeDraftRecovery,
    loadMoreDraftBackups,
    selectDraftBackup,
    restoreDraftBackup,
  } = c;
  if (!draftRecovery) return null;
  const { backups, loading, problem, selected, selectedText, next } = draftRecovery;
  const none = !loading && !backups.length && !problem;
  return (
    <Modal
      title={t("Recover draft")}
      onClose={closeDraftRecovery}
      size="md"
      fitViewport
      footer={
        <ModalActions>
          <Button variant="ghost" onClick={closeDraftRecovery}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            loading={loading}
            disabled={selectedText === undefined}
            disabledReason={t("Choose a saved draft first.")}
            onClick={restoreDraftBackup}
          >
            {t("Restore draft")}
          </Button>
        </ModalActions>
      }
    >
      <div className={styles.recovery}>
        {problem && <InlineError>{problem}</InlineError>}
        {none ? (
          <EmptyState size="inline" kind="empty" description={t("No saved drafts found.")} />
        ) : (
          <>
            <SearchableSelect
              hideLabel
              label={t("Saved draft")}
              value={selected}
              options={backups.map((item, index) => ({
                value: item.hash,
                label:
                  item.savedAt === null
                    ? t("Draft {p0}", { p0: index + 1 })
                    : formatDate(item.savedAt, { dateStyle: "medium", timeStyle: "medium" }),
                description: formatBytes(item.bytes),
              }))}
              onChange={(value) => void selectDraftBackup(value)}
              disabled={loading || backups.length === 0}
            />
            <TextareaField
              hideLabel
              label={t("Draft preview")}
              readOnly
              minRows={3}
              maxRows={8}
              autosize
              value={selectedText ?? ""}
            />
          </>
        )}
        {next !== undefined && (
          <CollectionFooter
            standalone
            hasMore
            loadMoreButtonProps={{ variant: "secondary", disabled: loading }}
            loadMoreLabel={t("Load more")}
            onLoadMore={loadMoreDraftBackups}
          />
        )}
      </div>
    </Modal>
  );
}
