import { MetaLine } from "../../../shared/ui/MetaLine";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { integrationServer } from "../../../shared/model/managedIntegrations";
import { allIntegrations, enabledIntegrations } from "./integrations/IntegrationsSettings";
import { useServiceSummaries } from "./integrations/useServiceSummaries";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { t, useLocale, useT } from "../../../shared/i18n";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { pathKey } from "../../../shared/lib/paths";
import { observeResize } from "../../../shared/lib/observeResize";
import { confirmInApp } from "../../../shared/model/appConfirm";
import { InlineTextAction } from "../../../shared/ui/ActionHost";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { StatusBadge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { ContinuousList } from "../../../shared/ui/ContinuousList";
import { CollectionRow } from "../../../shared/ui/CollectionRow";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Heading } from "../../../shared/ui/Heading";
import { InlineError } from "../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { Select as SharedSelect } from "../../../shared/ui/Select";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { StatusDot } from "../../../shared/ui/StatusDot";
import { Surface } from "../../../shared/ui/Surface";
import { TabList, TabPanel, Tabs } from "../../../shared/ui/Tabs";
import { Text } from "../../../shared/ui/Text";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { Group, Row, SettingsFeedback, Toggle } from "../../../shared/ui/settings";
import { Globe, MonitorSmartphone, Plus, RefreshCw, Server } from "../../../shared/ui/icons";
import { useRemoteMachines } from "../../connections/public/connections";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import { parseRemotePath, remoteProjectFor } from "../../connections/public/remoteProjects";
import type { RecentProject } from "../../projects";
import { SearchableProjectPicker } from "../../projects/public/SearchableProjectPicker";
import { useMcpHub } from "../hooks/useMcpHub";
import { useRemoteManagedIntegrations } from "../hooks/useRemoteManagedIntegrations";
import {
  canSignInMcp,
  formatMcpImportNotice,
  isMcpConnected,
  MCP_PROVIDER_LABELS,
  needsMcpSignIn,
  scopeLabel,
  type McpConnection,
  type McpLoadingPolicy,
} from "../model/mcp";
import {
  buildMcpCatalog,
  isBycodaManagedEntry,
  mcpEntryLabel,
  mcpEntrySearchText,
  mcpEntryStatus,
  type McpCatalogEntry,
  type McpEntryStatus,
} from "../model/mcpCatalog";
import {
  describeMcpConfigWarnings,
  getCachedMcpSettings,
  invalidateMcpSettings,
  loadMcpSettings,
  subscribeMcpSettings,
  type McpServerRow,
  type McpSettingsSnapshot,
} from "../model/mcpSettingsCache";
import { invokeMcpConfig, type RemoteMcpConfigTarget } from "../model/mcpConfigTarget";
import { errorText } from "../../../shared/lib/errors";
import {
  AddServerModal,
  ProviderIcon,
  scopeDescription,
  type AddedMcpServer,
  type Provider,
} from "./McpAddServer";
import {
  McpServerDetail,
  sourceLabel,
  STATUS_TONE,
  statusLabel,
  type McpRowActions,
} from "./McpServerDetail";
import { McpBuiltInTools } from "./McpBuiltInTools";
import styles from "./McpSettings.module.css";

type Scope = McpConnection["scope"];
type ServersTab = "managed" | "discovered";
const serverRowKey = (server: McpServerRow) =>
  `${server.provider}:${server.scope}:${server.configPath}:${server.name}`;
const canToggleMcp = (server: McpServerRow) =>
  !!server.configPath && ["claude", "codex", "opencode"].includes(server.provider);

function actionErrorText(cause: unknown, provider?: Provider): string {
  const text = errorText(cause);
  if (provider && /CLI not found/i.test(text)) {
    return provider === "cursor"
      ? t(
          "Cursor CLI (cursor-agent) is not installed. Install it to sign in from here, or sign in to this server inside Cursor.",
        )
      : t("{p0} CLI is not installed. Install it to sign in from here.", {
          p0: MCP_PROVIDER_LABELS[provider],
        });
  }
  return text;
}

function WarningBadgeTooltip({
  label,
  details,
  children,
}: {
  label: string;
  details?: readonly string[];
  children: ReactNode;
}) {
  return (
    <Tooltip asChild wide label={label} details={details}>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard focus reveals the warning tooltip. */}
      <span tabIndex={0} role="img" aria-label={label} className="inline-flex shrink-0">
        {children}
      </span>
    </Tooltip>
  );
}

/** Single provider icon for an agent-discovered row when it comes from one known provider. */
function discoveredLeadingIcon(entry: McpCatalogEntry): ReactNode {
  const providers = new Set<Provider>();
  for (const config of entry.configs) providers.add(config.provider);
  for (const source of entry.hub?.sources ?? []) {
    if (source.startsWith("claude")) providers.add("claude");
    else if (source.startsWith("codex")) providers.add("codex");
    else if (source.startsWith("opencode")) providers.add("opencode");
    else if (source.startsWith("cursor")) providers.add("cursor");
  }
  if (providers.size === 1) {
    const [only] = providers;
    return <ProviderIcon provider={only} />;
  }
  return <Server className="icon-md" strokeWidth={1.5} />;
}

export function McpSettings({
  cwd,
  recents = [],
  byShootRequest,
}: {
  cwd: string;
  recents?: RecentProject[];
  byShootRequest?: number;
}) {
  useLocale();
  const [view, setView] = useRetainedState<"global" | "project">("mcp:view", "global");
  const globalOnly = view === "global";
  const [selection, setSelection] = useState({ initialCwd: cwd, project: cwd });
  const project = selection.initialCwd === cwd ? selection.project : cwd;
  const [globalMachineId, setGlobalMachineId] = useRetainedState("mcp:machine", "");
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sync the retained target with an explicit local app handoff.
  useEffect(() => {
    if (byShootRequest === undefined) return;
    setGlobalMachineId("");
    setView("global");
  }, [byShootRequest, setGlobalMachineId, setView]);
  const inventory = useRemoteMachines();
  const machines = inventory.machines.filter((machine) => !isLocalSyncMachine(machine));
  const source = parseRemotePath(project);
  const projectRecord = source ? remoteProjectFor(project) : undefined;
  const machine = globalOnly
    ? machines.find((item) => item.id === globalMachineId)
    : source && machines.find((item) => item.environmentId === source.environmentId);
  const needsRemote = globalOnly ? globalMachineId !== "" : !!source;
  const remote = machine
    ? {
        machineId: machine.id,
        environmentId: machine.environmentId,
        projectId: globalOnly ? undefined : projectRecord?.projectId,
      }
    : undefined;
  const machineName = machine?.name ?? t("This computer");
  const targetUnavailableTitle =
    needsRemote && !machine
      ? t("This computer is no longer available in Settings → Devices & sharing.")
      : source && !globalOnly && !projectRecord
        ? t("Open this project from Settings → Devices & sharing to manage its MCP servers.")
        : "";
  const targetCwd = globalOnly ? "~" : (source?.hostPath ?? project);
  const remoteMachineId = remote?.machineId;
  const remoteProjectId = remote?.projectId;
  const projectPicker = (disabled = false) => (
    <div className={styles.scopeControls}>
      <SegmentedControl
        label={t("Scope")}
        value={view}
        onValueChange={(value) => setView(value as "global" | "project")}
        options={[
          {
            value: "global",
            label: t("Global"),
            disabled,
            icon: <Globe className="icon-sm" strokeWidth={1.5} />,
          },
          { value: "project", label: t("Project"), disabled },
        ]}
      />
      {globalOnly ? (
        <SharedSelect
          hideLabel
          label={t("Computer")}
          value={globalMachineId || "local"}
          disabled={disabled}
          options={[
            {
              value: "local",
              label: t("This computer"),
              icon: <MonitorSmartphone className="icon-sm" strokeWidth={1.5} />,
            },
            ...machines.map((item) => ({
              value: item.id,
              label: item.name,
              icon: <Server className="icon-sm" strokeWidth={1.5} />,
            })),
            ...(globalMachineId && !machine
              ? [{ value: globalMachineId, label: t("Unavailable machine"), disabled: true }]
              : []),
          ]}
          onValueChange={(id) => setGlobalMachineId(id === "local" ? "" : id)}
        />
      ) : (
        <>
          <SearchableProjectPicker
            cwd={project}
            railCwd={cwd}
            recents={recents}
            needsMachine
            chooseLabel={t("Choose project")}
            disabled={disabled}
            appearance="filled"
            className="w-fit max-w-full min-w-0"
            buttonClassName="max-w-full"
            onSelectProject={(path) => setSelection({ initialCwd: cwd, project: path })}
          />
          <Text
            size="caption"
            tone="secondary"
            className="inline-flex min-w-0 items-center gap-1.5"
          >
            {needsRemote ? (
              <Server className="icon-sm shrink-0" strokeWidth={1.5} />
            ) : (
              <MonitorSmartphone className="icon-sm shrink-0" strokeWidth={1.5} />
            )}
            <Text as="span" size="inherit" tone="inherit" truncate>
              {machine?.name ?? (needsRemote ? t("Remote computer") : machineName)}
            </Text>
          </Text>
        </>
      )}
    </div>
  );
  return (
    <div className="settings-topics">
      {targetUnavailableTitle ? (
        <div
          className={styles.connections}
          id="setting-mcp-servers"
          data-setting-id="mcp-servers"
          tabIndex={-1}
        >
          {projectPicker()}
          {needsRemote && !machine && inventory.loading ? (
            <SkeletonList
              rows={3}
              framed
              leading="icon"
              lines={2}
              trailing="control"
              density="comfortable"
              seed={1}
              label={t("Loading…")}
            />
          ) : (
            <SettingsFeedback
              state="error"
              action={{ label: t("Retry"), onClick: inventory.refresh }}
              extra={inventory.error ? <ErrorDetails detail={inventory.error} /> : undefined}
            >
              {inventory.error
                ? t("Could not load MCP computers and projects.")
                : targetUnavailableTitle}
            </SettingsFeedback>
          )}
        </div>
      ) : (
        <McpConnections
          key={JSON.stringify([
            targetCwd,
            view,
            remoteMachineId,
            remote?.environmentId,
            remoteProjectId,
          ])}
          cwd={targetCwd}
          globalOnly={globalOnly}
          projectPicker={projectPicker}
          remote={remote}
          machineName={machineName}
        />
      )}
    </div>
  );
}

function McpConnections({
  cwd,
  globalOnly,
  projectPicker,
  remote,
  machineName,
}: {
  cwd: string;
  globalOnly: boolean;
  projectPicker: (disabled?: boolean) => ReactNode;
  remote?: RemoteMcpConfigTarget;
  machineName: string;
}) {
  const translate = useT();
  useLocale();
  const cached = getCachedMcpSettings(cwd, globalOnly, remote);
  const [servers, setServers] = useState<McpServerRow[]>(cached?.servers ?? []);
  const stateKey = `mcp-connections:${remote?.machineId ?? "local"}:${pathKey(cwd)}:${globalOnly ? "global" : "project"}`;
  const [signInOnly, setSignInOnly] = useState(false);
  const [query, setQuery] = useRetainedState(`${stateKey}:query`, "");
  const [serverTab, setServerTab] = useState<{ tab: ServersTab; search: string }>();
  const [repairName, setRepairName] = useState<string>();
  const [selected, setSelected] = useState<McpCatalogEntry | null>(null);
  const [added, setAdded] = useState<AddedMcpServer | null>(null);
  const [actionError, setActionError] = useState("");
  const [importNotice, setImportNotice] = useState("");
  const [loading, setLoading] = useState(!cached);
  const [busy, setBusy] = useState("");
  const [importingName, setImportingName] = useState("");
  const busyRef = useRef(false);
  const [error, setError] = useState(cached?.error ?? "");
  const [configWarnings, setConfigWarnings] = useState(cached?.configWarnings ?? []);
  const [nativeConfigAvailable, setNativeConfigAvailable] = useState(cached?.nativeConfigAvailable);
  const [addOpen, setAddOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<McpServerRow | null>(null);
  const [removeScope, setRemoveScope] = useState<Scope>("local");
  const localServices = !remote && isTauri();
  const services = useServiceSummaries(localServices);
  const remoteIntegrations = useRemoteManagedIntegrations(remote, globalOnly);
  const refreshGeneration = useRef(0);
  const hub = useMcpHub(cwd, globalOnly, remote);

  function applySnapshot(snapshot: McpSettingsSnapshot) {
    setServers(snapshot.servers);
    setError(snapshot.error);
    setConfigWarnings(snapshot.configWarnings ?? []);
    setNativeConfigAvailable(snapshot.nativeConfigAvailable);
    setLoading(false);
  }

  // Reason: the shared discovery cache publishes provider discoveries; mirror them here.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- subscribes to the shared MCP discovery store for this view
  useEffect(
    () => subscribeMcpSettings(cwd, applySnapshot, globalOnly, remote),
    [cwd, globalOnly, remote],
  );

  async function refresh(force = true, checkResult = false) {
    const generation = ++refreshGeneration.current;
    if (force && localServices) void services.refresh();
    if (force && remote) void remoteIntegrations.refresh().catch(() => undefined);
    const previous = getCachedMcpSettings(cwd, globalOnly, remote);
    if (force) invalidateMcpSettings(cwd, remote);
    setLoading(force || !previous);
    const [snapshot] = await Promise.all([
      loadMcpSettings(cwd, force, { claudeHealth: false, globalOnly, remote }),
      force ? hub.refresh() : Promise.resolve(),
    ]);
    if (generation === refreshGeneration.current)
      applySnapshot(getCachedMcpSettings(cwd, globalOnly, remote) ?? snapshot);
    if (checkResult && snapshot.error) throw new Error(snapshot.error);
  }

  // Reason: read discovery once per view; later reads come from Refresh or a configuration change.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- loads provider discovery for this view; generation drops stale results
  useEffect(() => {
    void refresh(false);
    return () => {
      refreshGeneration.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh is recreated per render; the view identity is the key
  }, [cwd, globalOnly]);

  const catalog = buildMcpCatalog(servers, hub.loading, hub.oauth);
  const statusOf = (entry: McpCatalogEntry): McpEntryStatus =>
    mcpEntryStatus(
      entry,
      (row) => isMcpConnected(row.status),
      (row) => needsMcpSignIn(row),
      entry.hub && hub.checks?.get(entry.hub.name),
    );

  const managedAvailable = Boolean(hub.loading?.managedServers);
  const byShoot = catalog.find((entry) =>
    [
      entry.name,
      entry.hub?.name,
      entry.hub?.managed?.name,
      ...entry.configs.map((row) => row.name),
    ].some((name) => name?.toLowerCase() === "byshoot"),
  );
  const localHub = globalOnly && !remote && isTauri();
  const byShootBusy =
    loading || hub.pending || hub.saving || !!hub.busy || !!busy || !!importingName;
  const byShootUnavailable =
    !byShoot &&
    (!managedAvailable || !hub.manageServer || !!hub.error || !!error || hub.loading?.corrupt);

  function openByShoot() {
    if (!localHub || byShootBusy || byShootUnavailable) return;
    if (byShoot) {
      setAdded(null);
      setSelected(byShoot);
      return;
    }
    const manage = hub.manageServer;
    if (!manage) return;
    void run("byshoot", "add", async () => {
      const command = await invoke<string | null>("mcp_byshoot_cli");
      if (!command) throw new Error(`ByShoot, ${t("Not installed")}`);
      await manage("user", { action: "add", name: "byshoot", config: { command, args: ["mcp"] } });
      resetSearch();
      selectServerTab("managed");
      setSelected(null);
      setAdded({ name: "byshoot", provider: "hub", scope: "user" });
      await refresh(true, true);
    });
  }
  const managedCatalog = catalog.filter((entry) => isBycodaManagedEntry(entry, managedAvailable));
  const discoveredCatalog = catalog.filter(
    (entry) => !isBycodaManagedEntry(entry, managedAvailable),
  );

  const search = query.trim().toLocaleLowerCase();
  const matchesSearch = (entry: McpCatalogEntry) =>
    !search ||
    mcpEntrySearchText(
      entry,
      (row) => `${MCP_PROVIDER_LABELS[row.provider]} ${scopeLabel(row.scope)}`,
    ).includes(search);

  function needsCredentials(entry: McpCatalogEntry) {
    const check = entry.hub && hub.checks?.get(entry.hub.name);
    return !!check && "failed" in check && check.reason === "credentials";
  }
  function needsAccess(entry: McpCatalogEntry) {
    const status = statusOf(entry);
    return (
      status === "sign-in" ||
      status === "expired" ||
      (status === "failed" && needsCredentials(entry))
    );
  }
  const signInCount = managedCatalog.filter(needsAccess).length;
  const filteringAccess = signInOnly && signInCount > 0;
  const managedLabel = t("Managed by {p0}", { p0: "Bycoda" });
  const remoteProviderSet = remote ? new Set<string>(remoteIntegrations.providers) : undefined;
  const integrations = !filteringAccess
    ? localServices
      ? enabledIntegrations().flatMap(({ id, name, icon, capability }) => {
          const service = services.summaries[id];
          if (service?.state !== "connected" && !service?.hasConnectedAccount) return [];
          const title = name();
          const server = integrationServer(id);
          const detail = capability === "messages" ? "status" : "list";
          if (
            search &&
            ![title, server, managedLabel, service.account, detail].some((value) =>
              value?.toLocaleLowerCase().includes(search),
            )
          )
            return [];
          return [{ nativeIntegration: true as const, name: server, title, icon, detail }];
        })
      : remoteProviderSet && remoteProviderSet.size > 0
        ? allIntegrations().flatMap(({ id, name, icon, capability }) => {
            if (!remoteProviderSet.has(id)) return [];
            const title = name();
            const server = integrationServer(id);
            const detail = capability === "messages" ? "status" : "list";
            if (
              search &&
              ![title, server, managedLabel, detail].some((value) =>
                value?.toLocaleLowerCase().includes(search),
              )
            )
              return [];
            return [{ nativeIntegration: true as const, name: server, title, icon, detail }];
          })
        : []
    : [];
  const visibleManaged = [
    ...integrations,
    ...managedCatalog.filter(
      (entry) => matchesSearch(entry) && (!filteringAccess || needsAccess(entry)),
    ),
  ];
  const visibleDiscovered = discoveredCatalog.filter(matchesSearch);
  const activeTab =
    serverTab?.search === search
      ? serverTab.tab
      : visibleDiscovered.length && !visibleManaged.length && !filteringAccess
        ? "discovered"
        : search && visibleManaged.length && !visibleDiscovered.length
          ? "managed"
          : (serverTab?.tab ?? "managed");
  const showDiscovered = activeTab === "discovered";
  const [wide, setWide] = useState(false);
  function observeCatalogWidth(node: HTMLDivElement | null) {
    if (node) return observeResize(node, (entry) => setWide(entry.contentRect.width >= 900));
  }

  function selectServerTab(tab: ServersTab) {
    if (tab === "discovered") setSignInOnly(false);
    setServerTab({ tab, search });
  }

  const resetSearch = () => {
    setSignInOnly(false);
    setQuery("");
  };

  async function run(server: McpServerRow | string, action: string, work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(`${typeof server === "string" ? server : serverRowKey(server)}:${action}`);
    setActionError("");
    try {
      await work();
    } catch (cause) {
      setActionError(
        actionErrorText(cause, typeof server === "string" ? undefined : server.provider),
      );
    } finally {
      busyRef.current = false;
      setBusy("");
    }
  }

  async function importDiscovered(entry: McpCatalogEntry) {
    if (busyRef.current || importingName) return;
    if (!entry.hub || !hub.importServer) return;
    busyRef.current = true;
    setImportingName(entry.name);
    setActionError("");
    setImportNotice("");
    try {
      const scope = globalOnly ? "user" : "project";
      const result = await hub.importServer(scope, entry.hub.name);
      setSignInOnly(false);
      selectServerTab("managed");
      const notice = formatMcpImportNotice(entry.name, result, translate);
      if (notice) setImportNotice(notice);
      if (result.needsCredentials) {
        setSelected(null);
        setAdded({ provider: "hub", name: result.name, scope });
        setRepairName(result.hubName);
      } else if (result.needsSignIn) {
        void hub.signIn(result.hubName);
      }
    } catch (cause) {
      setActionError(errorText(cause));
    } finally {
      busyRef.current = false;
      setImportingName("");
    }
  }

  const canToggle = (server: McpServerRow) =>
    canToggleMcp(server) && !(globalOnly && server.provider === "claude");

  const actions: McpRowActions = {
    locked: loading || busy !== "" || importingName !== "",
    busyKey: busy,
    canToggle,
    toggleBlockedReason: (server) =>
      canToggle(server)
        ? undefined
        : globalOnly && server.provider === "claude"
          ? t("Select a project to change Claude Code permissions.")
          : t("{p0} does not support turning servers off here.", {
              p0: MCP_PROVIDER_LABELS[server.provider],
            }),
    refresh: () => refresh(),
    setEnabled: (server) =>
      run(server, "toggle", async () => {
        if (!canToggle(server)) return;
        await invokeMcpConfig(
          "mcp_set_enabled",
          {
            cwd,
            provider: server.provider,
            name: server.name,
            scope: server.scope,
            configPath: server.configPath,
            enabled: server.enabled === false,
            expectedEnabled: server.enabled !== false,
            ...(globalOnly ? { globalOnly: true } : {}),
          },
          remote,
        );
        await refresh();
      }),
    providerSignIn: (server) =>
      run(server, "login", async () => {
        if (!canSignInMcp(server) || remote) return;
        await invokeMcpConfig("mcp_provider_login", {
          cwd,
          provider: server.provider,
          name: server.name,
        });
        await refresh();
      }),
    remove: async (server) => {
      if (!server.configPath) {
        setRemoveScope("local");
        setRemoveTarget(server);
        return;
      }
      const confirmed = await confirmInApp({
        title: t("Remove MCP server?"),
        message: t(
          "“{p0}” is removed from the {p1} scope. Conversations that use it lose its tools; you can add it again later.",
          { p0: server.name, p1: scopeLabel(server.scope) },
        ),
        confirmLabel: t("Remove server"),
        tone: "danger",
      });
      if (!confirmed) return;
      await run(server, "remove", async () => {
        await invokeMcpConfig(
          "claude_mcp_remove",
          {
            cwd,
            name: server.name,
            scope: server.scope,
            ...(remote ? { configPath: server.configPath } : {}),
          },
          remote,
        );
        await refresh();
      });
    },
  };

  function quickSignIn(entry: McpCatalogEntry) {
    const hubEntry = entry.hub;
    if (
      hubEntry?.kind === "http" &&
      (hubEntry.oauth !== "signed-in" || statusOf(entry) === "expired")
    )
      return () => void hub.signIn(hubEntry.name);
    if (remote) return undefined;
    const row = entry.configs.find((config) => needsMcpSignIn(config));
    return row ? () => void actions.providerSignIn(row) : undefined;
  }

  const current = selected
    ? catalog.find((entry) => entry.name === selected.name)
    : added &&
      catalog.find((entry) =>
        added.provider === "hub"
          ? entry.hub?.managed?.name === added.name && entry.hub.managed.scope === added.scope
          : entry.configs.some(
              (row) =>
                row.provider === added.provider &&
                row.name === added.name &&
                row.scope === added.scope,
            ),
      );
  const open = current ?? selected;
  const policy = hub.loading?.policy;
  const checkingServers = loading || (!!remote && hub.pending);
  const discovery = hub.loading?.discovery;
  const conflictSet = new Set(discovery?.conflicts ?? []);
  const changedSet = new Set(discovery?.changed ?? []);
  const removedSet = new Set(discovery?.removed ?? []);
  const configWarningLines = [
    ...configWarnings.map((warning) => `${warning.configPath}: ${warning.message}`),
    ...new Set(
      (discovery?.warnings ?? []).map(
        ({ path, reason }) =>
          `${path} — ${reason === "unsupported" ? t("Unsupported MCP configuration") : reason === "invalid" ? t("Invalid configuration") : t("Could not read file")}`,
      ),
    ),
  ];
  const warningItems = [
    ...configWarningLines,
    ...(discovery?.conflicts.length
      ? [
          t("Multiple connections found in the same scope. Using the first for {p0}.", {
            p0: [...new Set(discovery.conflicts)].join(", "),
          }),
        ]
      : []),
    ...(discovery && (discovery.changed.length || discovery.removed.length)
      ? [
          t("Source settings changed or were removed. Keeping the saved connection for {p0}.", {
            p0: [...new Set([...discovery.changed, ...discovery.removed])].join(", "),
          }),
        ]
      : []),
    ...(hub.loading?.nativeMcpMayLoad?.length
      ? [
          t("Native MCP loading may still be enabled for {p0}.", {
            p0: hub.loading.nativeMcpMayLoad.map(sourceLabel).join(", "),
          }),
        ]
      : []),
  ];

  function rowWarningFor(entry: McpCatalogEntry): string | undefined {
    const hubName = entry.hub?.name;
    const parts: string[] = [];
    if (entry.hub?.imported?.source === "changed" || (hubName && changedSet.has(hubName)))
      parts.push(t("Source settings changed. Open to update."));
    else if (entry.hub?.imported?.source === "removed" || (hubName && removedSet.has(hubName)))
      parts.push(t("Source settings removed. Open to remove."));
    if (hubName && conflictSet.has(hubName))
      parts.push(t("Multiple connections found in the same scope; using the first."));
    return parts.length ? parts.join(" ") : undefined;
  }

  function renderRowWarning(message: string) {
    return (
      <WarningBadgeTooltip label={message}>
        <StatusBadge status="warning" iconOnly size="xs" />
      </WarningBadgeTooltip>
    );
  }

  function renderServers(showDiscovered: boolean) {
    const visibleServers = showDiscovered ? visibleDiscovered : visibleManaged;
    return checkingServers && catalog.length === 0 && !visibleServers.length ? (
      <SkeletonList
        rows={3}
        framed
        leading="icon"
        lines={2}
        trailing="control"
        density="comfortable"
        seed={2}
        label={t("Checking servers…")}
      />
    ) : !visibleServers.length ? (
      search || (!showDiscovered && filteringAccess) ? (
        <EmptyState
          size="inline"
          context="list"
          kind="filtered"
          onReset={resetSearch}
          title={t("No MCP servers match your search.")}
        />
      ) : configWarningLines.length > 0 ? (
        <InlineError
          details={[describeMcpConfigWarnings(configWarnings), ...configWarningLines]
            .filter(Boolean)
            .filter((line, idx, all) => all.indexOf(line) === idx)
            .join("\n")}
          retry={{ onRetry: () => void refresh(), pending: loading || hub.pending }}
        >
          {discovery?.warnings.length
            ? t("Some MCP settings could not be imported.")
            : t("Some MCP configuration files could not be read, so their servers are not listed.")}
        </InlineError>
      ) : error || (!!remote && hub.error) ? null : (
        <EmptyState
          size="inline"
          context="list"
          title={
            showDiscovered
              ? t("No additional servers found in your agents")
              : t("No MCP servers configured. Add a server or choose another project.")
          }
        />
      )
    ) : (
      <>
        {!showDiscovered ? (
          <Surface variant="card" frame="card" radius="card" padding="none">
            <ContinuousList
              rowAppearance="settings"
              items={visibleManaged}
              itemKey={(entry) => entry.name}
              stateKey={`${stateKey}:managed:${filteringAccess ? "sign-in" : "all"}`}
              estimateSize={40}
              renderItem={(entry) => {
                if ("nativeIntegration" in entry)
                  return (
                    <CollectionRow
                      key={entry.name}
                      leading={entry.icon}
                      title={entry.title}
                      secondary={<MetaLine items={[entry.name, entry.detail]} />}
                      trailing={managedLabel}
                    />
                  );
                const status = statusOf(entry);
                const signingIn = !!hub.signingIn && hub.signingIn === entry.hub?.name;
                // A session asked the owner to sign in here; signing in answers it.
                const requested =
                  !!entry.hub &&
                  !!hub.signInRequests?.some((request) => request.server === entry.hub!.name);
                const signIn =
                  status === "sign-in" || status === "expired" || requested
                    ? quickSignIn(entry)
                    : undefined;
                const transport = (
                  entry.hub?.kind ??
                  entry.configs[0]?.transport ??
                  ""
                ).toUpperCase();
                const account = entry.hub?.profile
                  ? !globalOnly
                    ? [
                        entry.hub.profile,
                        entry.hub.oauthInherited ? t("Global account") : t("Project account"),
                      ]
                    : entry.hub.profile
                  : entry.hub?.projectCredentialsConfigured && !globalOnly
                    ? t("Project credentials")
                    : entry.hub?.credentialsConfigured
                      ? t("Saved credentials")
                      : entry.hub?.oauth === "signed-in"
                        ? globalOnly
                          ? undefined
                          : entry.hub.oauthInherited
                            ? t("Global account")
                            : t("Project account")
                        : undefined;
                const loadingText =
                  status !== "off" && entry.hub?.direct && policy?.mode === "onDemand"
                    ? t("Starts with session")
                    : undefined;
                const rowWarning = rowWarningFor(entry);
                const owned = entry.hub?.managed ?? entry.hub?.imported;
                const manageServer = hub.manageServer;
                const [provider] = entry.configs;
                const toggle =
                  owned && manageServer && !entry.hub?.gatewayClient
                    ? {
                        on: owned.enabled,
                        scope: scopeLabel(owned.scope),
                        change: () =>
                          void run(entry.name, "toggle", async () => {
                            await manageServer(owned.scope, {
                              action: "setEnabled",
                              name: owned.name,
                              revision: owned.revision,
                              enabled: !owned.enabled,
                            });
                          }),
                      }
                    : !entry.hub && entry.configs.length === 1 && canToggle(provider)
                      ? {
                          on: provider.enabled !== false,
                          scope: `${MCP_PROVIDER_LABELS[provider.provider]}, ${scopeLabel(provider.scope)}`,
                          change: () => void actions.setEnabled(provider),
                        }
                      : undefined;
                const repair = status === "failed" && needsCredentials(entry);
                const rowAction =
                  signingIn && hub.cancelSignIn ? (
                    <InlineTextAction reveal="always" onClick={hub.cancelSignIn}>
                      {t("Cancel")}
                    </InlineTextAction>
                  ) : repair ? (
                    <InlineTextAction
                      reveal="always"
                      disabled={actions.locked || !!hub.busy || !!hub.signingIn}
                      onClick={() => {
                        setAdded(null);
                        setRepairName(entry.name);
                        setSelected(entry);
                      }}
                    >
                      {t("Reconnect")}
                    </InlineTextAction>
                  ) : signIn ? (
                    <InlineTextAction
                      reveal="always"
                      disabled={actions.locked || !!hub.busy || !!hub.signingIn}
                      onClick={signIn}
                    >
                      {status === "expired" ? t("Reconnect") : t("Sign in")}
                    </InlineTextAction>
                  ) : toggle ? (
                    <Toggle
                      label={t("Enable {p0} in {p1}", {
                        p0: mcpEntryLabel(entry),
                        p1: toggle.scope,
                      })}
                      on={toggle.on}
                      disabled={actions.locked || !!hub.busy || !!hub.signingIn}
                      onChange={toggle.change}
                    />
                  ) : undefined;
                // A failed connection is re-tested from the row; the detail keeps the full check.
                const hubName = entry.hub?.name;
                const checkConnection = hub.checkConnection;
                const recheck =
                  status === "failed" &&
                  !repair &&
                  hubName &&
                  checkConnection &&
                  !signIn &&
                  !signingIn ? (
                    <InlineTextAction
                      reveal="always"
                      loading={busy === `${entry.name}:check`}
                      disabled={actions.locked || !!hub.busy || busy !== ""}
                      onClick={() =>
                        void run(entry.name, "check", async () => {
                          await checkConnection(hubName);
                        })
                      }
                    >
                      {t("Check again")}
                    </InlineTextAction>
                  ) : undefined;
                const trailingText =
                  repair ||
                  status === "configured" ||
                  (status === "sign-in" && (signIn || signingIn))
                    ? undefined
                    : statusLabel(status);
                return (
                  <CollectionRow
                    key={entry.name}
                    interactionOpen
                    leading={
                      <StatusDot
                        tone={status === "off" ? "muted" : STATUS_TONE[status]}
                        label={statusLabel(status)}
                      />
                    }
                    title={mcpEntryLabel(entry)}
                    secondary={
                      <MetaLine
                        items={[
                          transport,
                          entry.hub?.gatewayClient ? t("Connects to bycoda") : undefined,
                          entry.hub?.overridesGlobal ? t("Overrides global connection") : undefined,
                          requested ? t("Sign-in requested") : undefined,
                          repair ? t("Connection failed") : account,
                          loadingText,
                        ]}
                      />
                    }
                    trailing={rowWarning || rowAction || recheck ? undefined : trailingText}
                    action={
                      rowWarning || rowAction || recheck ? (
                        <span className={styles.rowActions}>
                          {trailingText &&
                            (!toggle ||
                              (status === "off" && (signIn || (signingIn && hub.cancelSignIn))) ||
                              status === "failed" ||
                              status === "expired") && (
                              <Text as="span" size="caption" tone="secondary">
                                {trailingText}
                              </Text>
                            )}
                          {rowWarning ? renderRowWarning(rowWarning) : null}
                          {recheck}
                          {rowAction}
                        </span>
                      ) : undefined
                    }
                    onOpen={() => {
                      setAdded(null);
                      setSelected(entry);
                    }}
                    primary={{ "aria-label": t("Open {p0}", { p0: mcpEntryLabel(entry) }) }}
                  />
                );
              }}
            />
          </Surface>
        ) : (
          <Surface variant="card" frame="card" radius="card" padding="none">
            <ContinuousList
              rowAppearance="settings"
              items={visibleDiscovered}
              itemKey={(entry) => entry.name}
              stateKey={`${stateKey}:discovered`}
              estimateSize={40}
              renderItem={(entry) => {
                const transport = (
                  entry.hub?.kind ??
                  entry.configs[0]?.transport ??
                  ""
                ).toUpperCase();
                const foundIn = [
                  ...new Set([
                    ...entry.configs.map((config) => MCP_PROVIDER_LABELS[config.provider]),
                    ...(entry.hub?.sources ?? []).map(sourceLabel),
                  ]),
                ].join(", ");
                const addingThis = importingName === entry.name;
                const canImport = entry.hub && hub.importServer;
                const openDetails = () => {
                  setAdded(null);
                  setSelected(entry);
                };
                const rowWarning = rowWarningFor(entry);
                return (
                  <CollectionRow
                    key={entry.name}
                    interactionOpen
                    leading={discoveredLeadingIcon(entry)}
                    title={mcpEntryLabel(entry)}
                    secondary={<MetaLine items={[transport, foundIn]} />}
                    action={
                      <span className={styles.rowActions}>
                        {rowWarning ? renderRowWarning(rowWarning) : null}
                        <InlineTextAction
                          reveal="always"
                          disabled={actions.locked || !!hub.busy || !!hub.signingIn}
                          onClick={canImport ? () => void importDiscovered(entry) : openDetails}
                        >
                          {addingThis ? t("Adding…") : canImport ? t("Add") : t("Details")}
                        </InlineTextAction>
                      </span>
                    }
                    onOpen={openDetails}
                    primary={{ "aria-label": t("Open {p0}", { p0: mcpEntryLabel(entry) }) }}
                  />
                );
              }}
            />
          </Surface>
        )}
      </>
    );
  }
  return (
    <div
      ref={observeCatalogWidth}
      id="setting-mcp-servers"
      data-setting-id="mcp-servers"
      tabIndex={-1}
      className={styles.connections}
    >
      <div className={styles.toolbar}>
        {projectPicker(busy !== "" || importingName !== "" || hub.saving || !!hub.busy)}
        <div className={styles.search}>
          <SearchInput
            appearance="field"
            aria-label={t("Search MCP servers")}
            type="search"
            placeholder={t("Search MCP servers")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <div className={styles.filters}>
          {warningItems.length > 0 ? (
            <WarningBadgeTooltip
              label={t("Warnings: {p0}", { p0: warningItems.length })}
              details={warningItems}
            >
              <StatusBadge status="warning" size="sm">
                {warningItems.length}
              </StatusBadge>
            </WarningBadgeTooltip>
          ) : null}
          {signInCount > 0 ? (
            <Button
              size="sm"
              variant={filteringAccess ? "secondary" : "ghost"}
              aria-pressed={filteringAccess}
              onClick={() => {
                setSignInOnly(!filteringAccess);
                selectServerTab("managed");
              }}
            >
              <StatusDot tone="warning" />
              {t("Needs sign-in: {p0}", { p0: signInCount })}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            label={t("Refresh")}
            loading={loading && !error && !(checkingServers && catalog.length === 0)}
            disabled={loading || busy !== "" || importingName !== ""}
            disabledReason={t("Wait for the current operation to finish")}
            onClick={() => void refresh()}
          >
            <RefreshCw className="icon-sm" strokeWidth={1.5} />
          </Button>
        </div>
        <Button
          className={styles.addServer}
          variant="primary"
          size="sm"
          disabled={
            hub.pending ||
            (!!remote &&
              (loading || (!hub.manageServer && (!!error || nativeConfigAvailable === false))))
          }
          disabledReason={
            hub.pending || (!!remote && loading)
              ? t("Checking servers…")
              : t("Server settings are unavailable on this computer.")
          }
          onClick={() => setAddOpen(true)}
        >
          <Plus className="icon-sm" strokeWidth={1.5} />
          <span>{t("Add server")}</span>
        </Button>
      </div>
      {nativeConfigAvailable === false && !hub.manageServer ? (
        <SettingsFeedback state="warning">
          {t("Install the updated bycoda desktop app on {p0} to edit provider configuration.", {
            p0: machineName,
          })}
        </SettingsFeedback>
      ) : null}
      {importNotice ? (
        <SettingsFeedback
          state="warning"
          action={{ label: t("Dismiss"), onClick: () => setImportNotice("") }}
        >
          {importNotice}
        </SettingsFeedback>
      ) : null}
      {actionError && !removeTarget ? (
        <InlineError
          details={actionError}
          secondaryAction={{ label: t("Dismiss"), onClick: () => setActionError("") }}
        />
      ) : null}
      {error ? (
        <InlineError details={error} retry={{ onRetry: () => void refresh(), pending: loading }}>
          {servers.length ? t("Showing the last successful result.") : undefined}
        </InlineError>
      ) : null}
      {wide && discoveredCatalog.length > 0 ? (
        <div className={styles.catalog}>
          {(["managed", "discovered"] as const).map((tab) => {
            const found = tab === "discovered";
            const label = found ? t("Found in your agents") : t("MCP servers");
            return (
              <section key={tab} aria-label={label} className={styles.column}>
                <Heading level={3} size="item">
                  <span className={styles.heading}>
                    {label}
                    <Text as="span" size="caption" tone="secondary">
                      {found ? visibleDiscovered.length : visibleManaged.length}
                    </Text>
                  </span>
                </Heading>
                {renderServers(found)}
              </section>
            );
          })}
        </div>
      ) : (
        <Tabs value={activeTab} onValueChange={selectServerTab} panels="shared">
          <TabList
            label={t("MCP servers")}
            appearance="track"
            scroll="wrap"
            items={[
              { value: "managed", label: t("MCP servers"), count: visibleManaged.length },
              {
                value: "discovered",
                label: t("Found in your agents"),
                count: visibleDiscovered.length,
              },
            ]}
          />
          <TabPanel>{renderServers(showDiscovered)}</TabPanel>
        </Tabs>
      )}
      {hub.waiting ? (
        <SettingsFeedback state="loading" immediate>
          {t("Finish signing in in your browser…")}
        </SettingsFeedback>
      ) : null}
      {hub.error && !open ? (
        <InlineError
          details={hub.error}
          secondaryAction={{ label: t("Dismiss"), onClick: hub.dismissError }}
        />
      ) : null}
      <Group
        title={t("Session startup")}
        feedback={
          hub.loading?.corrupt ? (
            <SettingsFeedback
              state="error"
              action={{ label: t("Reset"), onClick: () => void hub.repairLoading() }}
            >
              {t(
                "The MCP loading file is unreadable, so servers load on demand. Repair it to save changes.",
              )}
            </SettingsFeedback>
          ) : undefined
        }
      >
        <Row
          id="mcp-loading"
          label={t("Start MCP servers")}
          description={
            remote
              ? t("Applies to new sessions on {p0}.", { p0: machineName })
              : t("Applies to new sessions on this computer.")
          }
          descriptionVisible
          info={t("Open a server to start just that one with every session.")}
          controlWidth="aligned"
          disabled={!policy || hub.saving || !!hub.loading?.corrupt}
          disabledReason={
            !policy
              ? t("Wait for the MCP settings to load.")
              : hub.saving
                ? t("Saving…")
                : undefined
          }
          modified={!!policy && policy.mode !== "onDemand"}
          onReset={() => void hub.setMode("onDemand")}
        >
          <SharedSelect
            hideLabel
            label={t("Start MCP servers")}
            value={policy?.mode ?? "onDemand"}
            disabled={!policy || hub.saving || !!hub.loading?.corrupt}
            onValueChange={(mode) => void hub.setMode(mode as McpLoadingPolicy["mode"])}
            options={[
              { value: "onDemand", label: t("When needed") },
              { value: "always", label: t("With every session") },
            ]}
          />
        </Row>
      </Group>
      <div className={styles.utilities}>
        <div className={styles.history}>
          <McpBuiltInTools
            key={stateKey}
            sessions={hub.error ? undefined : hub.loading?.builtInSessions}
            pending={hub.pending}
          />
        </div>
        {localHub ? (
          <Button
            id="setting-mcp-byshoot"
            data-setting-id="mcp-byshoot"
            className={styles.byShoot}
            variant="ghost"
            size="sm"
            loading={busy === "byshoot:add"}
            disabled={byShootBusy || byShootUnavailable}
            disabledReason={
              byShootBusy
                ? t("Wait for the current operation to finish")
                : t("Server settings are unavailable on this computer.")
            }
            onClick={openByShoot}
          >
            {byShoot ? t("Open {p0}", { p0: "ByShoot" }) : t("Add {p0}", { p0: "ByShoot" })}
          </Button>
        ) : null}
      </div>
      {open ? (
        <McpServerDetail
          entry={open}
          repairCredentials={repairName === open.name || repairName === open.hub?.name}
          status={statusOf(open)}
          cwd={cwd}
          globalOnly={globalOnly}
          remote={remote}
          machineName={machineName}
          hub={hub}
          actions={actions}
          stale={!current}
          onClose={() => {
            setAdded(null);
            setRepairName(undefined);
            setSelected(null);
          }}
        />
      ) : null}
      {removeTarget ? (
        <Modal
          title={t("Remove MCP server?")}
          size="sm"
          onClose={() => {
            if (!busyRef.current) setRemoveTarget(null);
          }}
          footer={
            <ModalActions>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy !== ""}
                disabledReason={t("Wait for the current operation to finish")}
                onClick={() => setRemoveTarget(null)}
              >
                {t("Cancel")}
              </Button>
              <Button
                variant="primary"
                size="sm"
                tone="danger"
                loading={busy !== ""}
                onClick={() =>
                  void run(removeTarget, "remove", async () => {
                    await invokeMcpConfig(
                      "claude_mcp_remove",
                      {
                        cwd,
                        name: removeTarget.name,
                        scope: removeScope,
                      },
                      remote,
                    );
                    setRemoveTarget(null);
                    await refresh();
                  })
                }
              >
                {t("Remove server")}
              </Button>
            </ModalActions>
          }
        >
          <Text as="p" size="secondary" tone="secondary">
            {t(
              "“{p0}” is removed from the {p1} scope. Conversations that use it lose its tools; you can add it again later.",
              { p0: removeTarget.name, p1: scopeLabel(removeScope) },
            )}
          </Text>
          <SharedSelect
            label={t("Scope to remove {p0} from", { p0: removeTarget.name })}
            disabled={busy !== ""}
            value={removeScope}
            onValueChange={(value) => setRemoveScope(value as Scope)}
            options={(["local", "project", "user"] as const).map((scope) => ({
              value: scope,
              label: scopeLabel(scope),
              description: scopeDescription(scope),
            }))}
          />
          {actionError ? <InlineError details={actionError} /> : null}
        </Modal>
      ) : null}
      {addOpen ? (
        <AddServerModal
          cwd={cwd}
          globalOnly={globalOnly}
          remote={remote}
          machineName={machineName}
          manageServer={hub.manageServer}
          providerAvailable={nativeConfigAvailable !== false && (!remote || !error)}
          initialProvider="claude"
          onClose={() => setAddOpen(false)}
          onAdded={async (server) => {
            await refresh(true, true);
            setSelected(null);
            setAdded(server);
          }}
        />
      ) : null}
    </div>
  );
}
