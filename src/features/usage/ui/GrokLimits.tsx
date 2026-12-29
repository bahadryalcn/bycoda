import { useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { useShowRemainingUsage } from "../../settings/public/settings";
import {
  accountDisplayLabel,
  providerAccountColorValue,
  providerAccounts,
  type ProviderAccount,
} from "../../providers/public/providerAccounts";
import { providerAccountSignedOut } from "../../providers/public/accountUsage";
import { ProviderSignInDialog } from "../../sessions/public/ProviderSignInDialog";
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
  const name = accountDisplayLabel(account, [account]);
  const color = providerAccountColorValue(account);
  const provider = "grok";
  const { limits, retry } = useUsageAccountQuota(provider, "default", refresh);
  const showRemaining = useShowRemainingUsage();
  const [signInOpen, setSignInOpen] = useState(false);
  return (
    <>
      <UsageAccountRow
        provider={provider}
        name={name}
        limits={limits}
        showRemaining={showRemaining}
        color={color}
        retryLabel={`${t("Retry")}: ${name}`}
        onRetry={retry}
        onSignIn={providerAccountSignedOut(limits) ? () => setSignInOpen(true) : undefined}
      />
      {signInOpen ? (
        <ProviderSignInDialog
          harness="grok"
          accountId="default"
          onClose={() => setSignInOpen(false)}
          onSignedIn={() => {
            setSignInOpen(false);
            retry();
          }}
        />
      ) : null}
    </>
  );
}
