import { useSyncExternalStore } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { Switch } from "../../../../shared/ui/Switch";
import { Group, Row } from "../../../../shared/ui/settings";
import {
  isPhoneConnectEnabled,
  isSignedIn,
  setPhoneConnectEnabled,
  subscribePhoneConnect,
  useAccountState,
} from "../../../account";
import { RemoteReconnectGroup } from "../../../settings/public/ConnectionRecoverySettings";
import { accountDeviceAccess } from "../../model/accountDeviceAccess";
import type { RemoteMachine } from "../../model/protocol";
import { DesktopAccessRow } from "../DesktopAccessRow";
import { LocalHostModeSwitch } from "../LocalHostModeSwitch";
import { LocalNetworkAccessRow } from "../LocalNetworkAccessRow";
import { PublicPhoneAccessRow } from "../PublicPhoneAccessRow";
import "./network-view.css";

export type NetworkAdvancedSectionProps = {
  managedDevices?: React.ReactNode;
  /** Local computer entry (if present), used for local listeners and public phone access rows. */
  localMachine?: RemoteMachine;
  /** Whether the parent settings page is active (pauses polling when hidden). */
  active?: boolean;
};

/**
 * Direct network settings section housing host mode, auto-reconnect, remote media, LAN/Tailscale
 * listeners, account discovery & recovery, paired device management, and public phone access.
 * Preserves Settings search anchor IDs directly on the page without hiding settings behind a
 * disclosure.
 */
export function NetworkAdvancedSection({
  localMachine,
  active = true,
  managedDevices,
}: NetworkAdvancedSectionProps) {
  useLocale();
  const account = useAccountState();
  const signedIn = isSignedIn(account);
  const accountConnect = useSyncExternalStore(subscribePhoneConnect, isPhoneConnectEnabled);
  const accessSync = useSyncExternalStore(accountDeviceAccess.subscribe, accountDeviceAccess.load);
  const accountDeviceId = signedIn ? account.deviceId : null;

  return (
    <div className="network-advanced">
      <div className="network-advanced-body">
        <RemoteReconnectGroup
          leading={localMachine ? <LocalHostModeSwitch variant="row" /> : null}
        />

        <div
          id="setting-connections-phone"
          data-setting-id="connections-phone"
          className="network-advanced-anchor"
        >
          <Group
            title={t("Private to your devices")}
            description={t(
              "Reachable only from your own network or Tailscale network. Never from the public internet.",
            )}
            descriptionVisible
          >
            {localMachine ? <DesktopAccessRow machine={localMachine} active={active} /> : null}
            {localMachine ? (
              <LocalNetworkAccessRow machine={localMachine} active={active} mode="lan" />
            ) : null}
            {localMachine ? (
              <LocalNetworkAccessRow machine={localMachine} active={active} mode="tailscale" />
            ) : null}
            <Row
              label={t("Let my signed-in devices find this computer")}
              info={t(
                "Phones and computers signed in to your account can find this computer and ask to connect. You approve each one here. bycoda must be open and signed in, and it saves this computer's private addresses in your account.",
              )}
              disabled={!signedIn}
              disabledReason={t("Sign in to your account first")}
            >
              <Switch
                checked={accountConnect && signedIn}
                disabled={!signedIn}
                onCheckedChange={setPhoneConnectEnabled}
                aria-label={t("Let my signed-in devices find this computer")}
              />
            </Row>
            {localMachine ? (
              <Row
                label={t("Manage this computer from my account")}
                info={t(
                  "Your account stores device names and permissions. Changes apply when bycoda is open and signed in on this computer.",
                )}
                disabled={!accountDeviceId}
                disabledReason={t("Sign in to your account first")}
              >
                <Switch
                  aria-label={t("Manage this computer from my account")}
                  checked={Boolean(accountDeviceId && accessSync === accountDeviceId)}
                  disabled={!accountDeviceId}
                  onCheckedChange={(enabled) => {
                    if (accountDeviceId) {
                      accountDeviceAccess.save(
                        enabled ? accountDeviceId : `off:${accountDeviceId}`,
                      );
                    }
                  }}
                />
              </Row>
            ) : null}
          </Group>
          {managedDevices}
        </div>

        <div
          id="setting-connections-sharing"
          data-setting-id="connections-sharing"
          className="network-advanced-anchor"
        >
          {localMachine ? (
            <Group
              title={t("Public internet")}
              description={t(
                "Cloudflare, ngrok and Tailscale Funnel tunnels are public: anyone on the internet can reach the address, and only a device credential protects it.",
              )}
              descriptionVisible
            >
              <PublicPhoneAccessRow machine={localMachine} active={active} />
            </Group>
          ) : null}
        </div>
      </div>
    </div>
  );
}
