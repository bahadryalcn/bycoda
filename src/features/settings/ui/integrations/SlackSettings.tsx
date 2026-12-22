import { Code } from "../../../../shared/ui/Code";
import { useState } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { CopyButton } from "../../../../shared/ui/CopyButton";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { PasswordField } from "../../../../shared/ui/PasswordField";
import { TextField } from "../../../../shared/ui/TextField";
import { Row, Toggle } from "../../../../shared/ui/settings";
import { BrowserSignIn } from "./BrowserSignIn";
import { slackSaveInput, slackSignInSaveInput } from "./chatAccountInputs";
import {
  AccountFormActions,
  MessagingAccountsCard,
  useAccountSave,
  type AccountFormProps,
} from "./MessagingAccountsCard";
import { SetupSteps } from "./SetupSteps";
import { isImeComposition } from "../../../../shared/lib/keyboard";

/**
 * Scopes the Slack provider reads channels, DMs and users with, and replies through. Browser
 * sign-in requests the same names as user token scopes.
 */
export const SLACK_BOT_SCOPES = [
  "channels:read",
  "channels:history",
  "groups:read",
  "groups:history",
  "im:read",
  "im:history",
  "mpim:read",
  "mpim:history",
  "users:read",
  "chat:write",
] as const;

/** HTTPS redirect URI a Slack application must register. */
export const SLACK_REDIRECT_URL = "https://bycoda.codes/oauth/slack/";

export function SlackSettings() {
  useLocale();
  return (
    <MessagingAccountsCard
      provider="slack"
      addLabel={t("Add workspace")}
      describe={(account) => {
        const title = account.label || account.identity;
        return account.identity && account.identity !== title
          ? account.identity
          : t("Slack workspace");
      }}
      Form={SlackAccountForm}
    />
  );
}

function SlackAccountForm({ account, onSaved, onCancel, onSavingChange }: AccountFormProps) {
  useLocale();
  const [useBotToken, setUseBotToken] = useState(false);
  const [token, setToken] = useState("");
  const [clientId, setClientId] = useState("");
  const [authHandle, setAuthHandle] = useState<string | null>(null);
  const { saving, error, save } = useAccountSave(onSaved, onSavingChange);
  const trimmedToken = token.trim();
  const invalidBotToken = trimmedToken.length >= 5 && !trimmedToken.startsWith("xoxb-");
  const submitToken = () => {
    if (invalidBotToken) return;
    save(slackSaveInput(token, account?.id)).catch(() => undefined);
  };
  const submitSignIn = (handle = authHandle) => {
    if (handle) save(slackSignInSaveInput(handle, account?.id)).catch(() => undefined);
  };
  const dirty = useBotToken ? token !== "" : authHandle !== null;
  const saveDisabled = useBotToken ? !trimmedToken || invalidBotToken : authHandle === null;
  const saveDisabledReason = useBotToken
    ? !trimmedToken
      ? t("Enter the bot token.")
      : undefined
    : authHandle === null
      ? t("Sign in with Slack first.")
      : undefined;
  return (
    <>
      <Row
        stacked
        label={account ? t("Reconnect workspace") : t("Connect a workspace")}
        info={
          useBotToken
            ? t("A bot reads only the channels it is invited to and replies as the bot.")
            : t("Sign in to read your channels and direct messages as yourself.")
        }
        persistence={{ mode: "explicit", state: saving ? "saving" : dirty ? "dirty" : "idle" }}
      >
        {useBotToken ? (
          <div className="integration-fields">
            <PasswordField
              label={t("Slack bot token")}
              aria-label={t("Slack bot token")}
              value={token}
              error={invalidBotToken ? t("Bot tokens start with xoxb-.") : undefined}
              onChange={(event) => setToken(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !isImeComposition(event.nativeEvent)) submitToken();
              }}
              placeholder="xoxb-…"
              autoComplete="off"
              spellCheck={false}
              disabled={saving}
            />
          </div>
        ) : (
          <BrowserSignIn
            purpose="slack"
            clientId={clientId}
            signedIn={authHandle !== null || Boolean(account?.connected)}
            disabled={saving}
            fallback={{
              action: t("Use a bot token instead"),
              onSelect: () => setUseBotToken(true),
            }}
            onSignedIn={(handle) => {
              setAuthHandle(handle);
              submitSignIn(handle);
            }}
          />
        )}
      </Row>
      {useBotToken ? (
        <SetupSteps
          title={t("How to get a bot token")}
          steps={[
            t("Create a Slack app at api.slack.com/apps for your workspace."),
            t("Under OAuth & Permissions, add the bot token scopes listed below."),
            t("Install the app to your workspace and copy the Bot User OAuth Token (xoxb-…)."),
            t("Invite the bot to each channel it should read with /invite."),
          ]}
        >
          <Code variant="block">{SLACK_BOT_SCOPES.join(" ")}</Code>
          <div className="integration-actions">
            <CopyButton label={t("Copy scopes")} text={SLACK_BOT_SCOPES.join(",")} />
          </div>
        </SetupSteps>
      ) : null}
      <Row
        label={t("Use a bot token instead")}
        info={t("A bot reads only the channels it is invited to and replies as the bot.")}
      >
        <Toggle
          label={t("Use a bot token instead")}
          on={useBotToken}
          onChange={setUseBotToken}
          disabled={saving}
        />
      </Row>
      {useBotToken ? null : (
        <Disclosure variant="row" textSize="secondary" summary={t("Advanced")}>
          <Row
            stacked
            label={t("Slack app client ID")}
            info={t(
              "Only needed when you use your own Slack app. Turn on PKCE for the app, add the redirect URL {p0} and add these user token scopes: {p1}",
              { p0: SLACK_REDIRECT_URL, p1: SLACK_BOT_SCOPES.join(", ") },
            )}
          >
            <TextField
              label={t("Slack app client ID")}
              hideLabel
              aria-label={t("Slack app client ID")}
              value={clientId}
              onChange={(event) => setClientId(event.target.value)}
              placeholder="0000000000.0000000000000"
              autoComplete="off"
              spellCheck={false}
              monospace
              disabled={saving}
            />
            <Code variant="block">{SLACK_REDIRECT_URL}</Code>
            <div className="integration-actions">
              <CopyButton label={t("Copy redirect URL")} text={SLACK_REDIRECT_URL} />
              <CopyButton label={t("Copy scopes")} text={SLACK_BOT_SCOPES.join(",")} />
            </div>
          </Row>
        </Disclosure>
      )}
      <AccountFormActions
        saving={saving}
        error={error}
        disabled={saveDisabled}
        disabledReason={saveDisabledReason}
        primary={useBotToken || authHandle !== null || Boolean(account?.connected)}
        onSave={() => (useBotToken ? submitToken() : submitSignIn())}
        onCancel={onCancel}
      />
    </>
  );
}
