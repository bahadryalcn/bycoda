import { useEffect, useRef, useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { Text } from "../../../../shared/ui/Text";
import { TextField } from "../../../../shared/ui/TextField";
import {
  SOCIAL_PLATFORM_NAMES,
  TOKEN_PLATFORMS,
  type Capability,
  type SocialAccount,
  type SocialOperation,
} from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { operationText } from "../common/capabilityText";
import { accountBlockedReason } from "./blockedReason";
import {
  addedOperations,
  heldOperations,
  requestableRows,
  signInOperations,
} from "./connectionPermissions";
import { ChromeSessionConnect } from "./ChromeSessionConnect";
import { organizationIdOf } from "./connectOptions";
import { BlueskyConnect } from "./platform/BlueskyConnect";
import { TelegramChannelConnect } from "./platform/TelegramChannelConnect";
import { XApiSettings } from "./platform/XApiSettings";
import { SignInStatus } from "./SignInStatus";
import { useAccountSignIn } from "./useAccountSignIn";
import "./accounts.css";

export type AccountSignInPanelProps = {
  client: SocialClient;
  account: SocialAccount;
  capabilities: Capability[];
  /** This account's executor is the computer the owner is looking at. */
  onThisComputer: boolean;
  disabled: boolean;
  /** The owner already pressed "Sign in" on the account's row, so the sign-in starts at once. */
  autoStart?: boolean;
  /** The account cannot work before this sign-in, so it is the one main action of the view. */
  needed?: boolean;
  onConnected(): void;
  /** Lets the account's own status line agree with the result shown here. */
  onCheckFailed?(failed: boolean): void;
};

/**
 * Signs one existing account in, the way that account connects: a browser window, the platform's
 * official permission page, a token on this computer, or the Bluesky and Telegram channel forms.
 * An official sign-in always asks for every permission the account already has.
 */
export function AccountSignInPanel({
  client,
  account,
  capabilities,
  onThisComputer,
  disabled,
  autoStart = false,
  needed = false,
  onConnected,
  onCheckFailed,
}: AccountSignInPanelProps) {
  const usesBrowser = account.connection === "browser";
  const isToken = !usesBrowser && TOKEN_PLATFORMS.includes(account.platform);
  const isOAuth = !usesBrowser && !isToken;
  const isOrganization = account.platform === "linkedin" && account.accountType === "organization";
  const [resourceId, setResourceId] = useState(isOAuth ? organizationIdOf(account) : "");
  const [linkedinLiveComments, setLinkedinLiveComments] = useState(
    account.scopes.includes("r_events"),
  );
  const held = heldOperations(account, capabilities);
  // After a removed connection the earlier permissions are the starting choice, not a rule.
  const [chosen, setChosen] = useState<SocialOperation[]>(() => {
    if (held.length) return [];
    const earlier = heldOperations({ ...account, connected: true }, capabilities);
    return earlier.length ? earlier : ["publish"];
  });
  const signIn = useAccountSignIn({
    client,
    disabled,
    resumeAccountId: isOAuth && !account.connected ? account.id : undefined,
    onConnected,
    onCheckFailed,
  });
  const rows = requestableRows(capabilities);
  const picked = [...new Set([...held, ...chosen])];
  const operations = signInOperations(account, capabilities, chosen);
  const added = isOAuth ? addedOperations(account, capabilities, chosen) : [];
  const billingOff = isOAuth && account.platform === "x" && !account.xApiProduct;
  const needsPage =
    isOrganization &&
    (isOAuth ? !/^\d+$/.test(resourceId.trim()) : !account.platformId && !resourceId.trim());
  const locked = disabled || signIn.busy;
  const blockedReason = locked
    ? accountBlockedReason(disabled)
    : needsPage
      ? isOAuth
        ? t("Enter the organization ID first.")
        : t("Enter the LinkedIn Page ID or URL first.")
      : isOAuth && !operations.length
        ? t("Choose at least one permission.")
        : undefined;
  const canStart = !blockedReason && !billingOff && !signIn.pending;

  const prepare = async () => account.id;
  const start = () => {
    if (!canStart) return;
    if (usesBrowser) void signIn.startBrowser(prepare, resourceId.trim() || undefined);
    else if (isToken) void signIn.startToken(prepare);
    else
      void signIn.startOAuth(async () => ({
        accountId: account.id,
        request: {
          resourceId: isOrganization ? resourceId.trim() : undefined,
          operations,
          linkedinLiveComments: isOrganization && linkedinLiveComments,
        },
      }));
  };

  const hasForm = isToken && (account.platform === "bluesky" || account.accountType === "channel");
  // A permission nobody chose is read before the sign-in opens, so that one waits for the button.
  const startOnOpen = useRef(autoStart && !hasForm && !added.length);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Starts the Host sign-in the owner asked for on the account's row, once, when this panel opens for it.
  useEffect(() => {
    if (!startOnOpen.current) return;
    startOnOpen.current = false;
    start();
  });

  if (isToken && account.platform === "bluesky")
    return (
      <BlueskyConnect
        key={account.id}
        client={client}
        account={account}
        prepare={prepare}
        disabled={disabled}
        onConnected={onConnected}
      />
    );
  if (hasForm)
    return (
      <TelegramChannelConnect
        client={client}
        account={account}
        prepare={prepare}
        disabled={disabled}
        onConnected={onConnected}
      />
    );

  return (
    <div className="social-stack social-sign-in">
      {billingOff ? (
        <XApiSettings
          account={account}
          client={client}
          disabled={disabled}
          onChanged={onConnected}
        />
      ) : null}
      {isOrganization && (isOAuth || !account.platformId) ? (
        <TextField
          label={isOAuth ? t("Organization ID") : t("LinkedIn Page ID or URL")}
          numeric={isOAuth}
          value={resourceId}
          disabled={locked || signIn.pending}
          onChange={(event) => setResourceId(event.currentTarget.value)}
        />
      ) : null}
      {isOAuth && !billingOff ? (
        <Disclosure
          summary={
            <span className="social-detail-topic">
              {t("Permissions")}
              <Text as="span" size="caption" tone="muted" truncate>
                {picked.map(operationText).join(", ")}
              </Text>
            </span>
          }
          summaryLabel={t("Permissions")}
          variant="row"
          size="sm"
        >
          <FieldGroup legend={t("What this account can do")} hideLegend layout="row">
            {(rows.length ? rows.map((row) => row.operation) : (["publish"] as const)).map(
              (operation) => (
                <Checkbox
                  size="secondary"
                  key={operation}
                  label={operationText(operation)}
                  checked={picked.includes(operation)}
                  disabled={locked || signIn.pending || held.includes(operation)}
                  disabledReason={
                    held.includes(operation)
                      ? t("The account already has this. Signing in again keeps it.")
                      : accountBlockedReason(disabled)
                  }
                  onChange={(event) =>
                    setChosen((current) =>
                      event.target.checked
                        ? [...current, operation]
                        : current.filter((item) => item !== operation),
                    )
                  }
                />
              ),
            )}
            {isOrganization ? (
              <Checkbox
                size="secondary"
                label={t("LinkedIn Live comments")}
                checked={linkedinLiveComments}
                disabled={locked || signIn.pending}
                disabledReason={accountBlockedReason(disabled)}
                onChange={(event) => setLinkedinLiveComments(event.target.checked)}
              />
            ) : null}
          </FieldGroup>
        </Disclosure>
      ) : null}
      <SignInStatus signIn={signIn} platform={account.platform} disabled={disabled} />
      {added.length && !billingOff && !signIn.pending ? (
        <InlineMessage tone="warning" live="off">
          {t(
            "Signing in also asks for: {p0}. {p1} bundles it with a permission this account already has.",
            {
              p0: added.map(operationText).join(", "),
              p1: SOCIAL_PLATFORM_NAMES[account.platform],
            },
          )}
        </InlineMessage>
      ) : null}
      <div className="social-tag-line">
        {signIn.pending ? (
          <Button
            variant="secondary"
            size="sm"
            loading={signIn.stopping}
            disabled={disabled}
            disabledReason={accountBlockedReason(disabled)}
            onClick={() => void signIn.stop()}
          >
            {t("Stop")}
          </Button>
        ) : billingOff ? null : (
          <Button
            variant={needed ? "primary" : "secondary"}
            size="sm"
            loading={signIn.starting}
            disabled={Boolean(blockedReason)}
            disabledReason={blockedReason}
            onClick={start}
          >
            {isToken
              ? account.connected
                ? t("Reconnect")
                : t("Connect")
              : account.connected
                ? t("Sign in again")
                : t("Sign in")}
          </Button>
        )}
        {usesBrowser && account.connected && !signIn.pending ? (
          <Button
            variant="ghost"
            size="sm"
            loading={signIn.checking}
            disabled={locked}
            disabledReason={accountBlockedReason(disabled)}
            onClick={() => void signIn.check(account.id)}
          >
            {t("Check connection")}
          </Button>
        ) : null}
      </div>
      {usesBrowser ? (
        <ChromeSessionConnect
          client={client}
          accountId={account.id}
          resourceId={resourceId.trim() || undefined}
          disabled={Boolean(blockedReason) || signIn.pending || !onThisComputer}
          disabledReason={
            blockedReason ??
            (signIn.pending
              ? t("Finish the sign-in or stop it first.")
              : t("Open this account on the computer it is connected to."))
          }
          onChanged={() => {
            signIn.reset();
            onConnected();
          }}
        />
      ) : null}
    </div>
  );
}
