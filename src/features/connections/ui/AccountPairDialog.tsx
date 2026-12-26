import { t, useLocale } from "../../../shared/i18n";
import { useEffect } from "react";
import { useAccount, watchPairingView } from "../../account";
import { Alert } from "../../../shared/ui/Alert";
import { Button } from "../../../shared/ui/Button";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { Text } from "../../../shared/ui/Text";
import { pairingProblem, type AddProblem } from "../model/pairingProblem";
import type { RemoteMachine } from "../model/protocol";
import {
  useAccountDesktopPair,
  type AccountPairView,
  type PairPlan,
} from "./useAccountDesktopPair";

export type { PairPlan } from "./useAccountDesktopPair";

function failure(
  view: Exclude<AccountPairView, { step: "starting" | "waiting" | "connected" }>,
  name: string,
): AddProblem {
  switch (view.step) {
    case "denied":
      return { title: t("The request was denied on {p0}.", { p0: name }) };
    case "expired":
      return {
        title: t("{p0} did not answer. Open bycoda there, then try again.", { p0: name }),
      };
    case "unavailable":
      return {
        title: t("Could not send the request. Check your connection and sign-in, then try again."),
      };
    case "outdated":
      return { title: t("Update bycoda on {p0}, then try again.", { p0: name }) };
    case "invalid":
      return {
        title: t("The answer from {p0} could not be read. Update bycoda there, then try again.", {
          p0: name,
        }),
      };
    case "failed":
      return pairingProblem(view.reason, name, "account");
  }
}

function Body({ view, name }: { view: AccountPairView; name: string }) {
  if (view.step === "starting") return <LoadingText>{t("Sending the request…")}</LoadingText>;
  // Success closes the dialog through `onPaired`; nothing to show for that instant.
  if (view.step === "connected") return null;
  if (view.step === "waiting") {
    return (
      <div className="flex flex-col gap-3">
        <Text as="p" tone="primary" wrap="anywhere">
          {t("On {p0}, choose Allow if it shows this code:", { p0: name })}
        </Text>
        <Text as="p" size="heading" weight="medium" tone="primary" tracking="wider">
          {view.code}
        </Text>
        <LoadingText>{t("Waiting for approval…")}</LoadingText>
      </div>
    );
  }
  const { title, details } = failure(view, name);
  return <ErrorNotice variant="banner" message={title} detail={details} />;
}

/**
 * One-click add for a computer the account knows or that answers on this network: asks it, shows
 * the comparison code and saves the machine once its owner allows. `onPaired` receives the machine.
 */
export function AccountPairDialog({
  plan,
  onClose,
  onPaired,
}: {
  plan: PairPlan;
  onClose: () => void;
  onPaired: (machine: RemoteMachine) => void;
}) {
  useLocale();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keeps account mailbox discovery responsive while this pairing dialog is mounted.
  useEffect(watchPairingView, []);
  const { view, retry, signedIn } = useAccountDesktopPair(plan);
  const { signIn } = useAccount();
  const connected = view.step === "connected" ? view.machine : undefined;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Closes the dialog once the pairing connected; the saved machine goes to the caller.
  useEffect(() => {
    if (connected) onPaired(connected);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Fires once per connected machine; a new `onPaired` identity must not repeat it.
  }, [connected]);
  const failed = view.step !== "starting" && view.step !== "waiting" && !connected;
  return (
    <Modal
      title={t("Add {p0}", { p0: plan.name })}
      size="sm"
      onClose={onClose}
      footer={
        <ModalActions>
          <Button variant="ghost" onClick={onClose}>
            {t("Cancel")}
          </Button>
          {failed ? (
            <Button variant="primary" onClick={retry}>
              {t("Try again")}
            </Button>
          ) : null}
        </ModalActions>
      }
    >
      {signedIn ? (
        <Body view={view} name={plan.name} />
      ) : (
        <Alert
          tone="warning"
          action={{ label: t("Sign in"), onClick: () => void signIn().catch(() => undefined) }}
        >
          {t("Sign in to add this computer.")}
        </Alert>
      )}
    </Modal>
  );
}
