import { useState } from "react";
import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { Disclosure } from "../../../../../shared/ui/Disclosure";
import { FieldGroup } from "../../../../../shared/ui/FieldGroup";
import { InfoPopover } from "../../../../../shared/ui/InfoPopover";
import { InlineError } from "../../../../../shared/ui/InlineError";
import { PasswordField } from "../../../../../shared/ui/PasswordField";
import { Text } from "../../../../../shared/ui/Text";
import { TextField } from "../../../../../shared/ui/TextField";
import type { SocialAccount } from "../../../model/social";
import type { SocialClient } from "../../../model/socialClient";
import { accountBlockedReason } from "../blockedReason";
import { useAccountWrite } from "../useAccountWrite";

export type BlueskyConnectProps = {
  client: SocialClient;
  account: Pick<SocialAccount, "connected" | "serviceUrl">;
  /** The account to sign in. It may create the record first, when the form is used to add one. */
  prepare(): Promise<string>;
  disabled: boolean;
  onConnected(accountId: string): void;
};

/**
 * Signs in to Bluesky with a handle and an app password. The password goes to the Host's
 * credential store and is cleared here as soon as the connection worked.
 */
export function BlueskyConnect({
  client,
  account,
  prepare,
  disabled,
  onConnected,
}: BlueskyConnectProps) {
  const [handle, setHandle] = useState("");
  const [appPassword, setAppPassword] = useState("");
  const [service, setService] = useState(account.serviceUrl ?? "");
  const { failureTitle, details, is, write } = useAccountWrite(
    t("Bluesky could not connect. Check the handle and the app password."),
  );
  const busy = is("connect:bluesky");
  const incomplete = !handle.trim() || !appPassword.trim();
  const connect = async () => {
    if (disabled || busy || incomplete) return;
    const result = await write("connect:bluesky", async () => {
      const accountId = await prepare();
      await client.blueskyConnect(accountId, {
        handle: handle.trim(),
        appPassword: appPassword.trim(),
        ...(service.trim() ? { service: service.trim() } : {}),
      });
      return accountId;
    });
    if (!result) return;
    setAppPassword("");
    onConnected(result);
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void connect().catch(() => undefined);
      }}
    >
      <FieldGroup legend={t("Bluesky sign-in")} hideLegend disabled={disabled || busy}>
        <TextField
          label={t("Handle")}
          placeholder="name.bsky.social"
          autoComplete="off"
          spellCheck={false}
          maxLength={254}
          value={handle}
          onChange={(event) => setHandle(event.currentTarget.value)}
        />
        <PasswordField
          label={t("App password")}
          autoComplete="off"
          maxLength={100}
          placeholder="xxxx-xxxx-xxxx-xxxx"
          description={t("Stored on this computer. It is not shown again.")}
          value={appPassword}
          onChange={(event) => setAppPassword(event.currentTarget.value)}
        />
        <Disclosure
          summary={
            <span className="social-detail-topic">
              {t("Server")}
              <Text as="span" size="caption" tone="muted" truncate>
                {service.trim() || "https://bsky.social"}
              </Text>
            </span>
          }
          summaryLabel={t("Server")}
          variant="row"
          size="sm"
        >
          <TextField
            label={t("Server address (optional)")}
            placeholder="https://bsky.social"
            autoComplete="off"
            spellCheck={false}
            maxLength={300}
            value={service}
            onChange={(event) => setService(event.currentTarget.value)}
          />
        </Disclosure>
        <div className="flex items-center gap-1">
          <Button
            type="submit"
            variant={account.connected ? "secondary" : "primary"}
            size="sm"
            loading={busy}
            disabled={disabled || incomplete}
            disabledReason={
              disabled
                ? accountBlockedReason(disabled)
                : t("Enter the handle and an app password first.")
            }
          >
            {account.connected ? t("Reconnect") : t("Connect")}
          </Button>
          <InfoPopover className="shrink-0">
            {t(
              "Create an app password in Bluesky settings under Privacy and security. The account password is not accepted here.",
            )}
          </InfoPopover>
        </div>
      </FieldGroup>
      {failureTitle ? <InlineError details={details}>{failureTitle}</InlineError> : null}
    </form>
  );
}
