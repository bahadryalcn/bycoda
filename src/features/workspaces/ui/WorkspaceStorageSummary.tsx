import { Text } from "../../../shared/ui/Text";
import { t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { InfoTooltip } from "../../../shared/ui/InfoPopover";
import { UsageMeter } from "../../../shared/ui/UsageMeter";
import { RefreshCw } from "../../../shared/ui/icons";
import { Group, SettingsFeedback } from "../../../shared/ui/settings";
import type { WorkspaceStorageStatus } from "../model/contracts";
import { workspaceStorageSize } from "../model/workspacePresentation";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import styles from "./WorkspacePolicySettings.module.css";

/** Unmeasured bytes read as "Not measured", never as a size or as zero. */
const measure = (bytes: number | null) =>
  bytes === null ? t("Not measured") : workspaceStorageSize(bytes);

export function WorkspaceStorageSummary({
  storage,
  busy,
  disabled,
  stale,
  onRefresh,
}: {
  storage: WorkspaceStorageStatus;
  busy: boolean;
  disabled: boolean;
  stale: boolean;
  onRefresh: () => void;
}) {
  const warning =
    storage.materializedBytes !== null &&
    storage.materializedBytes >= storage.budgetBytes * storage.warningRatio;
  // Older Hosts omit the field; treat that as no missing folders.
  const missing = storage.missingPaths?.length ?? 0;
  return (
    <div className={styles.storage}>
      <Group
        id="workspace-storage-status"
        title={t("Workspace storage")}
        layout="full"
        dependency={
          <Text as="span" size="inherit" tone="inherit" wrap="anywhere" className="min-w-0">
            {storage.root}
          </Text>
        }
        scope={stale && !busy ? t("Showing the last storage reading.") : undefined}
        info={
          <InfoTooltip>
            <Text as="span" size="caption" tone="secondary" leading="normal">
              {t(
                "Read from the Host when this page last refreshed. Directory sizes can be unknown, and removing a directory may not free its full size.",
              )}
            </Text>
          </InfoTooltip>
        }
        action={
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            label={t("Refresh storage")}
            loading={busy}
            loadingLabel={t("Refreshing storage…")}
            disabled={disabled}
            disabledReason={t("Wait for the current operation to finish")}
            onClick={onRefresh}
          >
            <RefreshCw className="icon-sm" />
          </Button>
        }
      >
        <Text as="div" size="secondary" tone="inherit" leading="inherit" className="tabular-nums">
          <div className={styles.storageBody}>
            <div className={styles.storageLine}>
              <span>
                <Text as="strong" size="inherit" tone="inherit" weight="medium" leading="inherit">
                  {measure(storage.materializedBytes)}
                </Text>{" "}
                <Text as="span" size="caption" tone="secondary" weight="regular" leading="inherit">
                  {"/ "}
                  {t("{p0} budget", {
                    p0: workspaceStorageSize(storage.budgetBytes),
                  })}
                </Text>
              </span>
              <Text size="inherit" tone="secondary" leading="inherit" className={styles.free}>
                {t("Free on disk {p0}", { p0: measure(storage.freeBytes) })}
              </Text>
            </div>
            {storage.materializedBytes !== null ? (
              <UsageMeter
                label={t("Directory budget")}
                segments={[
                  {
                    id: "storage",
                    label: t("Directory budget"),
                    value: storage.materializedBytes,
                  },
                ]}
                limit={storage.budgetBytes}
                showLegend={false}
                compact
                tone={warning ? "warning" : "neutral"}
              />
            ) : null}
            <DescriptionList columns="auto" size="sm">
              <DescriptionItem term={t("Recovery objects")}>
                {measure(storage.recoveryBytes)}
              </DescriptionItem>
            </DescriptionList>
          </div>
        </Text>
        {storage.materialization !== "allowed" && (
          <SettingsFeedback state="warning">
            {storage.materialization === "paused"
              ? t("New workspaces are paused. Required free space: {p0}.", {
                  p0: workspaceStorageSize(storage.requiredFreeBytes),
                })
              : t(
                  "Storage could not be measured, so new worktrees are paused. Refresh to try again.",
                )}
          </SettingsFeedback>
        )}
        {missing > 0 && (
          <SettingsFeedback state="warning">
            {t(
              "Missing worktree folders: {p0}. They count as 0 bytes; remove their records with each row's Remove record action.",
              { p0: missing },
            )}
          </SettingsFeedback>
        )}
      </Group>
    </div>
  );
}
