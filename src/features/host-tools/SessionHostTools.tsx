import { ErrorDetails } from "../../shared/ui/ErrorDetails";
import { errorText } from "../../shared/lib/errors";
import { Tooltip } from "../../shared/ui/Tooltip";
import { Alert } from "../../shared/ui/Alert";
import { ErrorNotice } from "../../shared/ui/ErrorNotice";
import { useConnectionErrorShownCentrally } from "../../shared/ui/connectionErrorGate";
import { Text } from "../../shared/ui/Text";
import { DropdownMenu } from "../../shared/ui/DropdownMenu";
import { t, useLocale } from "../../shared/i18n/technical";
import { useEffect, useId, useMemo, useRef, useState, type ComponentType } from "react";
import {
  hostFeatureRequest,
  hostToolRequest,
  listHostToolMachines,
  openDeviceMedia,
  subscribeDeviceVideo,
  deviceTouchAvailable,
  deviceViewerAvailable,
  deviceFrameInputAvailable,
} from "../connections/model/hostFeatureClient";
import {
  hostToolTargetKey,
  targetIsProjectHost,
  type HostToolTarget,
} from "../connections/model/hostToolTarget";
import { isLocalSyncMachine } from "../connections/model/localSync";
import { parseRemotePath } from "../connections/model/remoteProjects";
import type { RemoteMachine } from "../connections/model/protocol";
import { lazySurface } from "../../shared/ui/lazySurface";
import { useStoredPreferenceState } from "../../shared/hooks/useStoredPreferenceState";
import { toolPreferences } from "./model/toolPreferences";
import { useSshDeviceSources } from "../settings/public/sshDeviceSources";
import type { DeviceHostStatus, DevicePanelApi } from "../devices/types";
import { attachDeviceToComposer } from "../devices/deviceComposer";
import { attachDeviceImageAcrossWindows } from "../devices/deviceImageComposer";
import {
  ExternalLink,
  Gauge,
  Globe,
  AppWindow,
  Maximize2,
  Terminal,
  Server,
  Laptop,
  PanelRight,
  RefreshCw,
  Folder,
} from "../../shared/ui/icons";
import { Button } from "../../shared/ui/Button";
import { Tab, TabList, Tabs } from "../../shared/ui/Tabs";
import { SearchableSelect } from "../../shared/ui/SearchableSelect";
import type { OpenFileFn } from "../search/model/search";
import "./host-tools.css";
import { dockHostTools, openHostToolsWindow } from "./ToolsWorkspace";
import type { ToolsTab } from "./toolsUiControl";

function ToolMounted({ onMounted }: { onMounted?: () => void }) {
  useEffect(() => {
    onMounted?.();
  }, [onMounted]);
  return null;
}
function toolSurface<Props extends object>(load: () => Promise<{ default: ComponentType<Props> }>) {
  return lazySurface(async () => {
    const { default: Panel } = await load();
    return {
      default: ({ onMounted, ...props }: Props & { onMounted?: () => void }) => (
        <>
          <Panel {...(props as Props)} />
          <ToolMounted onMounted={onMounted} />
        </>
      ),
    };
  });
}

const DevicePanel = toolSurface(async () => ({
  default: (await import("../devices/DevicePanel")).DevicePanel,
}));
const BrowserPanel = toolSurface(async () => ({
  default: (await import("./BrowserPanel")).BrowserPanel,
}));
const DiagnosticsPanel = toolSurface(async () => ({
  default: (await import("./DiagnosticsPanel")).DiagnosticsPanel,
}));
const DevServersPanel = toolSurface(async () => ({
  default: (await import("./DevServersPanel")).DevServersPanel,
}));
const RuntimeLogsPanel = toolSurface(async () => ({
  default: (await import("./RuntimeLogsPanel")).RuntimeLogsPanel,
}));

type Tab = ToolsTab;
/** Tool machine value of an SSH device source: the prefix plus its `ssh:<hex>` source ID. */
const SOURCE_PREFIX = "deviceSource:";
export type ConversationTools = {
  cwd: string;
  sessionId: string;
  title: string;
  projectName?: string;
  branch?: string;
  worktreeCwd?: string;
  model?: string;
  status?: string;
  composerSessionId?: string;
  composerWindow?: string;
  onOpenFile?: OpenFileFn;
  onlyTab?: "logs";
  onExpand?: () => void;
  hidePresentation?: boolean;
  hideHeading?: boolean;
  initialMachine?: string;
  initialTab?: ToolsTab;
  /** Immutable presentation request; `url` navigates the project Host Browser once. */
  viewRequest?: {
    id: string;
    tab?: ToolsTab;
    machine?: string;
    url?: string;
    deviceId?: string;
    syncHostBrowser?: boolean;
  };
  onViewChange?: (view: { tab: ToolsTab; machine: string }) => void;
  initialUrl?: string;
  onPresented?: () => void;
  /** Presentation visibility, independent of retained component/draft ownership. */
  active?: boolean;
  onMounted?: (view: { tab: ToolsTab; machine: string }) => void;
};

/** Only the visible tool mounts: closed panes do not own polling or background work. */
export function SessionHostTools(props: ConversationTools) {
  return <ConversationHostTools key={JSON.stringify([props.cwd, props.sessionId])} {...props} />;
}

function ConversationHostTools({
  cwd,
  sessionId,
  title,
  composerSessionId,
  composerWindow,
  onOpenFile,
  onlyTab,
  onExpand,
  hidePresentation,
  hideHeading,
  initialMachine,
  initialTab,
  initialUrl,
  viewRequest,
  onViewChange,
  onPresented,
  active = true,
  onMounted,
}: ConversationTools) {
  useLocale();
  const panelId = useId();
  const [devicesEnabled] = useStoredPreferenceState(
    toolPreferences.devicesEnabled.load,
    toolPreferences.devicesEnabled.subscribe,
  );
  const [hiddenDeviceMachines] = useStoredPreferenceState(
    toolPreferences.deviceHiddenMachines.load,
    toolPreferences.deviceHiddenMachines.subscribe,
  );
  const [requestedTab, setTab] = useState<Tab>(onlyTab ?? initialTab ?? "devices");
  // Settings > Devices > Use devices removes the tab; a request for it opens the browser.
  const tab: Tab = requestedTab === "devices" && !devicesEnabled ? "browser" : requestedTab;
  const [visited, setVisited] = useState<Tab[]>([tab]);
  if (!visited.includes(tab)) setVisited([...visited, tab]);
  const [presentationError, setPresentationError] = useState("");
  const [placementOpen, setPlacementOpen] = useState(false);
  const placementTrigger = useRef<HTMLButtonElement>(null);
  const [toolMenuOpen, setToolMenuOpen] = useState(false);
  const toolMenuTrigger = useRef<HTMLButtonElement>(null);
  const toolLabels = {
    devices: t("Devices"),
    browser: t("Host browser"),
    servers: t("Development servers"),
    logs: t("Logs"),
    resources: t("Resource usage"),
  } as const;
  const toolIcons = {
    devices: AppWindow,
    browser: Globe,
    servers: Server,
    logs: Terminal,
    resources: Gauge,
  } as const;
  const toolOrder = (["devices", "browser", "servers", "logs", "resources"] as const).filter(
    (id) => id !== "devices" || devicesEnabled,
  );
  const hostScoped =
    tab === "devices" || tab === "browser" || tab === "logs" || tab === "resources";
  const conversationKey = JSON.stringify([cwd, sessionId]);
  const [targetValue, setTargetValue] = useState(initialMachine ?? "project");
  // The parent keeps the last view it was told about, so tell it after user choices
  // (here) and after a view request or the first render (effect below).
  const selectTab = (next: Tab) => {
    setTab(next);
    onViewChange?.({ tab: next, machine: targetValue });
  };
  const selectTarget = (next: string) => {
    setTargetValue(next);
    onViewChange?.({ tab, machine: next });
  };
  const [appliedRequest, setAppliedRequest] = useState<string>();
  const [navigation, setNavigation] = useState<{ id: string; url: string }>();
  if (viewRequest && viewRequest.id !== appliedRequest) {
    setAppliedRequest(viewRequest.id);
    if (viewRequest.tab !== undefined) setTab(onlyTab ?? viewRequest.tab);
    if (viewRequest.machine !== undefined) setTargetValue(viewRequest.machine);
    if (viewRequest.url !== undefined) setNavigation({ id: viewRequest.id, url: viewRequest.url });
  }
  useEffect(() => {
    onViewChange?.({ tab, machine: targetValue });
    // Reports the starting view and each applied request; user choices report themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appliedRequest]);
  const tools = {
    cwd,
    sessionId,
    title,
    composerSessionId,
    composerWindow,
    onOpenFile,
    initialMachine: targetValue,
    initialTab: tab,
    initialUrl,
  };
  const target = useMemo<HostToolTarget>(
    () =>
      targetValue === "local"
        ? { kind: "local" }
        : targetValue.startsWith("machine:")
          ? { kind: "machine", machineId: targetValue.slice("machine:".length) }
          : // An SSH device source serves only the Devices tab; other tabs fall back to the project.
            targetValue.startsWith(SOURCE_PREFIX) && tab === "devices"
            ? { kind: "deviceSource", sourceId: targetValue.slice(SOURCE_PREFIX.length) }
            : { kind: "project" },
    [targetValue, tab],
  );
  const targetKey = hostToolTargetKey(target);
  const transferScope = useMemo(
    () => ({ cwd, sessionId, targetValue: targetKey }),
    [cwd, sessionId, targetKey],
  );
  const present = async (mode: "layout" | "window", logsOnly?: "logs") => {
    setPresentationError("");
    setPlacementOpen(false);
    try {
      if (mode === "layout") dockHostTools(tools, logsOnly);
      else await openHostToolsWindow(tools, logsOnly);
      onPresented?.();
    } catch (cause) {
      setPresentationError(String(cause));
    }
  };
  const [machines, setMachines] = useState<RemoteMachine[]>([]);
  const [machinesLoading, setMachinesLoading] = useState(false);
  const [machinesError, setMachinesError] = useState("");
  const machinesShownCentrally = useConnectionErrorShownCentrally(machinesError);
  const [machinesRefresh, setMachinesRefresh] = useState(0);
  useEffect(() => {
    if (!hostScoped || !active) return;
    let alive = true;
    setMachinesLoading(true);
    setMachinesError("");
    void listHostToolMachines()
      .then(
        (values) => {
          if (alive) setMachines(values);
        },
        (cause) => {
          if (alive) setMachinesError(errorText(cause));
        },
      )
      .finally(() => {
        if (alive) setMachinesLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [hostScoped, conversationKey, machinesRefresh, active]);
  const remote = parseRemotePath(cwd);
  const projectMachine = machines.find((machine) =>
    remote ? machine.environmentId === remote.environmentId : isLocalSyncMachine(machine),
  );
  const projectIsLocal = !remote || (!!projectMachine && isLocalSyncMachine(projectMachine));
  const ownerLabel = projectIsLocal
    ? t("This computer")
    : (projectMachine?.name ?? remote.environmentId);
  // Mounting the Devices tab hands saved servers to the Host and lists its SSH sources.
  const ssh = useSshDeviceSources(hostScoped && active && tab === "devices" && devicesEnabled);
  const selectedSource =
    target.kind === "deviceSource"
      ? ssh.sources.find((source) => source.id === target.sourceId)
      : undefined;
  const selectedMachine =
    target.kind === "machine"
      ? machines.find((machine) => machine.id === target.machineId)
      : undefined;
  const hostLabel =
    target.kind === "project"
      ? ownerLabel
      : target.kind === "local"
        ? t("This computer")
        : target.kind === "deviceSource"
          ? (selectedSource?.name ?? t("Selected machine unavailable"))
          : (selectedMachine?.name ?? t("Selected machine unavailable"));
  const annotationsAllowed = targetIsProjectHost(cwd, target, machines);
  const api = useMemo<DevicePanelApi>(() => {
    const request = <T,>(method: string, params: Record<string, unknown> = {}) =>
      target.kind === "project"
        ? hostFeatureRequest<T>(cwd, "device.host", `devices.${method}`, params)
        : hostToolRequest<T>(cwd, "device.host", `devices.${method}`, params, target);
    return {
      environmentId:
        target.kind === "machine"
          ? target.machineId
          : target.kind === "deviceSource"
            ? target.sourceId
            : parseRemotePath(cwd)?.environmentId,
      status: () => request<DeviceHostStatus>("status"),
      setup: (agentAccess) => request<DeviceHostStatus>("setup", { agentAccess }),
      start: () => request<DeviceHostStatus>("start"),
      stop: () => request<DeviceHostStatus>("stop"),
      list: () => request("list"),
      boot: (deviceId) => request("boot", { deviceId }),
      capture: (deviceId) => request("capture", { deviceId }),
      capturePreview: async (deviceId) =>
        request(
          "capture",
          (await deviceViewerAvailable(cwd, target)) ? { deviceId, maxEdge: 1280 } : { deviceId },
        ),
      stream: (deviceId, cursor) =>
        request("stream", cursor === undefined ? { deviceId } : { deviceId, cursor }),
      touchAvailable: () => deviceTouchAvailable(cwd, target),
      frameInputAvailable: () => deviceFrameInputAvailable(cwd, target),
      openMedia:
        target.kind === "deviceSource"
          ? undefined
          : (deviceId, onPacket, onClose) =>
              openDeviceMedia(cwd, target, deviceId, onPacket, onClose),
      subscribeStream: (deviceId, onChunk, onError) =>
        subscribeDeviceVideo(cwd, target, deviceId, onChunk, onError),
      touch: async (deviceId, touch, leaseId) => {
        await request("touch", { deviceId, touch, leaseId });
      },
      controlStatus: (deviceId) => request("control.status", { deviceId }),
      claimControl: (deviceId, requestId, takeOverFrom) =>
        request("control.claim", { deviceId, requestId, ...(takeOverFrom && { takeOverFrom }) }),
      releaseControl: (deviceId, leaseId) => request("control.release", { deviceId, leaseId }),
      renewControl: (deviceId, leaseId) => request("control.renew", { deviceId, leaseId }),
      inspect: (deviceId, leaseId) => request("inspect", { deviceId, leaseId }),
      action: (deviceId, action, leaseId) =>
        request("action", {
          deviceId,
          action,
          leaseId,
          requestId: crypto.randomUUID(),
        }),
    };
  }, [cwd, target]);
  // Keep explicitly opened views on their original route when the picker merges their rows.
  const localRoute =
    target.kind === "local" || (!!selectedMachine && isLocalSyncMachine(selectedMachine));
  const explicitLocalProjectView = projectIsLocal && localRoute;
  const explicitProjectMachine = projectMachine && selectedMachine === projectMachine;
  const projectOptionValue =
    explicitLocalProjectView || explicitProjectMachine ? targetValue : "project";
  const renderMachinePicker = (inSetup = false) => (
    <SearchableSelect
      hideLabel
      label={t("Tool machine")}
      tooltip={{ label: hostLabel, details: [title, cwd], wide: true }}
      value={targetValue}
      onChange={selectTarget}
      searchable={machines.length > 5}
      align="end"
      renderTrigger={({ props, open, selectedLabel }) => (
        <Button
          {...props}
          variant={inSetup ? "secondary" : "ghost"}
          size="sm"
          className={inSetup ? undefined : "host-tools-machine-trigger"}
          expanded={open}
          startIcon={
            localRoute || (target.kind === "project" && projectIsLocal) ? (
              <Laptop className="icon-sm" aria-hidden />
            ) : (
              <Server className="icon-sm" aria-hidden />
            )
          }
        >
          <Text size="inherit" tone="inherit" leading="inherit" truncate>
            {selectedLabel ?? hostLabel}
          </Text>
        </Button>
      )}
      footer={
        <Button
          variant="ghost"
          size="sm"
          startIcon={<RefreshCw className="icon-sm" aria-hidden />}
          loading={machinesLoading}
          onClick={() => {
            setMachinesRefresh((value) => value + 1);
            ssh.refresh();
          }}
        >
          {t("Refresh machines")}
        </Button>
      }
      options={[
        {
          value: projectOptionValue,
          label: ownerLabel,
          description: explicitLocalProjectView ? undefined : t("Project host"),
        },
        ...(!projectIsLocal
          ? [
              {
                value: localRoute ? targetValue : "local",
                label: t("This computer"),
              },
            ]
          : []),
        ...machines
          .filter(
            (machine) =>
              machine !== projectMachine &&
              !isLocalSyncMachine(machine) &&
              // Removed Device sources stay out of the Devices picker unless already selected.
              (tab !== "devices" ||
                !hiddenDeviceMachines.includes(machine.id) ||
                targetValue === `machine:${machine.id}`),
          )
          .map((machine) => ({
            value: `machine:${machine.id}`,
            label: machine.name,
          })),
        ...(tab === "devices" ? ssh.sources : []).map((source) => ({
          value: `${SOURCE_PREFIX}${source.id}`,
          label: source.name,
          description: t("SSH devices"),
        })),
        ...(target.kind === "deviceSource" && !selectedSource && ssh.loaded
          ? [
              {
                value: targetValue,
                label: `${t("Selected machine unavailable")}, ${target.sourceId}`,
              },
            ]
          : []),
        ...(target.kind === "machine" && !selectedMachine
          ? [
              {
                value: targetValue,
                label: `${t("Selected machine unavailable")}, ${target.machineId}`,
              },
            ]
          : []),
      ]}
    />
  );
  return (
    <div className="host-tools host-tools-docked font-sans" data-active-tool={tab}>
      <section aria-label={t("Conversation tools")} className="host-tools-section">
        <div className="host-tools-topbar">
          {!onlyTab ? (
            <Tabs
              value={tab}
              onValueChange={(next) => selectTab(next as Tab)}
              id={panelId}
              panels="shared"
            >
              <TabList label={t("Conversation tool selection")} className="host-tools-nav">
                {toolOrder.map((id) => {
                  const Icon = toolIcons[id];
                  return (
                    <Tab
                      key={id}
                      value={id}
                      aria-label={toolLabels[id]}
                      tooltip={toolLabels[id]}
                      tooltipWhen="overflow"
                      icon={<Icon className="icon-sm" aria-hidden />}
                      className="host-tools-nav-tab"
                    >
                      {toolLabels[id]}
                    </Tab>
                  );
                })}
              </TabList>
            </Tabs>
          ) : (
            <Text
              size="secondary"
              tone="inherit"
              weight="medium"
              leading="inherit"
              truncate
              className="host-tools-current-tool"
            >
              {t("Logs")}
            </Text>
          )}
          {!onlyTab ? (
            // Narrow panes swap the tab strip for one named selector that shows the
            // current tool; the tablist above returns when the pane has room.
            <div className="host-tools-compact-selector">
              <Button
                ref={toolMenuTrigger}
                variant="ghost"
                size="sm"
                label={t("Conversation tool selection")}
                tooltip={t("Conversation tool selection")}
                aria-haspopup="menu"
                expanded={toolMenuOpen}
                className="host-tools-compact-trigger"
                onClick={() => setToolMenuOpen((value) => !value)}
              >
                {(() => {
                  const Icon = toolIcons[tab];
                  return <Icon className="icon-sm" aria-hidden />;
                })()}
                <Text
                  size="inherit"
                  tone="inherit"
                  leading="inherit"
                  truncate
                  className="host-tools-nav-label"
                >
                  {toolLabels[tab]}
                </Text>
              </Button>
              {toolMenuOpen ? (
                <DropdownMenu
                  anchor={toolMenuTrigger}
                  label={t("Conversation tool selection")}
                  returnFocusRef={toolMenuTrigger}
                  align="start"
                  size="sm"
                  onClose={() => setToolMenuOpen(false)}
                  onPick={(id) => {
                    selectTab(id as Tab);
                    setToolMenuOpen(false);
                  }}
                  items={toolOrder.map((id) => {
                    const Icon = toolIcons[id];
                    return {
                      kind: "item" as const,
                      id,
                      label: toolLabels[id],
                      icon: <Icon className="icon-sm" aria-hidden />,
                      checked: id === tab,
                      selectionRole: "radio" as const,
                    };
                  })}
                />
              ) : null}
            </div>
          ) : null}
          {/* Stable context: which computer the tool talks to and which
              workspace it belongs to, in the tab row's trailing slot. */}
          <Text
            size="caption"
            tone="secondary"
            leading="inherit"
            as="div"
            className="host-tools-contextbar"
            data-target-kind={target.kind}
          >
            {hostScoped ? (
              <div className="host-tools-machine" aria-busy={machinesLoading}>
                {/* A ghost trigger like the tool tabs beside it; refreshing the machine list
                    lives in the menu instead of a second loose icon in the row. */}
                {renderMachinePicker()}
              </div>
            ) : (
              <Tooltip label={`${ownerLabel}\n${cwd}`} asChild>
                <span className="host-tools-host">
                  <Server className="icon-sm" aria-hidden />
                  <Text size="inherit" tone="inherit" truncate className="host-tools-host-name">
                    {ownerLabel}
                  </Text>
                </span>
              </Tooltip>
            )}
            {!hideHeading ? (
              <Tooltip label={`${title}\n${cwd}`} asChild>
                <span className="host-tools-context">
                  <Folder className="icon-sm" aria-hidden />
                  <Text size="inherit" tone="inherit" truncate className="host-tools-context-name">
                    {title}
                  </Text>
                </span>
              </Tooltip>
            ) : null}
          </Text>
          {!hidePresentation ? (
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              label={t("Panel placement")}
              ref={placementTrigger}
              className="host-tools-placement-trigger"
              aria-haspopup="menu"
              aria-expanded={placementOpen}
              onClick={() => setPlacementOpen((value) => !value)}
            >
              <PanelRight className="icon-sm" aria-hidden />
            </Button>
          ) : null}
          {placementOpen && !hidePresentation ? (
            <DropdownMenu
              anchor={placementTrigger}
              label={t("Panel placement")}
              returnFocusRef={placementTrigger}
              align="end"
              size="sm"
              onClose={() => setPlacementOpen(false)}
              onPick={(id) => {
                if (id === "expand") onExpand?.();
                else if (id === "layout") void present("layout", onlyTab);
                else if (id === "layout-logs") void present("layout", "logs");
                else if (id === "window") void present("window", onlyTab);
                else if (id === "window-logs") void present("window", "logs");
              }}
              items={[
                ...(onExpand
                  ? [
                      {
                        kind: "item" as const,
                        id: "expand",
                        label: t("Expand / restore"),
                        icon: <Maximize2 className="icon-sm" strokeWidth={1.5} aria-hidden />,
                      },
                    ]
                  : []),
                {
                  kind: "item",
                  id: "layout",
                  label: t("Move to layout"),
                  icon: <PanelRight className="icon-sm" strokeWidth={1.5} aria-hidden />,
                },
                ...(tab === "logs" && !onlyTab
                  ? [
                      {
                        kind: "item" as const,
                        id: "layout-logs",
                        label: t("Move Logs to layout"),
                        icon: <PanelRight className="icon-sm" strokeWidth={1.5} aria-hidden />,
                      },
                    ]
                  : []),
                {
                  kind: "item",
                  id: "window",
                  label: t("Open in new window"),
                  icon: <ExternalLink className="icon-sm" strokeWidth={1.5} aria-hidden />,
                },
                ...(tab === "logs" && !onlyTab
                  ? [
                      {
                        kind: "item" as const,
                        id: "window-logs",
                        label: t("Open Logs in new window"),
                        icon: <ExternalLink className="icon-sm" strokeWidth={1.5} aria-hidden />,
                      },
                    ]
                  : []),
              ]}
            />
          ) : null}
        </div>
        {presentationError ? (
          <ErrorNotice title={t("Could not open the tools.")} detail={presentationError} />
        ) : null}
        {hostScoped && machinesError && !machinesShownCentrally ? (
          <ErrorNotice
            title={t("Could not load machines.")}
            extra={<ErrorDetails title={t("Could not load machines.")} detail={machinesError} />}
            retry={{
              label: t("Retry"),
              pending: machinesLoading,
              onRetry: () => setMachinesRefresh((value) => value + 1),
            }}
          />
        ) : null}
        {hostScoped && target.kind === "machine" && !selectedMachine && !machinesLoading ? (
          <Alert tone="danger" title={t("Selected machine unavailable")}>
            {t("Choose another machine.")}
          </Alert>
        ) : null}
        <div
          id={`${panelId}-panel`}
          role="tabpanel"
          aria-labelledby={onlyTab ? undefined : `${panelId}-tab-${tab}`}
          aria-label={onlyTab ? toolLabels[tab] : undefined}
          className={`host-tools-content host-tools-content-${tab}`}
          tabIndex={0}
        >
          {devicesEnabled && visited.includes("devices") ? (
            <div className={tab === "devices" ? "contents" : "hidden"}>
              <DevicePanel
                deviceRequest={
                  viewRequest?.deviceId &&
                  (viewRequest.machine === undefined || viewRequest.machine === targetValue)
                    ? { id: viewRequest.id, deviceId: viewRequest.deviceId }
                    : undefined
                }
                transferScope={transferScope}
                onMounted={() => onMounted?.({ tab: "devices", machine: targetValue })}
                active={active && tab === "devices"}
                draftScope={JSON.stringify([cwd, composerSessionId ?? sessionId, targetKey])}
                key={JSON.stringify([cwd, sessionId, targetKey])}
                api={api}
                hostLabel={hostLabel}
                machinePicker={renderMachinePicker(true)}
                onAddDevice={(device) =>
                  attachDeviceToComposer(
                    cwd,
                    composerSessionId ?? sessionId,
                    device,
                    { label: hostLabel, target },
                    composerWindow,
                  )
                }
                onAddImage={(device, frame, comment, operation, intent) =>
                  attachDeviceImageAcrossWindows(
                    cwd,
                    composerSessionId ?? sessionId,
                    {
                      device,
                      computer: { label: hostLabel, target },
                      frame,
                      comment,
                      intent,
                    },
                    composerWindow,
                    operation,
                  )
                }
              />
            </div>
          ) : null}
          {visited.includes("browser") ? (
            <div className={tab === "browser" ? "contents" : "hidden"}>
              <BrowserPanel
                previewRequestId={
                  (viewRequest?.tab === "browser" || viewRequest?.syncHostBrowser) &&
                  (viewRequest.machine === undefined || viewRequest.machine === targetValue) &&
                  !viewRequest.url
                    ? viewRequest.id
                    : undefined
                }
                onMounted={() => onMounted?.({ tab: "browser", machine: targetValue })}
                active={active && tab === "browser"}
                cwd={cwd}
                initialUrl={target.kind === "project" ? initialUrl : undefined}
                navigation={target.kind === "project" ? navigation : undefined}
                sessionId={sessionId}
                composerSessionId={composerSessionId ?? sessionId}
                composerWindow={composerWindow}
                hostTarget={target}
                localBrowserTarget={
                  target.kind === "local" ||
                  (target.kind === "project" && !!cwd.trim() && !cwd.startsWith("remote://")) ||
                  (target.kind === "machine" &&
                    machines.some(
                      (machine) => machine.id === target.machineId && isLocalSyncMachine(machine),
                    ))
                }
                annotationsAllowed={annotationsAllowed && !!sessionId}
                hostLabel={hostLabel}
              />
            </div>
          ) : null}
          {visited.includes("servers") ? (
            <div className={tab === "servers" ? "contents" : "hidden"}>
              <DevServersPanel
                transferScope={transferScope}
                onMounted={() => onMounted?.({ tab: "servers", machine: targetValue })}
                active={active && tab === "servers"}
                key={cwd}
                cwd={cwd}
              />
            </div>
          ) : null}
          {visited.includes("logs") ? (
            <div className={tab === "logs" ? "contents" : "hidden"}>
              <RuntimeLogsPanel
                transferScope={transferScope}
                onMounted={() => onMounted?.({ tab: "logs", machine: targetValue })}
                active={active && tab === "logs"}
                key={JSON.stringify([cwd, sessionId, targetKey])}
                cwd={cwd}
                sessionId={sessionId}
                composerSessionId={composerSessionId ?? sessionId}
                target={target}
                composerWindow={composerWindow}
                hostLabel={hostLabel}
                onOpenFile={target.kind === "project" ? onOpenFile : undefined}
              />
            </div>
          ) : null}
          {visited.includes("resources") ? (
            <div className={tab === "resources" ? "contents" : "hidden"}>
              <DiagnosticsPanel
                transferScope={transferScope}
                onMounted={() => onMounted?.({ tab: "resources", machine: targetValue })}
                active={active && tab === "resources"}
                cwd={cwd}
                hostTarget={target}
                hostLabel={hostLabel}
              />
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
