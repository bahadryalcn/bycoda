import { useContext } from "react";
import { t } from "../../../../shared/i18n";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { Text } from "../../../../shared/ui/Text";
import { isLocalSyncMachine } from "../../../connections/public/localSync";
import { LiveStreamPanel } from "../../../live-stream";
import type { SocialScreenProps } from "../shell/screens";
import { SocialModelTargetContext } from "../shell/SocialModelSource";

/** Posts > Live. Live streaming uses this computer's OBS and accounts in every Social workspace. */
export function LiveScreen({ active, thisComputer }: Partial<SocialScreenProps>) {
  const machine = useContext(SocialModelTargetContext)?.machine;
  const openHere = thisComputer?.open;
  // Every Live request goes to this computer, so without it there is nothing else to show.
  if (thisComputer && !openHere)
    return (
      <EmptyState
        context="page"
        title={t("This computer is not connected")}
        description={t(
          "Live streams from this computer with its accounts. Connect it in Settings → Devices & sharing.",
        )}
        action={{ label: t("Try again"), onClick: thisComputer.retry }}
      />
    );
  return (
    <>
      {machine && !isLocalSyncMachine(machine) ? (
        <Text as="p" size="secondary" tone="secondary">
          {t("Live streaming runs on this computer, not on {p0}.", { p0: machine.name })}
        </Text>
      ) : null}

      <LiveStreamPanel
        active={active}
        onOpenAccounts={openHere ? () => openHere("accounts", { connect: true }) : undefined}
      />
    </>
  );
}
