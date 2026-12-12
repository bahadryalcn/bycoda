import { t, useLocale } from "../../../../shared/i18n";
import { ActionHost } from "../../../../shared/ui/ActionHost";
import { Button } from "../../../../shared/ui/Button";
import { Code } from "../../../../shared/ui/Code";
import { CopyButton } from "../../../../shared/ui/CopyButton";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { StatusDot, type StatusDotProps } from "../../../../shared/ui/StatusDot";
import { Surface } from "../../../../shared/ui/Surface";
import { Switch } from "../../../../shared/ui/Switch";
import { Text } from "../../../../shared/ui/Text";
import { Globe, Laptop, Server, Smartphone } from "../../../../shared/ui/icons";
import { setMachineEnabled } from "../../model/machineEnabled";
import type {
  MeshComputerNode,
  MeshPhoneNode,
  MeshRouteState,
  MeshShareNode,
  NetworkMeshGraph,
} from "../../model/networkMesh";
import type { RemoteMachine } from "../../model/protocol";
import "./network-view.css";

export type NetworkListViewProps = {
  graph: NetworkMeshGraph;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
  busy?: boolean;
  /** Optional custom toggle handler; defaults to `setMachineEnabled`. */
  onToggleMachineEnabled?: (machine: RemoteMachine, enabled: boolean) => void;
  /** Quick action on the local computer row to open phone pairing. */
  onPairPhone?: (machine: RemoteMachine) => void;
  /** Optional one-click duplicate cleanup directly from a phone row. */
  onCleanupPhoneDuplicates?: (phone: MeshPhoneNode) => void;
  /** Optional stop action directly from a public share row. */
  onStopShare?: (share: MeshShareNode) => void;
  /** ID of a share currently stopping, for pending button feedback. */
  stoppingShareId?: string | null;
  /** Whether a search filter is active (affects empty state copy). */
  filtered?: boolean;
  onResetFilter?: () => void;
};

function routeDotProps(state: MeshRouteState): Pick<StatusDotProps, "tone" | "hollow"> {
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

function computerStatus(node: MeshComputerNode): { state: MeshRouteState; label: string } {
  if (!node.enabled || node.status === "disabled") {
    return { state: "blocked", label: t("Off") };
  }
  if (node.isLocal) {
    return {
      state: "active",
      label: node.name === t("This computer") ? t("Local Host") : t("This computer"),
    };
  }
  if (node.status === "connected") return { state: "active", label: t("Connected") };
  if (node.status === "update") return { state: "active", label: t("Update available") };
  if (node.status === "connecting") return { state: "standby", label: t("Connecting") };
  if (node.status === "reconnecting") return { state: "offline", label: t("Reconnecting") };
  return { state: "offline", label: t("Offline") };
}

function routeSummary(labels: readonly string[]): string {
  return [...new Set(labels)].join(" · ");
}

/**
 * Flat hairline list view of every Computer, deduplicated Phone, and Public Share in the
 * network mesh. Selecting any row opens it in the inline inspector below.
 */
export function NetworkListView({
  graph,
  selectedNodeId,
  onSelectNode,
  busy = false,
  onToggleMachineEnabled,
  onPairPhone,
  onCleanupPhoneDuplicates,
  onStopShare,
  stoppingShareId,
  filtered = false,
  onResetFilter,
}: NetworkListViewProps) {
  useLocale();
  const { computers, phones, shares } = graph;
  const total = computers.length + phones.length + shares.length;

  if (total === 0) {
    return filtered ? (
      <EmptyState
        size="inline"
        kind="filtered"
        description={t("No matches")}
        onReset={onResetFilter}
      />
    ) : (
      <EmptyState
        context="panel"
        kind="empty"
        illustration={false}
        title={t("No connections yet")}
        description={t("Add a computer, pair a phone, or share a link to build your network.")}
      />
    );
  }

  const toggleSelect = (id: string) => onSelectNode(selectedNodeId === id ? null : id);

  return (
    <div className="network-list">
      {computers.length > 0 ? (
        <section className="network-list-section" aria-label={t("Computers")}>
          <SectionLabel as="h3" count={computers.length}>
            {t("Computers")}
          </SectionLabel>
          <Surface variant="card" padding="none" dividers="card">
            {computers.map((node) => {
              const Icon = node.isLocal ? Laptop : Server;
              const status = computerStatus(node);
              const routes = routeSummary(node.routes.map((route) => route.label));
              const isSelected = selectedNodeId === node.id;
              return (
                <ActionHost
                  key={node.id}
                  as="div"
                  variant="row"
                  selected={isSelected}
                  padding={{ end: "xl" }}
                  className="network-list-row"
                >
                  <Button
                    type="button"
                    variant="item"
                    controlHeight="content"
                    padding={{ inline: "lg", block: "md" }}
                    data-action-primary=""
                    aria-pressed={isSelected}
                    className="network-list-primary"
                    onClick={() => toggleSelect(node.id)}
                  >
                    <span className="network-list-primary-inner">
                      <Icon aria-hidden="true" className="icon-md shrink-0" tone="muted" />
                      <span className="network-list-body">
                        <span className="network-list-heading">
                          <Text size="secondary" weight="medium" tone="primary" truncate>
                            {node.name}
                          </Text>
                          <StatusDot {...routeDotProps(status.state)} />
                          <Text
                            size="caption"
                            tone={status.state === "active" ? "secondary" : "muted"}
                          >
                            {status.label}
                          </Text>
                        </span>
                        <span className="network-list-meta">
                          {routes ? (
                            <Text size="caption" tone="muted">
                              {routes}
                            </Text>
                          ) : null}
                          {node.pairedCount > 0 ? (
                            <Text size="caption" tone="muted">
                              {node.pairedCount === 1
                                ? t("1 paired device")
                                : t("{p0} paired devices", { p0: node.pairedCount })}
                            </Text>
                          ) : null}
                          {node.shareCount > 0 ? (
                            <Text size="caption" tone="muted">
                              {node.shareCount === 1
                                ? t("1 share")
                                : t("{p0} shares", { p0: node.shareCount })}
                            </Text>
                          ) : null}
                        </span>
                      </span>
                    </span>
                  </Button>
                  <div className="network-list-action">
                    {node.isLocal ? (
                      onPairPhone ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => onPairPhone(node.machine)}
                        >
                          {t("Pair phone")}
                        </Button>
                      ) : null
                    ) : (
                      <Switch
                        aria-label={t("Use {p0}", { p0: node.name })}
                        checked={node.enabled}
                        disabled={busy}
                        onCheckedChange={(on) => {
                          if (onToggleMachineEnabled) onToggleMachineEnabled(node.machine, on);
                          else setMachineEnabled(node.machine.environmentId, on);
                        }}
                      />
                    )}
                  </div>
                </ActionHost>
              );
            })}
          </Surface>
        </section>
      ) : null}

      {phones.length > 0 ? (
        <section className="network-list-section" aria-label={t("Phones")}>
          <SectionLabel as="h3" count={phones.length}>
            {t("Phones")}
          </SectionLabel>
          <Surface variant="card" padding="none" dividers="card">
            {phones.map((phone) => {
              const isSelected = selectedNodeId === phone.id;
              const hostNames = phone.hostLinks.map((link) => link.machineName).join(" · ");
              const routeLabels = routeSummary(
                phone.hostLinks.flatMap((link) =>
                  link.routes.map((route) =>
                    route.state === "active" || route.state === "public"
                      ? `${route.label} (${route.stateLabel})`
                      : route.label,
                  ),
                ),
              );
              const duplicateCount = phone.hostLinks.reduce(
                (sum, link) => sum + link.duplicateDevices.length,
                0,
              );
              const canCleanDuplicates =
                duplicateCount > 0 &&
                phone.hostLinks.some((link) => link.canRevoke && link.duplicateDevices.length > 0);

              return (
                <ActionHost
                  key={phone.id}
                  as="div"
                  variant="row"
                  selected={isSelected}
                  padding={{ end: "xl" }}
                  className="network-list-row"
                >
                  <Button
                    type="button"
                    variant="item"
                    controlHeight="content"
                    padding={{ inline: "lg", block: "md" }}
                    data-action-primary=""
                    aria-pressed={isSelected}
                    className="network-list-primary"
                    onClick={() => toggleSelect(phone.id)}
                  >
                    <span className="network-list-primary-inner">
                      <Smartphone aria-hidden="true" className="icon-md shrink-0" tone="muted" />
                      <span className="network-list-body">
                        <span className="network-list-heading">
                          <Text size="secondary" weight="medium" tone="primary" truncate>
                            {phone.name}
                          </Text>
                          <StatusDot {...routeDotProps(phone.overallState)} />
                        </span>
                        <span className="network-list-meta">
                          <Text size="caption" tone="secondary" truncate>
                            {hostNames}
                          </Text>
                          {routeLabels ? (
                            <Text size="caption" tone="muted" truncate>
                              {routeLabels}
                            </Text>
                          ) : null}
                          {duplicateCount > 0 ? (
                            <Text size="caption" tone="warning">
                              {duplicateCount === 1
                                ? t("1 stale key")
                                : t("{p0} stale keys", { p0: duplicateCount })}
                            </Text>
                          ) : null}
                        </span>
                      </span>
                    </span>
                  </Button>
                  <div className="network-list-action">
                    {canCleanDuplicates && onCleanupPhoneDuplicates ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        tone="warning"
                        disabled={busy}
                        onClick={() => onCleanupPhoneDuplicates(phone)}
                      >
                        {t("Clean up ({p0})", { p0: duplicateCount })}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => toggleSelect(phone.id)}
                      >
                        {isSelected ? t("Hide") : t("Manage")}
                      </Button>
                    )}
                  </div>
                </ActionHost>
              );
            })}
          </Surface>
        </section>
      ) : null}

      {shares.length > 0 ? (
        <section className="network-list-section" aria-label={t("Public shares")}>
          <SectionLabel as="h3" count={shares.length}>
            {t("Public shares")}
          </SectionLabel>
          <Surface variant="card" padding="none" dividers="card">
            {shares.map((share) => {
              const isSelected = selectedNodeId === share.id;
              const Icon = share.targetKind === "host" ? Server : Globe;
              return (
                <ActionHost
                  key={share.id}
                  as="div"
                  variant="row"
                  selected={isSelected}
                  padding={{ end: "xl" }}
                  className="network-list-row"
                >
                  <Button
                    type="button"
                    variant="item"
                    controlHeight="content"
                    padding={{ inline: "lg", block: "md" }}
                    data-action-primary=""
                    aria-pressed={isSelected}
                    className="network-list-primary"
                    onClick={() => toggleSelect(share.id)}
                  >
                    <span className="network-list-primary-inner">
                      <Icon aria-hidden="true" className="icon-md shrink-0" tone="muted" />
                      <span className="network-list-body">
                        <span className="network-list-heading">
                          <Text size="secondary" weight="medium" tone="primary" truncate>
                            {share.title}
                          </Text>
                          {share.targetKind === "dev-server" && share.tunnel.localUrl ? (
                            <Code>{share.tunnel.localUrl}</Code>
                          ) : null}
                          <StatusDot {...routeDotProps(share.state)} />
                          <Text
                            size="caption"
                            tone={share.state === "public" ? "warning" : "muted"}
                          >
                            {share.stateLabel}
                          </Text>
                        </span>
                        <span className="network-list-meta">
                          <Text size="caption" tone="secondary">
                            {share.machineName}
                          </Text>
                          <Text size="caption" tone="muted">
                            {share.providerLabel}
                          </Text>
                          {share.publicUrl ? (
                            <Text size="caption" tone="muted" truncate>
                              {share.publicUrl}
                            </Text>
                          ) : null}
                        </span>
                      </span>
                    </span>
                  </Button>
                  <div className="network-list-action">
                    {share.tunnel.canStop && onStopShare ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        loading={stoppingShareId === share.id}
                        disabled={busy || share.tunnel.state === "stopping"}
                        disabledReason={
                          busy || share.tunnel.state === "stopping"
                            ? t("Wait for the current action to finish.")
                            : undefined
                        }
                        onClick={() => onStopShare(share)}
                      >
                        {t("Stop")}
                      </Button>
                    ) : share.publicUrl ? (
                      <CopyButton iconOnly size="xs" label={t("Copy URL")} text={share.publicUrl} />
                    ) : null}
                  </div>
                </ActionHost>
              );
            })}
          </Surface>
        </section>
      ) : null}
    </div>
  );
}
