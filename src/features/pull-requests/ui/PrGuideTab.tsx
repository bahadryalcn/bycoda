import { useT } from "../../../shared/i18n";
import { EmptyState } from "../../../shared/ui/EmptyState";

/**
 * The Guide tab: a guided tour of the changes. Until review guides can be written, it says what
 * will appear here; the guide reader replaces this body and keeps the entry point.
 */
export function PrGuideTab() {
  const t = useT();
  return (
    <div data-pr-guide>
      <EmptyState
        kind="empty"
        context="panel"
        illustration={false}
        title={t("No review guide yet")}
        description={t("A guided tour of the changes will appear here.")}
      />
    </div>
  );
}
