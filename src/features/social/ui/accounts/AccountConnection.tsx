import { t } from "../../../../shared/i18n";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { TOKEN_PLATFORMS, type Capability, type SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { CapabilityList } from "../common/CapabilityList";
import { AccountSignInPanel } from "./AccountSignInPanel";
import { platformCapabilities } from "./accountsModel";
import { BrowserSettings } from "./BrowserSettings";
import { TikTokBusinessConnection } from "./platform/TikTokBusiness";
import { XApiSettings } from "./platform/XApiSettings";
import "./accounts.css";

export type AccountConnectionProps = {
  client: SocialClient;
  account: SocialAccount;
  capabilities: Capability[];
  /** This account's executor is the computer the owner is looking at. */
  onThisComputer: boolean;
  disabled: boolean;
  /** The status block above already offers the sign-in, so it is not repeated here. */
  signInAbove: boolean;
  onChanged(): void;
  onCheckFailed(failed: boolean): void;
};

/**
 * How one account is connected: sign in again or add a permission, the X billing choice, the
 * browser window, and what the platform allows. An account that must sign in first does that in the
 * status block of its detail.
 */
export function AccountConnection({
  client,
  account,
  capabilities,
  onThisComputer,
  disabled,
  signInAbove,
  onChanged,
  onCheckFailed,
}: AccountConnectionProps) {
  const usesBrowser = account.connection === "browser";
  const usesXApi =
    account.platform === "x" && !usesBrowser && !TOKEN_PLATFORMS.includes(account.platform);
  return (
    <section className="social-stack social-sign-in" aria-label={t("Connection")}>
      {account.connected && !onThisComputer ? (
        <InlineMessage tone="info" live="off">
          {t("This account is connected on another computer.")}
        </InlineMessage>
      ) : null}
      {signInAbove ? null : (
        <AccountSignInPanel
          client={client}
          account={account}
          capabilities={capabilities}
          onThisComputer={onThisComputer}
          disabled={disabled}
          onConnected={onChanged}
          onCheckFailed={onCheckFailed}
        />
      )}
      {usesXApi && account.xApiProduct ? (
        <XApiSettings account={account} client={client} disabled={disabled} onChanged={onChanged} />
      ) : null}
      {account.platform === "tiktok" && usesBrowser && account.connected ? (
        <TikTokBusinessConnection
          account={account}
          client={client}
          disabled={disabled || account.paused || !onThisComputer}
        />
      ) : null}
      {usesBrowser ? (
        <BrowserSettings
          client={client}
          accountId={account.id}
          accountName={account.name}
          disabled={disabled}
        />
      ) : null}
      <Disclosure summary={t("What the platform allows")} variant="row" size="sm">
        <CapabilityList capabilities={platformCapabilities(capabilities)} />
      </Disclosure>
    </section>
  );
}
