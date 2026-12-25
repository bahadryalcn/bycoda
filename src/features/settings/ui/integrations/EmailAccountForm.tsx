import { useEffect, useRef, useState } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { openExternal } from "../../../../platform/tauri/openExternal";
import { Badge } from "../../../../shared/ui/Badge";
import { Button } from "../../../../shared/ui/Button";
import { Code } from "../../../../shared/ui/Code";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { InfoPopover } from "../../../../shared/ui/InfoPopover";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { PasswordField } from "../../../../shared/ui/PasswordField";
import { Select } from "../../../../shared/ui/Select";
import { Text } from "../../../../shared/ui/Text";
import { TextField } from "../../../../shared/ui/TextField";
import { ExternalLink } from "../../../../shared/ui/icons";
import { Row, Toggle } from "../../../../shared/ui/settings";
import {
  APP_PASSWORD_PAGES,
  applyDiscoveredEmailSettings,
  applyEmailPreset,
  applyManualEmailSetup,
  blankEmailSetupDraft,
  emailDraftFromAccount,
  emailPresetChoices,
  emailPresetLabel,
  emailSaveInput,
  inferEmailPreset,
  isValidEmailAddress,
  microsoftSmtpHost,
  normalizeDiscoveredSettings,
  type DiscoveredEmailConfig,
  type EmailDraft,
} from "./emailPresets";
import { discoverEmailSettings } from "./discoverEmailSettings";
import { AccountFormActions, useAccountSave, type AccountFormProps } from "./MessagingAccountsCard";
import { BrowserSignIn } from "./BrowserSignIn";
import { MicrosoftDeviceSignIn } from "./MicrosoftDeviceSignIn";
import type { MailSecurity } from "../../../messaging";
import { isImeComposition } from "../../../../shared/lib/keyboard";

const SECURITY_OPTIONS = [
  { value: "tls", label: "SSL/TLS" },
  { value: "starttls", label: "STARTTLS" },
];

type SetupStage =
  | { kind: "address" }
  | { kind: "discovering"; address: string }
  | {
      kind: "configure";
      origin: "preset" | "discovered" | "manual" | "edit";
      fallbackNote?: string;
    };

function needsMicrosoftClientId(detail: string): boolean {
  return /client id|app registration|guid|aadsts700016|aadsts7000218|aadsts50194|aadsts50020/i.test(
    detail,
  );
}

function needsGoogleClientId(detail: string): boolean {
  return /client id|oauth client|app registration/i.test(detail);
}

function formatSecurityLabel(security: MailSecurity): string {
  return security === "tls" ? "SSL/TLS" : "STARTTLS";
}

export function EmailAccountForm({ account, onSaved, onCancel, onSavingChange }: AccountFormProps) {
  useLocale();
  const [initial] = useState(() =>
    account ? emailDraftFromAccount(account) : blankEmailSetupDraft(),
  );
  const [draft, setDraft] = useState(initial);
  const [stage, setStage] = useState<SetupStage>(() =>
    account ? { kind: "configure", origin: "edit" } : { kind: "address" },
  );
  const [addressError, setAddressError] = useState<string | null>(null);
  const [authHandle, setAuthHandle] = useState<string | null>(null);
  const [signInGeneration, setSignInGeneration] = useState(0);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  /** Google client secret for a custom app registration: sent when sign-in starts, never saved. */
  const [clientSecret, setClientSecret] = useState("");
  const discoveryRequest = useRef(0);
  const { saving, error, save, clearError } = useAccountSave(onSaved, onSavingChange);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Invalidates in-flight domain discovery requests on unmount so late results are ignored.
  useEffect(
    () => () => {
      discoveryRequest.current += 1;
    },
    [],
  );

  const resetSignIn = () => {
    setAuthHandle(null);
    setSignInGeneration((current) => current + 1);
  };

  const set = <K extends keyof EmailDraft>(key: K, value: EmailDraft[K]) => {
    if (key === "clientId") resetSignIn();
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const handleAddressChange = (address: string) => {
    setAddressError(null);
    if (
      stage.kind === "address" &&
      address.trim().toLowerCase() !== draft.address.trim().toLowerCase()
    ) {
      // A different mailbox must never inherit a password or hosts from the previous lookup.
      setClientSecret("");
      setDraft({ ...blankEmailSetupDraft(), address, displayName: draft.displayName });
      return;
    }
    if (
      authHandle !== null &&
      address.trim().toLowerCase() !== draft.address.trim().toLowerCase()
    ) {
      resetSignIn();
    }
    setDraft((current) => ({
      ...current,
      address,
      smtpHost:
        current.preset === "outlook" && current.smtpHost === microsoftSmtpHost(current.address)
          ? microsoftSmtpHost(address)
          : current.smtpHost,
    }));
  };

  const handlePresetChange = (value: string) => {
    const preset = value as EmailDraft["preset"];
    const next = applyEmailPreset(draft, preset);
    if (preset !== draft.preset) {
      next.password = "";
      setClientSecret("");
    }
    if (next.auth !== draft.auth || authHandle !== null) resetSignIn();
    clearError();
    setDraft(next);
    if (stage.kind === "configure" && stage.origin === "discovered") {
      setStage({ kind: "configure", origin: preset === "custom" ? "manual" : "preset" });
    } else if (stage.kind === "configure" && stage.origin === "preset" && preset === "custom") {
      setStage({ kind: "configure", origin: "manual" });
    }
  };

  const continueFromAddress = async () => {
    if (saving) return;
    const trimmed = draft.address.trim();
    if (!isValidEmailAddress(trimmed)) {
      setAddressError(t("Enter a valid email address."));
      return;
    }
    setAddressError(null);
    clearError();
    const generation = ++discoveryRequest.current;
    const inferred = inferEmailPreset(trimmed);
    if (inferred) {
      const next = applyEmailPreset({ ...draft, address: trimmed }, inferred);
      if (
        authHandle !== null ||
        next.auth !== draft.auth ||
        trimmed.toLowerCase() !== draft.address.trim().toLowerCase()
      ) {
        resetSignIn();
      }
      setDraft(next);
      setAdvancedOpen(false);
      setStage({ kind: "configure", origin: "preset" });
      return;
    }

    setDraft((current) => ({ ...current, address: trimmed }));
    setStage({ kind: "discovering", address: trimmed });
    let discovered: DiscoveredEmailConfig | null = null;
    try {
      discovered = await discoverEmailSettings(trimmed);
    } catch {
      discovered = null;
    }
    if (generation !== discoveryRequest.current) return;

    const normalized = normalizeDiscoveredSettings(discovered);
    if (normalized) {
      resetSignIn();
      setDraft(
        (current) => applyDiscoveredEmailSettings(current, trimmed, normalized)?.draft ?? current,
      );
      setAdvancedOpen(false);
      setStage({ kind: "configure", origin: "discovered" });
      return;
    }

    resetSignIn();
    setDraft((current) => applyManualEmailSetup(current, trimmed));
    setAdvancedOpen(false);
    setStage({
      kind: "configure",
      origin: "manual",
      fallbackNote: t(
        "Could not find mail server settings for this domain. Enter them manually or choose a provider.",
      ),
    });
  };

  const cancelDiscovery = () => {
    discoveryRequest.current += 1;
    setStage({ kind: "address" });
  };

  const openManual = () => {
    discoveryRequest.current += 1;
    setAddressError(null);
    clearError();
    if (stage.kind === "address" || stage.kind === "discovering") {
      resetSignIn();
      setDraft((current) => applyManualEmailSetup(current, current.address.trim()));
      setAdvancedOpen(false);
      setStage({ kind: "configure", origin: "manual" });
      return;
    }
    setAdvancedOpen(true);
  };

  const returnToAddress = () => {
    discoveryRequest.current += 1;
    setAddressError(null);
    clearError();
    resetSignIn();
    setAdvancedOpen(false);
    setStage({ kind: "address" });
  };

  const cancelForm = () => {
    discoveryRequest.current += 1;
    onCancel?.();
  };

  const dirty =
    authHandle !== null ||
    stage.kind !== (account ? "configure" : "address") ||
    JSON.stringify(draft) !== JSON.stringify(initial);

  if (stage.kind === "address" || stage.kind === "discovering") {
    const discovering = stage.kind === "discovering";
    return (
      <Row
        stacked
        label={t("Add email account")}
        persistence={{ mode: "explicit", state: saving ? "saving" : dirty ? "dirty" : "idle" }}
      >
        <div
          className="integration-fields"
          data-layout="single"
          data-email-setup-stage={stage.kind}
        >
          <TextField
            label={t("Email address")}
            aria-label={t("Email address")}
            type="email"
            value={draft.address}
            error={addressError ?? undefined}
            onChange={(event) => handleAddressChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !isImeComposition(event.nativeEvent)) {
                continueFromAddress().catch(() => undefined);
              }
            }}
            placeholder="name@example.com"
            autoComplete="email"
            spellCheck={false}
            disabled={saving || discovering}
          />
        </div>
        {discovering ? (
          <LoadingText delay={false}>{t("Looking up server settings…")}</LoadingText>
        ) : null}
        <div className="integration-actions">
          {discovering ? (
            <Button size="sm" variant="ghost" onClick={cancelDiscovery}>
              {t("Cancel")}
            </Button>
          ) : (
            <>
              <Button
                size="sm"
                variant="primary"
                disabled={saving}
                onClick={() => {
                  continueFromAddress().catch(() => undefined);
                }}
              >
                {t("Continue")}
              </Button>
              {onCancel ? (
                <Button size="sm" variant="ghost" disabled={saving} onClick={cancelForm}>
                  {t("Cancel")}
                </Button>
              ) : null}
            </>
          )}
          <Button size="sm" variant="ghost" disabled={saving} onClick={openManual}>
            {t("Configure manually")}
          </Button>
        </div>
      </Row>
    );
  }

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
  const appPasswordPage = APP_PASSWORD_PAGES[draft.preset];
  const compactSummary = stage.origin === "preset" || stage.origin === "discovered";
  const showDirectServers =
    draft.preset === "custom" && (stage.origin === "manual" || stage.origin === "edit");
  const signInKey = `${signInGeneration}:${draft.preset}:${draft.auth}:${draft.clientId.trim()}`;

  const submit = (handle = authHandle ?? undefined) => {
    save(emailSaveInput(draft, { id: account?.id, authHandle: handle })).catch(() => undefined);
  };

  const providerSelect = (
    <Select
      label={t("Provider")}
      value={draft.preset}
      options={emailPresetChoices(account ? initial.preset : undefined).map((id) => ({
        value: id,
        label: emailPresetLabel(id),
      }))}
      onValueChange={handlePresetChange}
      disabled={saving}
    />
  );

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

  const passwordInput = (hideLabel: boolean) => (
    <div className="integration-secret">
      <PasswordField
        label={t("Password or app password")}
        hideLabel={hideLabel}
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
  );

  const serverRows = (
    <>
      {compactSummary ? (
        <Row stacked label={null}>
          <div className="integration-fields" data-layout="single">
            {providerSelect}
          </div>
        </Row>
      ) : null}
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
            onChange={(on) => {
              resetSignIn();
              set("auth", on ? "password" : "google");
            }}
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

  const saveDisabledReason =
    draft.auth === "google" && !signedIn
      ? t("Sign in with Google first.")
      : draft.auth === "microsoft" && !signedIn
        ? t("Sign in with Microsoft first.")
        : undefined;

  return (
    <>
      <Row
        stacked
        label={account ? t("Edit email account") : t("Add email account")}
        persistence={{ mode: "explicit", state: saving ? "saving" : dirty ? "dirty" : "idle" }}
        feedback={
          stage.fallbackNote ? (
            <InlineMessage
              tone="warning"
              live="polite"
              retry={{
                onRetry: () => {
                  continueFromAddress().catch(() => undefined);
                },
                label: t("Retry lookup"),
                disabled: saving,
              }}
            >
              {stage.fallbackNote}
            </InlineMessage>
          ) : undefined
        }
      >
        {compactSummary ? (
          <div className="integration-account-summary" data-email-setup-stage={stage.origin}>
            <Text as="span" size="secondary" tone="primary" weight="medium" truncate>
              {draft.address}
            </Text>
            <Badge size="xs" appearance="subtle" tone="neutral">
              {emailPresetLabel(draft.preset)}
            </Badge>
            <Button size="sm" variant="ghost" disabled={saving} onClick={returnToAddress}>
              {t("Change")}
            </Button>
          </div>
        ) : (
          <div className="integration-fields" data-email-setup-stage={stage.origin}>
            {providerSelect}
            <TextField
              label={t("Email address")}
              aria-label={t("Email address")}
              type="email"
              value={draft.address}
              onChange={(event) => handleAddressChange(event.target.value)}
              placeholder="name@example.com"
              autoComplete="email"
              spellCheck={false}
              disabled={saving}
            />
            {draft.auth === "password" ? passwordInput(false) : null}
          </div>
        )}
      </Row>
      {stage.origin === "discovered" ? (
        <Row stacked label={t("Discovered server settings")}>
          <div className="integration-discovered-hosts" data-discovered-hosts="true">
            <div className="integration-host-line">
              <Text as="span" size="caption" tone="secondary">
                {t("Incoming mail (IMAP)")}
              </Text>
              <Code size="caption" tone="primary">
                {draft.imapHost}:{draft.imapPort}
              </Code>
              <Text as="span" size="caption" tone="muted">
                {formatSecurityLabel(draft.imapSecurity)}
              </Text>
            </div>
            <div className="integration-host-line">
              <Text as="span" size="caption" tone="secondary">
                {t("Outgoing mail (SMTP)")}
              </Text>
              <Code size="caption" tone="primary">
                {draft.smtpHost}:{draft.smtpPort}
              </Code>
              <Text as="span" size="caption" tone="muted">
                {formatSecurityLabel(draft.smtpSecurity)}
              </Text>
            </div>
          </div>
          {!advancedOpen ? (
            <div className="integration-actions">
              <Button
                size="sm"
                variant="ghost"
                disabled={saving}
                onClick={() => setAdvancedOpen(true)}
              >
                {t("Edit servers")}
              </Button>
            </div>
          ) : null}
        </Row>
      ) : null}
      {compactSummary && draft.auth === "password" ? (
        <Row stacked label={t("Password or app password")}>
          {passwordInput(true)}
        </Row>
      ) : null}
      {microsoft ? (
        <Row
          stacked
          label={t("Microsoft account")}
          info={t(
            "Outlook.com, Hotmail and Microsoft 365 mailboxes sign in with Microsoft instead of a password.",
          )}
        >
          <MicrosoftDeviceSignIn
            key={signInKey}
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
            key={signInKey}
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
                    onSelect: () => {
                      resetSignIn();
                      set("auth", "password");
                    },
                  }
                : undefined
            }
            onStartError={(detail) => {
              if (needsGoogleClientId(detail)) setAdvancedOpen(true);
            }}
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
      {showDirectServers ? (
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
        disabledReason={saveDisabledReason}
        onSave={() => submit()}
        onCancel={onCancel ? cancelForm : undefined}
      >
        {!account && stage.origin === "manual" ? (
          <Button size="sm" variant="ghost" disabled={saving} onClick={returnToAddress}>
            {t("Back")}
          </Button>
        ) : null}
      </AccountFormActions>
    </>
  );
}
