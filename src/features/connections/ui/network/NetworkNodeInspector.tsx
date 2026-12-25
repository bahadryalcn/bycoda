import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { openExternal } from "../../../../platform/tauri/openExternal";
import { t, useLocale } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Code } from "../../../../shared/ui/Code";
import { CopyButton } from "../../../../shared/ui/CopyButton";
import { ErrorDetails } from "../../../../shared/ui/ErrorDetails";
import { Heading } from "../../../../shared/ui/Heading";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Modal } from "../../../../shared/ui/Modal";
import { StatusDot } from "../../../../shared/ui/StatusDot";
import { Surface, surfaceAttributes } from "../../../../shared/ui/Surface";
import { Switch } from "../../../../shared/ui/Switch";
import { Text } from "../../../../shared/ui/Text";
import { ExternalLink, X } from "../../../../shared/ui/icons";
import type { DeviceAction } from "../../model/deviceStatus";
import { setMachineEnabled } from "../../model/machineEnabled";
import type {
  MeshComputerNode,
  MeshNode,
  MeshPhoneNode,
  MeshShareNode,
} from "../../model/networkMesh";
import type { RemoteMachine } from "../../model/protocol";
import { ConnectionSyncLine } from "../ConnectionSyncLine";
import { LocalHostStartButton } from "../LocalHostDownNotice";
import type { SshAddressField } from "../MachineForm";
import { MachineRoutesLine } from "../MachineRoutesLine";
import { ApprovalAction } from "../TunnelRows";
import { issueCopy } from "../tunnelCopy";
import { NodeIcon } from "./NetworkListView";
import { NODE_DOT, nodePresentation } from "./nodePresentation";

export type NetworkNodeInspectorProps = {
  node: MeshNode;
  onClose: () => void;
  /** Another action runs, so this one waits. */
  busy: boolean;
  /** Tries the computer again; resolves to why it did not work, if it did not. */
  onTryNow: (machine: RemoteMachine) => Promise<string | undefined>;
  /** The step only the owner can take: sign in, check the key, pair again, update. */
  onResolve: (machine: RemoteMachine, action: DeviceAction) => void;
  onSyncNow: (machine: RemoteMachine) => void;
  onEditMachine: (machine: RemoteMachine, field?: SshAddressField) => void;
  onRemoveMachine: (machine: RemoteMachine) => void;
  /** Leads to who has access: to one phone's row, or to the whole tab. */
  onManageAccess: (phone?: MeshPhoneNode) => void;
  onChangeShare: (share: MeshShareNode, action: "start" | "stop") => void;
  /** The shared link that is being started or stopped. */
  changingShareId?: string;
};

function StatusSentence({ node, sentence }: { node: MeshNode; sentence: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <StatusDot {...NODE_DOT[nodePresentation(node).tone]} />
      <Text as="p" size="secondary" className="min-w-0">
        {sentence}
      </Text>
    </div>
  );
}

const actionLabel = (action: DeviceAction) =>
  ({
    "try-now": t("Try now"),
    "start-host": t("Start host"),
    "sign-in": t("Sign in"),
    review: t("Review"),
    "pair-again": t("Pair again"),
    update: t("Update Host"),
  })[action];

function StatusAction({
  node,
  action,
  busy,
  onTryNow,
  onResolve,
}: { node: MeshComputerNode; action: DeviceAction } & Pick<
  NetworkNodeInspectorProps,
  "busy" | "onTryNow" | "onResolve"
>) {
  const [trying, setTrying] = useState(false);
  const [failure, setFailure] = useState<string>();
  if (action === "start-host")
    return (
      <>
        <LocalHostStartButton onError={setFailure} />
        {failure ? (
          <InlineError details={failure}>{t("Could not start the host.")}</InlineError>
        ) : null}
      </>
    );
  const tryNow = async () => {
    setTrying(true);
    setFailure(undefined);
    try {
      setFailure(await onTryNow(node.machine));
    } finally {
      setTrying(false);
    }
  };
  return (
    <>
      <Button
        size="sm"
        stableWidth
        loading={trying}
        disabled={busy}
        disabledReason={busy ? t("Wait for the current action to finish.") : undefined}
        onClick={() => (action === "try-now" ? void tryNow() : onResolve(node.machine, action))}
      >
        {actionLabel(action)}
      </Button>
      {failure && !trying ? (
        <InlineMessage tone="warning">{t("{p0} did not answer.", { p0: node.name })}</InlineMessage>
      ) : null}
    </>
  );
}

function ComputerDetails({
  node,
  busy,
  onTryNow,
  onResolve,
  onSyncNow,
  onEditMachine,
  onRemoveMachine,
  onManageAccess,
}: { node: MeshComputerNode } & Omit<NetworkNodeInspectorProps, "node">) {
  const { machine, status, away, isLocal } = node;
  return (
    <>
      <div className="flex min-w-0 flex-col gap-1">
        <StatusSentence node={node} sentence={status.sentence} />
        {status.hint || status.detail ? (
          <Text as="p" size="secondary" tone="muted">
            {status.hint}{" "}
            {status.detail ? <ErrorDetails title={status.label} detail={status.detail} /> : null}
          </Text>
        ) : null}
        {/* A silent computer is reachable from nowhere, so only what limits it stays. */}
        {node.enabled && away && (status.online || !away.works) ? (
          <Text as="p" size="secondary" tone="muted">
            {away.sentence}
          </Text>
        ) : null}
        {status.online ? (
          <ConnectionSyncLine machineId={machine.id} onSyncNow={() => onSyncNow(machine)} />
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {status.action ? (
          <StatusAction
            key={status.action}
            node={node}
            action={status.action}
            busy={busy}
            onTryNow={onTryNow}
            onResolve={onResolve}
          />
        ) : null}
        {isLocal ? (
          <Button size="sm" variant="ghost" onClick={() => onManageAccess()}>
            {t("Manage access")}
          </Button>
        ) : (
          <>
            {machine.ssh ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => onEditMachine(machine)}
              >
                {t("Edit")}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              tone="danger"
              disabled={busy}
              onClick={() => onRemoveMachine(machine)}
            >
              {t("Remove")}
            </Button>
          </>
        )}
      </div>
      {isLocal ? null : (
        <MachineRoutesLine
          machine={machine}
          connected={status.online}
          busy={busy}
          onEditAddress={(field) => onEditMachine(machine, field)}
        />
      )}
    </>
  );
}

function PhoneDetails({
  node,
  onManageAccess,
}: { node: MeshPhoneNode } & Pick<NetworkNodeInspectorProps, "onManageAccess">) {
  return (
    <>
      <StatusSentence node={node} sentence={node.status.sentence} />
      <div className="flex min-w-0 flex-col gap-1">
        <Text size="secondary" tone="muted">
          {t("It can reach")}
        </Text>
        <ul className="flex min-w-0 flex-col gap-1">
          {node.hostLinks.map((link) => (
            <li key={link.machineId} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <Text size="secondary">{link.machineName}</Text>
              <Text size="caption" tone="muted">
                {link.status.label}
              </Text>
              {link.isLocal && node.away ? (
                <Text as="p" size="caption" tone="muted" className="w-full">
                  {node.away.sentence}
                </Text>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <Button size="sm" onClick={() => onManageAccess(node)}>
          {t("Manage access")}
        </Button>
      </div>
    </>
  );
}

function ShareDetails({
  node,
  busy,
  changingShareId,
  onChangeShare,
}: { node: MeshShareNode } & Pick<
  NetworkNodeInspectorProps,
  "busy" | "changingShareId" | "onChangeShare"
>) {
  const [qrOpen, setQrOpen] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const { tunnel, publicUrl } = node;
  const isHost = node.targetKind === "host";
  const waiting = busy || tunnel.state === "stopping";
  const action = tunnel.canStop ? "stop" : node.unused ? "start" : undefined;
  return (
    <>
      <div className="flex min-w-0 flex-col gap-1">
        <StatusSentence
          node={node}
          sentence={
            !node.live
              ? t("Nobody can open this link now.")
              : isHost
                ? t("Anyone can reach this address, but only your paired devices get in.")
                : t(
                    "Anyone with this link can open the app. bycoda puts no sign-in in front of it.",
                  )
          }
        />
        <Text as="p" size="secondary" tone="muted">
          {t("Shared from {p0}", { p0: node.machineName })}
        </Text>
        {publicUrl ? (
          <Text as="p" size="caption" wrap="anywhere">
            <Code>{publicUrl}</Code>
          </Text>
        ) : null}
        {tunnel.issue ? (
          <InlineMessage tone={tunnel.state === "error" ? "danger" : "warning"}>
            {issueCopy(tunnel.issue, node.isLocal ? undefined : node.machineName)}
          </InlineMessage>
        ) : null}
        {openFailed ? (
          <InlineError>{t("The browser could not be opened. Try again.")}</InlineError>
        ) : null}
      </div>
      {tunnel.issue === "approval-required" && tunnel.approvalUrl ? (
        <ApprovalAction url={tunnel.approvalUrl} />
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {publicUrl ? (
          <>
            <CopyButton size="sm" label={t("Copy link")} text={publicUrl} resetKeys={[publicUrl]} />
            <Button size="sm" variant="ghost" onClick={() => setQrOpen(true)}>
              {t("Show QR code")}
            </Button>
            {!isHost ? (
              <Button
                size="sm"
                variant="ghost"
                startIcon={<ExternalLink aria-hidden="true" className="icon-sm" />}
                onClick={() =>
                  void openExternal(publicUrl).then(
                    () => setOpenFailed(false),
                    () => setOpenFailed(true),
                  )
                }
              >
                {t("Open")}
              </Button>
            ) : null}
          </>
        ) : null}
        {action ? (
          <Button
            size="sm"
            variant={action === "stop" ? "ghost" : "secondary"}
            tone={action === "stop" ? "danger" : undefined}
            loading={changingShareId === node.id}
            disabled={waiting}
            disabledReason={waiting ? t("Wait for the current action to finish.") : undefined}
            onClick={() => onChangeShare(node, action)}
          >
            {action === "stop" ? t("Stop") : t("Start")}
          </Button>
        ) : null}
      </div>
      {qrOpen && publicUrl ? (
        <Modal title={t("Tunnel QR code")} size="sm" onClose={() => setQrOpen(false)}>
          <div className="flex flex-col items-center gap-4 text-center">
            <div
              {...surfaceAttributes({ frame: "card", radius: "card", variant: "on-solid" }, "p-2")}
            >
              <QRCodeSVG value={publicUrl} size={240} marginSize={4} title={t("Tunnel URL")} />
            </div>
            <Text as="span" size="caption" wrap="anywhere">
              <Code>{publicUrl}</Code>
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

/** The selected device under the map: how it is, and at most one thing to press about it. */
export function NetworkNodeInspector({ node, onClose, ...props }: NetworkNodeInspectorProps) {
  useLocale();
  const { title } = nodePresentation(node);
  return (
    <Surface
      as="section"
      variant="page"
      frame="pane"
      edge="block-start"
      padding="lg"
      aria-label={t("Details of {p0}", { p0: title })}
    >
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <NodeIcon node={node} />
          <Heading size="item" level={3} truncate className="min-w-0 flex-1">
            {title}
          </Heading>
          {node.kind === "computer" && !node.isLocal ? (
            <Switch
              label={t("Use this computer")}
              labelPosition="start"
              checked={node.enabled}
              disabled={props.busy}
              onCheckedChange={(on) => setMachineEnabled(node.machine.environmentId, on)}
            />
          ) : null}
          <Button iconOnly size="sm" variant="ghost" label={t("Close details")} onClick={onClose}>
            <X aria-hidden="true" className="icon-sm" />
          </Button>
        </div>
        {node.kind === "computer" ? (
          <ComputerDetails node={node} onClose={onClose} {...props} />
        ) : node.kind === "phone" ? (
          <PhoneDetails node={node} onManageAccess={props.onManageAccess} />
        ) : (
          <ShareDetails
            node={node}
            busy={props.busy}
            changingShareId={props.changingShareId}
            onChangeShare={props.onChangeShare}
          />
        )}
      </div>
    </Surface>
  );
}
