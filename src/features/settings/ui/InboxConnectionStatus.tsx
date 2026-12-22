import { Text } from "../../../shared/ui/Text";
import { useCallback, useState } from "react";
import { SettingsFeedback } from "../../../shared/ui/settings";
import { Modal } from "../../../shared/ui/Modal";
import { Badge } from "../../../shared/ui/Badge";
import { dateTimeFormat, getLocale, t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Row } from "../../../shared/ui/settings";
import { Check, CircleDashed, AlertCircle } from "../../../shared/ui/icons";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { Spinner } from "../../../shared/ui/Spinner";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";

/**
 * Remembers, for this page only, that Save and test accepted the entered credentials.
 * Reading the saved configuration never sets or keeps it: configured is not verified.
 */
export function useConnectionVerification() {
  const [verifiedAt, setVerifiedAt] = useState<number | null>(null);
  const markVerified = useCallback(() => setVerifiedAt(Date.now()), []);
  const clearVerified = useCallback(() => setVerifiedAt(null), []);
  return { verifiedAt, markVerified, clearVerified };
}

/** Status reads inspect saved credentials; they do not test provider access. */
export function InboxConnectionStatus({
  checking,
  busy,
  configured,
  verifiedAt = null,
  error,
  onCheck,
}: {
  checking: boolean;
  busy: boolean;
  configured: boolean;
  /** When Save and test last accepted credentials in this session; null when unknown. */
  verifiedAt?: number | null;
  error: string | null;
  onCheck: () => void;
}) {
  useLocale();
  const verified = configured && verifiedAt !== null && !checking && !error;
  if (!verified && !error) return null;
  return (
    <Row
      label={t("Connection status")}
      info={t(
        "Checking reads the saved configuration and does not test access. Save and test verifies the credentials you enter; Verified applies to this visit only.",
      )}
    >
      <Tooltip
        label={
          verifiedAt
            ? t("Verified at {p0}", {
                p0: dateTimeFormat(getLocale(), { timeStyle: "short" }).format(
                  new Date(verifiedAt),
                ),
              })
            : undefined
        }
      >
        <Badge
          size="sm"
          appearance="subtle"
          aria-busy={checking || undefined}
          tone={error ? "danger" : verified ? "success" : "neutral"}
          icon={
            checking ? (
              <Spinner size="sm" />
            ) : error ? (
              <AlertCircle className="icon-sm" />
            ) : configured && !checking ? (
              <Check className="icon-sm" />
            ) : (
              <CircleDashed className="icon-sm" />
            )
          }
          data-state={
            checking
              ? "checking"
              : error
                ? "error"
                : verified
                  ? "verified"
                  : configured
                    ? "configured"
                    : "idle"
          }
        >
          {error
            ? t("Check failed")
            : configured
              ? verified
                ? t("Verified")
                : t("Configured")
              : t("Not configured")}
        </Badge>
      </Tooltip>
      {error ? <ErrorDetails title={t("Connection check failed.")} detail={error} /> : null}
      {error ? (
        <Button disabled={busy || checking} onClick={onCheck}>
          {t("Retry")}
        </Button>
      ) : null}
    </Row>
  );
}

/**
 * The Account row's content before the first status read finishes. Neither the connected summary
 * nor the credential form is known yet; showing either would swap layouts when the read lands.
 */
export function InboxAccountChecking() {
  return (
    <div className="inbox-account-fields" data-state="summary">
      <Skeleton inline width="12rem" />
    </div>
  );
}

export function InboxConnectionError({
  error,
  onRetry,
}: {
  error: string | null;
  onRetry?: () => void;
}) {
  if (!error) return null;
  const title = t("The inbox request did not complete.");
  return (
    <SettingsFeedback
      state="error"
      action={onRetry ? { label: t("Retry"), onClick: onRetry } : undefined}
      extra={<ErrorDetails title={title} detail={error} />}
    >
      {title}
    </SettingsFeedback>
  );
}

/** Account actions keep credential deletion behind an explicit confirmation. */
export function InboxAccountActions({
  account,
  disabled,
  loading,
  onDisconnect,
}: {
  /** Names the account in the confirmation when a service holds several. */
  account?: string;
  disabled: boolean;
  loading: boolean;
  onDisconnect: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      {/* The only account action runs from its own button; the confirmation still guards it. */}
      <Button
        variant="ghost"
        size="sm"
        disabled={disabled}
        disabledReason={t("Wait for the current operation to finish")}
        loading={loading}
        aria-haspopup="dialog"
        onClick={() => setConfirming(true)}
      >
        {t("Disconnect")}
      </Button>
      {confirming ? (
        <Modal
          title={t("Disconnect account?")}
          size="sm"
          onClose={() => setConfirming(false)}
          footer={
            <>
              <Button onClick={() => setConfirming(false)}>{t("Cancel")}</Button>
              <Button
                tone="danger"
                onClick={() => {
                  setConfirming(false);
                  onDisconnect();
                }}
              >
                {t("Disconnect")}
              </Button>
            </>
          }
        >
          <Text as="p" size="secondary" tone="inherit">
            {account
              ? t("Saved credentials for {p0} will be removed from this computer.", {
                  p0: account,
                })
              : t("Saved credentials will be removed from this computer.")}
          </Text>
        </Modal>
      ) : null}
    </>
  );
}
