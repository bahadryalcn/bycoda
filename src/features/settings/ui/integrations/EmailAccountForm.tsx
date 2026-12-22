import { Text } from "../../../../shared/ui/Text";
import { useState } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { openExternal } from "../../../../platform/tauri/openExternal";
import { Button } from "../../../../shared/ui/Button";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { InfoPopover } from "../../../../shared/ui/InfoPopover";
import { PasswordField } from "../../../../shared/ui/PasswordField";
import { Select } from "../../../../shared/ui/Select";
import { TextField } from "../../../../shared/ui/TextField";
import { ExternalLink } from "../../../../shared/ui/icons";
import { Row, Toggle } from "../../../../shared/ui/settings";
import {
  APP_PASSWORD_PAGES,
  applyEmailPreset,
  emailPresetChoices,
  emailDraftFromAccount,
  emailPresetLabel,
  emailSaveInput,
  microsoftSmtpHost,
  type EmailDraft,
} from "./emailPresets";
import { AccountFormActions, useAccountSave, type AccountFormProps } from "./MessagingAccountsCard";
import { BrowserSignIn } from "./BrowserSignIn";
import { MicrosoftDeviceSignIn } from "./MicrosoftDeviceSignIn";
import type { MailSecurity } from "../../../messaging";
import { isImeComposition } from "../../../../shared/lib/keyboard";

const SECURITY_OPTIONS = [
  { value: "tls", label: "SSL/TLS" },
  { value: "starttls", label: "STARTTLS" },
];

function needsMicrosoftClientId(detail: string): boolean {
  return /client id|app registration|guid|aadsts700016|aadsts7000218|aadsts50194|aadsts50020/i.test(
    detail,
  );
}

export function EmailAccountForm({ account, onSaved, onCancel, onSavingChange }: AccountFormProps) {
  useLocale();
  const [initial] = useState(() => emailDraftFromAccount(account));
  const [draft, setDraft] = useState(initial);
  const [authHandle, setAuthHandle] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  /** Google client secret for a custom app registration: sent when sign-in starts, never saved. */
  const [clientSecret, setClientSecret] = useState("");
  const { saving, error, save } = useAccountSave(onSaved, onSavingChange);
  const set = <K extends keyof EmailDraft>(key: K, value: EmailDraft[K]) => {
    if (key === "clientId") setAuthHandle(null);
    setDraft((current) => ({ ...current, [key]: value }));
  };
  const microsoft = draft.auth === "microsoft";
  const google = draft.auth === "google";
  /** Gmail offers browser sign-in with an app password as the fallback. */
  const googleChoice = draft.preset === "gmail";
  /** The saved account already holds tokens for the selected sign-in and app client ID. */
  const savedSignIn =
    Boolean(account?.connected) &&
    account?.config.auth === draft.auth &&
    draft.clientId.trim() === initial.clientId.trim();
  const signedIn = authHandle !== null || savedSignIn;
  const dirty = authHandle !== null || JSON.stringify(draft) !== JSON.stringify(initial);
  const appPasswordPage = APP_PASSWORD_PAGES[draft.preset];

  const submit = (handle = authHandle ?? undefined) => {
    save(emailSaveInput(draft, { id: account?.id, authHandle: handle })).catch(() => undefined);
  };

  const field = (
    key: "imapHost" | "smtpHost" | "username" | "clientId",
    label: string,
    placeholder?: string,
    /** The row label already names the field; keep the label for assistive technology only. */
    hideLabel = false,
  ) => (
    <TextField
      label={label}
      hideLabel={hideLabel}
      aria-label={label}
      value={draft[key]}
      placeholder={placeholder}
      onChange={(event) => set(key, event.target.value)}
      autoComplete="off"
      spellCheck={false}
      monospace={key === "clientId"}
      disabled={saving}
    />
  );
  const server = (kind: "imap" | "smtp") => {
    const portKey = kind === "imap" ? "imapPort" : "smtpPort";
    const securityKey = kind === "imap" ? "imapSecurity" : "smtpSecurity";
    const portLabel = kind === "imap" ? t("IMAP port") : t("SMTP port");
    const securityLabel = kind === "imap" ? t("IMAP security") : t("SMTP security");
    return (
      <Row stacked label={kind === "imap" ? t("Incoming mail (IMAP)") : t("Outgoing mail (SMTP)")}>
        <div className="integration-fields" data-layout="server">
          {field(
            kind === "imap" ? "imapHost" : "smtpHost",
            kind === "imap" ? t("IMAP server") : t("SMTP server"),
            kind === "imap" ? "imap.example.com" : "smtp.example.com",
          )}
          <TextField
            label={portLabel}
            aria-label={portLabel}
            numeric
            value={draft[portKey]}
            onChange={(event) => set(portKey, event.target.value)}
            disabled={saving}
          />
          <Select
            label={securityLabel}
            value={draft[securityKey]}
            options={SECURITY_OPTIONS}
            onValueChange={(value) => set(securityKey, value as MailSecurity)}
            disabled={saving}
          />
        </div>
      </Row>
    );
  };
  const serverRows = (
    <>
      {googleChoice ? (
        <Row
          label={t("Use an app password instead")}
          info={t(
            "Sign in with an app password when browser sign-in is not available for your account.",
          )}
        >
          <Toggle
            label={t("Use an app password instead")}
            on={draft.auth === "password"}
            onChange={(on) => set("auth", on ? "password" : "google")}
            disabled={saving}
          />
        </Row>
      ) : null}
      {google ? (
        <>
          <Row
            stacked
            label={t("Google app client ID")}
            info={t("Only needed when you use your own Google Cloud OAuth client.")}
          >
            {field("clientId", t("Google app client ID"), "…apps.googleusercontent.com", true)}
          </Row>
          <Row
            stacked
            label={t("Google client secret")}
            info={t("Used only when sign-in starts and never saved.")}
          >
            <PasswordField
              label={t("Google client secret")}
              hideLabel
              aria-label={t("Google client secret")}
              value={clientSecret}
              onChange={(event) => setClientSecret(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              disabled={saving}
            />
          </Row>
        </>
      ) : null}
      {microsoft ? (
        <Row
          stacked
          label={t("Microsoft app client ID")}
          info={t(
            "Enter an Entra public-client application ID when no built-in registration is configured or your organization requires its own.",
          )}
        >
          {field(
            "clientId",
            t("Microsoft app client ID"),
            "00000000-0000-0000-0000-000000000000",
            true,
          )}
        </Row>
      ) : null}
      {server("imap")}
      {server("smtp")}
      <Row stacked label={t("Username")}>
        {field("username", t("Username"), t("Same as the email address"), true)}
      </Row>
      <Row stacked label={t("Display name")}>
        <TextField
          label={t("Display name")}
          hideLabel
          value={draft.displayName}
          onChange={(event) => set("displayName", event.target.value)}
          autoComplete="name"
          disabled={saving}
        />
      </Row>
    </>
  );

  return (
    <>
      <Row
        stacked
        label={account ? t("Edit email account") : t("Add email account")}
        persistence={{ mode: "explicit", state: saving ? "saving" : dirty ? "dirty" : "idle" }}
      >
        <div className="integration-fields">
          <Select
            label={t("Provider")}
            value={draft.preset}
            options={emailPresetChoices(account ? initial.preset : undefined).map((id) => ({
              value: id,
              label: emailPresetLabel(id),
            }))}
            onValueChange={(value) => {
              const next = applyEmailPreset(draft, value as EmailDraft["preset"]);
              if (next.auth !== draft.auth) setAuthHandle(null);
              setDraft(next);
            }}
            disabled={saving}
          />
          <TextField
            label={t("Email address")}
            aria-label={t("Email address")}
            type="email"
            value={draft.address}
            onChange={(event) => {
              const address = event.target.value;
              setDraft((current) => ({
                ...current,
                address,
                smtpHost:
                  current.preset === "outlook" &&
                  current.smtpHost === microsoftSmtpHost(current.address)
                    ? microsoftSmtpHost(address)
                    : current.smtpHost,
              }));
            }}
            placeholder="name@example.com"
            autoComplete="email"
            spellCheck={false}
            disabled={saving}
          />
          {draft.auth !== "password" ? null : (
            <div className="integration-secret">
              <PasswordField
                label={t("Password or app password")}
                aria-label={t("Password or app password")}
                value={draft.password}
                onChange={(event) => set("password", event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !isImeComposition(event.nativeEvent)) submit();
                }}
                placeholder={account ? t("Leave empty to keep the saved password") : undefined}
                autoComplete="off"
                spellCheck={false}
                disabled={saving}
              />
              {appPasswordPage ? (
                <InfoPopover label={t("About app passwords")} className="shrink-0">
                  <Text as="p" size="caption" tone="inherit">
                    {t(
                      "With 2-step verification on, this provider rejects your normal password. Create an app password and enter it here.",
                    )}
                  </Text>
                  <Button
                    variant="link"
                    startIcon={<ExternalLink className="icon-sm" />}
                    onClick={() => {
                      openExternal(appPasswordPage).catch(() => undefined);
                    }}
                  >
                    {t("Open app password settings")}
                  </Button>
                </InfoPopover>
              ) : null}
            </div>
          )}
        </div>
      </Row>
      {microsoft ? (
        <Row
          stacked
          label={t("Microsoft account")}
          info={t(
            "Outlook.com, Hotmail and Microsoft 365 mailboxes sign in with Microsoft instead of a password.",
          )}
        >
          <MicrosoftDeviceSignIn
            purpose="outlook"
            clientId={draft.clientId}
            signedIn={signedIn}
            disabled={saving || !draft.address.trim()}
            disabledReason={
              saving
                ? t("Wait for the current operation to finish")
                : !draft.address.trim()
                  ? t("Enter a valid email address.")
                  : undefined
            }
            onStartError={(detail) => {
              if (needsMicrosoftClientId(detail)) setAdvancedOpen(true);
            }}
            onSignedIn={(handle) => {
              setAuthHandle(handle);
              submit(handle);
            }}
          />
        </Row>
      ) : null}
      {google ? (
        <Row
          stacked
          label={t("Google account")}
          info={t("Gmail and Google Workspace mailboxes sign in with Google in your browser.")}
        >
          <BrowserSignIn
            purpose="google"
            clientId={draft.clientId}
            clientSecret={clientSecret}
            loginHint={draft.address}
            signedIn={signedIn}
            disabled={saving}
            fallback={
              googleChoice
                ? {
                    action: t("Use an app password instead"),
                    onSelect: () => set("auth", "password"),
                  }
                : undefined
            }
            onSignedIn={(handle, identity) => {
              const expected = draft.address.trim();
              if (expected && identity && identity.toLowerCase() !== expected.toLowerCase()) {
                return t("Google signed in as {p0}. Choose {p1} to connect that mailbox.", {
                  p0: identity,
                  p1: expected,
                });
              }
              setAuthHandle(handle);
              if (!expected && identity) set("address", identity);
            }}
          />
        </Row>
      ) : null}
      {draft.preset === "custom" ? (
        serverRows
      ) : (
        <Disclosure
          open={advancedOpen}
          onOpenChange={setAdvancedOpen}
          variant="row"
          textSize="secondary"
          summary={t("Advanced")}
        >
          {serverRows}
        </Disclosure>
      )}
      <AccountFormActions
        saving={saving}
        error={error}
        disabled={draft.auth !== "password" && !signedIn}
        primary={draft.auth === "password" || signedIn}
        onSave={() => submit()}
        onCancel={onCancel}
      />
    </>
  );
}
