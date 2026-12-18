import { errorText } from "../../shared/lib/errors";
import { PermissionRow } from "../permissions";
import { surfaceAttributes } from "../../shared/ui/Surface";
import { useEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n";
import { Button } from "../../shared/ui/Button";
import { Disclosure } from "../../shared/ui/Disclosure";
import { TextField } from "../../shared/ui/TextField";
import { SearchableSelect } from "../../shared/ui/SearchableSelect";
import {
  Group,
  Row,
  Select,
  SettingsSaveBar,
  Toggle,
  type PendingChange,
} from "../../shared/ui/settings";
import { DesktopProviderOrder } from "./ui/DesktopProviderOrder";
import { Alert } from "../../shared/ui/Alert";
import { Text } from "../../shared/ui/Text";
import { Badge } from "../../shared/ui/Badge";
import { RefreshCw } from "../../shared/ui/icons";
import {
  DESKTOP_DRIVERS,
  type DesktopControlConfiguration,
  type DesktopControlResponse,
  type DesktopPermissionMode,
} from "../../shared/model/host-contracts/desktop-control";
import { desktopControlRequest } from "./desktopControlClient";
import { DesktopHelperSetup } from "./DesktopHelperSetup";
import { InfoTooltip } from "../../shared/ui/InfoPopover";
import { InlineError } from "../../shared/ui/InlineError";
import styles from "./DesktopControlSettings.module.css";

let lastDesktopState: DesktopControlResponse | undefined;

export type DesktopControlDraftState = {
  dirty: boolean;
  pending: boolean;
  access?: Pick<DesktopControlConfiguration, "enabled" | "permissionMode" | "allowPhysicalInput">;
};

function permissionModeLabels(mode: DesktopPermissionMode) {
  if (mode === "full")
    return {
      label: t("Full access"),
      description: t("No questions, on any app, including physical input."),
    };
  return {
    label: t("Ask every time"),
    description: t("Asks once for each new app, then before every action."),
  };
}

/**
 * Owner configuration and emergency stop; no observation or desktop input on mount.
 * `saveRef` hands the settings shell the configure routine (it throws on failure) and hides the
 * local Save button. `refreshRef` does the same for the status refresh, which the shell then
 * shows in the section title row. Without them the section keeps its own Save and Refresh.
 */
export function DesktopControlSettings({
  onDraftStateChange,
  saveRef,
  refreshRef,
  accessRef,
  showPermissionControls = true,
}: {
  onDraftStateChange?: (state: DesktopControlDraftState) => void;
  saveRef?: { current: (() => Promise<void>) | null };
  refreshRef?: { current: (() => void) | null };
  /**
   * The Assistant access settings own the permission mode. A preset also turns computer use and
   * physical input on; a changed standing permission only moves the mode.
   */
  accessRef?: {
    current:
      | ((mode: DesktopPermissionMode, preset?: boolean, allowPhysicalInput?: boolean) => void)
      | null;
  };
  /** False while the Assistant access exceptions own the physical input choice. */
  showPermissionControls?: boolean;
}) {
  const [draft, setDraft] = useState(() => lastDesktopState?.configuration);
  const [saved, setSaved] = useState(() => lastDesktopState?.configuration);
  const [status, setStatus] = useState(() => lastDesktopState?.status);
  const [error, setError] = useState("");
  const [saveConfirmed, setSaveConfirmed] = useState(false);
  const [checking, setChecking] = useState(true);
  const [saving, setPending] = useState(false);
  const pending = checking || saving;
  const [stopping, setStopping] = useState(false);
  const [helperReady, setHelperReady] = useState(false);
  const generation = useRef(0);
  const stoppingRef = useRef(false);
  const switchOnWhenReady = useRef(false);
  async function emergencyStop() {
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    const captured = ++generation.current;
    setStopping(true);
    setError("");
    setSaveConfirmed(false);
    try {
      const result = await desktopControlRequest({ op: "stop" });
      if (captured !== generation.current) return;
      lastDesktopState = result;
      setStatus((current) =>
        current ? { ...current, stopped: true, active: false, enabled: false } : current,
      );
      if (result.configuration) setSaved(result.configuration);
      if (result.configuration)
        setDraft((current) =>
          current
            ? {
                ...current,
                version: result.configuration!.version,
                enabled: false,
              }
            : result.configuration,
        );
    } catch (cause) {
      if (captured === generation.current) {
        lastDesktopState = undefined;
        setStatus(undefined);
        setError(errorText(cause));
      }
    } finally {
      stoppingRef.current = false;
      setStopping(false);
    }
  }
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Confirms the cached local Host state before enabling edits.
  useEffect(() => {
    let cancelled = false;
    const captured = generation.current;
    void desktopControlRequest({ op: "status" })
      .then((result) => {
        if (!cancelled && captured === generation.current) {
          lastDesktopState = result;
          setDraft(result.configuration);
          setSaved(result.configuration);
          setStatus(result.status);
        }
      })
      .catch((cause) => {
        if (!cancelled && captured === generation.current) {
          lastDesktopState = undefined;
          setDraft(undefined);
          setSaved(undefined);
          setStatus(undefined);
          setError(errorText(cause));
        }
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const changes: PendingChange[] = [];
  if (draft && saved) {
    const compare = (key: keyof DesktopControlConfiguration, label: string) => {
      if (JSON.stringify(draft[key]) !== JSON.stringify(saved[key]))
        changes.push({ id: key, label });
    };
    compare("enabled", t("Enable computer use"));
    compare("binaryPath", t("Helper file"));
    compare("binarySha256", t("Checksum (SHA-256)"));
    compare("allowPhysicalInput", t("Physical input"));
    compare("permissionMode", t("Permission"));
    compare("driver", t("Driver"));
    compare("providerOrder", t("Priority"));
    compare("allowedApps", t("Approved apps"));
  }
  const dirty = changes.length > 0;
  // Helper preparation runs on the Host and survives closing, so it does not hold the dialog.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Publishes draft state to the settings shell that owns Save.
  useEffect(() => {
    onDraftStateChange?.({
      dirty,
      pending: pending || stopping,
      access: draft && {
        enabled: draft.enabled,
        permissionMode: draft.permissionMode,
        allowPhysicalInput: draft.allowPhysicalInput,
      },
    });
  }, [dirty, pending, stopping, onDraftStateChange, draft]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Synchronizes the shell access callback with the current unsaved computer-control draft.
  useEffect(() => {
    if (!accessRef) return;
    accessRef.current =
      draft && !pending && !stopping
        ? (permissionMode, preset = false, allowPhysicalInput) => {
            setDraft((current) =>
              current
                ? {
                    ...current,
                    ...(preset ? { enabled: true } : {}),
                    permissionMode,
                    allowAllApps: permissionMode === "full",
                    // An explicit owner exception wins over what a mode turns on.
                    ...(allowPhysicalInput !== undefined
                      ? { allowPhysicalInput }
                      : preset || permissionMode === "full"
                        ? { allowPhysicalInput: true }
                        : {}),
                  }
                : current,
            );
          }
        : null;
    return () => {
      accessRef.current = null;
    };
  });
  async function perform(
    op: "configure" | "stop" | "resume" | "status",
    options: {
      rethrow?: boolean;
      switchOnly?: boolean;
      enabled?: boolean;
    } = {},
  ) {
    if (pending || stoppingRef.current) {
      if (options.rethrow) throw new Error(t("Computer controls are still saving. Try again."));
      return;
    }
    const captured = generation.current;
    setPending(true);
    setError("");
    setSaveConfirmed(false);
    try {
      // The standalone switch persists on its own: only it and the helper come from the draft,
      // so other unsaved options stay unsaved and the saved version is the one checked.
      const base = options.switchOnly && saved ? saved : draft;
      const result =
        op === "configure" && draft && base
          ? await desktopControlRequest({
              op,
              expectedVersion: base.version,
              configuration: {
                enabled: options.enabled ?? draft.enabled,
                binaryPath: draft.binaryPath,
                binarySha256: draft.binarySha256,
                allowedApps: base.allowedApps,
                allowPhysicalInput: base.allowPhysicalInput,
                permissionMode: base.permissionMode,
                // Older Hosts return no driver and reject an unknown field.
                ...(draft.driver ? { driver: draft.driver } : {}),
                ...(base.providerOrder ? { providerOrder: base.providerOrder } : {}),
              },
            })
          : await desktopControlRequest({
              op: op === "configure" ? "status" : op,
            });
      if (captured !== generation.current) {
        if (options.rethrow)
          throw new Error(t("Computer controls changed while saving. Review them and save again."));
        return;
      }
      if (op === "configure" && result.configuration && !options.switchOnly) setSaveConfirmed(true);
      if (result.configuration && (op !== "status" || !dirty)) setSaved(result.configuration);
      if (result.configuration)
        setDraft((current) =>
          (op === "configure" && !options.switchOnly) || !current || (op === "status" && !dirty)
            ? result.configuration
            : options.switchOnly || op === "resume" || op === "stop"
              ? {
                  ...current,
                  version: result.configuration!.version,
                  enabled: result.configuration!.enabled,
                }
              : current,
        );
      const current = op === "status" ? result : await desktopControlRequest({ op: "status" });
      if (captured !== generation.current) return;
      lastDesktopState = current;
      setStatus(current.status);
      return op === "configure" && !!result.configuration;
    } catch (cause) {
      if (captured === generation.current) {
        lastDesktopState = undefined;
        setStatus(undefined);
        // A refused switch goes back to what the Host still has.
        if (options.switchOnly)
          setDraft((current) => current && { ...current, enabled: saved?.enabled ?? false });
        if (options.rethrow) throw cause;
        setError(errorText(cause));
      } else if (options.rethrow) {
        throw cause;
      }
    } finally {
      setPending(false);
    }
  }
  // Applies the standalone switch once the verified helper is selected.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Starts the owner's pending switch-on once its helper is applied.
  useEffect(() => {
    if (!switchOnWhenReady.current || pending || !draft?.enabled || saved?.enabled) return;
    if (!helperReady || !draft.binaryPath) return;
    switchOnWhenReady.current = false;
    void perform("configure", { switchOnly: true, enabled: true });
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Hands the current save routine to the settings shell.
  useEffect(() => {
    if (!saveRef) return;
    saveRef.current = async () => {
      await perform("configure", { rethrow: true });
    };
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Releases the shell's save callback when this panel closes.
  useEffect(
    () => () => {
      if (saveRef) saveRef.current = null;
    },
    [saveRef],
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Hands the current status refresh to the settings shell.
  useEffect(() => {
    if (!refreshRef) return;
    refreshRef.current = () => void perform("status");
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Releases the shell's refresh callback when this panel closes.
  useEffect(
    () => () => {
      if (refreshRef) refreshRef.current = null;
    },
    [refreshRef],
  );
  // Stop stays reachable while computer use is on, switching on, or saving.
  const computerOn =
    !!status?.enabled || !!status?.active || !!saved?.enabled || !!draft?.enabled || stopping;
  // The switch already shows the selected on/off value.
  const computerBadge = status?.active ? (
    <Badge tone="info" appearance="subtle">
      {t("Running")}
    </Badge>
  ) : status?.stopped ? (
    <Badge tone="warning" appearance="subtle">
      {t("Stopped")}
    </Badge>
  ) : draft && saved && draft.enabled !== saved.enabled ? (
    <Badge tone="warning" appearance="subtle">
      {draft.enabled ? t("Turns on when saved") : t("Turns off when saved")}
    </Badge>
  ) : null;
  const refresh = (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      iconOnly
      label={t("Refresh")}
      startIcon={<RefreshCw className="icon-sm" />}
      disabled={pending}
      disabledReason={t("Another change is being applied")}
      onClick={() => void perform("status")}
    />
  );
  const actions =
    status?.stopped || computerOn ? (
      <div className={styles.stopActions}>
        {status?.stopped && (
          <Button
            type="button"
            disabled={pending}
            disabledReason={t("Another change is being applied")}
            onClick={() => void perform("resume")}
          >
            {t("Resume")}
          </Button>
        )}
        {computerOn && (
          <Button
            type="button"
            tone="danger"
            loading={stopping}
            onClick={() => void emergencyStop()}
          >
            {t("Stop computer use")}
          </Button>
        )}
      </div>
    ) : undefined;
  // In the settings dialog the rows are direct children of the dialog's group, so the shared row
  // layout (hairlines, padding, closing disclosure) applies; standalone they keep their own list.
  const embedded = !!refreshRef;
  const systemPermissions = (
    <>
      {status?.permissions?.accessibility !== "not-required" && (
        <PermissionRow id="accessibility" helperState={status?.permissions?.accessibility} />
      )}
      {status?.permissions?.screenRecording !== "not-required" && (
        <PermissionRow id="screen-recording" helperState={status?.permissions?.screenRecording} />
      )}
    </>
  );
  const providers = status?.capabilities?.providers;
  const nativeOnly =
    providers && providers["cua-driver"] === undefined && providers.chatgpt === undefined;
  const showByPilot =
    !!draft &&
    (status?.capabilities?.byPilot === true ||
      (status?.capabilities?.byPilot === undefined && !!providers && !nativeOnly));
  const byPilotStatus = status?.stopped
    ? t("Stopped")
    : !status?.enabled
      ? t("Off")
      : status.capabilities?.ready
        ? t("Ready")
        : t("Unavailable");
  const driverField = draft && !nativeOnly && (
    <Row
      label={t("Driver")}
      info={
        <InfoTooltip>
          {t(
            "The native helper that reads and controls apps. Cua Driver works in the background without taking focus.",
          )}
        </InfoTooltip>
      }
    >
      <Select
        hideLabel
        label={t("Driver")}
        value={draft.driver ?? "agent-desktop"}
        disabled={pending || stopping}
        disabledReason={t("Wait for the current operation to finish")}
        options={DESKTOP_DRIVERS.map((value) => ({
          value,
          label: value === "cua-driver" ? "Cua Driver" : "agent-desktop",
        }))}
        onChange={(value) => {
          const driver = DESKTOP_DRIVERS.find((item) => item === value);
          // A new driver needs its own verified helper; the setup row fills it in.
          if (driver && driver !== draft.driver)
            setDraft({
              ...draft,
              driver,
              binaryPath: "",
              binarySha256: "",
            });
        }}
      />
    </Row>
  );
  const priorityRows =
    draft &&
    providers &&
    (nativeOnly ? (
      <Row
        label="agent-desktop"
        description={
          status?.stopped
            ? t("Stopped")
            : !status?.enabled
              ? t("Off")
              : !providers["agent-desktop"]
                ? t("Not installed")
                : status.capabilities?.ready
                  ? t("Ready")
                  : t("Unavailable")
        }
        descriptionVisible
      />
    ) : (
      <DesktopProviderOrder
        draft={draft}
        providers={providers}
        disabled={pending || stopping}
        onChange={(providerOrder) => {
          setSaveConfirmed(false);
          setDraft({ ...draft, providerOrder });
        }}
      />
    ));
  const rows = (
    <>
      {draft && (
        <Row label={t("Enable computer use")} feedback={actions}>
          {computerBadge}
          <Toggle
            label={t("Enable computer use")}
            on={draft.enabled}
            disabled={pending || stopping}
            onChange={(enabled) => {
              setDraft({ ...draft, enabled });
              if (saveRef) return;
              // Standalone: turning on waits for the verified helper, while off applies at once.
              switchOnWhenReady.current = enabled;
              if (!enabled) void perform("configure", { switchOnly: true, enabled });
            }}
          />
        </Row>
      )}

      {draft?.enabled && systemPermissions}
      <DesktopHelperSetup
        key={draft?.driver ?? "agent-desktop"}
        driver={draft?.driver ?? "agent-desktop"}
        disabled={pending || stopping}
        autoPrepare={!checking && !!draft?.enabled}
        compact={embedded}
        selectedPath={draft?.binaryPath ?? ""}
        onReadyChange={setHelperReady}
        onUse={(helper) =>
          setDraft((current) =>
            current
              ? {
                  ...current,
                  binaryPath: helper.binaryPath,
                  binarySha256: helper.binarySha256,
                }
              : current,
          )
        }
      />
      {draft && !embedded && (
        <>
          <Row
            label={t("Permission")}
            description={permissionModeLabels(draft.permissionMode).description}
          >
            <Text>{permissionModeLabels(draft.permissionMode).label}</Text>
          </Row>
          {draft.permissionMode === "full" && (
            <Alert
              tone="warning"
              title={t("Full access asks nothing")}
              extra={
                <InfoTooltip>
                  {t(
                    "The assistant can use any app, launch apps, use the clipboard and use physical input without asking, even while you are away. Stop computer use and the emergency shortcut always work.",
                  )}
                </InfoTooltip>
              }
            />
          )}
        </>
      )}
    </>
  );
  const permissions = draft && (
    <>
      {draft.permissionMode !== "full" && !!saved?.allowedApps.length && (
        <Row
          label={t("Approved apps")}
          info={
            <InfoTooltip>
              {t("Apps you allowed when asked. Remove one to be asked again before it is used.")}
            </InfoTooltip>
          }
          stacked
        >
          <SearchableSelect
            hideLabel
            multiple
            label={t("Approved apps")}
            value={draft.allowedApps}
            options={saved.allowedApps.map((value) => ({
              value,
              label: value,
            }))}
            onChange={(allowedApps) => setDraft({ ...draft, allowedApps })}
            disabled={pending}
          />
        </Row>
      )}
      {showPermissionControls &&
        (embedded || draft.permissionMode !== "full" || !draft.allowPhysicalInput) && (
          <Row
            label={t("Physical input")}
            info={
              <InfoTooltip>
                {t("Allows pointer and focus changes, only on your direct request.")}
              </InfoTooltip>
            }
          >
            <Toggle
              label={t("Allow physical input")}
              on={draft.allowPhysicalInput}
              disabled={pending}
              onChange={(allowPhysicalInput) => setDraft({ ...draft, allowPhysicalInput })}
            />
          </Row>
        )}
    </>
  );
  const errorLine = error && (
    <div
      {...surfaceAttributes(
        { frame: embedded ? "pane" : undefined, edge: "block-start" },
        embedded ? styles.embeddedError : undefined,
      )}
    >
      <InlineError details={error.includes("target-elevated") ? undefined : error}>
        {error.includes("target-elevated")
          ? t(
              "bycoda cannot control apps running as administrator. Run the target app without elevation.",
            )
          : t("Desktop control could not complete this.")}
      </InlineError>
    </div>
  );
  const custom = draft && (
    <>
      <Row
        label={t("Helper file")}
        info={
          <InfoTooltip>
            {t(
              "Use a helper you built or trust instead of the verified one. Its checksum must match.",
            )}
          </InfoTooltip>
        }
        stacked
      >
        <TextField
          label={t("Helper file")}
          hideLabel
          value={draft.binaryPath}
          onChange={(event) => setDraft({ ...draft, binaryPath: event.target.value })}
          disabled={pending}
          monospace
        />
      </Row>
      <Row label={t("Checksum (SHA-256)")} stacked>
        <TextField
          label={t("Checksum (SHA-256)")}
          hideLabel
          value={draft.binarySha256}
          onChange={(event) => setDraft({ ...draft, binarySha256: event.target.value })}
          disabled={pending}
          monospace
          maxLength={64}
        />
      </Row>
    </>
  );
  if (embedded)
    return (
      <>
        {rows}
        {errorLine}
        {draft && (
          <Disclosure summary={t("Advanced helper settings")} variant="row" chevron="end">
            {driverField}
            {!draft.enabled && systemPermissions}
            {permissions}
            {custom}
          </Disclosure>
        )}
      </>
    );
  return (
    <div className="settings-topics">
      <Group title={t("Desktop control")} action={refresh} layout="full">
        {rows}
        {errorLine}
      </Group>
      {priorityRows && (
        <Group
          title={nativeOnly ? t("Helper") : t("Priority")}
          layout="full"
          info={
            !nativeOnly ? (
              <InfoTooltip>
                {t("The voice assistant and sessions use the same priority order.")}
              </InfoTooltip>
            ) : undefined
          }
        >
          {priorityRows}
        </Group>
      )}
      {showByPilot && draft && (
        <Group title={t("Screen guidance")} layout="full">
          <Row
            id="computer-use-bypilot"
            label="ByPilot"
            info={
              <InfoTooltip>
                {t(
                  "Reads the foreground window through the active driver and points to visible controls without clicking or taking focus.",
                )}
              </InfoTooltip>
            }
          >
            <Text tone="secondary">{byPilotStatus}</Text>
          </Row>
        </Group>
      )}
      {draft && (
        <Group title={t("Access")} layout="full">
          {permissions}
          {!draft.enabled && systemPermissions}
          <Disclosure summary={t("Advanced helper settings")} variant="row" chevron="end">
            {driverField}
            {custom}
          </Disclosure>
        </Group>
      )}
      {!saveRef && (
        <SettingsSaveBar
          id="computerUse"
          title={t("Computer use")}
          changes={changes}
          pending={saving || stopping}
          canSave={!checking}
          saved={saveConfirmed && !dirty && !error}
          saveLabel={t("Save computer controls")}
          onDiscard={() => {
            switchOnWhenReady.current = false;
            setDraft(saved);
            setSaveConfirmed(false);
            setError("");
          }}
          onSave={async () => (await perform("configure")) === true}
        />
      )}
    </div>
  );
}
