import { useEffect, useEffectEvent } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import type { RemoteMachine } from "../../model/protocol";
import { usePhonePairing } from "../../model/usePhonePairing";
import { PhonePairingFlow } from "../PhonePairingFlow";

/** Add a phone to `initialMachine`, or to another computer picked in the flow. */
export function AddPhoneTab({
  machines,
  initialMachine,
  onClose,
  onPaired,
}: {
  machines: RemoteMachine[];
  initialMachine: RemoteMachine | undefined;
  onClose: () => void;
  onPaired?: () => void;
}) {
  useLocale();
  const { state, coordinator } = usePhonePairing();
  const machineId = initialMachine?.id;
  const open = useEffectEvent(() => {
    if (initialMachine) void coordinator.open(initialMachine);
  });

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reads the computer's phone access when the tab opens; the hook releases it on unmount. Keyed by id, so a refreshed machine list never drops a shown code
  useEffect(() => {
    if (machineId) open();
  }, [machineId]);

  const paired = useEffectEvent(() => onPaired?.());
  const stage = state.stage;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- tells the page to read its device list again once the Host reports the phone paired
  useEffect(() => {
    if (stage === "paired") paired();
  }, [stage]);

  if (!machines.length)
    return (
      <EmptyState
        size="inline"
        kind="empty"
        description={t("Add a computer first, then connect a phone to it.")}
      />
    );
  if (state.stage === "closed") return <LoadingText>{t("Checking phone access…")}</LoadingText>;
  return (
    <PhonePairingFlow
      machines={machines}
      state={state}
      onSelect={(machine) => void coordinator.open(machine)}
      onClose={onClose}
      onRefresh={() => void coordinator.refresh()}
      onShowCode={(address) => void coordinator.showCode(address)}
    />
  );
}
