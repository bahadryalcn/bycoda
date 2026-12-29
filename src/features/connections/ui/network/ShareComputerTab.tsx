import { useEffect, useState } from "react";
import { copyText } from "../../../../platform/tauri/clipboard";
import { useCopyFeedback } from "../../../../shared/hooks/useCopyFeedback";
import { useFormat, useT } from "../../../../shared/i18n";
import { errorText } from "../../../../shared/lib/errors";
import { Button } from "../../../../shared/ui/Button";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { ErrorNotice } from "../../../../shared/ui/ErrorNotice";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { Text } from "../../../../shared/ui/Text";
import { Copy } from "../../../../shared/ui/icons";
import {
  createShareLink,
  ShareCleanupError,
  type ShareLink,
} from "../../model/connectSchemePairing";
import { sanitizeConnectionError } from "../../model/connectionReason";
import {
  INTERNET_PROVIDERS,
  TailscaleApprovalNeeded,
  type InternetProvider,
} from "../../model/hostInternetAddress";
import { PairingProblem, type AddProblem } from "../../model/pairingProblem";
import type { RemoteMachine } from "../../model/protocol";
import { ApprovalAction } from "../TunnelRows";

const PROVIDER_NAME = { tailscale: "Tailscale", cloudflare: "Cloudflare" };

type ActiveShare = {
  share: ShareLink;
  internet: readonly InternetProvider[];
  copyFailed: boolean;
};

function sameProviders(a: readonly InternetProvider[], b: readonly InternetProvider[]) {
  return a.length === b.length && a.every((provider, index) => provider === b[index]);
}

function linkProblem(
  reason: unknown,
  fallbackTitle: string,
): AddProblem & { approvalUrl?: string } {
  if (reason instanceof TailscaleApprovalNeeded)
    return { title: reason.message, approvalUrl: reason.approvalUrl };
  if (reason instanceof PairingProblem) return { title: reason.message };
  return {
    title: fallbackTitle,
    details: sanitizeConnectionError(errorText(reason)),
  };
}

/** The other way round: a one-time link that adds this computer on another one. */
export function ShareComputerTab({ machine }: { machine: RemoteMachine | undefined }) {
  const t = useT();
  const { formatDate } = useFormat();
  const { copyAsync, pending, copied } = useCopyFeedback();
  const [internet, setInternet] = useState<InternetProvider[]>([]);
  const [active, setActive] = useState<ActiveShare>();
  const [cancelling, setCancelling] = useState(false);
  const [pendingCleanup, setPendingCleanup] = useState<() => Promise<void>>();
  const [cleaningUp, setCleaningUp] = useState(false);
  const [problem, setProblem] = useState<ReturnType<typeof linkProblem>>();

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- takes the copied link's line away when the link ends
  useEffect(() => {
    if (!active || cancelling) return;
    const timer = setTimeout(
      () => setActive((current) => (current === active ? undefined : current)),
      Math.max(0, active.share.endsAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [active, cancelling]);

  if (!machine)
    return (
      <InlineMessage tone="info">
        {t("bycoda is still starting on this computer. Try again in a moment.")}
      </InlineMessage>
    );

  const busy = pending || cancelling || cleaningUp;
  const copyFallback = t("The link could not be copied. Try again.");
  const canRetryCopy =
    !!active &&
    active.copyFailed &&
    Date.now() < active.share.endsAt &&
    sameProviders(active.internet, internet);

  const copy = () => {
    if (busy) return;
    setProblem(undefined);
    if (canRetryCopy) {
      const target = active;
      void copyAsync(() =>
        copyText(target.share.url)
          .then(() => {
            setActive((current) =>
              current?.share === target.share ? { ...current, copyFailed: false } : current,
            );
          })
          .catch((reason) => {
            setProblem(linkProblem(reason, copyFallback));
            throw reason;
          }),
      );
      return;
    }
    const selected = [...internet];
    setPendingCleanup(undefined);
    void copyAsync(() =>
      createShareLink(machine, selected)
        .then(async (next) => {
          // The Host already ended the previous link when it made this one.
          try {
            await copyText(next.url);
            setActive({ share: next, internet: selected, copyFailed: false });
          } catch (reason) {
            setActive({ share: next, internet: selected, copyFailed: true });
            throw reason;
          }
        })
        .catch((reason) => {
          setProblem(linkProblem(reason, copyFallback));
          throw reason;
        }),
    );
  };

  const cancel = () => {
    if (!active || busy) return;
    const target = active;
    setCancelling(true);
    setProblem(undefined);
    void target.share
      .cancel()
      .then(
        () => {
          setActive((current) => (current?.share === target.share ? undefined : current));
        },
        (reason) => {
          if (reason instanceof ShareCleanupError) {
            setActive((current) => (current?.share === target.share ? undefined : current));
            setPendingCleanup(() => target.share.cancel);
            setProblem({
              title: t(
                "The link ended, but the internet address is still open. Stop it in Access.",
              ),
              details: sanitizeConnectionError(errorText(reason.cause)),
            });
            return;
          }
          setProblem({
            title: t("Could not cancel the link. Try again."),
            details: sanitizeConnectionError(errorText(reason)),
          });
        },
      )
      .finally(() => {
        setCancelling(false);
      });
  };

  const retryCleanup = () => {
    if (!pendingCleanup || busy) return;
    const cleanup = pendingCleanup;
    setCleaningUp(true);
    void cleanup()
      .then(
        () => {
          setPendingCleanup((current) => (current === cleanup ? undefined : current));
          setProblem(undefined);
        },
        (reason) => {
          const detail = reason instanceof ShareCleanupError ? reason.cause : reason;
          setProblem({
            title: t("The link ended, but the internet address is still open. Stop it in Access."),
            details: sanitizeConnectionError(errorText(detail)),
          });
        },
      )
      .finally(() => {
        setCleaningUp(false);
      });
  };

  return (
    <div className="flex min-w-0 flex-col items-start gap-4">
      <div className="flex min-w-0 flex-col gap-2">
        <Text as="p">{t("Works on the same network. To connect from anywhere, add:")}</Text>
        <div className="flex flex-wrap gap-5">
          {INTERNET_PROVIDERS.map((name) => (
            <Checkbox
              key={name}
              label={PROVIDER_NAME[name]}
              checked={internet.includes(name)}
              disabled={busy}
              onChange={(event) => {
                const { checked } = event.target;
                setInternet((current) =>
                  INTERNET_PROVIDERS.filter((other) =>
                    other === name ? checked : current.includes(other),
                  ),
                );
                setProblem(undefined);
              }}
            />
          ))}
        </div>
      </div>
      <Text as="p" size="secondary" tone="muted">
        {t("Anyone with this link can use this computer.")}
      </Text>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          stableWidth
          variant="primary"
          loading={pending}
          disabled={cancelling || cleaningUp}
          disabledReason={
            cancelling || cleaningUp ? t("Wait for the current action to finish.") : undefined
          }
          success={copied}
          successLabel={t("Copied")}
          startIcon={<Copy aria-hidden className="icon-sm" />}
          onClick={copy}
        >
          {t("Copy link")}
        </Button>
        {active && !pending ? (
          <Button
            variant="ghost"
            loading={cancelling}
            disabled={cleaningUp}
            disabledReason={cleaningUp ? t("Wait for the current action to finish.") : undefined}
            onClick={cancel}
          >
            {t("Cancel link")}
          </Button>
        ) : null}
      </div>
      {active ? (
        <InlineMessage tone="info">
          {t("Works once, until {p0}.", {
            p0: formatDate(active.share.endsAt, { timeStyle: "short" }),
          })}
        </InlineMessage>
      ) : null}
      {problem ? (
        <div className="flex min-w-0 flex-col items-start gap-2">
          {problem.approvalUrl ? (
            <InlineMessage tone="info">{problem.title}</InlineMessage>
          ) : (
            <ErrorNotice
              variant="banner"
              message={problem.title}
              detail={problem.details}
              retry={
                pendingCleanup
                  ? {
                      onRetry: retryCleanup,
                      pending: cleaningUp,
                      disabled: pending || cancelling,
                      label: t("Stop internet address"),
                    }
                  : undefined
              }
            />
          )}
          {problem.approvalUrl ? <ApprovalAction url={problem.approvalUrl} /> : null}
        </div>
      ) : null}
    </div>
  );
}
