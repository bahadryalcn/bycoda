import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { t, useFormat, useLocale } from "../../../../shared/i18n";
import { errorText } from "../../../../shared/lib/errors";
import { wallClockNow } from "../../../../shared/lib/time/wallClock";
import { openExternal } from "../../../../platform/tauri/openExternal";
import { Alert } from "../../../../shared/ui/Alert";
import { Button } from "../../../../shared/ui/Button";
import { Code } from "../../../../shared/ui/Code";
import { ConfirmMorph } from "../../../../shared/ui/ConfirmMorph";
import { CopyButton } from "../../../../shared/ui/CopyButton";
import { Divider } from "../../../../shared/ui/Divider";
import { Heading } from "../../../../shared/ui/Heading";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Modal } from "../../../../shared/ui/Modal";
import { StatusDot, type StatusDotProps } from "../../../../shared/ui/StatusDot";
import { Surface, surfaceAttributes } from "../../../../shared/ui/Surface";
import { Switch } from "../../../../shared/ui/Switch";
import { Text } from "../../../../shared/ui/Text";
import { OverflowTooltip } from "../../../../shared/ui/Tooltip";
import { useConfirmedPreferences } from "../../../../shared/ui/settings";
import {
  ExternalLink,
  Globe,
  Laptop,
  RefreshCw,
  Server,
  Smartphone,
  X,
} from "../../../../shared/ui/icons";
import { setMachineEnabled } from "../../model/machineEnabled";
import type { ConnectSchemeFeedback } from "../../model/connectSchemePairing";
import type {
  MeshComputerNode,
  MeshNode,
  MeshPhoneHostLink,
  MeshPhoneNode,
  MeshRouteState,
  MeshShareNode,
} from "../../model/networkMesh";
import {
  revokePairedDevice,
  setPairedDeviceManagement,
  type PairedDevice,
} from "../../model/pairedDevices";
import type { RemoteMachine } from "../../model/protocol";
import { ConnectionSyncLine } from "../ConnectionSyncLine";
import { ApprovalAction } from "../TunnelRows";
import { issueCopy } from "../tunnelCopy";
import type { SshAddressField } from "../MachineForm";
import { MachineRoutesLine } from "../MachineRoutesLine";
import "./network-view.css";

export type LocalConnectSchemeState = {
  url: string;
  routes?: readonly string[];
  expiresAt?: string;
};

export type NetworkNodeInspectorProps = {
  node: MeshNode;
  /** All known machines, used to resolve per-host actions on deduplicated phone nodes. */
  machines: readonly RemoteMachine[];
  onClose: () => void;
  busy?: boolean;
  /** Optional Windows Public Wi-Fi or firewall hint for the local computer. */
  localNetworkHint?: string;
  /** Current copyable `bycoda://connect/v1/...` link for this computer, if generated. */
  localConnectScheme?: LocalConnectSchemeState | null;
  localConnectSchemeLoading?: boolean;
  localConnectSchemeError?: ConnectSchemeFeedback;
  onGenerateConnectScheme?: () => void;
  onPairPhone?: (machine: RemoteMachine) => void;
  /** Remote machine metadata & callbacks. */
  needsUpdate?: boolean;
  connectionNotice?: string;
  canPairAgain?: boolean;
  canReconnect?: boolean;
  version?: string;
  onSyncNow?: (machine: RemoteMachine) => void;
  onReconnect?: (machine: RemoteMachine) => void;
  onPairAgain?: (machine: RemoteMachine) => void;
  onUpdateHost?: (machine: RemoteMachine) => void;
  onEditMachine?: (machine: RemoteMachine, field?: SshAddressField) => void;
  onRemoveMachine?: (machine: RemoteMachine) => void;
  onToggleMachineEnabled?: (machine: RemoteMachine, enabled: boolean) => void;
  /** Paired device callbacks (fall back to direct Host RPC if omitted). */
  onRevokeDevice?: (machine: RemoteMachine, device: PairedDevice) => Promise<void>;
  onSetDeviceManagement?: (
    machine: RemoteMachine,
    device: PairedDevice,
    enabled: boolean,
  ) => Promise<boolean>;
  onCleanupPhoneDuplicates?: (phone: MeshPhoneNode) => Promise<void>;
  onDevicesChanged?: () => void;
  /** Public share callbacks. */
  onStopShare?: (share: MeshShareNode) => void;
  onStartShare?: (share: MeshShareNode) => void;
  stoppingShareId?: string | null;
  startingShareId?: string | null;
};

function stateDotProps(state: MeshRouteState): Pick<StatusDotProps, "tone" | "hollow"> {
  switch (state) {
    case "active":
      return { tone: "success" };
    case "public":
      return { tone: "warning" };
    case "blocked":
      return { tone: "danger" };
    case "standby":
      return { tone: "muted" };
    case "offline":
      return { tone: "muted", hollow: true };
  }
}

function remainingSecondsUntil(iso?: string): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.ceil((parsed - Date.now()) / 1000));
}

function useCountdown(expiresAt?: string): number | null {
  const [remaining, setRemaining] = useState<number | null>(() => remainingSecondsUntil(expiresAt));
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Ticks the displayed expiry countdown for the active connect link once per second and clears on unmount.
  useEffect(() => {
    setRemaining(remainingSecondsUntil(expiresAt));
    if (!expiresAt) return;
    const timer = setInterval(() => {
      const next = remainingSecondsUntil(expiresAt);
      setRemaining(next);
      if (next !== null && next <= 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);
  return remaining;
}

function LocalComputerInspector({
  node,
  busy,
  localNetworkHint,
  localConnectScheme,
  localConnectSchemeLoading,
  localConnectSchemeError,
  onGenerateConnectScheme,
  onPairPhone,
  onSyncNow,
  onRemoveMachine,
  version,
}: {
  node: MeshComputerNode;
  busy: boolean;
  localNetworkHint?: string;
  localConnectScheme?: LocalConnectSchemeState | null;
  localConnectSchemeLoading?: boolean;
  localConnectSchemeError?: ConnectSchemeFeedback;
  onGenerateConnectScheme?: () => void;
  onPairPhone?: (machine: RemoteMachine) => void;
  onSyncNow?: (machine: RemoteMachine) => void;
  onRemoveMachine?: (machine: RemoteMachine) => void;
  version?: string;
}) {
  const remaining = useCountdown(localConnectScheme?.expiresAt);
  const expired = remaining !== null && remaining <= 0;

  return (
    <>
      <div className="network-inspector-inline">
        <Text size="caption" tone="muted">
          {version ? `${t("Local Host")} · ${version}` : t("Local Host running on this computer")}
        </Text>
        {onPairPhone ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => onPairPhone(node.machine)}
          >
            {t("Pair phone")}
          </Button>
        ) : null}
        {onRemoveMachine ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            tone="danger"
            disabled={busy}
            disabledReason={busy ? t("Wait for the current action to finish.") : undefined}
            onClick={() => onRemoveMachine(node.machine)}
          >
            {t("Remove")}
          </Button>
        ) : null}
      </div>

      {onSyncNow ? (
        <ConnectionSyncLine machineId={node.machine.id} onSyncNow={() => onSyncNow(node.machine)} />
      ) : null}

      {localNetworkHint ? <Alert tone="warning">{localNetworkHint}</Alert> : null}

      {onGenerateConnectScheme || localConnectScheme ? (
        <div className="network-inspector-section">
          <div className="network-inspector-header">
            <Text size="secondary" weight="medium" tone="primary">
              {t("Connect link for another computer")}
            </Text>
            {onGenerateConnectScheme ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                loading={localConnectSchemeLoading}
                startIcon={<RefreshCw aria-hidden="true" className="icon-sm" />}
                onClick={onGenerateConnectScheme}
              >
                {localConnectScheme ? t("Refresh") : t("Generate")}
              </Button>
            ) : null}
          </div>
          {localConnectScheme ? (
            <div className="network-inspector-inline">
              <OverflowTooltip label={localConnectScheme.url}>
                <Text as="div" size="caption" truncate className="min-w-0 flex-1">
                  <Code>{localConnectScheme.url}</Code>
                </Text>
              </OverflowTooltip>
              <CopyButton
                size="xs"
                label={t("Copy link")}
                text={localConnectScheme.url}
                resetKeys={[localConnectScheme.url]}
                disabled={expired}
              />
              {remaining !== null ? (
                <Text size="caption" tone={expired ? "warning" : "muted"}>
                  {expired ? t("Expired") : t("{p0}s left", { p0: remaining })}
                </Text>
              ) : null}
            </div>
          ) : (
            <Text size="caption" tone="muted">
              {t("Generate a one-time bycoda://connect link to pair another desktop directly.")}
            </Text>
          )}
          {localConnectSchemeError ? (
            <InlineError details={localConnectSchemeError.details}>
              {localConnectSchemeError.title}
            </InlineError>
          ) : null}
        </div>
      ) : null}

      <Divider />

      <div className="network-inspector-section">
        <Text size="secondary" weight="medium" tone="primary">
          {t("Private listeners")}
        </Text>
        {node.routes.length > 0 ? (
          <Surface as="ul" padding="none" dividers="pane" className="flex flex-col">
            {node.routes.map((route) => (
              <li key={route.id} className="network-inspector-row">
                <div className="network-inspector-row-main">
                  <Text size="secondary" tone="primary">
                    {route.label}
                  </Text>
                  {route.address ? (
                    <Text as="div" size="caption" family="mono" tone="muted" wrap="anywhere">
                      {route.address}
                    </Text>
                  ) : null}
                </div>
                <div className="network-inspector-inline">
                  <StatusDot {...stateDotProps(route.state)} />
                  <Text
                    size="caption"
                    tone={
                      route.state === "active"
                        ? "success"
                        : route.state === "blocked"
                          ? "danger"
                          : "muted"
                    }
                  >
                    {route.stateLabel}
                  </Text>
                </div>
              </li>
            ))}
          </Surface>
        ) : (
          <Text size="caption" tone="muted">
            {t("No private listeners are active yet.")}
          </Text>
        )}
      </div>
    </>
  );
}

function RemoteComputerInspector({
  node,
  busy,
  needsUpdate,
  canPairAgain,
  canReconnect,
  onSyncNow,
  onReconnect,
  onPairAgain,
  onUpdateHost,
  onEditMachine,
  onRemoveMachine,
  onToggleMachineEnabled,
}: {
  node: MeshComputerNode;
  busy: boolean;
  needsUpdate?: boolean;
  canPairAgain?: boolean;
  canReconnect?: boolean;
  onSyncNow?: (machine: RemoteMachine) => void;
  onReconnect?: (machine: RemoteMachine) => void;
  onPairAgain?: (machine: RemoteMachine) => void;
  onUpdateHost?: (machine: RemoteMachine) => void;
  onEditMachine?: (machine: RemoteMachine, field?: SshAddressField) => void;
  onRemoveMachine?: (machine: RemoteMachine) => void;
  onToggleMachineEnabled?: (machine: RemoteMachine, enabled: boolean) => void;
}) {
  const showPairAgain = Boolean(canPairAgain && node.machine.ssh && node.enabled && onPairAgain);
  const showUpdate = Boolean(
    !showPairAgain &&
    (needsUpdate || node.status === "update") &&
    node.machine.ssh &&
    node.enabled &&
    onUpdateHost,
  );
  const showReconnect = Boolean(
    !showPairAgain &&
    !showUpdate &&
    (canReconnect || node.status === "offline") &&
    node.machine.ssh &&
    node.enabled &&
    onReconnect,
  );

  return (
    <>
      {showPairAgain ? (
        <InlineMessage tone="warning">
          {t("{p0} no longer accepts this computer. Pair again to reconnect.", { p0: node.name })}
        </InlineMessage>
      ) : null}
      <div className="network-inspector-actions">
        <Switch
          label={node.enabled ? t("Enabled") : t("Disabled")}
          aria-label={t("Use {p0}", { p0: node.name })}
          checked={node.enabled}
          disabled={busy}
          onCheckedChange={(on) => {
            if (onToggleMachineEnabled) onToggleMachineEnabled(node.machine, on);
            else setMachineEnabled(node.machine.environmentId, on);
          }}
        />
        {showPairAgain ? (
          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => onPairAgain?.(node.machine)}
          >
            {t("Pair again")}
          </Button>
        ) : showUpdate ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => onUpdateHost?.(node.machine)}
          >
            {t("Update Host")}
          </Button>
        ) : showReconnect ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => onReconnect?.(node.machine)}
          >
            {t("Reconnect")}
          </Button>
        ) : null}
        {!showReconnect && !showPairAgain && node.machine.ssh && node.enabled && onReconnect ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            disabledReason={busy ? t("Wait for the current action to finish.") : undefined}
            onClick={() => onReconnect(node.machine)}
          >
            {t("Manual reconnect")}
          </Button>
        ) : null}
        {onSyncNow ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy || !node.enabled}
            disabledReason={
              busy
                ? t("Wait for the current action to finish.")
                : !node.enabled
                  ? t("Enable this computer first.")
                  : undefined
            }
            onClick={() => onSyncNow(node.machine)}
          >
            {t("Sync now")}
          </Button>
        ) : null}
        {onEditMachine && node.machine.ssh ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => onEditMachine(node.machine)}
          >
            {t("Edit")}
          </Button>
        ) : null}
        {onRemoveMachine ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            tone="danger"
            disabled={busy}
            onClick={() => onRemoveMachine(node.machine)}
          >
            {t("Remove")}
          </Button>
        ) : null}
      </div>

      {onSyncNow && !canPairAgain ? (
        <ConnectionSyncLine machineId={node.machine.id} onSyncNow={() => onSyncNow(node.machine)} />
      ) : null}

      <Divider />

      <div className="network-inspector-section">
        <MachineRoutesLine
          machine={node.machine}
          onEditAddress={onEditMachine ? (field) => onEditMachine(node.machine, field) : undefined}
          busy={busy}
        />
        {node.machine.ssh?.port ? (
          <Text as="div" size="caption" tone="muted">
            {t("SSH port")} <Code tone="primary">{node.machine.ssh.port}</Code>
          </Text>
        ) : null}
      </div>
    </>
  );
}

function PhoneHostLinkRow({
  link,
  machine,
  onRevokeDevice,
  onSetDeviceManagement,
  onDevicesChanged,
}: {
  link: MeshPhoneHostLink;
  machine: RemoteMachine | undefined;
  onRevokeDevice?: (machine: RemoteMachine, device: PairedDevice) => Promise<void>;
  onSetDeviceManagement?: (
    machine: RemoteMachine,
    device: PairedDevice,
    enabled: boolean,
  ) => Promise<boolean>;
  onDevicesChanged?: () => void;
}) {
  const settings = useConfirmedPreferences();
  const Icon = link.isLocal ? Laptop : Server;
  const canEdit = Boolean(machine) && !link.device.isCurrent && link.canRevoke;
  const permission = link.device.canManageDevices;
  const routeSummary = [...new Set(link.routes.map((route) => route.label))].join(" · ");
  const feedback = settings.feedback(`${link.machineId}:${link.device.id}`);

  return (
    <li className="network-inspector-row">
      <div className="network-inspector-row-main">
        <div className="network-inspector-inline">
          <Icon aria-hidden="true" className="icon-sm shrink-0" tone="muted" />
          <Text size="secondary" weight="medium" tone="primary" truncate>
            {link.machineName}
          </Text>
          <StatusDot {...stateDotProps(link.activeState)} />
          {routeSummary ? (
            <Text size="caption" tone="muted">
              {routeSummary}
            </Text>
          ) : null}
        </div>
        {link.duplicateDevices.length > 0 ? (
          <Text size="caption" tone="warning">
            {link.duplicateDevices.length === 1
              ? t("1 older duplicate key on this host")
              : t("{p0} older duplicate keys on this host", {
                  p0: link.duplicateDevices.length,
                })}
          </Text>
        ) : null}
        {feedback}
      </div>
      <div className="network-inspector-actions">
        {canEdit && permission !== undefined && machine ? (
          <Switch
            label={t("Manage devices")}
            checked={permission}
            disabled={settings.pending(`${link.machineId}:${link.device.id}`)}
            onCheckedChange={(enabled) =>
              settings.commit(`${link.machineId}:${link.device.id}`, {
                write: async () => {
                  const updated = onSetDeviceManagement
                    ? await onSetDeviceManagement(machine, link.device, enabled)
                    : await setPairedDeviceManagement(machine, link.device, enabled);
                  onDevicesChanged?.();
                  return updated;
                },
              })
            }
          />
        ) : null}
        {!link.device.isCurrent && machine ? (
          <ConfirmMorph
            label={t("Revoke")}
            tone="danger"
            disabled={!link.canRevoke}
            confirmLabel={t("Revoke access")}
            pendingLabel={t("Revoking…")}
            doneLabel={t("Revoked")}
            errorLabel={t("Revoke failed")}
            onConfirm={async () => {
              if (onRevokeDevice) await onRevokeDevice(machine, link.device);
              else await revokePairedDevice(machine, link.device);
              onDevicesChanged?.();
            }}
          />
        ) : null}
      </div>
    </li>
  );
}

function PhoneInspector({
  node,
  machines,
  onRevokeDevice,
  onSetDeviceManagement,
  onCleanupPhoneDuplicates,
  onDevicesChanged,
}: {
  node: MeshPhoneNode;
  machines: readonly RemoteMachine[];
  onRevokeDevice?: (machine: RemoteMachine, device: PairedDevice) => Promise<void>;
  onSetDeviceManagement?: (
    machine: RemoteMachine,
    device: PairedDevice,
    enabled: boolean,
  ) => Promise<boolean>;
  onCleanupPhoneDuplicates?: (phone: MeshPhoneNode) => Promise<void>;
  onDevicesChanged?: () => void;
}) {
  const format = useFormat();
  const [cleaning, setCleaning] = useState(false);
  const [cleanupError, setCleanupError] = useState("");
  const machineById = new Map(machines.map((machine) => [machine.id, machine]));

  const revocableDuplicates = node.hostLinks.flatMap((link) => {
    const machine = machineById.get(link.machineId);
    if (!machine || !link.canRevoke) return [];
    return link.duplicateDevices.map((device) => ({ machine, device }));
  });
  const totalDuplicates = node.hostLinks.reduce(
    (sum, link) => sum + link.duplicateDevices.length,
    0,
  );

  const runCleanup = async () => {
    if (cleaning || revocableDuplicates.length === 0) return;
    setCleaning(true);
    setCleanupError("");
    try {
      if (onCleanupPhoneDuplicates) {
        await onCleanupPhoneDuplicates(node);
      } else {
        for (const { machine, device } of revocableDuplicates) {
          if (onRevokeDevice) await onRevokeDevice(machine, device);
          else await revokePairedDevice(machine, device);
        }
        onDevicesChanged?.();
      }
    } catch (reason) {
      setCleanupError(errorText(reason));
    } finally {
      setCleaning(false);
    }
  };

  return (
    <>
      <div className="network-inspector-inline">
        <Text size="caption" tone="muted">
          {node.hostLinks.length === 1
            ? t("Paired to 1 computer")
            : t("Paired to {p0} computers", { p0: node.hostLinks.length })}
        </Text>
        {node.lastSeenAt !== undefined ? (
          <Text size="caption" tone="muted">
            {t("Active {p0}", {
              p0: format.formatRelativeTime(node.lastSeenAt, { now: wallClockNow() }),
            })}
          </Text>
        ) : null}
      </div>

      {totalDuplicates > 0 ? (
        <Alert
          tone="warning"
          title={
            totalDuplicates === 1
              ? t("1 stale duplicate key found")
              : t("{p0} stale duplicate keys found", { p0: totalDuplicates })
          }
          action={
            revocableDuplicates.length > 0
              ? {
                  label: t("Clean up stale keys ({p0})", { p0: revocableDuplicates.length }),
                  disabled: cleaning,
                  onClick: () => void runCleanup(),
                }
              : undefined
          }
        >
          {t(
            "Re-pairing this phone left older credentials on one or more computers. Cleaning them up keeps only the most recent active key per host.",
          )}
        </Alert>
      ) : null}

      {cleanupError ? (
        <InlineError details={cleanupError}>{t("Could not remove stale keys.")}</InlineError>
      ) : null}

      <div className="network-inspector-section">
        <Text size="secondary" weight="medium" tone="primary">
          {t("Computers this phone can reach")}
        </Text>
        <Surface as="ul" padding="none" dividers="pane" className="flex flex-col">
          {node.hostLinks.map((link) => (
            <PhoneHostLinkRow
              key={`${link.machineId}:${link.device.id}`}
              link={link}
              machine={machineById.get(link.machineId)}
              onRevokeDevice={onRevokeDevice}
              onSetDeviceManagement={onSetDeviceManagement}
              onDevicesChanged={onDevicesChanged}
            />
          ))}
        </Surface>
      </div>
    </>
  );
}

function ShareInspector({
  node,
  busy,
  onStopShare,
  onStartShare,
  stoppingShareId,
  startingShareId,
}: {
  node: MeshShareNode;
  busy: boolean;
  onStopShare?: (share: MeshShareNode) => void;
  onStartShare?: (share: MeshShareNode) => void;
  stoppingShareId?: string | null;
  startingShareId?: string | null;
}) {
  const [qrOpen, setQrOpen] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const isHost = node.targetKind === "host";
  const canStart =
    !node.tunnel.canStop &&
    (node.tunnel.state === "stopped" ||
      node.tunnel.state === "error" ||
      node.tunnel.state === "interrupted") &&
    Boolean(onStartShare);

  return (
    <>
      <div className="network-inspector-inline">
        <Text size="caption" tone="secondary">
          {t("Hosted on {p0}", { p0: node.machineName })}
        </Text>
        <Text size="caption" tone="muted">
          {node.providerLabel}
        </Text>
        {!isHost && node.tunnel.localUrl ? <Code>{node.tunnel.localUrl}</Code> : null}
      </div>

      <Alert tone="warning">
        {isHost
          ? t(
              "Remote access link: anyone on the internet can reach this address, and only a paired device credential protects access. Phones use it only when public phone access is allowed.",
            )
          : t(
              "Web app link: anyone with this URL can open the app directly. bycoda puts no sign-in in front of it, so the app needs its own.",
            )}
      </Alert>

      {node.publicUrl ? (
        <div className="network-inspector-section">
          <Text size="secondary" weight="medium" tone="primary">
            {t("Public URL")}
          </Text>
          <div className="network-inspector-inline">
            <OverflowTooltip label={node.publicUrl}>
              <Text as="div" size="caption" truncate className="min-w-0 flex-1">
                <Code>{node.publicUrl}</Code>
              </Text>
            </OverflowTooltip>
            <CopyButton
              size="sm"
              label={t("Copy URL")}
              text={node.publicUrl}
              resetKeys={[node.publicUrl]}
            />
            <Button type="button" size="sm" variant="secondary" onClick={() => setQrOpen(true)}>
              {t("Show QR code")}
            </Button>
            {!isHost ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() =>
                  void openExternal(node.publicUrl!).then(
                    () => setOpenFailed(false),
                    () => setOpenFailed(true),
                  )
                }
              >
                <ExternalLink aria-hidden="true" className="icon-sm" />
                {t("Open")}
              </Button>
            ) : null}
          </div>
          {openFailed ? (
            <InlineError>{t("The browser could not be opened. Try again.")}</InlineError>
          ) : null}
        </div>
      ) : (
        <InlineMessage tone="neutral">
          {t("No public URL is active for this link right now.")}
        </InlineMessage>
      )}

      <div className="network-inspector-actions">
        {node.tunnel.canStop && onStopShare ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            tone="danger"
            loading={stoppingShareId === node.id}
            disabled={busy || node.tunnel.state === "stopping"}
            disabledReason={
              busy || node.tunnel.state === "stopping"
                ? t("Wait for the current action to finish.")
                : undefined
            }
            onClick={() => onStopShare(node)}
          >
            {t("Stop")}
          </Button>
        ) : null}
        {canStart ? (
          <Button
            type="button"
            size="sm"
            variant="primary"
            loading={startingShareId === node.id}
            disabled={busy}
            onClick={() => onStartShare?.(node)}
          >
            {t("Start")}
          </Button>
        ) : null}
      </div>
      {node.tunnel.issue ? (
        <InlineMessage tone={node.tunnel.state === "error" ? "danger" : "warning"}>
          {issueCopy(node.tunnel.issue, node.isLocal ? undefined : node.machineName)}
        </InlineMessage>
      ) : null}
      {node.tunnel.issue === "approval-required" && node.tunnel.approvalUrl ? (
        <ApprovalAction url={node.tunnel.approvalUrl} />
      ) : null}

      {qrOpen && node.publicUrl ? (
        <Modal title={t("Tunnel QR code")} size="sm" onClose={() => setQrOpen(false)}>
          <div className="network-inspector-qr">
            <div
              {...surfaceAttributes({ frame: "card", radius: "card", variant: "on-solid" }, "p-2")}
            >
              <QRCodeSVG value={node.publicUrl} size={240} marginSize={4} title={t("Tunnel URL")} />
            </div>
            <Text as="span" size="caption" wrap="anywhere">
              <Code>{node.publicUrl}</Code>
            </Text>
            {isHost ? (
              <Text as="p" size="caption" tone="muted">
                {t(
                  "This URL is for other computers. Phones can use a public tunnel only when public phone access is allowed under Public internet.",
                )}
              </Text>
            ) : null}
          </div>
        </Modal>
      ) : null}
    </>
  );
}

/**
 * Flat hairline inline inspector rendered directly beneath the mesh canvas or list view.
 * Avoids heavy box-in-box nesting by separating cleanly with a single top pane hairline.
 */
export function NetworkNodeInspector({
  node,
  machines,
  onClose,
  busy = false,
  localNetworkHint,
  localConnectScheme,
  localConnectSchemeLoading,
  localConnectSchemeError,
  onGenerateConnectScheme,
  onPairPhone,
  needsUpdate,
  connectionNotice,
  canPairAgain,
  canReconnect,
  version,
  onSyncNow,
  onReconnect,
  onPairAgain,
  onUpdateHost,
  onEditMachine,
  onRemoveMachine,
  onToggleMachineEnabled,
  onRevokeDevice,
  onSetDeviceManagement,
  onCleanupPhoneDuplicates,
  onDevicesChanged,
  onStopShare,
  onStartShare,
  stoppingShareId,
  startingShareId,
}: NetworkNodeInspectorProps) {
  useLocale();

  const Icon =
    node.kind === "computer"
      ? node.isLocal
        ? Laptop
        : Server
      : node.kind === "phone"
        ? Smartphone
        : node.targetKind === "host"
          ? Server
          : Globe;

  const title = node.kind === "share" ? node.title : node.name;
  const headerState: MeshRouteState =
    node.kind === "computer"
      ? !node.enabled || node.status === "disabled"
        ? "blocked"
        : node.isLocal || node.status === "connected" || node.status === "update"
          ? "active"
          : "offline"
      : node.kind === "phone"
        ? node.overallState
        : node.state;
  const headerStatusLabel =
    node.kind === "computer"
      ? node.isLocal
        ? t("This computer")
        : node.subtitle
      : node.kind === "phone"
        ? node.overallState === "active"
          ? t("Reachable")
          : node.overallState === "public"
            ? t("Public")
            : node.overallState === "blocked"
              ? t("Blocked")
              : t("Offline")
        : node.stateLabel;

  return (
    <Surface
      as="section"
      variant="page"
      frame="pane"
      edge="block-start"
      padding="lg"
      aria-label={t("Inspect {p0}", { p0: title })}
    >
      <div className="network-inspector-body">
        <div className="network-inspector-header">
          <div className="network-inspector-identity">
            <Icon aria-hidden="true" className="icon-md shrink-0" tone="muted" />
            <Heading size="item" level={3} truncate>
              {title}
            </Heading>
            <StatusDot {...stateDotProps(headerState)} />
            <Text size="caption" tone={headerState === "public" ? "warning" : "muted"}>
              {headerStatusLabel}
            </Text>
            {node.kind === "computer" && !node.isLocal && version ? (
              <Text size="caption" tone="muted">
                {version}
              </Text>
            ) : null}
          </div>
          <Button
            type="button"
            iconOnly
            size="sm"
            variant="ghost"
            label={t("Close inspector")}
            onClick={onClose}
          >
            <X aria-hidden="true" className="icon-sm" />
          </Button>
        </div>

        {connectionNotice ? <InlineMessage tone="warning">{connectionNotice}</InlineMessage> : null}
        {node.kind === "computer" && node.isLocal ? (
          <LocalComputerInspector
            node={node}
            busy={busy}
            localNetworkHint={localNetworkHint}
            localConnectScheme={localConnectScheme}
            localConnectSchemeLoading={localConnectSchemeLoading}
            localConnectSchemeError={localConnectSchemeError}
            onGenerateConnectScheme={onGenerateConnectScheme}
            onPairPhone={onPairPhone}
            onSyncNow={onSyncNow}
            onRemoveMachine={onRemoveMachine}
            version={version}
          />
        ) : null}

        {node.kind === "computer" && !node.isLocal ? (
          <RemoteComputerInspector
            node={node}
            busy={busy}
            needsUpdate={needsUpdate}
            canPairAgain={canPairAgain}
            canReconnect={canReconnect}
            onSyncNow={onSyncNow}
            onReconnect={onReconnect}
            onPairAgain={onPairAgain}
            onUpdateHost={onUpdateHost}
            onEditMachine={onEditMachine}
            onRemoveMachine={onRemoveMachine}
            onToggleMachineEnabled={onToggleMachineEnabled}
          />
        ) : null}

        {node.kind === "phone" ? (
          <PhoneInspector
            node={node}
            machines={machines}
            onRevokeDevice={onRevokeDevice}
            onSetDeviceManagement={onSetDeviceManagement}
            onCleanupPhoneDuplicates={onCleanupPhoneDuplicates}
            onDevicesChanged={onDevicesChanged}
          />
        ) : null}

        {node.kind === "share" ? (
          <ShareInspector
            node={node}
            busy={busy}
            onStopShare={onStopShare}
            onStartShare={onStartShare}
            stoppingShareId={stoppingShareId}
            startingShareId={startingShareId}
          />
        ) : null}
      </div>
    </Surface>
  );
}
