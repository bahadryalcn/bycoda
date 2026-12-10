import { t, useLocale } from "../../../shared/i18n";
import { useShowRemainingUsage } from "../../settings/public/settings";
import {
  accountDisplayLabel,
  providerAccountColorValue,
  providerAccounts,
  sharedCliAccount,
  type ProviderAccount,
} from "../../providers/public/providerAccounts";
import { UsageAccountRow, useUsageAccountQuota } from "./UsageAccountRow";

const GROK_DEFAULT_ACCOUNT: ProviderAccount = {
  id: "default",
  provider: "grok",
  label: "Default account",
};

/** Grok exposes one CLI login, not isolated provider-account profiles. */
export function GrokLimits({ refresh }: { refresh: number }) {
  useLocale();
  // The history legend colours the same stored account, so the bar and its legend dot match.
  const account = providerAccounts("grok").find((a) => a.id === "default") ?? GROK_DEFAULT_ACCOUNT;
  return (
    <SingleLoginLimits
      provider="grok"
      name={accountDisplayLabel(account, [account])}
      color={providerAccountColorValue(account)}
      refresh={refresh}
    />
  );
}

export function AntigravityLimits({ refresh }: { refresh: number }) {
  useLocale();
  const account = sharedCliAccount("antigravity");
  return (
    <SingleLoginLimits
      provider="antigravity"
      name={account.label || t("Default account")}
      color={providerAccountColorValue(account)}
      refresh={refresh}
    />
  );
}

function SingleLoginLimits({
  provider,
  name,
  color,
  refresh,
}: {
  provider: "grok" | "antigravity";
  name: string;
  color: string;
  refresh: number;
}) {
  const { limits, retry } = useUsageAccountQuota(provider, "default", refresh);
  const showRemaining = useShowRemainingUsage();
  return (
    <UsageAccountRow
      provider={provider}
      name={name}
      limits={limits}
      showRemaining={showRemaining}
      color={color}
      retryLabel={`${t("Retry")}: ${name}`}
      onRetry={retry}
    />
  );
}
