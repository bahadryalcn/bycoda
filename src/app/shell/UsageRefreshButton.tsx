import { useT } from "../../shared/i18n";
import { Button } from "../../shared/ui/Button";
import { CircleAlert, RefreshCw } from "../../shared/ui/icons";
import { useTransientFlag } from "../../shared/hooks/useTransientFlag";

/** Refresh belongs to the displayed quota account, including unavailable readings. */
export function UsageRefreshButton({
  accountId,
  onRefresh,
  refreshing,
  disabled,
}: {
  accountId?: string;
  onRefresh: (accountId?: string) => Promise<void | boolean>;
  refreshing: boolean;
  disabled: boolean;
}) {
  const t = useT();
  const [failed, setFailed] = useTransientFlag(3000);
  const Icon = failed ? CircleAlert : RefreshCw;
  async function refresh() {
    setFailed(false);
    try {
      if ((await onRefresh(accountId)) === false) setFailed(true);
    } catch {
      setFailed(true);
    }
  }
  return (
    <Button
      variant="ghost"
      size="sm"
      iconOnly
      label={failed ? t("Try again") : t("Refresh usage")}
      tone={failed ? "danger" : undefined}
      className="ms-auto shrink-0"
      loading={refreshing}
      disabled={disabled}
      disabledReason={t("Wait for the current operation to finish")}
      onClick={() => void refresh()}
    >
      <Icon className="icon-sm" aria-hidden />
    </Button>
  );
}
