import { useEffect, useState } from "react";
import { copyText } from "../../../../platform/tauri/clipboard";
import { useCopyFeedback } from "../../../../shared/hooks/useCopyFeedback";
import { t, useLocale } from "../../../../shared/i18n";
import { errorText } from "../../../../shared/lib/errors";
import { Button } from "../../../../shared/ui/Button";
import { ErrorNotice } from "../../../../shared/ui/ErrorNotice";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { Copy } from "../../../../shared/ui/icons";
import { createLocalConnectScheme } from "../../model/connectSchemePairing";
import { sanitizeConnectionError } from "../../model/connectionReason";
import { PairingProblem, type AddProblem } from "../../model/pairingProblem";
import type { RemoteMachine } from "../../model/protocol";

function linkProblem(reason: unknown): AddProblem {
  if (reason instanceof PairingProblem) return { title: reason.message };
  return {
    title: t("The link could not be copied. Try again."),
    details: sanitizeConnectionError(errorText(reason)),
  };
}

/** The other way round: a one-time link that adds this computer on another one. */
export function CopyComputerLink({ machine }: { machine: RemoteMachine }) {
  useLocale();
  const { copyAsync, pending, copied } = useCopyFeedback();
  const [endsAt, setEndsAt] = useState<number>();
  const [problem, setProblem] = useState<AddProblem>();

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- takes the "paste it" line away when the copied link ends
  useEffect(() => {
    if (!endsAt) return;
    const timer = setTimeout(() => setEndsAt(undefined), endsAt - Date.now());
    return () => clearTimeout(timer);
  }, [endsAt]);

  const copy = () => {
    setProblem(undefined);
    void copyAsync(() =>
      createLocalConnectScheme(machine)
        .then(async (link) => {
          await copyText(link.url);
          setEndsAt(link.endsAt);
        })
        .catch((reason) => {
          setProblem(linkProblem(reason));
          throw reason;
        }),
    );
  };

  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <Button
        stableWidth
        size="sm"
        variant="ghost"
        loading={pending}
        success={copied}
        successLabel={t("Copied")}
        startIcon={<Copy aria-hidden className="icon-sm" />}
        onClick={copy}
      >
        {t("Copy link to add this computer elsewhere")}
      </Button>
      {problem ? (
        <ErrorNotice variant="banner" message={problem.title} detail={problem.details} />
      ) : endsAt ? (
        <InlineMessage tone="info">
          {t("Paste it in Add device on the other computer within 2 minutes.")}
        </InlineMessage>
      ) : null}
    </div>
  );
}
