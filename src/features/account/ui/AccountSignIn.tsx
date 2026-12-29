import { useState, type FormEvent } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { PasswordField } from "../../../shared/ui/PasswordField";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { TextField } from "../../../shared/ui/TextField";
import { Group, Row } from "../../../shared/ui/settings";
import {
  toNativeError,
  type NativeAuthProvider,
  type SupabaseOAuthProvider,
} from "../model/accountNative";
import type { AccountNotice, AccountState } from "../model/accountState";
import styles from "./account.module.css";

const REJECTED_CONFIG =
  /^This build's sign-in configuration was rejected by the account server \((\w+)\)\.$/;

/**
 * A failed sign-in as shown: a translated title, and the raw host message only behind Details.
 * The one message the UI can act on is localized into the title itself.
 */
export function signInFailure(message: string | null): { title: string; detail?: string } {
  const title = t("Sign-in did not finish. Try again.");
  if (!message) return { title };
  const code = REJECTED_CONFIG.exec(message)?.[1];
  if (code) {
    return {
      title: t("This build's sign-in configuration was rejected by the account server ({p0}).", {
        p0: code,
      }),
    };
  }
  return { title, detail: message };
}

function noticeText(notice: Exclude<AccountNotice, "sign-in-failed">): string {
  switch (notice) {
    case "session-ended":
      return t("Your bycoda session ended. Sign in again to use your account.");
    case "device-revoked":
      return t("This computer was signed out from another device.");
    case "declined":
      return t("Sign-in was cancelled in the browser.");
  }
}

export function AccountSignInNotice({
  notice,
  message,
  failedTitle,
  showDetails = true,
}: {
  notice: AccountNotice;
  message: string | null;
  /** Names the failed step when it was not the sign-in itself. */
  failedTitle?: string;
  /** Omits raw technical details on secondary surfaces such as Appearance. */
  showDetails?: boolean;
}) {
  useLocale();
  if (notice !== "sign-in-failed") {
    return (
      <InlineMessage tone={notice === "declined" ? "neutral" : "warning"}>
        {noticeText(notice)}
      </InlineMessage>
    );
  }
  const failure = failedTitle
    ? { title: failedTitle, detail: message ?? undefined }
    : signInFailure(message);
  return (
    <InlineMessage
      tone="warning"
      extra={
        showDetails && failure.detail ? (
          <ErrorDetails title={failure.title} detail={failure.detail} />
        ) : undefined
      }
    >
      {failure.title}
    </InlineMessage>
  );
}

function OptionalAccountInfo() {
  return (
    <InfoPopover className="shrink-0" label={t("Account")}>
      <ul>
        <li>{t("See your devices and active time everywhere")}</li>
        <li>{t("Choose which notifications reach you")}</li>
        <li>{t("Sign out lost devices remotely")}</li>
      </ul>
    </InfoPopover>
  );
}

type SupabaseSignInMode = "otp" | "password";

const SUPABASE_BROWSER_PROVIDERS: readonly { id: SupabaseOAuthProvider; label: string }[] = [
  { id: "google", label: "Google" },
  { id: "apple", label: "Apple" },
  { id: "github", label: "GitHub" },
];

function SupabaseSignIn({
  state,
  title,
  description,
  showOptionalInfo = true,
  showDetails = true,
  embedded = false,
  onCancel,
  onSignInWithProvider,
  onRequestEmailCode,
  onVerifyEmailCode,
  onSignInWithPassword,
}: {
  state: Extract<AccountState, { phase: "signed-out" | "signing-in" }>;
  title?: string;
  description?: string;
  showOptionalInfo?: boolean;
  showDetails?: boolean;
  embedded?: boolean;
  onCancel: () => void;
  onSignInWithProvider?: (provider: SupabaseOAuthProvider) => Promise<void>;
  onRequestEmailCode?: (email: string) => Promise<void>;
  onVerifyEmailCode?: (email: string, code: string) => Promise<void>;
  onSignInWithPassword?: (email: string, password: string) => Promise<void>;
}) {
  const [mode, setMode] = useState<SupabaseSignInMode>("otp");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [browserPending, setBrowserPending] = useState(false);
  const [localError, setLocalError] = useState<{ detail: string; title?: string } | null>(null);

  const groupTitle = title ?? t("bycoda account");

  if (state.phase === "signing-in") {
    const waitingRow = (
      <Row label={browserPending ? t("Complete sign-in in your browser") : t("Signing in…")}>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            setBrowserPending(false);
            onCancel();
          }}
        >
          {t("Stop")}
        </Button>
      </Row>
    );
    return embedded ? (
      <div className="flex min-w-0 flex-col gap-3">{waitingRow}</div>
    ) : (
      <Group title={groupTitle}>{waitingRow}</Group>
    );
  }

  const trimmedEmail = email.trim();
  const trimmedCode = code.trim();
  const switchMode = (next: string) => {
    setMode(next as SupabaseSignInMode);
    setPassword("");
    setCode("");
    setSentTo(null);
    setLocalError(null);
  };

  const startBrowserProvider = (provider: SupabaseOAuthProvider) => {
    if (!onSignInWithProvider) return;
    setLocalError(null);
    setBrowserPending(true);
    void onSignInWithProvider(provider)
      .catch((error) => {
        setLocalError({ detail: toNativeError(error).message });
      })
      .finally(() => {
        setBrowserPending(false);
      });
  };

  const sendCode = async () => {
    if (!trimmedEmail || !onRequestEmailCode) return;
    setSending(true);
    setLocalError(null);
    try {
      await onRequestEmailCode(trimmedEmail);
      setSentTo(trimmedEmail);
    } catch (error) {
      setLocalError({
        detail: toNativeError(error).message,
        title: t("Could not send the code. Try again."),
      });
    } finally {
      setSending(false);
    }
  };

  const handleOtpSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!sentTo) {
      void sendCode();
      return;
    }
    if (!trimmedCode || !onVerifyEmailCode) return;
    setLocalError(null);
    setBrowserPending(false);
    const submitEmail = sentTo;
    const submitCode = trimmedCode;
    setCode("");
    void onVerifyEmailCode(submitEmail, submitCode).catch((error) => {
      setLocalError({ detail: toNativeError(error).message });
    });
  };

  const handlePasswordSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!trimmedEmail || !password || !onSignInWithPassword) return;
    setLocalError(null);
    setBrowserPending(false);
    const submitPassword = password;
    setPassword("");
    void onSignInWithPassword(trimmedEmail, submitPassword).catch((error) => {
      setLocalError({ detail: toNativeError(error).message });
    });
  };

  const feedback = localError ? (
    <AccountSignInNotice
      notice="sign-in-failed"
      message={localError.detail}
      failedTitle={localError.title}
      showDetails={showDetails}
    />
  ) : state.notice ? (
    <AccountSignInNotice notice={state.notice} message={state.message} showDetails={showDetails} />
  ) : sentTo ? (
    <InlineMessage tone="neutral">{t("Sent to {p0}", { p0: sentTo })}</InlineMessage>
  ) : undefined;

  const modeLabel =
    description ??
    (embedded
      ? t("Sign in")
      : t("An account is optional. Without one, bycoda works fully on this computer."));

  const body = (
    <>
      <Row label={modeLabel} info={showOptionalInfo ? <OptionalAccountInfo /> : undefined}>
        <SegmentedControl
          compact
          label={t("Sign in")}
          value={mode}
          onValueChange={switchMode}
          options={[
            { value: "otp", label: t("E-mail code") },
            { value: "password", label: t("Password") },
          ]}
        />
      </Row>
      {onSignInWithProvider ? (
        <Row label={t("Sign in with browser")}>
          <div className={styles.actions}>
            {SUPABASE_BROWSER_PROVIDERS.map((provider) => (
              <Button
                key={provider.id}
                type="button"
                variant="secondary"
                size="sm"
                disabled={sending}
                disabledReason={t("Sending…")}
                onClick={() => startBrowserProvider(provider.id)}
              >
                {provider.label}
              </Button>
            ))}
          </div>
        </Row>
      ) : null}
      {mode === "otp" ? (
        <form onSubmit={handleOtpSubmit}>
          {!sentTo ? (
            <>
              <Row label={t("Email address")} stacked>
                <TextField
                  label={t("Email address")}
                  hideLabel
                  type="email"
                  autoComplete="email"
                  value={email}
                  disabled={sending}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    setLocalError(null);
                  }}
                />
              </Row>
              <Row label="">
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={sending}
                  loadingLabel={t("Sending…")}
                  disabled={!trimmedEmail}
                  disabledReason={t("Enter a valid email address.")}
                >
                  {t("Send")}
                </Button>
              </Row>
            </>
          ) : (
            <>
              <Row label={t("Verification code")} stacked>
                <TextField
                  label={t("Verification code")}
                  hideLabel
                  numeric
                  monospace
                  autoComplete="one-time-code"
                  value={code}
                  onChange={(event) => {
                    setCode(event.target.value);
                    setLocalError(null);
                  }}
                />
              </Row>
              <Row label="">
                <div className={styles.actions}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setSentTo(null);
                      setCode("");
                      setLocalError(null);
                    }}
                  >
                    {t("Back")}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={sending}
                    loadingLabel={t("Sending…")}
                    onClick={() => void sendCode()}
                  >
                    {t("Send again")}
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={!trimmedCode}
                    disabledReason={t("Enter the verification code")}
                  >
                    {t("Verify")}
                  </Button>
                </div>
              </Row>
            </>
          )}
        </form>
      ) : (
        <form onSubmit={handlePasswordSubmit}>
          <Row label={t("Email address")} stacked>
            <TextField
              label={t("Email address")}
              hideLabel
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setLocalError(null);
              }}
            />
          </Row>
          <Row label={t("Password")} stacked>
            <PasswordField
              label={t("Password")}
              hideLabel
              autoComplete="current-password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                setLocalError(null);
              }}
            />
          </Row>
          <Row label="">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={!trimmedEmail || !password}
              disabledReason={t("Fill in the required fields first.")}
            >
              {t("Sign in")}
            </Button>
          </Row>
        </form>
      )}
    </>
  );

  if (embedded) {
    return (
      <div className="flex min-w-0 flex-col gap-3">
        {feedback}
        {body}
      </div>
    );
  }

  return (
    <Group title={groupTitle} feedback={feedback}>
      {body}
    </Group>
  );
}

/** Signed-out and signing-in views. Signing in is optional; the app works the same without it. */
export function AccountSignIn({
  state,
  authProvider = "clerk",
  title,
  description,
  showOptionalInfo = true,
  showDetails = true,
  embedded = false,
  onSignIn,
  onSignInWithProvider,
  onCancel,
  onRequestEmailCode,
  onVerifyEmailCode,
  onSignInWithPassword,
}: {
  state: Extract<AccountState, { phase: "signed-out" | "signing-in" }>;
  authProvider?: NativeAuthProvider;
  title?: string;
  description?: string;
  showOptionalInfo?: boolean;
  showDetails?: boolean;
  embedded?: boolean;
  onSignIn: () => void;
  onSignInWithProvider?: (provider: SupabaseOAuthProvider) => Promise<void>;
  onCancel: () => void;
  onRequestEmailCode?: (email: string) => Promise<void>;
  onVerifyEmailCode?: (email: string, code: string) => Promise<void>;
  onSignInWithPassword?: (email: string, password: string) => Promise<void>;
}) {
  useLocale();
  const groupTitle = title ?? t("bycoda account");
  const rowLabel =
    description ?? t("An account is optional. Without one, bycoda works fully on this computer.");
  if (authProvider === "supabase") {
    return (
      <SupabaseSignIn
        state={state}
        title={title}
        description={description}
        showOptionalInfo={showOptionalInfo}
        showDetails={showDetails}
        embedded={embedded}
        onCancel={onCancel}
        onSignInWithProvider={onSignInWithProvider}
        onRequestEmailCode={onRequestEmailCode}
        onVerifyEmailCode={onVerifyEmailCode}
        onSignInWithPassword={onSignInWithPassword}
      />
    );
  }
  if (state.phase === "signing-in") {
    const waitingRow = (
      <Row label={t("Complete sign-in in your browser")}>
        <Button variant="secondary" size="sm" onClick={onCancel}>
          {t("Stop")}
        </Button>
      </Row>
    );
    return embedded ? (
      <div className="flex min-w-0 flex-col gap-3">{waitingRow}</div>
    ) : (
      <Group title={groupTitle}>{waitingRow}</Group>
    );
  }
  const feedback = state.notice ? (
    <AccountSignInNotice notice={state.notice} message={state.message} showDetails={showDetails} />
  ) : undefined;
  const row = (
    <Row label={rowLabel} info={showOptionalInfo ? <OptionalAccountInfo /> : undefined}>
      <Button variant="primary" size="sm" onClick={onSignIn}>
        {t("Sign in with browser")}
      </Button>
    </Row>
  );
  if (embedded) {
    return (
      <div className="flex min-w-0 flex-col gap-3">
        {feedback}
        {row}
      </div>
    );
  }
  return (
    <Group title={groupTitle} feedback={feedback}>
      {row}
    </Group>
  );
}
