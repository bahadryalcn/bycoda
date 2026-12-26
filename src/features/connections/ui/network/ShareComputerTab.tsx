import { useEffect, useState } from "react";
import { copyText } from "../../../../platform/tauri/clipboard";
import { useCopyFeedback } from "../../../../shared/hooks/useCopyFeedback";
import { t, useFormat, useLocale } from "../../../../shared/i18n";
import { errorText } from "../../../../shared/lib/errors";
import { Button } from "../../../../shared/ui/Button";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { ErrorNotice } from "../../../../shared/ui/ErrorNotice";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { Text } from "../../../../shared/ui/Text";
import { Copy } from "../../../../shared/ui/icons";
import { createShareLink, type ShareLink } from "../../model/connectSchemePairing";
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

function linkProblem(reason: unknown): AddProblem & { approvalUrl?: string } {
  if (reason instanceof TailscaleApprovalNeeded)
    return { title: reason.message, approvalUrl: reason.approvalUrl };
  if (reason instanceof PairingProblem) return { title: reason.message };
  return {
    title: t("The link could not be copied. Try again."),
    details: sanitizeConnectionError(errorText(reason)),
  };
}

/** The other way round: a one-time link that adds this computer on another one. */
export function ShareComputerTab({ machine }: { machine: RemoteMachine | undefined }) {
  useLocale();
  const { formatDate } = useFormat();
  const { copyAsync, pending, copied } = useCopyFeedback();
  const [internet, setInternet] = useState<InternetProvider[]>([]);
  const [link, setLink] = useState<ShareLink>();
  const [problem, setProblem] = useState<ReturnType<typeof linkProblem>>();

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- takes the copied link's line away when the link ends
  useEffect(() => {
    if (!link) return;
    const timer = setTimeout(() => setLink(undefined), Math.max(0, link.endsAt - Date.now()));
    return () => clearTimeout(timer);
  }, [link]);

  if (!machine)
    return (
      <InlineMessage tone="info">
        {t("bycoda is still starting on this computer. Try again in a moment.")}
      </InlineMessage>
    );

  const copy = () => {
    setProblem(undefined);
    void copyAsync(() =>
      createShareLink(machine, internet)
        .then(async (next) => {
          // The Host already ended the previous link when it made this one.
          setLink(next);
          await copyText(next.url);
        })
        .catch((reason) => {
          setProblem(linkProblem(reason));
          throw reason;
        }),
    );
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
              disabled={pending}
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
          success={copied}
          successLabel={t("Copied")}
          startIcon={<Copy aria-hidden className="icon-sm" />}
          onClick={copy}
        >
          {t("Copy link")}
        </Button>
        {link && !pending ? (
          <Button
            variant="ghost"
            onClick={() => {
              setLink(undefined);
              link.cancel().catch((reason) =>
                setProblem({
                  title: t(
                    "The link ended, but the internet address is still open. Stop it in Access.",
                  ),
                  details: sanitizeConnectionError(errorText(reason)),
                }),
              );
            }}
          >
            {t("Cancel link")}
          </Button>
        ) : null}
      </div>
      {problem ? (
        <div className="flex min-w-0 flex-col items-start gap-2">
          {problem.approvalUrl ? (
            <InlineMessage tone="info">{problem.title}</InlineMessage>
          ) : (
            <ErrorNotice variant="banner" message={problem.title} detail={problem.details} />
          )}
          {problem.approvalUrl ? <ApprovalAction url={problem.approvalUrl} /> : null}
        </div>
      ) : link ? (
        <InlineMessage tone="info">
          {t("Works once, until {p0}.", {
            p0: formatDate(link.endsAt, { timeStyle: "short" }),
          })}
        </InlineMessage>
      ) : null}
    </div>
  );
}
