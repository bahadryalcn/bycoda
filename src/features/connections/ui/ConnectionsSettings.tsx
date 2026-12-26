import { invoke } from "@tauri-apps/api/core";
import { useContext, useEffect, useRef, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { observeResize } from "../../../shared/lib/observeResize";
import { wallClockNow } from "../../../shared/lib/time/wallClock";
import { confirmInApp } from "../../../shared/model/appConfirm";
import { Alert } from "../../../shared/ui/Alert";
import { Button } from "../../../shared/ui/Button";
import { Divider } from "../../../shared/ui/Divider";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Modal } from "../../../shared/ui/Modal";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { Surface } from "../../../shared/ui/Surface";
import { Tab, TabList, TabPanel, Tabs } from "../../../shared/ui/Tabs";
import { Text } from "../../../shared/ui/Text";
import { Plus } from "../../../shared/ui/icons";
import { RevealedSetting, settingDomId } from "../../../shared/ui/settings";
import { isSignedIn, useAccountState } from "../../account";
import { syncNow } from "../../sync/model/syncClient";
import {
  refreshRemoteMachines,
  remoteRequest,
  updateMachine,
  useRemoteMachines,
} from "../model/connections";
import { devicesSummary, type DeviceAction } from "../model/deviceStatus";
import { sshSetupSuccessNotice } from "../model/hostLifecycleMode";
import type { SshAddPlan } from "../model/machineCandidates";
import {
  draftFromMachine,
  editImpact,
  hostnameSuggestion,
  parseMachineDraft,
} from "../model/machineEdit";
import {
  buildNetworkMesh,
  type MeshNode,
  type MeshPhoneNode,
  type MeshShareNode,
} from "../model/networkMesh";
import { revokeStaleDuplicateDevices } from "../model/pairedDevices";
import type { RemoteMachine } from "../model/protocol";
import { sanitizeConnectionError } from "../model/remoteConnection";
import { notifyRemoteRecovered, recordRemoteConnection } from "../model/remoteHealth";
import { reconnectRemoteMachine } from "../model/remoteReconnect";
import { removeMachine } from "../model/removeMachine";
import { ComputerDevices, deviceSettingId } from "./ComputerDevices";
import { LocalHostUpdateNotice } from "./LocalHostUpdateNotice";
import {
  EMPTY_SSH_DRAFT,
  MachineForm,
  sshAddressTitle,
  type SshAddressField,
  type SshDraft,
} from "./MachineForm";
import { RemoteDataStatus } from "./RemoteDataStatus";
import { RemoteOutboxNotice } from "./RemoteOutboxNotice";
import { RemoveMachineDialog } from "./RemoveMachineDialog";
import { SshSetupProgress } from "./SshSetupProgress";
import { SshSetupPromptForm } from "./SshSetupPromptForm";
import { useTunnelDrafts } from "./TunnelStartForm";
import { UpdateImpact } from "./UpdateImpact";
import { NetworkAdvancedSection } from "./network/NetworkAdvancedSection";
import { NetworkListView } from "./network/NetworkListView";
import { MapLegend, NetworkMeshCanvas } from "./network/NetworkMeshCanvas";
import { NetworkNodeInspector } from "./network/NetworkNodeInspector";
import { ShareLinkDialog } from "./network/ShareLinkDialog";
import { UnifiedConnectModal, type UnifiedConnectTab } from "./network/UnifiedConnectModal";
import { useAddDeviceDraft } from "./network/useAddDeviceDraft";
import { useComputerHealth } from "./useComputerHealth";
import { useConnectionRequestInbox } from "./useConnectionRequestInbox";
import { useMachineProbes } from "./useMachineProbes";
import { useNetworkMeshData } from "./useNetworkMeshData";
import { entryKey } from "./usePairedDevices";
import { useSshSetupJob } from "./useSshSetupJob";
import "./connections-settings.css";

type PageTab = "devices" | "access";

/** The settings that search can lead to and that are on the Access tab. */
const ACCESS_SETTINGS = new Set([
  "remote-auto-reconnect",
  "connections-phone",
  "connections-sharing",
]);
const tabOf = (settingId: string | null): PageTab =>
  settingId && ACCESS_SETTINGS.has(settingId) ? "access" : "devices";

/** Below this width the map's text gets too small, so its devices are listed instead. */
const MAP_MIN_WIDTH = 620;
/** From this many devices on, finding one takes a filter. */
const FILTER_FROM = 9;
/** Relative times ("Active 5 minutes ago") are written again this often. */
const CLOCK_MS = 30_000;

export function ConnectionsSettings({ revealRequest = 0 }: { revealRequest?: number } = {}) {
  useLocale();
  const revealed = useContext(RevealedSetting);
  const [selection, setSelection] = useState(() => ({
    tab: tabOf(revealed),
    revealed,
    revealRequest,
    /** A device row on the Access tab that a phone's details led to. */
    device: undefined as string | undefined,
  }));
  const selectTab = (tab: PageTab, device?: string) =>
    setSelection({ tab, revealed, revealRequest, device });
  if (selection.revealed !== revealed || selection.revealRequest !== revealRequest) {
    selectTab(tabOf(revealed));
  }
  const { device: revealedDevice } = selection;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Moves the view and the keyboard to the device row the owner asked for, once its tab shows.
  useEffect(() => {
    if (!revealedDevice) return;
    const row = document.getElementById(settingDomId(revealedDevice));
    row?.scrollIntoView?.({ block: "center" });
    row?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }, [revealedDevice]);

  const { machines, loaded, loading, error: loadError, refresh } = useRemoteMachines();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");
  const [showUnused, setShowUnused] = useState(false);
  const [selected, setSelected] = useState<string | null>();
  const [connect, setConnect] = useState<UnifiedConnectTab>();
  const [sharing, setSharing] = useState(false);
  const addDraft = useAddDeviceDraft();
  const shareDraftFor = useTunnelDrafts();
  const account = useAccountState();
  const mesh = useNetworkMeshData(
    machines,
    true,
    isSignedIn(account) ? account.context.user.id : null,
  );
  const [changingShare, setChangingShare] = useState<string>();
  const [cleaning, setCleaning] = useState(false);
  const [editing, setEditing] = useState<RemoteMachine>();
  const [editDraft, setEditDraft] = useState<SshDraft>(EMPTY_SSH_DRAFT);
  const [addressField, setAddressField] = useState<SshAddressField>();
  const [connectionName, setConnectionName] = useState("");
  // The job Stop was pressed for; the card shows "Stopping…" until that job ends.
  const [stoppingJob, setStoppingJob] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const setActionError = (reason: unknown) => setError(sanitizeConnectionError(errorText(reason)));
  const [retryMachine, setRetryMachine] = useState<RemoteMachine>();
  const [notice, setNotice] = useState("");
  const { status, setStatus, versions } = useMachineProbes(machines, busy);
  const [updatingMachine, setUpdatingMachine] = useState<string>();
  const [removing, setRemoving] = useState<string>();
  const [revoking, setRevoking] = useState(false);
  const [removeMode, setRemoveMode] = useState<"revoke" | "local">("local");
  const submitting = useRef(false);
  // The running connection follows an edit, so its outcome is worded for one.
  const afterEdit = useRef(false);
  // The computer the running job adds, kept so a failure can offer the same values again.
  const adding = useRef<SshAddPlan | undefined>(undefined);

  /** An address that did not become a computer goes back to the dialog it was typed in. */
  const failAdd = (plan: SshAddPlan, reason: string) => {
    addDraft.failSsh(plan, reason);
    setConnect("computer");
  };
  const { jobId, job, alive, progress, attach, clearSnapshot, cancel, respond } = useSshSetupJob({
    onDone: (next) => {
      const plan = adding.current;
      const stopped = stoppingJob !== undefined;
      submitting.current = false;
      adding.current = undefined;
      setStoppingJob(undefined);
      setBusy(false);
      if (next.error && plan) {
        if (stopped) addDraft.failSsh(plan, "");
        else failAdd(plan, next.error);
      } else if (next.error) {
        // The machine refused this computer while reconnecting: its details say so and offer Pair
        // again, which is why no banner repeats it (`errorShownOnRow`).
        if (retryMachine && /\[RPC_AUTHORIZATION\]/.test(next.error))
          recordRemoteConnection(retryMachine.environmentId, next.error);
        setError(
          afterEdit.current
            ? `${t("The new address is saved, but the connection failed.")}

${next.error}`
            : next.error,
        );
      } else if (next.machine) {
        setConnect(undefined);
        setEditing(undefined);
        if (plan) addDraft.clear();
        setSelected(`computer:${next.machine.id}`);
        setNotice(
          sshSetupSuccessNotice(
            afterEdit.current
              ? t("{p0} is connected through its new address.", { p0: next.machine.name })
              : updatingMachine
                ? t("{p0} was updated and reconnected.", { p0: next.machine.name })
                : t("{p0} is connected.", { p0: next.machine.name }),
            next,
            next.machine.name,
          ),
        );
        setUpdatingMachine(undefined);
        setStatus((current) => ({ ...current, [next.machine!.id]: "connected" }));
        refreshRemoteMachines();
        // Views that were waiting on this machine reload now.
        notifyRemoteRecovered(next.machine.environmentId);
      }
      afterEdit.current = false;
    },
    onFailed: (reason) => {
      const plan = adding.current;
      submitting.current = false;
      adding.current = undefined;
      setStoppingJob(undefined);
      setBusy(false);
      if (plan) failAdd(plan, errorText(reason));
      else setActionError(reason);
    },
    onError: setError,
  });
  /** Runs one SSH job: it adds the computer of `plan`, or connects a saved one again. */
  const begin = async (
    job: { plan: SshAddPlan } | { machine: RemoteMachine; upgrade?: boolean; edited?: boolean },
  ) => {
    if (submitting.current) return;
    const plan = "plan" in job ? job.plan : undefined;
    const machine = "machine" in job ? job.machine : undefined;
    const upgrade = "machine" in job && job.upgrade === true;
    if (upgrade && machine) {
      submitting.current = true;
      try {
        const approved = await confirmInApp({
          title: t("Update Host on {p0}?", { p0: machine.name }),
          message: t("The selected Host restarts. Other machines are not updated."),
          body: <UpdateImpact target={{ machineId: machine.id }} />,
          confirmLabel: t("Stop and update"),
          tone: "danger",
        });
        if (!approved || !alive.current) return;
      } finally {
        submitting.current = false;
      }
    }
    submitting.current = true;
    adding.current = plan;
    afterEdit.current = "machine" in job && job.edited === true;
    setBusy(true);
    setError("");
    setNotice("");
    clearSnapshot();
    setConnectionName(machine?.name ?? (plan?.name || plan?.target) ?? "");
    if (machine) setSelected(`computer:${machine.id}`);
    setRemoving(undefined);
    // The connection shows its progress and prompts on the page, so the dialogs close.
    setConnect(undefined);
    setEditing(undefined);
    setRetryMachine(machine);
    setUpdatingMachine(upgrade ? machine?.id : undefined);
    try {
      const id = plan
        ? await invoke<string>("remote_ssh_begin", {
            target: plan.target,
            name: plan.name,
            port: plan.port ?? null,
            alternate: plan.alternate ?? null,
            ...(plan.environmentId ? { expectedEnvironmentId: plan.environmentId } : {}),
          })
        : await invoke<string>("remote_ssh_reconnect", {
            machineId: machine!.id,
            ...(upgrade ? { upgrade: true } : {}),
          });
      if (!alive.current) {
        await cancel(id);
        return;
      }
      attach(id);
    } catch (reason) {
      submitting.current = false;
      afterEdit.current = false;
      adding.current = undefined;
      if (!alive.current) return;
      setBusy(false);
      if (plan) failAdd(plan, errorText(reason));
      else setActionError(reason);
    }
  };
  const startEdit = (machine: RemoteMachine, field?: SshAddressField) => {
    setEditing(machine);
    setAddressField(field);
    setEditDraft({ remotePort: "", alternate: "", ...draftFromMachine(machine) });
    setConnect(undefined);
    setError("");
    setNotice("");
    setRemoving(undefined);
    clearSnapshot();
  };
  const closeForm = () => {
    setConnect(undefined);
    setEditing(undefined);
    setAddressField(undefined);
    setEditDraft(EMPTY_SSH_DRAFT);
  };
  const startAdd = (tab: UnifiedConnectTab = "computer") => {
    closeForm();
    setConnect(tab);
    clearSnapshot();
    setError("");
    setNotice("");
    setRemoving(undefined);
  };
  // Saving is the user's own action, so it connects even when automatic
  // reconnecting is off. The connection runs as a setup job, the same one
  // Sign in uses, which is where a new host key or password is answered.
  const save = async () => {
    if (!editing || busy) return;
    const parsed = parseMachineDraft(editDraft);
    if (!parsed.ok) return setError(parsed.error);
    const impact = editImpact(editing, parsed.value);
    if (!impact.changed) return closeForm();
    setBusy(true);
    setError("");
    try {
      const saved = await updateMachine(editing, parsed.value, impact.reconnect);
      closeForm();
      setBusy(false);
      if (impact.reconnect) await begin({ machine: saved, edited: true });
      else setNotice(t("{p0} was renamed.", { p0: saved.name }));
    } catch (reason) {
      setBusy(false);
      setActionError(reason);
    }
  };
  useConnectionRequestInbox({
    machines,
    busy,
    // Other views send "add a machine" here; the add dialog opens on the found computers.
    onAdd: (link) => {
      selectTab("devices");
      startAdd();
      if (link)
        addDraft.patch({
          entry: link,
          plan: undefined,
          asking: undefined,
          linkFor: undefined,
          error: undefined,
        });
    },
    onEdit: (machine) => {
      selectTab("devices");
      startEdit(machine);
    },
    onReconnect: (machine) => {
      selectTab("devices");
      void begin({ machine });
    },
  });
  /** The step a computer waits for, from its details. */
  const resolve = (machine: RemoteMachine, action: DeviceAction) => {
    if (action !== "pair-again") return void begin({ machine, upgrade: action === "update" });
    // A computer that refused this one's credential is set up again over its saved SSH address;
    // the finished setup takes over the saved entry instead of adding a duplicate.
    if (!machine.ssh) return startAdd();
    void begin({
      plan: {
        target: machine.ssh.target,
        alternate: machine.ssh.alternate ?? null,
        name: machine.name,
        port: machine.ssh.port ?? null,
        // Another computer that answers at this address now is refused.
        environmentId: machine.environmentId,
      },
    });
  };
  const remove = async (machine: RemoteMachine, revoke: boolean) => {
    setError("");
    setNotice("");
    setRevoking(true);
    try {
      if (revoke) {
        try {
          await remoteRequest(machine.id, "devices.revokeSelf");
        } catch (reason) {
          // The translated sentence is the reason, shown whole; only the raw cause is sanitized,
          // and it waits behind Details after the blank line.
          setError(
            `${t(
              "{p0} was not removed because access could not be revoked. Reconnect and try again, or remove it from this desktop only and revoke it on the host with bycoda-host devices and bycoda-host revoke <device-id>.",
              { p0: machine.name },
            )}\n\n${sanitizeConnectionError(errorText(reason))}`,
          );
          return;
        }
      }
      await removeMachine(machine);
      setRemoving(undefined);
      setNotice(
        revoke
          ? t(
              "{p0} was removed and this desktop's access was revoked. The host and its sessions keep running.",
              { p0: machine.name },
            )
          : t(
              "{p0} was removed from this desktop. The host and its sessions keep running, and it still accepts this desktop's credential.",
              { p0: machine.name },
            ),
      );
    } catch (reason) {
      setActionError(reason);
    } finally {
      if (alive.current) setRevoking(false);
    }
  };
  const startRemove = (machine: RemoteMachine) => {
    closeForm();
    setRetryMachine(undefined);
    setError("");
    setNotice("");
    setRemoveMode("local");
    setRemoving(machine.id);
  };

  const [now, setNow] = useState(wallClockNow);
  const graph = buildNetworkMesh({
    machines,
    now,
    healthByMachineId: useComputerHealth(machines, status, versions),
    routesByMachineId: mesh.routesByMachineId,
    localName: mesh.localName,
    phoneAccess: mesh.phoneAccess,
    tunnelsByMachineId: mesh.tunnelsByMachineId,
    pairedEntries: mesh.pairedEntries,
  });
  const nextChangeAt = [...graph.computers, ...graph.phones].reduce(
    (soonest, { status: { changesAt } }) => Math.min(soonest, changesAt ?? Infinity),
    Infinity,
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Moves the page's clock on, at once when a status is about to change by time alone, so its words stay true.
  useEffect(() => {
    const wait = Math.min(CLOCK_MS, Math.max(0, nextChangeAt - wallClockNow()) + 50);
    const timer = setTimeout(() => setNow(wallClockNow()), wait);
    return () => clearTimeout(timer);
  }, [now, nextChangeAt]);

  const allNodes: MeshNode[] = [...graph.computers, ...graph.phones, ...graph.shares];
  const localMachine = graph.computers.find((node) => node.isLocal)?.machine;
  // A shared link that was just started has no id here yet; the newest one of its computer is it.
  const selectedId = selected?.startsWith("newest-share:")
    ? graph.shares
        .filter((share) => `newest-share:${share.machineId}` === selected)
        .sort((a, b) => b.tunnel.startedAt - a.tunnel.startedAt)[0]?.id
    : selected === undefined
      ? graph.computers.find((node) => !node.isLocal)?.id
      : selected;
  const selectedNode = allNodes.find((node) => node.id === selectedId);
  const selectedMachineId = selectedNode?.kind === "computer" ? selectedNode.machine.id : undefined;

  const needle = query.trim().toLowerCase();
  const filtered = Boolean(needle) || kind !== "all";
  const isUnused = (node: MeshNode) => node.kind !== "computer" && node.unused;
  const unusedCount = allNodes.filter(isUnused).length;
  const searchText = (node: MeshNode): (string | null | undefined)[] =>
    node.kind === "computer"
      ? [
          node.name,
          node.machine.endpoint,
          ...(node.routes?.routes.map((route) => route.address) ?? []),
        ]
      : node.kind === "phone"
        ? [node.name, ...node.hostLinks.map((link) => link.machineName)]
        : [node.title, node.machineName, node.publicUrl];
  const shows = (node: MeshNode) =>
    filtered
      ? (kind === "all" || kind === node.kind) &&
        (!needle || searchText(node).some((value) => value?.toLowerCase().includes(needle)))
      : showUnused || !isUnused(node) || node.id === selectedNode?.id;
  const shownIds = new Set(allNodes.filter(shows).map((node) => node.id));
  const visible = {
    computers: graph.computers.filter(shows),
    phones: graph.phones.filter(shows),
    shares: graph.shares.filter(shows),
    edges: graph.edges.filter((edge) => shownIds.has(edge.fromId) && shownIds.has(edge.toId)),
  };
  const canFilter =
    filtered || (showUnused ? allNodes.length : allNodes.length - unusedCount) >= FILTER_FROM;

  const panelRef = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Follows the panel's width through the shared ResizeObserver; a hidden tab has none and keeps the last view.
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    return observeResize(el, ({ contentRect: { width } }) => {
      if (width) setNarrow(width < MAP_MIN_WIDTH);
    });
  }, []);

  const staleKeys = graph.phones.flatMap((phone) =>
    phone.hostLinks.flatMap((link) => {
      const machine = machines.find((entry) => entry.id === link.machineId);
      return machine && link.canRevoke && link.duplicateDevices.length
        ? [{ machine, devices: link.duplicateDevices }]
        : [];
    }),
  );
  const staleCount = staleKeys.reduce((sum, { devices }) => sum + devices.length, 0);
  const cleanStaleKeys = async () => {
    const approved = await confirmInApp({
      title: t("Remove old phone access?"),
      message: t("These phones paired again and use a newer key. The old keys stop working: {p0}", {
        p0: staleKeys
          .map(({ machine, devices }) => `${devices[0]!.name} (${machine.name})`)
          .join(", "),
      }),
      confirmLabel: t("Remove"),
      tone: "danger",
    });
    if (!approved || !alive.current) return;
    setCleaning(true);
    setError("");
    setNotice("");
    try {
      let failed = 0;
      for (const { machine, devices } of staleKeys)
        failed += (await revokeStaleDuplicateDevices(machine, devices)).failed.length;
      await mesh.refreshPairedAfterChange();
      if (failed) setError(t("Some old phone access could not be removed. Try again."));
      else setNotice(t("Old phone access was removed."));
    } finally {
      if (alive.current) setCleaning(false);
    }
  };
  const changeShare = async (share: MeshShareNode, action: "start" | "stop") => {
    if (changingShare) return;
    setChangingShare(share.id);
    setError("");
    setNotice("");
    try {
      const { start, stop } = mesh.tunnelActions;
      const { id, provider, target, localUrl } = share.tunnel;
      const ok =
        action === "stop"
          ? await stop(share.machineId, id)
          : await start(share.machineId, {
              provider,
              target,
              ...(target === "dev-server" ? { localUrl } : {}),
            });
      if (!ok) setError(t("Could not change this share. Check the computer and try again."));
      else if (action === "start") setSelected(`newest-share:${share.machineId}`);
    } finally {
      setChangingShare(undefined);
    }
  };
  const showSharedLink = async (machine: RemoteMachine) => {
    setSharing(false);
    selectTab("devices");
    await mesh.refreshTunnels(machine.id);
    if (alive.current) setSelected(`newest-share:${machine.id}`);
  };
  const manageAccess = (phone?: MeshPhoneNode) => {
    // The computer whose list can be changed from here, if there is one.
    const link = phone?.hostLinks.find((entry) => entry.canRevoke) ?? phone?.hostLinks[0];
    selectTab("access", link && deviceSettingId(link.machineId, link.device.id));
  };
  const deviceChanged = () => void mesh.refreshPairedAfterChange().catch(() => undefined);

  // A failure is "reason" + blank line + "cause": the reason is the body, the cause waits behind Details.
  const [errorReason = "", ...errorRest] = error.split("\n\n");
  // A refused credential is shown in the computer's details, with Pair again; no banner repeats it.
  const errorShownOnRow = Boolean(retryMachine) && /\[RPC_AUTHORIZATION\]/.test(error);
  const removingMachine = removing
    ? machines.find((machine) => machine.id === removing)
    : undefined;
  const parsedDraft = editing ? parseMachineDraft(editDraft) : undefined;
  const waiting = busy || revoking;
  const waitingReason = waiting ? t("Wait for the current action to finish.") : undefined;
  return (
    <div
      id="setting-remote-machines"
      data-setting-id="remote-machines"
      className="flex w-full min-w-0 flex-col gap-4"
    >
      <RemoteOutboxNotice />
      <LocalHostUpdateNotice />
      {staleCount > 0 ? (
        <Alert
          tone="warning"
          action={{
            label: t("Remove old access"),
            disabled: cleaning,
            onClick: () => void cleanStaleKeys().catch(setActionError),
          }}
        >
          {t("Phones that paired again left old access behind.")}
        </Alert>
      ) : null}
      {loadError ? (
        <RemoteDataStatus
          label={t("machines")}
          state={{ phase: "error", error: loadError }}
          onRefresh={refresh}
        />
      ) : null}
      {busy && jobId && (
        <SshSetupProgress
          ref={progress}
          name={connectionName}
          job={job}
          stopping={stoppingJob === jobId}
          onStop={() => {
            setStoppingJob(jobId);
            void cancel(jobId).catch((reason) => {
              setStoppingJob(undefined);
              setActionError(reason);
            });
          }}
          prompt={
            job?.prompt ? (
              <SshSetupPromptForm key={job.prompt.id} prompt={job.prompt} onRespond={respond} />
            ) : null
          }
        />
      )}
      {error && !connect && !editing && !removing && !errorShownOnRow ? (
        <ErrorNotice
          variant="banner"
          title={!busy && retryMachine ? retryMachine.name : undefined}
          message={errorReason}
          detail={errorRest.join("\n\n").trim()}
          action={
            !busy && retryMachine
              ? {
                  label: t("Retry connection"),
                  onClick: () => void begin({ machine: retryMachine }),
                }
              : undefined
          }
          secondaryAction={
            !busy && retryMachine
              ? { label: t("Edit name and address…"), onClick: () => startEdit(retryMachine) }
              : undefined
          }
        />
      ) : null}
      {notice && (
        <Alert tone="success" onDismiss={() => setNotice("")}>
          {notice}
        </Alert>
      )}
      <Tabs
        value={selection.tab}
        onValueChange={(tab) => {
          selectTab(tab as PageTab);
          // What was switched under Access may change what the devices can do.
          if (tab === "devices" && localMachine)
            void mesh.refreshTunnels(localMachine.id).catch(setActionError);
        }}
      >
        <TabList label={t("Devices & sharing")}>
          <Tab value="devices">{t("Devices")}</Tab>
          <Tab value="access">{t("Access")}</Tab>
        </TabList>
        <TabPanel value="devices" keepMounted>
          <div ref={panelRef} className="flex min-w-0 flex-col gap-3 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text as="p" size="secondary" className="min-w-0 flex-[1_1_16rem]">
                {loaded
                  ? devicesSummary(
                      graph.computers,
                      graph.phones.filter((phone) => !phone.unused),
                    )
                  : null}
              </Text>
              <Button
                size="sm"
                variant="primary"
                disabled={waiting}
                disabledReason={waitingReason}
                aria-haspopup="dialog"
                startIcon={<Plus aria-hidden className="icon-sm" />}
                onClick={() => startAdd()}
              >
                {t("Add device")}
              </Button>
            </div>
            <Surface variant="card" padding="none">
              {canFilter ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <div className="w-60 max-w-full">
                      <SearchInput
                        standalone
                        appearance="field"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("Find a device")}
                        aria-label={t("Find a device")}
                      />
                    </div>
                    <SegmentedControl
                      label={t("Show")}
                      value={kind}
                      onValueChange={setKind}
                      options={[
                        { value: "all", label: t("All") },
                        { value: "computer", label: t("Computers") },
                        { value: "phone", label: t("Phones") },
                        { value: "share", label: t("Shared links") },
                      ]}
                    />
                  </div>
                  <Divider />
                </>
              ) : null}
              {!loaded && loading ? (
                <div className="p-4">
                  <LoadingText />
                </div>
              ) : !shownIds.size ? (
                filtered ? (
                  <EmptyState
                    size="inline"
                    kind="filtered"
                    description={t("No matches")}
                    onReset={() => {
                      setQuery("");
                      setKind("all");
                    }}
                  />
                ) : (
                  <EmptyState
                    context="panel"
                    kind="empty"
                    illustration={false}
                    title={t("No devices yet")}
                  />
                )
              ) : narrow ? (
                <NetworkListView
                  graph={visible}
                  selectedNodeId={selectedNode?.id ?? null}
                  onSelectNode={setSelected}
                />
              ) : (
                <NetworkMeshCanvas
                  graph={visible}
                  selectedNodeId={selectedNode?.id ?? null}
                  onSelectNode={setSelected}
                />
              )}
              {shownIds.size && (!narrow || unusedCount) ? (
                <div className="flex min-h-9 flex-wrap items-center justify-between gap-2 px-3 py-1">
                  {narrow ? <span /> : <MapLegend graph={visible} />}
                  {unusedCount && !filtered ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-expanded={showUnused}
                      onClick={() => setShowUnused((shown) => !shown)}
                    >
                      {showUnused
                        ? t("Hide what is not in use")
                        : t("Show {p0} not in use", { p0: unusedCount })}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {selectedNode ? (
                <NetworkNodeInspector
                  key={selectedNode.id}
                  node={selectedNode}
                  onClose={() => setSelected(null)}
                  busy={waiting}
                  onTryNow={async (machine) => {
                    const result = await reconnectRemoteMachine(machine.environmentId, {
                      signIn: true,
                    });
                    return result.ok ? undefined : result.error;
                  }}
                  onResolve={resolve}
                  onSyncNow={(machine) => void syncNow(machine.id).catch(setActionError)}
                  onEditMachine={startEdit}
                  onRemoveMachine={startRemove}
                  onManageAccess={manageAccess}
                  onChangeShare={(share, action) =>
                    void changeShare(share, action).catch(setActionError)
                  }
                  changingShareId={changingShare}
                />
              ) : null}
            </Surface>
          </div>
        </TabPanel>
        <TabPanel value="access" keepMounted>
          <RevealedSetting.Provider value={revealedDevice ?? revealed}>
            <div className="pt-3">
              <NetworkAdvancedSection
                active={selection.tab === "access"}
                localMachine={localMachine}
                managedDevices={machines.map((machine) => (
                  <ComputerDevices
                    key={entryKey(machine)}
                    machine={machine}
                    entry={mesh.pairedEntries[entryKey(machine)]}
                    onChanged={deviceChanged}
                    onRetry={() => void mesh.retryPaired().catch(setActionError)}
                  />
                ))}
                onShare={machines.length ? () => setSharing(true) : undefined}
              />
            </div>
          </RevealedSetting.Provider>
        </TabPanel>
      </Tabs>
      {editing ? (
        <Modal
          title={
            addressField
              ? sshAddressTitle(addressField, Boolean(editing.ssh?.alternate))
              : t("Edit {p0}", { p0: editing.name })
          }
          size="md"
          closeDisabled={busy}
          onClose={closeForm}
        >
          <MachineForm
            editing={editing}
            addressField={addressField}
            draft={editDraft}
            onDraftChange={(patch) => setEditDraft((current) => ({ ...current, ...patch }))}
            suggestion={hostnameSuggestion(editDraft.target, editing.name)}
            busy={busy}
            error={error}
            saveLabel={
              parsedDraft?.ok && !editImpact(editing, parsedDraft.value).reconnect
                ? "Save"
                : "Save and reconnect"
            }
            onSubmit={() => void save()}
            onCancel={closeForm}
          />
        </Modal>
      ) : null}
      {removingMachine ? (
        <RemoveMachineDialog
          machine={removingMachine}
          mode={removeMode}
          revoking={revoking}
          error={error}
          onModeChange={setRemoveMode}
          onCancel={() => {
            setRemoving(undefined);
            setError("");
          }}
          onConfirm={(revoke) => void remove(removingMachine, revoke)}
        />
      ) : null}
      {sharing ? (
        <ShareLinkDialog
          computers={graph.computers}
          draftFor={(machine) => shareDraftFor(entryKey(machine))}
          onClose={() => setSharing(false)}
          onStarted={(machine) => void showSharedLink(machine).catch(setActionError)}
        />
      ) : null}
      {connect && !editing ? (
        <UnifiedConnectModal
          machines={machines}
          draft={addDraft}
          initialTab={connect}
          // Only a computer the owner picked; otherwise a phone pairs with this one.
          initialMachineId={selected ? selectedMachineId : undefined}
          busy={waiting}
          onClose={closeForm}
          onAddSsh={(plan) => void begin({ plan })}
          onAdded={(machine) => {
            closeForm();
            addDraft.clear();
            setSelected(`computer:${machine.id}`);
            setNotice(t("{p0} is connected.", { p0: machine.name }));
            refresh();
          }}
          onPhonePaired={deviceChanged}
        />
      ) : null}
    </div>
  );
}
