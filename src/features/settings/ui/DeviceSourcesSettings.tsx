import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { errorText } from "../../../shared/lib/errors";
import { useT } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { Text } from "../../../shared/ui/Text";
import { Button } from "../../../shared/ui/Button";
import { DropdownMenu, type DropdownMenuItem } from "../../../shared/ui/DropdownMenu";
import { AndroidIcon, Apple, MoreHorizontal, Plus, RefreshCw } from "../../../shared/ui/icons";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { toast } from "../../../shared/ui/ToastRegion";
import { Group, Row, SettingsFeedback, Toggle } from "../../../shared/ui/settings";
import { useStoredPreferenceState } from "../../../shared/hooks/useStoredPreferenceState";
import type { DeviceHostStatus } from "../../../shared/model/host-contracts/native-devices";
import type { RemoteMachine } from "../../connections";
import { requestMachineEdit } from "../../connections/public/connections";
import { hostToolRequest, listHostToolMachines } from "../../connections/public/hostFeatureClient";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import { toolPreferences } from "../../host-tools/public/toolPreferences";
import { loadHostAgentDevices, saveHostAgentDevices } from "../model/hostAgentDevices";
import { openSettingsSection } from "../model/settingsLink";
import { SSH_DEVICE_SOURCE_LIMIT } from "../model/sshDeviceSources";
import { useSshDeviceSources } from "../hooks/useSshDeviceSources";
import { SshDeviceSourceDialog, SshDeviceSourceRow } from "./SshDeviceSources";

type SourceStatus =
  | { state: "loading" }
  | { state: "ready"; status: DeviceHostStatus }
  | { state: "error"; message: string };

const LOCAL_SOURCE = "local";
let lastAgentDevicesEnabled: boolean | undefined;
let lastDeviceMachines: RemoteMachine[] | undefined;
let lastDeviceStatuses: Record<string, SourceStatus> = {};
const sourceCheckSeq = new Map<string, number>();

function sourceStatus(source: string) {
  return hostToolRequest<DeviceHostStatus>(
    "",
    "device.host",
    "devices.status",
    {},
    source === LOCAL_SOURCE ? { kind: "local" } : { kind: "machine", machineId: source },
  );
}

/** This computer's Host switch for agent device tools; the Host refuses them while off. */
export function AgentDevicesRow({ description }: { description: string }) {
  const t = useT();
  const [enabled, setEnabled] = useState(() => lastAgentDevicesEnabled);
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState<
    { kind: "read"; detail: string } | { kind: "save"; detail: string; desired: boolean }
  >();
  const desktop = isTauri();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sync the mounted switch with the local Host setting and discard late replies when it closes.
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    setError(undefined);
    loadHostAgentDevices().then(
      (value) => {
        if (active) {
          lastAgentDevicesEnabled = value;
          setEnabled(value);
          setConfirmed(true);
        }
      },
      (reason: unknown) => {
        if (!active) return;
        // A failed read must not keep showing the last value as if it were current.
        lastAgentDevicesEnabled = undefined;
        setEnabled(undefined);
        setError({ kind: "read", detail: errorText(reason) });
      },
    );
    return () => {
      active = false;
    };
  }, [desktop, reload]);
  const onChange = (next: boolean) => {
    setSaving(true);
    setError(undefined);
    saveHostAgentDevices(next)
      .then(
        (value) => {
          lastAgentDevicesEnabled = value;
          setEnabled(value);
        },
        (reason: unknown) => setError({ kind: "save", detail: errorText(reason), desired: next }),
      )
      .finally(() => setSaving(false));
  };
  return (
    <Row
      id="device-agent-access"
      label={t("Agents can use devices")}
      description={description}
      feedback={
        error ? (
          <SettingsFeedback
            state="error"
            details={error.detail}
            action={
              error.kind === "read"
                ? { label: t("Retry"), onClick: () => setReload((value) => value + 1) }
                : { label: t("Retry"), onClick: () => onChange(error.desired) }
            }
          >
            {error.kind === "read"
              ? t("Could not check agent access to devices.")
              : t("Could not save changes")}
          </SettingsFeedback>
        ) : desktop && !confirmed ? (
          <SettingsFeedback state="loading">
            {t("Checking agent access to devices…")}
          </SettingsFeedback>
        ) : undefined
      }
    >
      {saving ? (
        <LoadingText as="span" size="caption" tone="secondary">
          {t("Saving…")}
        </LoadingText>
      ) : null}
      <Toggle
        label={t("Agents can use devices")}
        on={enabled === true}
        disabled={!confirmed || saving}
        onChange={onChange}
      />
    </Row>
  );
}

function PlatformIcons({ status }: { status: SourceStatus }) {
  const t = useT();
  if (status.state === "error") return null;
  const platforms = status.state === "ready" ? status.status.platforms : [];
  return (
    <span className="flex items-center gap-1.5" aria-busy={status.state === "loading"}>
      {(["ios", "android"] as const).map((platform) => {
        const entry = platforms.find((item) => item.platform === platform);
        const name = platform === "ios" ? t("iOS Simulator") : t("Android Emulator");
        const Icon = platform === "ios" ? Apple : AndroidIcon;
        const label = !entry
          ? name
          : entry.available
            ? t("{p1} available", { p1: name })
            : t("{p1} unavailable", { p1: name });
        return (
          <Tooltip key={platform} label={label} details={entry?.reason ? [entry.reason] : []}>
            <Icon
              className="icon-sm"
              tone={entry?.available ? "primary" : "muted"}
              aria-label={label}
            />
          </Tooltip>
        );
      })}
    </span>
  );
}

/** Where the Devices panel finds simulators: this computer and each saved bycoda machine. */
export function DeviceSourcesGroup() {
  const t = useT();
  const [machines, setMachines] = useState(() => lastDeviceMachines);
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const [statuses, setStatuses] = useState(() => lastDeviceStatuses);
  const [menu, setMenu] = useState<{ source: string; anchor: HTMLElement }>();
  const ssh = useSshDeviceSources();
  const [addMenu, setAddMenu] = useState<HTMLElement>();
  const [addingSsh, setAddingSsh] = useState(false);
  const [hidden] = useStoredPreferenceState(
    toolPreferences.deviceHiddenMachines.load,
    toolPreferences.deviceHiddenMachines.subscribe,
  );

  const check = (source: string, announce = false, isCurrent = () => true) => {
    const seq = (sourceCheckSeq.get(source) ?? 0) + 1;
    sourceCheckSeq.set(source, seq);
    const cached = lastDeviceStatuses[source];
    if (announce || !cached || cached.state === "error")
      setStatuses((current) => ({ ...current, [source]: { state: "loading" } }));
    const isLatest = () => isCurrent() && sourceCheckSeq.get(source) === seq;
    const publish = (status: SourceStatus) => {
      if (!isLatest()) return;
      lastDeviceStatuses = { ...lastDeviceStatuses, [source]: status };
      setStatuses((current) => ({ ...current, [source]: status }));
    };
    return sourceStatus(source).then(
      (status) => {
        if (!isLatest()) return;
        publish({ state: "ready", status });
        if (announce) toast.show({ title: t("Connected"), tone: "success" });
      },
      (reason: unknown) => {
        if (!isLatest()) return;
        const message = errorText(reason);
        publish({ state: "error", message });
      },
    );
  };

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Load saved machines and each source's device status while this section is mounted.
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let unsubscribe: (() => void) | undefined;
    setLoadError("");
    listHostToolMachines().then(
      (values) => {
        if (!active) return;
        const remote = values.filter(
          (machine) => !machine.localHost && !isLocalSyncMachine(machine),
        );
        lastDeviceMachines = remote;
        const sources = [LOCAL_SOURCE, ...remote.map((machine) => machine.id)];
        lastDeviceStatuses = Object.fromEntries(
          Object.entries(lastDeviceStatuses).filter(([source]) => sources.includes(source)),
        );
        setMachines(remote);
        let hiddenNow = toolPreferences.deviceHiddenMachines.load();
        for (const source of sources) {
          if (source === LOCAL_SOURCE || !hiddenNow.includes(source)) {
            void check(source, false, () => active);
          }
        }
        // A reset or a change in another window can restore several sources at once.
        unsubscribe = toolPreferences.deviceHiddenMachines.subscribe(() => {
          const previous = hiddenNow;
          hiddenNow = toolPreferences.deviceHiddenMachines.load();
          for (const { id } of remote) {
            if (previous.includes(id) && !hiddenNow.includes(id))
              void check(id, false, () => active);
          }
        });
      },
      (reason: unknown) => {
        if (active) setLoadError(errorText(reason));
      },
    );
    return () => {
      active = false;
      unsubscribe?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `check` only writes state; reload drives refreshes.
  }, [reload]);

  const desktop = isTauri();
  const setHidden = (machineId: string, hide: boolean) => {
    const next = hide
      ? [...new Set([...hidden, machineId])]
      : hidden.filter((id) => id !== machineId);
    try {
      toolPreferences.deviceHiddenMachines.save(next);
    } catch {
      toast.show({ title: t("Could not save changes"), tone: "danger" });
    }
  };

  const menuItems = (source: string): DropdownMenuItem[] => {
    const items: DropdownMenuItem[] = [{ kind: "item", id: "test", label: t("Test connection") }];
    if (source === LOCAL_SOURCE) return items;
    return [
      ...items,
      { kind: "sep" },
      hidden.includes(source)
        ? { kind: "item", id: "restore", label: t("Show in Devices") }
        : {
            kind: "item",
            id: "remove",
            label: t("Remove from Devices"),
            danger: true,
          },
    ];
  };

  const renderRow = (source: string, machine?: RemoteMachine) => {
    const status = statuses[source] ?? { state: "loading" };
    const removed = !!machine && hidden.includes(machine.id);
    const name = machine?.name ?? t("This computer");
    const description = removed
      ? t("Removed from the Devices panel.")
      : machine
        ? (machine.ssh?.target ?? machine.endpoint)
        : t("Simulators and emulators installed on this computer.");
    return (
      <Row
        key={source}
        label={
          <span className="flex min-w-0 items-center gap-2">
            <Text size="inherit" tone="inherit" leading="inherit" truncate>
              {name}
            </Text>
            {machine ? (
              <Badge size="xs" className="shrink-0">
                {machine.ssh ? "SSH" : t("Host")}
              </Badge>
            ) : null}
          </span>
        }
        description={description}
        descriptionVisible
        feedback={
          !removed && status.state === "error" ? (
            <SettingsFeedback
              state="error"
              details={status.message}
              action={{ label: t("Retry"), onClick: () => void check(source, false) }}
            >
              {t("Could not reach this device source.")}
            </SettingsFeedback>
          ) : undefined
        }
      >
        <span className="flex items-center gap-2">
          {removed ? null : <PlatformIcons status={status} />}
          {machine?.ssh ? (
            <Button size="sm" variant="secondary" onClick={() => requestMachineEdit(machine.id)}>
              {t("Edit")}
            </Button>
          ) : null}
          {source === LOCAL_SOURCE && status.state === "error" ? null : source === LOCAL_SOURCE ? (
            // This computer has one action, so the button runs it instead of opening a one-entry menu.
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              label={t("Test connection")}
              loading={status.state === "loading" && statuses[source] !== undefined}
              onClick={() => void check(source, true)}
            >
              <RefreshCw className="icon-sm" strokeWidth={1.5} aria-hidden />
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              label={t("Actions for {p0}", { p0: name })}
              tooltip={t("Source actions")}
              aria-haspopup="menu"
              aria-expanded={menu?.source === source}
              loading={status.state === "loading" && statuses[source] !== undefined}
              onClick={(event) => {
                const anchor = event.currentTarget;
                setMenu((current) => (current?.source === source ? undefined : { source, anchor }));
              }}
            >
              <MoreHorizontal className="icon-md" strokeWidth={1.5} aria-hidden />
            </Button>
          )}
        </span>
      </Row>
    );
  };

  return (
    <Group
      id="device-sources"
      title={t("Device sources")}
      layout="full"
      description={t(
        "The Devices panel can use simulators on this computer and on saved computers running bycoda Host.",
      )}
      action={
        <Button
          size="sm"
          aria-haspopup={ssh.supported ? "menu" : undefined}
          onClick={(event) => {
            // Only a Host with SSH device sources has a second kind of source to choose from.
            if (!ssh.supported) openSettingsSection("connections");
            else {
              const anchor = event.currentTarget;
              setAddMenu((current) => (current ? undefined : anchor));
            }
          }}
        >
          <Plus className="icon-sm" strokeWidth={1.5} aria-hidden />
          {t("Add source")}
        </Button>
      }
      feedback={
        !desktop ? (
          <SettingsFeedback state="empty">
            {t("Device sources are managed in the desktop app.")}
          </SettingsFeedback>
        ) : loadError ? (
          <SettingsFeedback
            state="error"
            details={loadError}
            action={{
              label: t("Retry"),
              onClick: () => setReload((value) => value + 1),
            }}
          >
            {t("Could not load saved computers.")}
          </SettingsFeedback>
        ) : ssh.error ? (
          <SettingsFeedback
            state="error"
            details={ssh.error}
            action={{ label: t("Retry"), onClick: ssh.refresh }}
          >
            {t("Could not load SSH device sources.")}
          </SettingsFeedback>
        ) : !machines ? (
          <SettingsFeedback state="loading">{t("Loading device sources…")}</SettingsFeedback>
        ) : undefined
      }
    >
      {desktop ? renderRow(LOCAL_SOURCE) : null}
      {machines?.map((machine) => renderRow(machine.id, machine))}
      {ssh.sources.map((source) => (
        <SshDeviceSourceRow
          key={source.id}
          source={source}
          server={ssh.servers.find((server) => server.id === source.serverId)}
          problem={ssh.problems[source.id]}
          onChanged={ssh.refresh}
        />
      ))}
      {addMenu ? (
        <DropdownMenu
          anchor={addMenu}
          align="end"
          label={t("Add source")}
          items={[
            { kind: "item", id: "host", label: t("Computer running bycoda Host") },
            { kind: "item", id: "ssh", label: t("SSH server without Bycoda Host") },
          ]}
          onClose={() => setAddMenu(undefined)}
          onPick={(id) => {
            setAddMenu(undefined);
            if (id === "host") openSettingsSection("connections");
            else setAddingSsh(true);
          }}
        />
      ) : null}
      {addingSsh ? (
        <SshDeviceSourceDialog
          servers={ssh.servers}
          taken={new Set(ssh.sources.map((source) => source.serverId))}
          full={ssh.sources.length >= SSH_DEVICE_SOURCE_LIMIT}
          onAdded={ssh.refresh}
          onClose={() => setAddingSsh(false)}
        />
      ) : null}
      {menu ? (
        <DropdownMenu
          anchor={menu.anchor}
          align="end"
          label={t("Source actions")}
          items={menuItems(menu.source)}
          onClose={() => setMenu(undefined)}
          onPick={(id) => {
            const { source } = menu;
            setMenu(undefined);
            if (id === "test") void check(source, true);
            else if (id === "remove") setHidden(source, true);
            else if (id === "restore") setHidden(source, false);
          }}
        />
      ) : null}
    </Group>
  );
}
