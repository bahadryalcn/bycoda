import { t } from "../../../shared/i18n/core";
import { COMPACTION_STATUS_KEY } from "../../../shared/model/compactionStatus";
import type { Block } from "./session";

export { COMPACTION_STATUS_KEY };
/** Translated when the row is emitted, so it follows the current language. */
export function compactingText(): string {
  return t("Compacting context…");
}
export function compactedText(): string {
  return t("Compacted context");
}

/** The in-progress compaction row; it settles or closes when the run ends. */
export function isRunningCompaction(block: Block): boolean {
  return block.statusKey === COMPACTION_STATUS_KEY && block.statusRunningSince != null;
}
