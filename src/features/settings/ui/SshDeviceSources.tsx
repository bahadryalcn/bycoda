import { useState } from "react";
import { errorText } from "../../../shared/lib/errors";
import { t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { DropdownMenu, type DropdownMenuItem } from "../../../shared/ui/DropdownMenu";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { AndroidIcon, Apple, MoreHorizontal, Server } from "../../../shared/ui/icons";
import { InlineError } from "../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { RadioGroup } from "../../../shared/ui/RadioGroup";
import { Text } from "../../../shared/ui/Text";
import { toast } from "../../../shared/ui/ToastRegion";
import { Row } from "../../../shared/ui/settings";
import type { ServerRecord } from "../../connections/public/serverInventory";
import { hostToolRequest } from "../../connections/public/hostFeatureClient";
import {
  connectSavedServer,
  mapSshDeviceEndpoint,
  removeSshDeviceSource,
  saveSshDeviceSource,
  sshDeviceStateText,
  sshRouteRefusalText,
  sshServerAddress,
  type SshDeviceSource,
} from "../model/sshDeviceSources";

function PlatformIcons({ platforms }: { platforms: NonNullable<SshDeviceSource["platforms"]> }) {
  return (
    <span className="flex items-center gap-1.5">
      {(["ios", "android"] as const).map((platform) => {
        const available = platforms[platform];
        const name = platform === "ios" ? t("iOS Simulator") : t("Android Emulator");
        const Icon = platform === "ios" ? Apple : AndroidIcon;
        const label = available
          ? t("{p1} available", { p1: name })
          : t("{p1} unavailable", { p1: name });
        return (
          <Icon
            key={platform}
            className="icon-sm"
            tone={available ? "primary" : "muted"}
            aria-label={label}
          />
        );
      })}
    </span>
  );
}

/** One saved SSH device source: badge, address, state or error, platform icons and its actions. */
export function SshDeviceSourceRow({
  source,
  server,
  problem,
  onChanged,
}: {
  source: SshDeviceSource;
  server: ServerRecord | undefined;
  /** Why this computer could not send the saved server, if it could not. */
  problem?: string;
  onChanged: () => void;
}) {
  const [menu, setMenu] = useState<HTMLElement>();
  const [busy, setBusy] = useState(false);
  const menuItems: DropdownMenuItem[] = [
    { kind: "item", id: "test", label: t("Test connection") },
    { kind: "item", id: "reconnect", label: t("Reconnect") },
    { kind: "sep" },
    { kind: "item", id: "remove", label: t("Remove"), danger: true },
  ];
  const address = server ? sshServerAddress(server) : "";
  const stateText = problem ?? sshDeviceStateText(source);
  const run = async (action: () => Promise<void>, failure = t("Connection failed")) => {
    setBusy(true);
    try {
      await action();
    } catch (reason) {
      toast.show({ title: failure, tone: "danger", detail: errorText(reason) });
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const test = () =>
    run(async () => {
      await hostToolRequest(
        "",
        "device.host",
        "devices.status",
        {},
        { kind: "deviceSource", sourceId: source.id },
      );
      toast.show({ title: t("Connected"), tone: "success" });
    });
  const reconnect = () =>
    run(async () => {
      if (!server) throw new Error(t("The saved server was removed. Remove this source too."));
      const result = await connectSavedServer(source, [server]);
      if (result.problem) throw new Error(result.problem);
    });
  const remove = () =>
    run(() => removeSshDeviceSource(source.id), t("Could not remove this source."));
  return (
    <Row
      label={
        <span className="flex min-w-0 items-center gap-2">
          <Text size="inherit" tone="inherit" leading="inherit" truncate>
            {source.name}
          </Text>
          <Server className="icon-sm" tone="muted" aria-label={t("SSH devices")} />
        </span>
      }
      description={[address, stateText].filter(Boolean).join(" · ")}
      descriptionVisible
    >
      <span className="flex items-center gap-2">
        {source.state === "connected" && source.platforms ? (
          <PlatformIcons platforms={source.platforms} />
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          label={t("Actions for {p0}", { p0: source.name })}
          tooltip={t("Source actions")}
          aria-haspopup="menu"
          aria-expanded={!!menu}
          loading={busy || source.state === "connecting"}
          onClick={(event) => {
            const anchor = event.currentTarget;
            setMenu((current) => (current ? undefined : anchor));
          }}
        >
          <MoreHorizontal className="icon-md" strokeWidth={1.5} aria-hidden />
        </Button>
        {menu ? (
          <DropdownMenu
            anchor={menu}
            align="end"
            label={t("Source actions")}
            items={menuItems}
            onClose={() => setMenu(undefined)}
            onPick={(id) => {
              setMenu(undefined);
              if (id === "test") void test();
              else if (id === "reconnect") void reconnect();
              else if (id === "remove") void remove();
            }}
          />
        ) : null}
      </span>
    </Row>
  );
}

/** Choose one saved SSH server to add as a device source; unsupported routes say why they cannot. */
export function SshDeviceSourceDialog({
  servers,
  taken,
  full,
  onAdded,
  onClose,
}: {
  servers: readonly ServerRecord[];
  /** Server IDs that already back a source. */
  taken: ReadonlySet<string>;
  full: boolean;
  onAdded: () => void;
  onClose: () => void;
}) {
  const [choice, setChoice] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const candidates = servers.filter((server) => server.kind === "ssh" && !taken.has(server.id));
  const option = (server: ServerRecord) => {
    const mapped = mapSshDeviceEndpoint(server);
    return {
      value: server.id,
      label: server.name,
      description: mapped.ok
        ? sshServerAddress(server)
        : `${sshServerAddress(server)} · ${sshRouteRefusalText(mapped.refusal)}`,
      disabled: !mapped.ok,
    };
  };
  const selected = candidates.find((server) => server.id === choice);
  const add = async () => {
    if (!selected) return;
    setSaving(true);
    setError(undefined);
    try {
      await saveSshDeviceSource(selected.id, selected.name);
      onAdded();
      onClose();
    } catch (reason) {
      setError(errorText(reason));
      setSaving(false);
    }
  };
  return (
    <Modal
      title={t("SSH server without Bycoda Host")}
      size="sm"
      onClose={onClose}
      closeDisabled={saving}
      footer={
        <ModalActions>
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={!selected || full}
            disabledReason={full ? t("Remove a source to add another.") : t("Choose a server.")}
            onClick={() => void add()}
          >
            {t("Add source")}
          </Button>
        </ModalActions>
      }
    >
      <div className="grid gap-3">
        {candidates.length === 0 ? (
          <EmptyState
            size="inline"
            description={t("No saved SSH server is left to add. Save one in Servers first.")}
          />
        ) : (
          <RadioGroup
            label={t("Saved SSH server")}
            variant="list"
            value={choice}
            onValueChange={setChoice}
            options={candidates.map(option)}
          />
        )}
        {error ? (
          <InlineError details={error}>{t("Could not add this source.")}</InlineError>
        ) : null}
      </div>
    </Modal>
  );
}
