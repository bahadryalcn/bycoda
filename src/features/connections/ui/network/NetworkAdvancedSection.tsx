import { useSyncExternalStore, type ReactNode } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Switch } from "../../../../shared/ui/Switch";
import { Group, Row } from "../../../../shared/ui/settings";
import {
  isPhoneConnectEnabled,
  isSignedIn,
  setPhoneConnectEnabled,
  subscribePhoneConnect,
  useAccountState,
} from "../../../account";
import { RemoteReconnectRow } from "../../../settings/public/ConnectionRecoverySettings";
import { accountDeviceAccess } from "../../model/accountDeviceAccess";
import type { RemoteMachine } from "../../model/protocol";
import { DesktopAccessRow } from "../DesktopAccessRow";
import { LocalHostModeSwitch } from "../LocalHostModeSwitch";
import { PhoneAccessRow } from "../PhoneAccessRow";
import { PublicPhoneAccessRow } from "../PublicPhoneAccessRow";
import { TunnelAccessRow } from "../TunnelAccessRow";

function AccountRows({ local }: { local: boolean }) {
  const account = useAccountState();
  const signedIn = isSignedIn(account);
  const accountConnect = useSyncExternalStore(subscribePhoneConnect, isPhoneConnectEnabled);
  const accessSync = useSyncExternalStore(accountDeviceAccess.subscribe, accountDeviceAccess.load);
  const deviceId = signedIn ? account.deviceId : null;
  return (
    <>
      <Row
        label={t("Let my signed-in devices find this computer")}
        info={t(
          "Phones and computers signed in to your account can find this computer and ask to connect. You approve each one here. bycoda must be open and signed in, and it saves this computer's private addresses in your account.",
        )}
        description={!signedIn ? t("Sign in to your account first") : undefined}
        descriptionVisible
      >
        <Switch
          checked={accountConnect && signedIn}
          disabled={!signedIn}
          onCheckedChange={setPhoneConnectEnabled}
          aria-label={t("Let my signed-in devices find this computer")}
        />
      </Row>
      {local ? (
        <Row
          label={t("Manage this computer from my account")}
          info={t(
            "Your account stores device names and permissions. Changes apply when bycoda is open and signed in on this computer.",
          )}
          description={!deviceId ? t("Sign in to your account first") : undefined}
          descriptionVisible
        >
          <Switch
            aria-label={t("Manage this computer from my account")}
            checked={Boolean(deviceId && accessSync === deviceId)}
            disabled={!deviceId}
            onCheckedChange={(enabled) => {
              if (deviceId) accountDeviceAccess.save(enabled ? deviceId : `off:${deviceId}`);
            }}
          />
        </Row>
      ) : null}
    </>
  );
}

/** The Access tab: who may connect to this computer, and what is open to the internet. */
export function NetworkAdvancedSection({
  localMachine,
  active,
  managedDevices,
  onShare,
}: {
  /** This computer; without it only the settings that do not need its Host are shown. */
  localMachine?: RemoteMachine;
  /** Whether the tab shows; a hidden one reads nothing. */
  active: boolean;
  managedDevices: ReactNode;
  /** Undefined while no computer can share anything. */
  onShare?: () => void;
}) {
  useLocale();
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Group
        title={t("Private to your devices")}
        description={t(
          "Reachable only from your own network or Tailscale network. Never from the public internet.",
        )}
      >
        {localMachine ? <DesktopAccessRow machine={localMachine} active={active} /> : null}
        <PhoneAccessRow machine={localMachine} active={active} />
        {localMachine ? <LocalHostModeSwitch /> : null}
        <RemoteReconnectRow />
        {localMachine ? <TunnelAccessRow machine={localMachine} active={active} /> : null}
        <AccountRows local={Boolean(localMachine)} />
      </Group>
      {managedDevices}
      <Group
        title={t("Public internet")}
        description={t(
          "Cloudflare, ngrok and Tailscale Funnel tunnels are public: anyone on the internet can reach the address, and only a device credential protects it.",
        )}
      >
        {localMachine ? <PublicPhoneAccessRow machine={localMachine} active={active} /> : null}
        <Row
          id="connections-sharing"
          label={t("Share a link")}
          description={t("Open a web app or this computer from anywhere.")}
          descriptionVisible
        >
          <Button
            size="sm"
            aria-haspopup="dialog"
            disabled={!onShare}
            disabledReason={onShare ? undefined : t("The host on this computer is not running.")}
            onClick={onShare}
          >
            {t("Share")}
          </Button>
        </Row>
      </Group>
    </div>
  );
}
