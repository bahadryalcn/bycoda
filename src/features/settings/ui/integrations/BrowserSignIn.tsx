import { ErrorDetails } from "../../../../shared/ui/ErrorDetails";
import { useEffect, useRef, useState } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { useStableCallback } from "../../../../shared/hooks/useStableCallback";
import { elapsedSince, monotonicNow } from "../../../../shared/lib/time/timestamps";
import { openExternal } from "../../../../platform/tauri/openExternal";
import { Button } from "../../../../shared/ui/Button";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { ExternalLink } from "../../../../shared/ui/icons";
import { SettingsFeedback } from "../../../../shared/ui/settings";
import {
  cancelBrowserSignIn,
  pollBrowserSignIn,
  startBrowserSignIn,
  type BrowserSignInPurpose,
  type BrowserSignInStart,
} from "../../../messaging";
import { errorText } from "../../../../shared/lib/errors";

const POLL_INTERVAL_MS = 1500;

type Phase =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "waiting"; start: BrowserSignInStart }
  | { kind: "done"; identity: string }
  | { kind: "failed"; title: string; detail?: string };

/** Another way to connect when browser sign-in fails. */
export type SignInFallback = { action: string; onSelect: () => void };

const signInLabel = (purpose: BrowserSignInPurpose) =>
  purpose === "google" ? t("Sign in with Google") : t("Sign in with Slack");

/** Asks native code to stop listening for a sign-in nobody will finish. */
function release(handle: string) {
  cancelBrowserSignIn(handle).catch(() => undefined);
}

/**
 * Browser sign-in (Google, Slack). Native code owns the loopback listener and the tokens; this
 * opens the authorize URL, polls the handle and hands the caller only the handle to attach on save.
 * Polling stops on done, denial, expiry, failure, cancel or unmount; a pending request is cancelled.
 */
export function BrowserSignIn({
  purpose,
  clientId,
  clientSecret,
  loginHint,
  disabled = false,
  signedIn = false,
  fallback,
  onStartError,
  onSignedIn,
}: {
  purpose: BrowserSignInPurpose;
  clientId?: string;
  /** Sent with the start call only; never stored in account settings. */
  clientSecret?: string;
  loginHint?: string;
  disabled?: boolean;
  /** Tokens already exist (saved account or finished flow); the action reads "Sign in again". */
  signedIn?: boolean;
  /** The provider may refuse sign-in on its own page and never redirect back. */
  fallback?: SignInFallback;
  onStartError?: (detail: string) => void;
  /** Return a message when this identity cannot be used for the current account. */
  onSignedIn: (handle: string, identity: string) => string | void;
}) {
  useLocale();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const request = useRef(0);
  const pending = useRef<string | null>(null);
  const signedInCallback = useStableCallback(onSignedIn);
  const startErrorCallback = useStableCallback((detail: string) => {
    onStartError?.(detail);
  });

  useEffect(
    () => () => {
      request.current += 1;
      if (pending.current) release(pending.current);
      pending.current = null;
    },
    [],
  );

  useEffect(() => {
    if (phase.kind !== "waiting") return;
    const { start } = phase;
    const generation = request.current;
    const startedAt = monotonicNow();
    const lifetimeMs = Math.max(1, start.expiresIn) * 1000;
    let timer: number | undefined;
    const live = () => generation === request.current;
    const fail = (title: string, detail?: string) => {
      if (!live()) return;
      pending.current = null;
      setPhase({ kind: "failed", title, detail });
    };
    const tick = async () => {
      try {
        const result = await pollBrowserSignIn(start.handle);
        if (!live()) return;
        if (result.status === "done") {
          const identity = result.identity ?? "";
          const identityError = signedInCallback(start.handle, identity);
          if (identityError) {
            release(start.handle);
            fail(identityError);
            return;
          }
          pending.current = null;
          setPhase({ kind: "done", identity });
        } else if (result.status === "expired") {
          fail(t("The sign-in request expired. Start sign-in again."), result.error);
        } else if (result.status === "denied") {
          fail(t("Sign-in was declined in the browser."), result.error);
        } else if (result.status === "failed") {
          fail(t("Sign-in failed. Start sign-in again."), result.error);
        } else if (elapsedSince(startedAt) >= lifetimeMs) {
          release(start.handle);
          fail(t("The sign-in request expired. Start sign-in again."));
        } else {
          timer = window.setTimeout(schedule, POLL_INTERVAL_MS);
        }
      } catch (err: unknown) {
        release(start.handle);
        fail(t("Could not check browser sign-in."), errorText(err));
      }
    };
    const schedule = () => {
      tick().catch(() => undefined);
    };
    timer = window.setTimeout(schedule, POLL_INTERVAL_MS);
    return () => window.clearTimeout(timer);
  }, [phase, signedInCallback]);

  const openBrowser = (start: BrowserSignInStart, generation: number) => {
    openExternal(start.authorizeUrl).catch((err: unknown) => {
      if (generation !== request.current) return;
      release(start.handle);
      pending.current = null;
      setPhase({
        kind: "failed",
        title: t("Could not open the sign-in page."),
        detail: errorText(err),
      });
    });
  };

  const begin = async () => {
    if (phase.kind === "starting" || disabled) return;
    if (pending.current) release(pending.current);
    pending.current = null;
    const generation = ++request.current;
    setPhase({ kind: "starting" });
    try {
      const start = await startBrowserSignIn(purpose, { clientId, clientSecret, loginHint });
      if (generation !== request.current) {
        release(start.handle);
        return;
      }
      pending.current = start.handle;
      setPhase({ kind: "waiting", start });
      openBrowser(start, generation);
    } catch (err: unknown) {
      if (generation === request.current) {
        const detail = errorText(err);
        setPhase({
          kind: "failed",
          title: t("Could not start browser sign-in."),
          detail,
        });
        startErrorCallback(detail);
      }
    }
  };

  const cancel = () => {
    request.current += 1;
    if (pending.current) release(pending.current);
    pending.current = null;
    setPhase({ kind: "idle" });
  };

  if (phase.kind === "waiting") {
    const { start } = phase;
    return (
      <div className="integration-device">
        <LoadingText delay={false}>{t("Finish signing in in your browser…")}</LoadingText>
        <div className="integration-actions">
          <Button
            size="sm"
            startIcon={<ExternalLink className="icon-sm" />}
            onClick={() => openBrowser(start, request.current)}
          >
            {t("Open again")}
          </Button>
          <Button size="sm" variant="ghost" onClick={cancel}>
            {t("Cancel")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="integration-device">
      <div className="integration-actions">
        <Button
          size="sm"
          variant={signedIn || phase.kind === "done" ? "secondary" : "primary"}
          stableWidth
          loading={phase.kind === "starting"}
          loadingLabel={t("Starting sign-in…")}
          disabled={disabled}
          disabledReason={t("Wait for the current operation to finish")}
          onClick={() => {
            begin().catch(() => undefined);
          }}
        >
          {signedIn || phase.kind === "done" ? t("Sign in again") : signInLabel(purpose)}
        </Button>
      </div>
      {phase.kind === "done" && phase.identity ? (
        <SettingsFeedback state="success">
          {t("Signed in as {p0}", { p0: phase.identity })}
        </SettingsFeedback>
      ) : null}
      {phase.kind === "failed" ? (
        <SettingsFeedback
          state="error"
          extra={phase.detail ? <ErrorDetails detail={phase.detail} /> : undefined}
          action={fallback ? { label: fallback.action, onClick: fallback.onSelect } : undefined}
        >
          {phase.title}
        </SettingsFeedback>
      ) : null}
    </div>
  );
}
