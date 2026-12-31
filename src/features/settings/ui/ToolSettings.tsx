import {
  BROWSER_VIEWPORT_MAX_HEIGHT,
  BROWSER_VIEWPORT_MAX_WIDTH,
  BROWSER_VIEWPORT_MIN,
  BROWSER_VIEWPORT_PRESETS,
  validBrowserViewportDimension,
} from "../../../shared/lib/browserViewport";
import { isTauri } from "@tauri-apps/api/core";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { StatusBadge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Tab, TabList, TabPanel, Tabs } from "../../../shared/ui/Tabs";
import { AppWindow, Globe, RefreshCw, Terminal } from "../../../shared/ui/icons";
import { errorText } from "../../../shared/lib/errors";
import { toolSettingsTabForAnchor, type ToolSettingsTab } from "../model/toolSettingsSections";
import {
  resetToolPreferences,
  toolPreferences,
  ToolPreferencesResetError,
  browserViewportPresetName,
  validBrowserHome,
  validBrowserSearchTemplate,
} from "../../host-tools/public/toolPreferences";
import type { ToolPreferenceKey } from "../../host-tools/public/toolPreferences";
import { TextField } from "../../../shared/ui/TextField";
import { NumberField } from "../../../shared/ui/NumberField";
import { useStoredPreferenceState } from "../../../shared/hooks/useStoredPreferenceState";
import { formatNumber, t, useLocale } from "../../../shared/i18n";
import {
  Group,
  Row,
  Select,
  SettingsFeedback,
  Toggle,
  RevealedSetting,
  useSettingsPageReset,
} from "../../../shared/ui/settings";

import { BrowserProfileSettings } from "./BrowserProfileSettings";
import { AgentDevicesRow, DeviceSourcesGroup } from "./DeviceSourcesSettings";
import {
  AGENT_DEVICE_VERSION,
  DEVICE_HUB_VERSION,
} from "../../../shared/model/host-contracts/native-devices";
import {
  HostBykitInstallError,
  checkHostBykitUpdate,
  describeBykitUpdateError,
  getHostBykitSnapshot,
  installHostBykitUpdate,
  loadHostBykitStatus,
  saveHostBykitAutoUpdate,
  subscribeHostBykit,
  type HostBykitPlatform,
  type HostBykitSource,
  type HostBykitStatus,
  type HostBykitUpdateErrorCause,
} from "../model/hostBykitStatus";

const ActiveToolSettingsTab = createContext<ToolSettingsTab | null>(null);
const ToolSettingsResetVersion = createContext(0);

/** One navigation destination; only the active topic owns the page reset action. */
export function ToolSettingsPage({
  revealRequest = 0,
  onResetMessage,
}: {
  revealRequest?: number;
  onResetMessage?: (message: string) => void;
}) {
  useLocale();
  const revealed = useContext(RevealedSetting);
  const [tab, setTab] = useState<ToolSettingsTab>(() => {
    const initial = toolSettingsTabForAnchor(revealed);
    return initial === "devServers" ? "logs" : (initial ?? "browser");
  });
  const [visited, setVisited] = useState<ToolSettingsTab[]>(() => [tab]);
  const [revealInputs, setRevealInputs] = useState({ revealed, revealRequest });
  if (revealInputs.revealed !== revealed || revealInputs.revealRequest !== revealRequest) {
    setRevealInputs({ revealed, revealRequest });
    const rawNext = toolSettingsTabForAnchor(revealed);
    const next = rawNext === "devServers" ? "logs" : rawNext;
    if (next && next !== tab) {
      setTab(next);
      setVisited((current) => (current.includes(next) ? current : [...current, next]));
    }
  }
  const selectTab = (next: ToolSettingsTab) => {
    setTab(next);
    setVisited((current) => (current.includes(next) ? current : [...current, next]));
  };
  const resetMessage =
    tab === "devices"
      ? t("Restore device preferences and show hidden device sources?")
      : tab === "logs"
        ? t("Restore defaults for logs and development servers?")
        : t("Restore browser defaults?");
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep the shell confirmation in step with the active topic's reset handler before paint.
  useLayoutEffect(() => {
    onResetMessage?.(resetMessage);
  }, [onResetMessage, resetMessage]);
  return (
    <ActiveToolSettingsTab.Provider value={tab}>
      <Tabs value={tab} onValueChange={selectTab} size="md">
        <div className="settings-topics">
          <TabList label={t("Conversation tools")} scroll="auto" appearance="track">
            <Tab value="browser" className="shrink-0" icon={<Globe aria-hidden />}>
              {t("Browser")}
            </Tab>
            <Tab value="devices" className="shrink-0" icon={<AppWindow aria-hidden />}>
              {t("Devices")}
            </Tab>
            <Tab value="logs" className="shrink-0" icon={<Terminal aria-hidden />}>
              {t("Logs")}
            </Tab>
          </TabList>
          <TabPanel value="browser" keepMounted>
            <div className="settings-topics">
              <BrowserProfileSettings />
              <BrowserSettingsPage />
            </div>
          </TabPanel>
          <TabPanel value="devices" keepMounted>
            {visited.includes("devices") ? (
              <div className="settings-topics">
                <DevicesSettingsPage />
              </div>
            ) : null}
          </TabPanel>
          <TabPanel value="logs" keepMounted>
            <div className="settings-topics">
              <LogsSettingsPage />
              <DevServersSettingsPage />
            </div>
          </TabPanel>
        </div>
      </Tabs>
    </ActiveToolSettingsTab.Provider>
  );
}

type Preference<T> = {
  defaultValue: T;
  load: () => T;
  save: (value: T) => void;
  subscribe: (change: () => void) => () => void;
};

function useToolPreference<T>(preference: Preference<T>) {
  const [value, setValue] = useStoredPreferenceState(preference.load, preference.subscribe);
  const [failed, setFailed] = useState(false);
  const save = (next: T) => {
    try {
      preference.save(next);
      setFailed(false);
    } catch {
      setFailed(true);
    }
    setValue(preference.load());
  };
  return {
    value,
    save,
    feedback: failed ? (
      <SettingsFeedback state="error">{t("Could not save tool preferences.")}</SettingsFeedback>
    ) : undefined,
  };
}

function DraftPreference<T extends string | number>({
  id,
  label,
  description,
  dependsOn,
  preference,
  parse,
  valid,
  invalidMessage,
  bounds,
}: {
  id: string;
  label: string;
  preference: Preference<T>;
  parse: (draft: string) => T;
  valid: (draft: string) => boolean;
  invalidMessage: string;
  bounds?: { min: number; max: number };
  description?: string;
  dependsOn?: boolean;
}) {
  const [value] = useStoredPreferenceState(preference.load, preference.subscribe);
  const [draft, setDraft] = useState(String(value));
  const [previousValue, setPreviousValue] = useState(value);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resetVersion = useContext(ToolSettingsResetVersion);
  const [previousResetVersion, setPreviousResetVersion] = useState(resetVersion);
  if (previousResetVersion !== resetVersion) {
    setPreviousResetVersion(resetVersion);
    setPreviousValue(value);
    setDraft(String(value));
    setDirty(false);
    setError(null);
  } else if (previousValue !== value) {
    setPreviousValue(value);
    if (!dirty) setDraft(String(value));
  }
  const commit = (text = draft) => {
    if (!valid(text)) {
      setError(invalidMessage);
      return;
    }
    try {
      preference.save(parse(text));
      setDraft(String(preference.load()));
      setDirty(false);
      setError(null);
    } catch {
      setError(t("Could not save tool preferences."));
    }
  };
  const props = {
    label,
    hideLabel: true,
    value: draft,
    error: error ?? undefined,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      setDraft(event.target.value);
      setDirty(true);
      setError(null);
    },
    onBlur: () => {
      if (dirty) commit();
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        commit();
      }
    },
  };
  return (
    <Row
      id={id}
      label={label}
      description={description}
      dependsOn={dependsOn}
      stacked={!bounds}
      modified={value !== preference.defaultValue || dirty}
      onReset={() => commit(String(preference.defaultValue))}
    >
      {bounds ? (
        <NumberField {...props} min={bounds.min} max={bounds.max} step={1} />
      ) : (
        <TextField {...props} maxLength={2048} />
      )}
    </Row>
  );
}

function BooleanPreference({
  id,
  label,
  description,
  descriptionVisible,
  info,
  dependsOn,
  preference,
}: {
  id: string;
  label: string;
  description?: string;
  descriptionVisible?: boolean;
  info?: ReactNode;
  dependsOn?: boolean;
  preference: Preference<boolean>;
}) {
  const { value, save, feedback } = useToolPreference(preference);
  return (
    <Row
      id={id}
      label={label}
      description={description}
      descriptionVisible={descriptionVisible}
      info={info}
      dependsOn={dependsOn}
      modified={value !== preference.defaultValue}
      onReset={() => save(preference.defaultValue)}
      feedback={feedback}
    >
      <Toggle label={label} on={value} onChange={save} />
    </Row>
  );
}

function ChoicePreference<T extends string | number>({
  id,
  label,
  preference,
  options,
  description,
  dependsOn,
}: {
  id: string;
  label: string;
  preference: Preference<T>;
  options: { value: T; label: string }[];
  description?: string;
  dependsOn?: boolean;
}) {
  const { value, save, feedback } = useToolPreference(preference);
  return (
    <Row
      id={id}
      label={label}
      description={description}
      dependsOn={dependsOn}
      modified={value !== preference.defaultValue}
      onReset={() => save(preference.defaultValue)}
      feedback={feedback}
    >
      <Select
        hideLabel
        label={label}
        value={String(value)}
        options={options.map((option) => ({
          value: String(option.value),
          label: option.label,
        }))}
        onChange={(next) => {
          const option = options.find((item) => String(item.value) === next);
          if (option) save(option.value);
        }}
      />
    </Row>
  );
}

function ToolSettingsGroup({
  tab,
  title,
  description,
  keys,
  children,
}: {
  tab: ToolSettingsTab;
  title: string;
  description?: string;
  /** Every preference this topic restores; nothing outside it is touched. */
  keys: readonly ToolPreferenceKey[];
  children: ReactNode;
}) {
  const [failed, setFailed] = useState<"none" | "unchanged" | "partial">("none");
  const activeTab = useContext(ActiveToolSettingsTab);
  const [resetVersion, setResetVersion] = useState(0);
  useSettingsPageReset(
    activeTab === null || activeTab === tab
      ? () => {
          try {
            resetToolPreferences(keys);
            setFailed("none");
            setResetVersion((value) => value + 1);
          } catch (error) {
            // Drafts stay: a failed reset must not discard what the owner typed.
            setFailed(error instanceof ToolPreferencesResetError ? "partial" : "unchanged");
          }
        }
      : null,
  );
  return (
    <Group
      title={title}
      layout="full"
      description={description}
      feedback={
        failed === "none" ? undefined : (
          <SettingsFeedback state="error">
            {failed === "partial"
              ? t("Some settings could not be reset. Retry to finish restoring defaults.")
              : t("Could not save tool preferences.")}
          </SettingsFeedback>
        )
      }
    >
      <ToolSettingsResetVersion.Provider value={resetVersion}>
        {children}
      </ToolSettingsResetVersion.Provider>
    </Group>
  );
}

export function BrowserSettingsPage() {
  useLocale();
  const [viewport] = useStoredPreferenceState(
    toolPreferences.browserViewport.load,
    toolPreferences.browserViewport.subscribe,
  );
  const {
    value: searchEngine,
    save: saveEngine,
    feedback: engineFeedback,
  } = useToolPreference(toolPreferences.browserSearchEngine);
  const engines = [
    { value: "duckduckgo", label: "DuckDuckGo" },
    { value: "google", label: "Google" },
    { value: "bing", label: "Bing" },
    { value: "custom", label: t("Custom") },
  ] as const;
  const [lastEngine, setLastEngine] = useState<(typeof engines)[number]["value"]>("duckduckgo");
  if (searchEngine !== "disabled" && lastEngine !== searchEngine) setLastEngine(searchEngine);
  const revealed = useContext(RevealedSetting);
  const showDimensions =
    viewport === "custom" ||
    revealed === "browser-viewport-width" ||
    revealed === "browser-viewport-height";
  const showSearchTemplate = searchEngine === "custom" || revealed === "browser-search-template";
  return (
    <ToolSettingsGroup
      tab="browser"
      title={t("Browser defaults")}
      keys={[
        "browserViewport",
        "browserLiveView",
        "browserActualSize",
        "browserViewportWidth",
        "browserViewportHeight",
        "browserHomeUrl",
        "browserSearchEngine",
        "browserSearchTemplate",
      ]}
    >
      <ChoicePreference
        id="browser-viewport"
        label={t("Default viewport")}
        preference={toolPreferences.browserViewport}
        options={[
          { value: "fit", label: t("Fit to panel") },
          ...BROWSER_VIEWPORT_PRESETS.map((preset) => ({
            value: preset.id,
            label: `${browserViewportPresetName(preset)} (${preset.width} × ${preset.height})`,
          })),
          { value: "custom", label: t("Custom") },
        ]}
      />
      {showDimensions ? (
        <>
          <DraftPreference
            id="browser-viewport-width"
            label={t("Width")}
            dependsOn={viewport === "custom"}
            preference={toolPreferences.browserViewportWidth}
            parse={Number}
            valid={(draft) =>
              validBrowserViewportDimension(Number(draft), BROWSER_VIEWPORT_MAX_WIDTH)
            }
            invalidMessage={t("Viewport dimensions must fit the supported limits.")}
            bounds={{
              min: BROWSER_VIEWPORT_MIN,
              max: BROWSER_VIEWPORT_MAX_WIDTH,
            }}
          />
          <DraftPreference
            id="browser-viewport-height"
            label={t("Height")}
            dependsOn={viewport === "custom"}
            preference={toolPreferences.browserViewportHeight}
            parse={Number}
            valid={(draft) =>
              validBrowserViewportDimension(Number(draft), BROWSER_VIEWPORT_MAX_HEIGHT)
            }
            invalidMessage={t("Viewport dimensions must fit the supported limits.")}
            bounds={{
              min: BROWSER_VIEWPORT_MIN,
              max: BROWSER_VIEWPORT_MAX_HEIGHT,
            }}
          />
        </>
      ) : null}
      <DraftPreference
        id="browser-home-url"
        label={t("Initial address")}
        preference={toolPreferences.browserHomeUrl}
        parse={(draft) => draft}
        valid={validBrowserHome}
        invalidMessage={t("Enter an HTTP or HTTPS address without credentials.")}
      />
      <Row
        id="browser-search-engine"
        label={t("Search engine")}
        description={t("Search terms use this engine when you open them from the address bar.")}
        modified={searchEngine !== toolPreferences.browserSearchEngine.defaultValue}
        onReset={() => saveEngine(toolPreferences.browserSearchEngine.defaultValue)}
        feedback={engineFeedback}
      >
        <Select
          hideLabel
          label={t("Search engine")}
          value={lastEngine}
          options={[...engines]}
          disabled={searchEngine === "disabled"}
          onChange={(next) => {
            const engine = engines.find(({ value }) => value === next);
            if (engine) saveEngine(engine.value);
          }}
        />
        <Toggle
          label={t("Search engine")}
          on={searchEngine !== "disabled"}
          onChange={(enabled) => saveEngine(enabled ? lastEngine : "disabled")}
        />
      </Row>
      {showSearchTemplate ? (
        <DraftPreference
          id="browser-search-template"
          label={t("Search URL template")}
          description={t("{p0} is replaced with your encoded search terms.", {
            p0: "{query}",
          })}
          dependsOn={searchEngine === "custom"}
          preference={toolPreferences.browserSearchTemplate}
          parse={(draft) => draft}
          valid={validBrowserSearchTemplate}
          invalidMessage={t(
            "Enter an HTTP or HTTPS URL with exactly one {p0} placeholder and no credentials.",
            { p0: "{query}" },
          )}
        />
      ) : null}
      <BooleanPreference
        id="browser-live-view"
        label={t("Live view by default")}
        preference={toolPreferences.browserLiveView}
      />
      <BooleanPreference
        id="browser-actual-size"
        label={t("Actual size by default")}
        preference={toolPreferences.browserActualSize}
      />
    </ToolSettingsGroup>
  );
}

export function DevicesSettingsPage() {
  useLocale();
  const [devicesEnabled] = useStoredPreferenceState(
    toolPreferences.devicesEnabled.load,
    toolPreferences.devicesEnabled.subscribe,
  );
  return (
    <>
      <ToolSettingsGroup
        tab="devices"
        title={t("Devices")}
        keys={["devicesEnabled", "deviceAutoLive", "devicePreviewScale", "deviceHiddenMachines"]}
      >
        <BooleanPreference
          id="device-enabled"
          label={t("Use devices")}
          description={t("Show simulators and emulators in the Devices panel. Hub: v{p1}", {
            p1: DEVICE_HUB_VERSION,
          })}
          preference={toolPreferences.devicesEnabled}
        />
        <BooleanPreference
          id="device-auto-live"
          label={t("Live view by default")}
          dependsOn={devicesEnabled}
          preference={toolPreferences.deviceAutoLive}
        />
        <ChoicePreference
          id="device-preview-scale"
          label={t("Preview scale")}
          dependsOn={devicesEnabled}
          preference={toolPreferences.devicePreviewScale}
          options={([1, 1.5, 2, 3] as const).map((value) => ({
            value,
            label: formatNumber(value, { style: "percent" }),
          }))}
        />
        <AgentDevicesRow
          description={t(
            "Agents can open and drive devices through this computer's Host. agent-device: v{p1}",
            { p1: AGENT_DEVICE_VERSION },
          )}
        />
      </ToolSettingsGroup>
      <DeviceSourcesGroup />
    </>
  );
}

export function LogsSettingsPage() {
  useLocale();
  return (
    <ToolSettingsGroup
      tab="logs"
      title={t("Logs")}
      keys={["logsFollow", "logsGrouped", "serversAutoRefresh"]}
    >
      <BooleanPreference
        id="logs-follow"
        label={t("Follow new logs")}
        preference={toolPreferences.logsFollow}
      />
      <BooleanPreference
        id="logs-grouped"
        label={t("Group repeated logs")}
        preference={toolPreferences.logsGrouped}
      />
    </ToolSettingsGroup>
  );
}

export function DevServersSettingsPage() {
  useLocale();
  return (
    <ToolSettingsGroup
      tab="devServers"
      title={t("Development servers")}
      keys={["serversAutoRefresh"]}
    >
      <BooleanPreference
        id="servers-auto-refresh"
        label={t("Automatic refresh")}
        preference={toolPreferences.serversAutoRefresh}
      />
    </ToolSettingsGroup>
  );
}

type BykitReadiness =
  | { state: "unknown" }
  | { state: "unsupported" }
  | { state: "loading" }
  | { state: "ready"; status: HostBykitStatus }
  | { state: "error"; message: string };

function bykitPlatformLabel(platform: HostBykitPlatform): string {
  switch (platform) {
    case "windows":
      return t("Windows");
    case "macos":
      return t("macOS");
    case "linux":
      return t("Linux");
  }
}

function bykitSourceLabel(source: HostBykitSource): string {
  switch (source) {
    case "managed":
      return t("Managed");
    case "bundled":
      return t("Bundled");
    case "path":
      return t("PATH");
    case "none":
      return t("Unavailable");
  }
}

function bykitReadinessView(
  readiness: BykitReadiness,
  busyState: {
    checkingUpdates: boolean;
    updating: boolean;
    hasUpdateAction: boolean;
    hasCheckAction: boolean;
  },
) {
  if (readiness.state === "loading") {
    return {
      badge: <StatusBadge status="running">{t("Checking")}</StatusBadge>,
      description: undefined,
    };
  }
  if (readiness.state === "ready") {
    const { status } = readiness;
    const platformLabel = bykitPlatformLabel(status.platform);
    const sourceLabel = bykitSourceLabel(status.source);
    const readyDescription =
      status.missingTools.length > 0
        ? t("{p1} profile ({p2}), covers missing {p3}", {
            p1: platformLabel,
            p2: sourceLabel,
            p3: status.missingTools.join(", "),
          })
        : t("{p1} profile ({p2})", { p1: platformLabel, p2: sourceLabel });

    if (busyState.updating || status.updating) {
      return {
        // The Update button owns the updating progress when present; keep the badge for background updates.
        badge: busyState.hasUpdateAction ? null : (
          <StatusBadge status="running">{t("Updating…")}</StatusBadge>
        ),
        description: status.available ? readyDescription : undefined,
      };
    }
    if (busyState.checkingUpdates || status.checking) {
      return {
        // The Check for updates button owns the checking progress when present.
        badge: busyState.hasCheckAction ? null : (
          <StatusBadge status="running">{t("Checking")}</StatusBadge>
        ),
        description: status.available ? readyDescription : undefined,
      };
    }
    if (!status.available) {
      return {
        badge: <StatusBadge status="warning">{t("Unavailable")}</StatusBadge>,
        description: t("No bundled or PATH bykit binary was found on this Host."),
      };
    }
    if (status.updateAvailable && status.latestVersion) {
      return {
        badge: status.version ? (
          <StatusBadge status="warning">
            {t("v{p0} → v{p1}", { p0: status.version, p1: status.latestVersion })}
          </StatusBadge>
        ) : busyState.hasUpdateAction ? null : (
          <StatusBadge status="warning">{t("Update available")}</StatusBadge>
        ),
        description: readyDescription,
      };
    }
    return {
      badge: (
        <StatusBadge status="done">
          {status.version ? t("Ready v{p1}", { p1: status.version }) : t("Ready")}
        </StatusBadge>
      ),
      description: readyDescription,
    };
  }
  if (readiness.state === "error") {
    return {
      badge: <StatusBadge status="warning">{t("Unknown")}</StatusBadge>,
      description: undefined,
    };
  }
  if (readiness.state === "unsupported") {
    return {
      badge: <StatusBadge status="queued">{t("Unknown")}</StatusBadge>,
      description: t("This Host does not report bykit status yet."),
    };
  }
  return {
    badge: <StatusBadge status="queued">{t("Unknown")}</StatusBadge>,
    description: t("Host bykit status is only available in the desktop app."),
  };
}

type BykitUpdateNotice =
  | { kind: "current" }
  | { kind: "updated"; version: string }
  | {
      kind: "error";
      action: "check" | "install";
      message: string;
      cause?: HostBykitUpdateErrorCause | null;
    };

export function BykitSettingsPage() {
  useLocale();
  const tauri = isTauri();
  const shared = useSyncExternalStore(
    subscribeHostBykit,
    getHostBykitSnapshot,
    getHostBykitSnapshot,
  );
  const [readiness, setReadiness] = useState<BykitReadiness>(() =>
    tauri ? { state: "loading" } : { state: "unknown" },
  );
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [notice, setNotice] = useState<BykitUpdateNotice | null>(null);
  const [savingAutoUpdate, setSavingAutoUpdate] = useState(false);
  const [autoUpdateError, setAutoUpdateError] = useState<string | null>(null);
  const statusRequestId = useRef(0);
  const loadingStatusRef = useRef(false);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sync the mounted bykit readiness indicator with this computer's Host and ignore late replies on unmount.
  useEffect(() => {
    if (!tauri) return;
    const requestId = ++statusRequestId.current;
    loadingStatusRef.current = true;
    void loadHostBykitStatus()
      .then(
        (status) => {
          if (statusRequestId.current !== requestId) return;
          setReadiness(status ? { state: "ready", status } : { state: "unsupported" });
        },
        (error: unknown) => {
          if (statusRequestId.current !== requestId) return;
          setReadiness({ state: "error", message: errorText(error) });
        },
      )
      .finally(() => {
        if (statusRequestId.current === requestId) loadingStatusRef.current = false;
      });
    return () => {
      statusRequestId.current += 1;
      loadingStatusRef.current = false;
    };
  }, [tauri]);

  const onRetryStatus = () => {
    if (!tauri || loadingStatusRef.current) return;
    const requestId = ++statusRequestId.current;
    loadingStatusRef.current = true;
    setReadiness({ state: "loading" });
    void loadHostBykitStatus()
      .then(
        (next) => {
          if (statusRequestId.current !== requestId) return;
          setReadiness(next ? { state: "ready", status: next } : { state: "unsupported" });
        },
        (error: unknown) => {
          if (statusRequestId.current !== requestId) return;
          setReadiness({ state: "error", message: errorText(error) });
        },
      )
      .finally(() => {
        if (statusRequestId.current === requestId) loadingStatusRef.current = false;
      });
  };

  const effectiveReadiness: BykitReadiness =
    readiness.state === "ready" && shared.status
      ? { state: "ready", status: shared.status }
      : readiness;
  const status = effectiveReadiness.state === "ready" ? effectiveReadiness.status : null;
  const isUpdating = updating || shared.updating || status?.updating === true;
  const isChecking = checkingUpdates || shared.checking || status?.checking === true;
  const busy = isChecking || isUpdating;
  const canManageUpdates = tauri && status !== null;
  const hasUpdateAction = Boolean(
    canManageUpdates && status.updateAvailable && status.latestVersion,
  );
  const canEditAutoUpdate = canManageUpdates && status.autoUpdate !== undefined;
  const autoUpdate = status?.autoUpdate ?? true;

  const onCheckUpdates = () => {
    if (!canManageUpdates || busy) return;
    setCheckingUpdates(true);
    setNotice(null);
    void checkHostBykitUpdate()
      .then(
        (next) => {
          if (!next) {
            setNotice({
              kind: "error",
              action: "check",
              message: t("This Host does not support bykit updates yet."),
            });
            return;
          }
          setReadiness({ state: "ready", status: next });
          if (next.updateError) {
            setNotice({
              kind: "error",
              action: "check",
              message: next.updateError,
              cause: next.updateErrorCause,
            });
          } else if (!next.updateAvailable) {
            setNotice({ kind: "current" });
          }
        },
        (error: unknown) => {
          setNotice({ kind: "error", action: "check", message: errorText(error) });
        },
      )
      .finally(() => setCheckingUpdates(false));
  };

  const onInstallUpdate = () => {
    if (!canManageUpdates || busy) return;
    setUpdating(true);
    setNotice(null);
    void installHostBykitUpdate()
      .then(
        (next) => {
          if (!next) {
            setNotice({
              kind: "error",
              action: "install",
              message: t("This Host does not support bykit updates yet."),
            });
            return;
          }
          setReadiness({ state: "ready", status: next });
          if (next.updateError) {
            setNotice({
              kind: "error",
              action: "install",
              message: next.updateError,
              cause: next.updateErrorCause,
            });
          } else if (next.version) {
            setNotice({ kind: "updated", version: next.version });
          } else {
            setNotice({ kind: "current" });
          }
        },
        (error: unknown) => {
          if (error instanceof HostBykitInstallError) {
            if (error.status) setReadiness({ state: "ready", status: error.status });
            setNotice({
              kind: "error",
              action: "install",
              message: errorText(error),
              cause: error.causeCode,
            });
            return;
          }
          return Promise.resolve(loadHostBykitStatus())
            .catch(() => null)
            .then((next) => {
              if (next) setReadiness({ state: "ready", status: next });
              setNotice({
                kind: "error",
                action: "install",
                message: errorText(error),
                cause:
                  next?.updateErrorOperation === "install" && next.updateError
                    ? next.updateErrorCause
                    : undefined,
              });
            });
        },
      )
      .finally(() => setUpdating(false));
  };

  const onToggleAutoUpdate = (nextValue: boolean) => {
    if (!canEditAutoUpdate || savingAutoUpdate) return;
    setSavingAutoUpdate(true);
    setAutoUpdateError(null);
    void saveHostBykitAutoUpdate(nextValue)
      .then(
        (next) => {
          if (next) setReadiness({ state: "ready", status: next });
        },
        (error: unknown) => {
          setAutoUpdateError(errorText(error));
        },
      )
      .finally(() => setSavingAutoUpdate(false));
  };

  const { badge, description: statusDescription } = bykitReadinessView(effectiveReadiness, {
    checkingUpdates: isChecking,
    updating: isUpdating,
    hasUpdateAction,
    hasCheckAction: canManageUpdates,
  });

  const autoUpdateDisabledReason = canEditAutoUpdate
    ? undefined
    : effectiveReadiness.state === "loading"
      ? t("Checking Host bykit status…")
      : effectiveReadiness.state === "error"
        ? t("Retry Host bykit status above to change automatic updates.")
        : effectiveReadiness.state === "unknown"
          ? t("Host bykit status is only available in the desktop app.")
          : t("This Host does not support automatic bykit updates yet.");

  const hostError = status?.updateError ?? null;
  // Older Hosts do not say what failed: the title stays neutral and Retry only reads.
  const hostErrorOperation = status?.updateErrorOperation;
  const noticeFailure =
    notice?.kind === "error"
      ? describeBykitUpdateError(t, {
          cause: notice.cause,
          detail: notice.message,
          operation: notice.action,
        })
      : null;
  const hostFailure = hostError
    ? describeBykitUpdateError(t, {
        cause: status?.updateErrorCause,
        detail: hostError,
        operation: hostErrorOperation,
      })
    : null;
  const statusFeedback =
    effectiveReadiness.state === "error" ? (
      <SettingsFeedback
        state="error"
        details={effectiveReadiness.message}
        retry={{ onRetry: onRetryStatus }}
      >
        {t("Could not read Host bykit status.")}
      </SettingsFeedback>
    ) : notice?.kind === "error" && noticeFailure ? (
      <SettingsFeedback
        state="error"
        details={notice.message}
        retry={{ onRetry: notice.action === "install" ? onInstallUpdate : onCheckUpdates }}
      >
        {noticeFailure.headline}
      </SettingsFeedback>
    ) : hostError && hostFailure ? (
      <SettingsFeedback
        state="error"
        details={hostError}
        retry={{ onRetry: hostErrorOperation === "install" ? onInstallUpdate : onCheckUpdates }}
      >
        {hostFailure.headline}
      </SettingsFeedback>
    ) : notice?.kind === "updated" ? (
      <SettingsFeedback state="success">
        {t("Updated bykit to v{p0}.", { p0: notice.version })}
      </SettingsFeedback>
    ) : notice?.kind === "current" ? (
      <SettingsFeedback state="success">{t("Up to date")}</SettingsFeedback>
    ) : undefined;

  return (
    <Group
      title={t("Agent behavior")}
      layout="full"
      scope={t("{p0}, {p1}", {
        p0: t("All projects"),
        p1: t("Changes save automatically"),
      })}
    >
      <BooleanPreference
        id="bykit-instructions"
        label={t("Tell agents to use bykit")}
        info={t(
          "Agents and subagents receive OS-tailored bykit guidance for code exploration, diffs, long command output, structured data and safe edits. The Host bundles bykit ahead of any copy you installed. Applies to the next agent turn.",
        )}
        preference={toolPreferences.bykitInstructions}
      />
      <Row
        id="bykit-status"
        controlWidth="wide"
        label={t("Host bykit status")}
        description={statusDescription}
        descriptionVisible
        feedback={statusFeedback}
      >
        <div className="flex flex-wrap items-center justify-end gap-2">
          {badge}
          {hasUpdateAction && status?.latestVersion ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              loading={isUpdating}
              loadingLabel={t("Updating…")}
              disabled={busy}
              onClick={onInstallUpdate}
            >
              {t("Update")}
            </Button>
          ) : null}
          {canManageUpdates ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              iconOnly
              label={t("Check for updates")}
              tooltip={t("Check for updates")}
              loading={isChecking && !isUpdating}
              loadingLabel={t("Checking…")}
              disabled={busy}
              onClick={onCheckUpdates}
            >
              <RefreshCw className="icon-sm" strokeWidth={1.5} aria-hidden />
            </Button>
          ) : null}
        </div>
      </Row>
      <Row
        id="bykit-auto-update"
        label={t("Automatically update bykit")}
        info={t(
          "When on, the Host installs verified bykit updates in the background. When off, it checks for new releases and lets you update here.",
        )}
        disabled={!canEditAutoUpdate}
        disabledReason={autoUpdateDisabledReason}
        feedback={
          autoUpdateError ? (
            <SettingsFeedback state="error" details={autoUpdateError}>
              {t("Could not save changes")}
            </SettingsFeedback>
          ) : undefined
        }
      >
        {savingAutoUpdate ? (
          <LoadingText as="span" size="caption" tone="secondary">
            {t("Saving…")}
          </LoadingText>
        ) : null}
        <Toggle
          label={t("Automatically update bykit")}
          on={autoUpdate}
          disabled={!canEditAutoUpdate || savingAutoUpdate}
          onChange={onToggleAutoUpdate}
        />
      </Row>
    </Group>
  );
}
