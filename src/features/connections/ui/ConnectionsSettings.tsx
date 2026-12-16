import { Alert } from "../../../shared/ui/Alert";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { Divider } from "../../../shared/ui/Divider";
import { t, useLocale } from "../../../shared/i18n";
import { buildIdentity } from "../../../shared/model/build-info";
import { invoke } from "@tauri-apps/api/core";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Modal } from "../../../shared/ui/Modal";
import { Surface } from "../../../shared/ui/Surface";
import "./connections-settings.css";
import { SshSetupPromptForm } from "./SshSetupPromptForm";
import { SshSetupProgress } from "./SshSetupProgress";
import { useConnectionRequestInbox } from "./useConnectionRequestInbox";
import { useSshSetupJob } from "./useSshSetupJob";
import { sshSetupSuccessNotice } from "../model/hostLifecycleMode";
import { useMachineProbes } from "./useMachineProbes";
import { RemoteOutboxNotice } from "./RemoteOutboxNotice";
import { LocalHostUpdateNotice } from "./LocalHostUpdateNotice";
import { RemoteDataStatus } from "./RemoteDataStatus";
import {
  EMPTY_SSH_DRAFT,
  MachineForm,
  sshAddressTitle,
  type MachineMethod,
  type SshAddressField,
  type SshDraft,
} from "./MachineForm";
import type { SshAddPlan } from "../model/machineCandidates";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { UpdateImpact } from "./UpdateImpact";
import { confirmInApp } from "../../../shared/model/appConfirm";
import { RemoveMachineDialog } from "./RemoveMachineDialog";
import { useCopyFeedback } from "../../../shared/hooks/useCopyFeedback";
import { copyText } from "../../../platform/tauri/clipboard";
import { errorText } from "../../../shared/lib/errors";
import { sanitizeConnectionError } from "../model/remoteConnection";
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Tab, TabList, TabPanel, Tabs } from "../../../shared/ui/Tabs";
import {
  RemoteReconnectGroup,
  RevealedSetting,
} from "../../settings/public/ConnectionRecoverySettings";
import { LocalHostModeSwitch } from "./LocalHostModeSwitch";
import { Plus } from "../../../shared/ui/icons";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import {
  connectMachine,
  refreshRemoteMachines,
  remoteRequest,
  updateMachine,
  useRemoteMachines,
} from "../model/connections";
import {
  draftFromMachine,
  editImpact,
  hostnameSuggestion,
  parseMachineDraft,
} from "../model/machineEdit";
import { syncNow } from "../../sync/model/syncClient";
import { removeMachine } from "../model/removeMachine";
import { notifyRemoteRecovered, recordRemoteConnection } from "../model/remoteHealth";
import type { RemoteMachine } from "../model/protocol";
import { isSignedIn, useAccountState } from "../../account";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { StatusDot } from "../../../shared/ui/StatusDot";
import {
  ConnectSchemePairingError,
  createLocalConnectScheme,
  redeemConnectScheme,
  type ConnectSchemeFeedback,
} from "../model/connectSchemePairing";
import { connectionProblem } from "../model/connectionReason";
import type { ConnectSchemePayload } from "../model/connectScheme";
import { loadDisabledMachines, subscribeDisabledMachines } from "../model/machineEnabled";
import { machineStatus, reconnectingEndsIn } from "../model/machineSummary";
import { buildNetworkMesh, type MeshPhoneNode, type MeshShareNode } from "../model/networkMesh";
import { revokePairedDevice } from "../model/pairedDevices";
import { isPairingRefused } from "../model/remoteConnection";
import { readRemoteConnection, subscribeChanges } from "../model/remoteHealth";
import { isReconnecting, subscribeReconnecting } from "../model/remoteReconnect";
import {
  loadRemoteAutoReconnect,
  subscribeRemoteAutoReconnect,
} from "../../settings/public/settings";
import { useNetworkMeshData } from "./useNetworkMeshData";
import { NetworkAdvancedSection } from "./network/NetworkAdvancedSection";
import { NetworkListView } from "./network/NetworkListView";
import { NetworkMeshCanvas } from "./network/NetworkMeshCanvas";
import { NetworkNodeInspector } from "./network/NetworkNodeInspector";
import { UnifiedConnectModal, type UnifiedConnectTab } from "./network/UnifiedConnectModal";
import type { TunnelOverview } from "../../../integrations/external-tunnels";
import { externalTunnelApi, readTunnelOverview } from "../model/externalTunnelController";
import { ComputerDevices } from "./PairedDevicesPanel";
import { entryKey } from "./usePairedDevices";
import { useTunnelDrafts } from "./TunnelStartForm";
import type { TunnelSession } from "./useTunnelSession";
import { isLocalSyncMachine } from "../model/localSync";
import "./network/network-view.css";

function networkTab(id: string | null) {
  if (id === "remote-auto-reconnect" || id === "remote-media") return "connection";
  if (id === "connections-phone" || id === "connections-sharing") return "access";
  return "network";
}

export function ConnectionsSettings({ revealRequest = 0 }: { revealRequest?: number } = {}) {
  useLocale();
  const revealed = useContext(RevealedSetting);
  const [selection, setSelection] = useState(() => ({
    tab: networkTab(revealed),
    revealed,
    revealRequest,
  }));
  const selectTab = (tab: string) => setSelection({ tab, revealed, revealRequest });
  if (selection.revealed !== revealed || selection.revealRequest !== revealRequest) {
    selectTab(networkTab(revealed));
  }
  const { machines, loaded, loading, error: loadError, refresh } = useRemoteMachines();
  const [query, setQuery] = useState("");
  const [view, setView] = useState("flow");
  const [kind, setKind] = useState("all");
  const [selected, setSelected] = useState<string | null>();
  const [connect, setConnect] = useState<{ tab: UnifiedConnectTab; machineId?: string }>();
  const account = useAccountState();
  const mesh = useNetworkMeshData(
    machines,
    true,
    isSignedIn(account) ? account.context.user.id : null,
  );
  const disabledSnapshot = useSyncExternalStore(subscribeDisabledMachines, () =>
    JSON.stringify(loadDisabledMachines()),
  );
  const disabledMachines = new Set<string>(JSON.parse(disabledSnapshot));
  useSyncExternalStore(subscribeChanges, () =>
    JSON.stringify(machines.map((machine) => readRemoteConnection(machine.environmentId))),
  );
  const reconnectingSnapshot = useSyncExternalStore(subscribeReconnecting, () =>
    JSON.stringify(
      machines
        .filter((machine) => isReconnecting(machine.environmentId))
        .map((machine) => machine.id),
    ),
  );
  const reconnectingMachines = new Set<string>(JSON.parse(reconnectingSnapshot));
  const autoReconnect = useSyncExternalStore(subscribeRemoteAutoReconnect, loadRemoteAutoReconnect);
  const [scheme, setScheme] = useState<
    Awaited<ReturnType<typeof createLocalConnectScheme>> & { environmentId: string }
  >();
  const [schemeError, setSchemeError] = useState<ConnectSchemeFeedback>();
  const [pairError, setPairError] = useState<ConnectSchemeFeedback>();
  const [schemePending, setSchemePending] = useState(false);
  const [pairPending, setPairPending] = useState(false);
  const schemeOperation = useRef(false);
  const connectCopy = useCopyFeedback();
  const [shareAction, setShareAction] = useState<{ id: string; kind: "start" | "stop" }>();
  const shareOperation = useRef(false);
  const cleanupOperation = useRef(false);
  const shareDraftFor = useTunnelDrafts();
  const [tunnelAction, setTunnelAction] = useState<{ machineId: string; action: string }>();
  // The machine whose definition the form edits; none when it adds one.
  const [editing, setEditing] = useState<RemoteMachine>();
  const adding = Boolean(connect || editing);
  const [addDraft, setAddDraft] = useState<SshDraft>(EMPTY_SSH_DRAFT);
  const [editDraft, setEditDraft] = useState<SshDraft>(EMPTY_SSH_DRAFT);
  const [addressField, setAddressField] = useState<SshAddressField>();
  const draft = editing ? editDraft : addDraft;
  const submittedAddDraft = useRef<SshDraft | undefined>(undefined);
  const patchDraft = (patch: Partial<SshDraft>) =>
    (editing ? setEditDraft : setAddDraft)((current) => ({
      ...current,
      ...patch,
    }));
  const [connectionName, setConnectionName] = useState("");
  // The job Stop was pressed for; the card shows "Stopping…" until that job ends.
  const [stoppingJob, setStoppingJob] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const setActionError = (reason: unknown) => setError(sanitizeConnectionError(errorText(reason)));
  const [retryMachine, setRetryMachine] = useState<RemoteMachine>();
  const [notice, setNotice] = useState("");
  const { status, setStatus, needsUpdate, versions } = useMachineProbes(machines, busy);
  const [updatingMachine, setUpdatingMachine] = useState<string>();
  const [removing, setRemoving] = useState<string>();
  const [revoking, setRevoking] = useState(false);
  const [removeMode, setRemoveMode] = useState<"revoke" | "local">("local");
  // The URL drafts live here so they survive switching method and closing the form.
  const [method, setMethod] = useState<MachineMethod>("ssh");
  const [url, setUrl] = useState("http://127.0.0.1:3776");
  const [token, setToken] = useState("");
  const submitting = useRef(false);
  // The running connection follows an edit, so its outcome is worded for one.
  const afterEdit = useRef(false);
  const { jobId, job, alive, progress, attach, clearSnapshot, cancel, respond } = useSshSetupJob({
    onDone: (next) => {
      submitting.current = false;
      setBusy(false);
      if (next.error) {
        // The machine refused this computer while reconnecting: its row says so and offers Pair
        // again, which is why no banner repeats it (`errorShownOnRow`).
        if (retryMachine && /\[RPC_AUTHORIZATION\]/.test(next.error))
          recordRemoteConnection(retryMachine.environmentId, next.error);
        setError(
          afterEdit.current
            ? `${t("The new address is saved. Edit it again, or choose Reconnect to retry.")}

${next.error}`
            : next.error,
        );
      } else if (next.machine) {
        setConnect(undefined);
        setEditing(undefined);
        const submitted = submittedAddDraft.current;
        if (submitted)
          setAddDraft((current) => (current === submitted ? EMPTY_SSH_DRAFT : current));
        setNotice(
          sshSetupSuccessNotice(
            afterEdit.current
              ? t("{p0} is connected through its new address.", {
                  p0: next.machine.name,
                })
              : updatingMachine
                ? t("{p0} was updated and reconnected.", {
                    p0: next.machine.name,
                  })
                : t("{p0} is connected.", { p0: next.machine.name }),
            next,
            next.machine.name,
          ),
        );
        setUpdatingMachine(undefined);
        setStatus((current) => ({
          ...current,
          [next.machine!.id]: "connected",
        }));
        refreshRemoteMachines();
        // Views that were waiting on this machine reload now.
        notifyRemoteRecovered(next.machine.environmentId);
      }
      afterEdit.current = false;
      submittedAddDraft.current = undefined;
    },
    onFailed: (reason) => {
      setError(sanitizeConnectionError(errorText(reason)));
      submitting.current = false;
      setBusy(false);
      submittedAddDraft.current = undefined;
    },
    onError: setError,
  });
  // Only an edit carries the Host port; adding installs on the default one.
  const sshFields = (withHostPort: boolean) => ({
    name: draft.name,
    target: draft.target,
    port: draft.port,
    alternate: draft.alternate,
    ...(withHostPort ? { remotePort: draft.remotePort } : {}),
  });
  const begin = async (
    machine?: RemoteMachine,
    upgrade = false,
    edited = false,
    plan?: SshAddPlan,
  ) => {
    if (submitting.current) return;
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
    // A found machine brings its own address, so the form is skipped.
    const fields = plan
      ? {
          name: plan.name,
          target: plan.target,
          port: plan.port ? String(plan.port) : "",
          alternate: plan.alternate ?? "",
        }
      : sshFields(false);
    const parsed = machine ? undefined : parseMachineDraft(fields);
    if (parsed && !parsed.ok) return setError(parsed.error);
    submitting.current = true;
    submittedAddDraft.current = machine || plan ? undefined : addDraft;
    afterEdit.current = edited;
    setBusy(true);
    setError("");
    setNotice("");
    clearSnapshot();
    setConnectionName(machine?.name ?? (fields.name.trim() || fields.target.trim()));
    if (machine) setSelected(`computer:${machine.id}`);
    setRemoving(undefined);
    // The connection shows its progress and prompts on the page, so the add dialog closes;
    // a typed address keeps its draft until the connection succeeds.
    setConnect(undefined);
    setEditing(undefined);
    setRetryMachine(machine);
    setUpdatingMachine(upgrade ? machine?.id : undefined);
    try {
      const id = machine
        ? await invoke<string>("remote_ssh_reconnect", {
            machineId: machine.id,
            ...(upgrade ? { upgrade: true } : {}),
          })
        : await invoke<string>("remote_ssh_begin", {
            target: fields.target.trim(),
            name: fields.name.trim(),
            port: fields.port ? Number(fields.port) : null,
            alternate: parsed?.ok ? parsed.value.alternate : null,
            ...(plan?.environmentId ? { expectedEnvironmentId: plan.environmentId } : {}),
          });
      if (!alive.current) {
        await cancel(id);
        return;
      }
      attach(id);
    } catch (reason) {
      submitting.current = false;
      afterEdit.current = false;
      if (alive.current) {
        setError(sanitizeConnectionError(errorText(reason)));
        setBusy(false);
      }
    }
  };
  // A machine that refused this computer's credential is set up again over its saved SSH
  // address; the finished setup takes over the saved entry instead of adding a duplicate.
  const pairAgain = (machine: RemoteMachine) => {
    if (!machine.ssh) return;
    void begin(undefined, false, false, {
      target: machine.ssh.target,
      alternate: machine.ssh.alternate ?? null,
      name: machine.name,
      port: machine.ssh.port ?? null,
    });
  };
  const connectUrl = () => {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    setRetryMachine(undefined);
    void connectMachine("", url, token)
      .then((machine) => {
        setToken("");
        setConnect(undefined);
        setNotice(t("{p0} is connected.", { p0: machine.name }));
      })
      .catch((reason) => setError(sanitizeConnectionError(errorText(reason))))
      .finally(() => setBusy(false));
  };
  const startEdit = (machine: RemoteMachine, field?: SshAddressField) => {
    setEditing(machine);
    setAddressField(field);
    setEditDraft({
      remotePort: "",
      alternate: "",
      ...draftFromMachine(machine),
    });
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
  const startAdd = (tab: UnifiedConnectTab = "computer", machineId?: string) => {
    closeForm();
    // A reopened form starts on SSH again; the URL and token drafts are kept.
    setMethod("ssh");
    setPairError(undefined);
    setConnect({ tab, machineId });
    clearSnapshot();
    setError("");
    setNotice("");
    setRemoving(undefined);
  };
  // Saving is the user's own action, so it connects even when automatic
  // reconnecting is off. The connection runs as a setup job, the same one
  // Reconnect uses, which is where a new host key or password is answered.
  const save = async () => {
    if (!editing || busy) return;
    const parsed = parseMachineDraft(sshFields(true));
    if (!parsed.ok) return setError(parsed.error);
    const impact = editImpact(editing, parsed.value);
    if (!impact.changed) return closeForm();
    setBusy(true);
    setError("");
    try {
      const saved = await updateMachine(editing, parsed.value, impact.reconnect);
      closeForm();
      setBusy(false);
      if (impact.reconnect) await begin(saved, false, true);
      else setNotice(t("{p0} was renamed.", { p0: saved.name }));
    } catch (reason) {
      setBusy(false);
      setError(sanitizeConnectionError(errorText(reason)));
    }
  };
  useConnectionRequestInbox({
    machines,
    busy,
    // Other views send "add a machine" here; the add dialog opens on the found computers.
    onAdd: () => {
      selectTab("network");
      startAdd();
    },
    onEdit: (machine) => {
      selectTab("network");
      startEdit(machine);
    },
    onReconnect: (machine) => {
      selectTab("network");
      void begin(machine);
    },
  });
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
      setError(sanitizeConnectionError(errorText(reason)));
    } finally {
      if (alive.current) setRevoking(false);
    }
  };
  // A failure is "reason" + blank line + "cause": the reason is the body, the cause waits behind Details.
  const [errorReason = "", ...errorRest] = error.split("\n\n");
  const errorParts = { reason: errorReason, cause: errorRest.join("\n\n").trim() };
  // A refused credential is the machine row's message, with its Pair again action; no banner repeats it.
  const errorShownOnRow = Boolean(retryMachine) && /\[RPC_AUTHORIZATION\]/.test(error);
  const removingMachine = removing
    ? machines.find((machine) => machine.id === removing)
    : undefined;
  const parsedDraft = parseMachineDraft(sshFields(Boolean(editing)));
  const saveLabel =
    editing && parsedDraft.ok && !editImpact(editing, parsedDraft.value).reconnect
      ? "Save"
      : "Save and reconnect";
  const machineForm = adding ? (
    <MachineForm
      editing={editing}
      addressField={editing ? addressField : undefined}
      method={method}
      onMethodChange={setMethod}
      draft={draft}
      onDraftChange={patchDraft}
      suggestion={hostnameSuggestion(draft.target, editing?.name ?? "")}
      url={url}
      onUrlChange={setUrl}
      token={token}
      onTokenChange={setToken}
      busy={busy}
      error={error}
      saveLabel={saveLabel}
      onSubmit={() => {
        if (editing) void save();
        else if (method === "url") connectUrl();
        else void begin();
      }}
      onCancel={closeForm}
    />
  ) : null;
  const enabledByMachineId = Object.fromEntries(
    machines.map((machine) => [machine.id, !disabledMachines.has(machine.environmentId)]),
  );
  const [now, setNow] = useState(Date.now);
  const nextGraceEndsIn = machines.reduce<number | undefined>((soonest, machine) => {
    const endsIn = reconnectingEndsIn(readRemoteConnection(machine.environmentId), now);
    if (endsIn === undefined) return soonest;
    return soonest === undefined ? endsIn : Math.min(soonest, endsIn);
  }, undefined);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Wakes the Network view when a machine's reconnecting grace ends so its status transitions cleanly to Offline.
  useEffect(() => {
    if (nextGraceEndsIn === undefined) return;
    const timer = setTimeout(() => setNow(Date.now()), nextGraceEndsIn + 50);
    return () => clearTimeout(timer);
  }, [nextGraceEndsIn]);
  const statusByMachineId = Object.fromEntries(
    machines.map((machine) => [
      machine.id,
      machineStatus({
        enabled: enabledByMachineId[machine.id],
        connection: readRemoteConnection(machine.environmentId),
        reconnecting: reconnectingMachines.has(machine.id),
        autoReconnect,
        probed: status[machine.id],
        now,
      }),
    ]),
  );
  const graph = buildNetworkMesh({ machines, ...mesh, enabledByMachineId, statusByMachineId });
  const local = graph.computers.find((node) => node.isLocal);
  const currentScheme =
    scheme && local && scheme.environmentId === local.machine.environmentId ? scheme : undefined;
  const needle = query.trim().toLowerCase();
  const matches = (nodeKind: string, values: (string | null | undefined)[]) =>
    (kind === "all" || kind === nodeKind) &&
    (!needle || values.some((value) => value?.toLowerCase().includes(needle)));
  const computers = graph.computers.filter((node) =>
    matches("computer", [
      node.name,
      node.machine.endpoint,
      node.machine.ssh?.target,
      node.machine.ssh?.alternate,
      ...node.routes.map((route) => route.address),
    ]),
  );
  const phones = graph.phones.filter((node) =>
    matches("phone", [node.name, ...node.hostLinks.map((link) => link.machineName)]),
  );
  const shares = graph.shares.filter((node) =>
    matches("share", [node.title, node.machineName, node.providerLabel, node.publicUrl]),
  );
  const nodes = [...computers, ...phones, ...shares];
  const nodeIds = new Set(nodes.map((node) => node.id));
  const visibleGraph = {
    ...graph,
    computers,
    phones,
    shares,
    nodesById: Object.fromEntries(nodes.map((node) => [node.id, node])),
    edges: graph.edges.filter((edge) => nodeIds.has(edge.fromId) && nodeIds.has(edge.toId)),
  };
  const selectedNode =
    selected === null
      ? undefined
      : (nodes.find((node) => node.id === selected) ??
        computers.find((node) => !node.isLocal) ??
        nodes[0]);
  const selectedMachine = selectedNode?.kind === "computer" ? selectedNode.machine : undefined;
  const selectedVersion = selectedMachine ? versions[selectedMachine.id] : undefined;
  const selectedHealth = selectedMachine
    ? readRemoteConnection(selectedMachine.environmentId)
    : undefined;
  const canPairAgain = Boolean(
    selectedMachine?.ssh && selectedHealth && isPairingRefused(selectedHealth),
  );
  const connectionNotice =
    selectedNode?.kind === "computer" && !selectedNode.isLocal && !canPairAgain
      ? selectedNode.status === "connected" && status[selectedNode.machine.id] === "provider"
        ? t("Install a supported provider on the host.")
        : selectedNode.status === "offline" || selectedNode.status === "reconnecting"
          ? selectedHealth?.error
          : undefined
      : undefined;
  const filtered = Boolean(needle) || kind !== "all";
  const resetFilter = () => {
    setQuery("");
    setKind("all");
  };
  const createScheme = async () => {
    if (!local || schemeOperation.current) return null;
    schemeOperation.current = true;
    setSchemePending(true);
    setSchemeError(undefined);
    try {
      let overview: TunnelOverview | undefined;
      try {
        const latest = await externalTunnelApi(local.machine).status(true);
        overview = readTunnelOverview(latest, local.machine.environmentId);
      } catch {
        // Tunnel status may be unavailable offline or on Hosts without tunnels;
        // desktop.access.status can still provide direct LAN / Tailscale routes.
      }
      const created = await createLocalConnectScheme(local.machine, overview);
      setScheme({ ...created, environmentId: local.machine.environmentId });
      return created;
    } catch (reason) {
      setSchemeError(
        reason instanceof ConnectSchemePairingError
          ? { title: reason.message }
          : connectionProblem(t("Could not create a connect link."), reason),
      );
      throw reason;
    } finally {
      schemeOperation.current = false;
      setSchemePending(false);
    }
  };
  const generateScheme = () => createScheme().catch(() => undefined);
  const copyConnectLink = () => {
    if (!local) {
      startAdd();
      return;
    }
    if (schemeOperation.current || connectCopy.pending) return;
    setError("");
    setNotice("");
    void connectCopy.copyAsync(async () => {
      try {
        const created = await createScheme();
        if (!created) return;
        await copyText(created.url);
      } catch (reason) {
        setActionError(reason);
        throw reason;
      }
    });
  };
  const pairScheme = async (payload: ConnectSchemePayload) => {
    if (schemeOperation.current || busy) return;
    schemeOperation.current = true;
    setPairPending(true);
    setPairError(undefined);
    try {
      const connected = await redeemConnectScheme(payload, {
        localEnvironmentId: local?.machine.environmentId,
        deviceName: local?.name ?? t("This computer"),
      });
      closeForm();
      setSelected(`computer:${connected.id}`);
      setNotice(t("{p0} is connected.", { p0: connected.name }));
    } catch (reason) {
      setPairError(
        reason instanceof ConnectSchemePairingError
          ? { title: reason.message }
          : connectionProblem(t("Could not connect with this link."), reason),
      );
    } finally {
      schemeOperation.current = false;
      setPairPending(false);
    }
  };
  const cleanupDuplicates = async (phone: MeshPhoneNode) => {
    if (cleanupOperation.current) return;
    const duplicates = phone.hostLinks.flatMap((link) => {
      const machine = machines.find((entry) => entry.id === link.machineId);
      return machine && link.canRevoke
        ? link.duplicateDevices.map((device) => ({ machine, device }))
        : [];
    });
    if (!duplicates.length) return;
    cleanupOperation.current = true;
    try {
      const approved = await confirmInApp({
        title: t("Revoke duplicate phone access?"),
        message: t("Revoke {p0} duplicate credentials: {p1}", {
          p0: duplicates.length,
          p1: duplicates
            .map(({ machine, device }) => `${device.name} (${machine.name})`)
            .join(", "),
        }),
        confirmLabel: t("Revoke"),
        tone: "danger",
      });
      if (!approved || !alive.current) return;
      setError("");
      setNotice("");
      let revoked = 0;
      for (const { machine, device } of duplicates) {
        try {
          await revokePairedDevice(machine, device);
          revoked++;
        } catch {
          // Keep processing the approved credentials if one Host rejects a revocation.
        }
      }
      const failed = duplicates.length - revoked;
      await mesh.refreshPairedAfterChange();
      if (failed) {
        setError(
          t("Revoked {p0} duplicate credentials. {p1} could not be revoked.", {
            p0: revoked,
            p1: failed,
          }),
        );
      } else {
        setNotice(t("Revoked {p0} duplicate credentials.", { p0: duplicates.length }));
      }
    } finally {
      cleanupOperation.current = false;
    }
  };
  const changeShare = async (share: MeshShareNode, action: "start" | "stop") => {
    if (shareOperation.current) return;
    shareOperation.current = true;
    setShareAction({ id: share.id, kind: action });
    setError("");
    setNotice("");
    try {
      const ok =
        action === "stop"
          ? await mesh.tunnelActions.stop(share.machineId, share.tunnel.id)
          : await mesh.tunnelActions.start(share.machineId, {
              provider: share.tunnel.provider,
              target: share.tunnel.target,
              ...(share.targetKind === "dev-server" ? { localUrl: share.tunnel.localUrl } : {}),
            });
      if (!ok) setError(t("Could not change this share. Check the computer and try again."));
    } finally {
      shareOperation.current = false;
      setShareAction(undefined);
    }
  };
  const shareSessionFor = (machine: RemoteMachine): TunnelSession => {
    const { statesByMachineId, start, stop, credential, stopAutomatic } = mesh.tunnelActions;
    const state = statesByMachineId[machine.id] ?? ({ phase: "loading", pending: false } as const);
    return {
      state,
      overview: state.overview,
      ready: state.phase === "ready" && !state.pending,
      action: tunnelAction?.machineId === machine.id ? tunnelAction.action : null,
      remoteName: isLocalSyncMachine(machine) ? undefined : machine.name,
      controller: {
        start: (input) => start(machine.id, input),
        stop: (id) => stop(machine.id, id),
        credential: (token) => credential(machine.id, token),
        stopAutomatic: () => stopAutomatic(machine.id),
        refresh: async () => {
          await mesh.refreshTunnels(machine.id);
        },
      },
      run: async (action, work) => {
        if (state.pending) return false;
        setTunnelAction({ machineId: machine.id, action });
        try {
          return await work();
        } finally {
          setTunnelAction(undefined);
        }
      },
    };
  };
  const startRemove = (machine: RemoteMachine) => {
    closeForm();
    setRetryMachine(undefined);
    setError("");
    setNotice("");
    setRemoveMode("local");
    setRemoving(machine.id);
  };
  const pairPhone = (machine: RemoteMachine) => startAdd("phone", machine.id);
  const deviceChanged = () => void mesh.refreshPairedAfterChange().catch(() => undefined);
  const localLanHost = (() => {
    const endpoint = mesh.localAccess.lan?.endpoint;
    if (!endpoint) return undefined;
    try {
      return new URL(endpoint).hostname;
    } catch {
      return endpoint;
    }
  })();
  const firstPhoneWithDuplicates = graph.phones.find((phone) =>
    phone.hostLinks.some((link) => link.duplicateDevices.length > 0),
  );
  const actionDisabledReason =
    busy || revoking ? t("Wait for the current action to finish.") : undefined;
  return (
    <div
      id="setting-remote-machines"
      data-setting-id="remote-machines"
      className="connections-settings flex flex-col gap-4"
    >
      <RemoteOutboxNotice />
      <LocalHostUpdateNotice />
      {firstPhoneWithDuplicates && graph.summary.duplicateCredentialCount > 0 ? (
        <Alert
          tone="warning"
          action={{
            label: t("Clean up stale keys ({p0})", {
              p0: graph.summary.duplicateCredentialCount,
            }),
            onClick: () => void cleanupDuplicates(firstPhoneWithDuplicates).catch(setActionError),
          }}
        >
          {t(
            "Older duplicate credentials were found on your network. Clean them up to keep only the active key.",
          )}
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
              setError(sanitizeConnectionError(errorText(reason)));
            });
          }}
          prompt={
            job?.prompt ? (
              <SshSetupPromptForm key={job.prompt.id} prompt={job.prompt} onRespond={respond} />
            ) : null
          }
        />
      )}
      {error && !adding && !removing && !errorShownOnRow ? (
        <ErrorNotice
          variant="banner"
          title={!busy && retryMachine ? retryMachine.name : undefined}
          message={errorParts.reason}
          detail={errorParts.cause}
          action={
            !busy && retryMachine
              ? { label: t("Retry connection"), onClick: () => void begin(retryMachine) }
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
      <Tabs value={selection.tab} onValueChange={selectTab}>
        <TabList label={t("Devices & sharing")} scroll="wrap">
          <Tab value="network">{t("Network")}</Tab>
          <Tab value="connection">{t("Connection")}</Tab>
          <Tab value="access">{t("Access")}</Tab>
        </TabList>
        <TabPanel value="network" keepMounted>
          <div className="flex min-w-0 flex-col gap-3 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3">
                <SegmentedControl
                  size="sm"
                  label={t("Network view")}
                  value={view}
                  onValueChange={setView}
                  options={[
                    { value: "flow", label: t("Flow") },
                    { value: "list", label: t("List") },
                  ]}
                />
                <div className="network-status-bar">
                  <div className="network-status-items">
                    <Badge
                      size="sm"
                      appearance="subtle"
                      tone={mesh.localAccess.lan?.state === "ready" ? "success" : "neutral"}
                      icon={
                        <StatusDot
                          tone={mesh.localAccess.lan?.state === "ready" ? "success" : "muted"}
                          hollow={mesh.localAccess.lan?.state !== "ready"}
                        />
                      }
                    >
                      {localLanHost && mesh.localAccess.lan?.state === "ready"
                        ? t("LAN {p0}", { p0: localLanHost })
                        : mesh.localAccess.lan
                          ? t("LAN unavailable")
                          : t("LAN")}
                    </Badge>
                    <Badge
                      size="sm"
                      appearance="subtle"
                      tone={mesh.localAccess.tailscale?.state === "ready" ? "success" : "neutral"}
                      icon={
                        <StatusDot
                          tone={mesh.localAccess.tailscale?.state === "ready" ? "success" : "muted"}
                          hollow={mesh.localAccess.tailscale?.state !== "ready"}
                        />
                      }
                    >
                      {mesh.localAccess.tailscale
                        ? mesh.localAccess.tailscale.state === "ready"
                          ? t("Tailscale ready")
                          : t("Tailscale unavailable")
                        : t("Tailscale")}
                    </Badge>
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  stableWidth
                  loading={schemePending || connectCopy.pending}
                  success={connectCopy.copied}
                  successLabel={t("Copied")}
                  disabled={busy || revoking}
                  disabledReason={actionDisabledReason}
                  onClick={copyConnectLink}
                >
                  {t("Copy connect link")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy || revoking}
                  disabledReason={actionDisabledReason}
                  onClick={() => startAdd("share")}
                >
                  {t("Share a link")}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy || revoking}
                  disabledReason={actionDisabledReason}
                  aria-haspopup="dialog"
                  onClick={() => startAdd()}
                >
                  <Plus aria-hidden className="icon-sm" />
                  {t("Connect")}
                </Button>
              </div>
            </div>
            <Surface variant="card" padding="none">
              <div className="network-workspace">
                <div className="network-toolbar">
                  <div className="network-toolbar-search">
                    <SearchInput
                      standalone
                      appearance="field"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder={t("Filter mesh…")}
                      aria-label={t("Filter mesh…")}
                    />
                  </div>
                  <SegmentedControl
                    label={t("Filter by connection type")}
                    value={kind}
                    onValueChange={setKind}
                    options={[
                      {
                        value: "all",
                        label: t("All"),
                        accessory:
                          graph.summary.computerCount +
                          graph.summary.phoneCount +
                          graph.summary.totalShareCount,
                      },
                      {
                        value: "computer",
                        label: t("Computers"),
                        accessory: graph.summary.computerCount,
                      },
                      { value: "phone", label: t("Phones"), accessory: graph.summary.phoneCount },
                      {
                        value: "share",
                        label: t("Shared"),
                        accessory: graph.summary.totalShareCount,
                      },
                    ]}
                  />
                </div>
                <Divider />
                {!loaded && loading ? (
                  <div className="p-4">
                    <LoadingText />
                  </div>
                ) : view === "flow" && (!filtered || nodes.length) ? (
                  <NetworkMeshCanvas
                    graph={visibleGraph}
                    selectedNodeId={selectedNode?.id ?? null}
                    onSelectNode={setSelected}
                    showAllShares={kind === "share"}
                  />
                ) : (
                  <NetworkListView
                    graph={visibleGraph}
                    selectedNodeId={selectedNode?.id ?? null}
                    onSelectNode={setSelected}
                    busy={busy || revoking}
                    onPairPhone={pairPhone}
                    onCleanupPhoneDuplicates={cleanupDuplicates}
                    onStopShare={(share) => void changeShare(share, "stop").catch(setActionError)}
                    stoppingShareId={shareAction?.kind === "stop" ? shareAction.id : undefined}
                    filtered={filtered}
                    onResetFilter={resetFilter}
                  />
                )}
                {selectedNode ? (
                  <NetworkNodeInspector
                    key={selectedNode.id}
                    node={selectedNode}
                    machines={machines}
                    onClose={() => setSelected(null)}
                    busy={busy || revoking}
                    localConnectScheme={currentScheme}
                    localConnectSchemeLoading={schemePending}
                    localConnectSchemeError={schemeError}
                    onGenerateConnectScheme={() => void generateScheme().catch(setActionError)}
                    onPairPhone={pairPhone}
                    version={
                      selectedVersion === buildIdentity?.buildId ? undefined : selectedVersion
                    }
                    needsUpdate={selectedMachine && needsUpdate[selectedMachine.id]}
                    canPairAgain={canPairAgain}
                    connectionNotice={connectionNotice}
                    canReconnect={selectedMachine && status[selectedMachine.id] === "offline"}
                    onSyncNow={(machine) => void syncNow(machine.id).catch(setActionError)}
                    onReconnect={(machine) => void begin(machine).catch(setActionError)}
                    onPairAgain={pairAgain}
                    onUpdateHost={(machine) => void begin(machine, true).catch(setActionError)}
                    onEditMachine={startEdit}
                    onRemoveMachine={startRemove}
                    onCleanupPhoneDuplicates={cleanupDuplicates}
                    onDevicesChanged={deviceChanged}
                    onStopShare={(share) => void changeShare(share, "stop").catch(setActionError)}
                    onStartShare={(share) => void changeShare(share, "start").catch(setActionError)}
                    stoppingShareId={shareAction?.kind === "stop" ? shareAction.id : undefined}
                    startingShareId={shareAction?.kind === "start" ? shareAction.id : undefined}
                  />
                ) : null}
              </div>
            </Surface>
          </div>
        </TabPanel>
        <TabPanel value="connection" keepMounted>
          <RemoteReconnectGroup leading={local ? <LocalHostModeSwitch variant="row" /> : null} />
        </TabPanel>
        <TabPanel value="access" keepMounted>
          <NetworkAdvancedSection
            active={selection.tab === "access"}
            localMachine={local?.machine}
            managedDevices={machines.map((machine) => (
              <ComputerDevices
                key={entryKey(machine)}
                machine={machine}
                entry={mesh.pairedEntries[entryKey(machine)]}
                onChanged={deviceChanged}
                onRetry={() => void mesh.retryPaired().catch(setActionError)}
              />
            ))}
          />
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
          {machineForm}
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
      {connect && !editing ? (
        <UnifiedConnectModal
          machines={machines}
          busy={busy || revoking}
          initialTab={connect.tab}
          initialMachineId={connect.machineId}
          onClose={closeForm}
          onPairConnectScheme={pairScheme}
          pairingConnectScheme={pairPending}
          pairConnectSchemeError={pairError}
          localConnectScheme={currentScheme}
          localConnectSchemeLoading={schemePending}
          localConnectSchemeError={schemeError}
          onGenerateConnectScheme={
            local ? () => void generateScheme().catch(setActionError) : undefined
          }
          onAddDiscovered={(plan) =>
            void begin(undefined, false, false, plan).catch(setActionError)
          }
          onPairedDiscovered={() => {
            closeForm();
            refresh();
          }}
          machineForm={machineForm}
          defaultManualOpen={Boolean(addDraft.target.trim()) || method === "url"}
          onPhonePaired={deviceChanged}
          shareDraftFor={(machine) => shareDraftFor(entryKey(machine))}
          shareSessionFor={shareSessionFor}
        />
      ) : null}
    </div>
  );
}
