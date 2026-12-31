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
import { Badge } from "../../shared/ui/Badge";
import { StatusText } from "../../shared/ui/StatusText";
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
  const [statusFailed, setStatusFailed] = useState(false);
  const [refreshCount, setRefreshCount] = useState(0);
  const [saving, setPending] = useState(false);
  const pending = checking || saving;
  const [stopping, setStopping] = useState(false);
  const [helperReady, setHelperReady] = useState(false);
  const generation = useRef(0);
  const stoppingRef = useRef(false);
  const switchOnWhenReady = useRef(false);
  /** Turns computer use off now: aborts a running action and needs no saved version. */
  async function turnOff() {
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    switchOnWhenReady.current = false;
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
          setStatusFailed(true);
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
    op: "configure" | "status",
    options: {
      rethrow?: boolean;
      switchOnly?: boolean;
    } = {},
  ) {
    if (pending || stoppingRef.current) {
      if (options.rethrow) throw new Error(t("Computer controls are still saving. Try again."));
      return;
    }
    const captured = generation.current;
    if (op === "status") setRefreshCount((count) => count + 1);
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
                enabled: draft.enabled,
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
            : options.switchOnly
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
      setStatusFailed(false);
      return op === "configure" && !!result.configuration;
    } catch (cause) {
      if (captured === generation.current) {
        lastDesktopState = undefined;
        setStatus(undefined);
        // A refused switch goes back to what the Host still has.
        if (op === "status") setStatusFailed(true);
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
    void perform("configure", { switchOnly: true });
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
  // The Host may already allow input, or a pending save may be turning it on.
  const hostMayBeOn = saving || !!status?.enabled || !!status?.active || !!saved?.enabled;
  const switchOn =
    !stopping && (!!draft?.enabled || !!saved?.enabled || !!status?.enabled || !!status?.active);
  // The switch already shows on and off; the badge adds only what it cannot say.
  const computerBadge = status?.active ? (
    <StatusText tone="done">{t("Running")}</StatusText>
  ) : saveRef && draft?.enabled && saved && !saved.enabled ? (
    <Badge tone="warning" appearance="subtle">
      {t("Turns on when saved")}
    </Badge>
  ) : null;
  const refresh = statusFailed ? (
    <Button size="sm" loading={pending || stopping} onClick={() => void perform("status")}>
      {t("Retry")}
    </Button>
  ) : (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      iconOnly
      label={t("Refresh")}
      startIcon={<RefreshCw className="icon-sm" />}
      disabled={pending}
      disabledReason={saving ? t("Another change is being applied") : undefined}
      onClick={() => void perform("status")}
    />
  );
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
  const byPilotStatus = !status?.enabled
    ? { label: t("Off"), tone: "idle" as const }
    : status.capabilities?.ready
      ? { label: t("Ready"), tone: "done" as const }
      : { label: t("Unavailable"), tone: "needs-you" as const };
  const driverField = draft && (!providers || providers["cua-driver"] !== undefined) && (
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
  // With one native driver there is nothing to rank; the Helper row names it and its state.
  const priorityRows = draft && providers && !nativeOnly && (
    <DesktopProviderOrder
      draft={draft}
      providers={providers}
      disabled={pending || stopping}
      onChange={(providerOrder) => {
        setSaveConfirmed(false);
        setDraft({ ...draft, providerOrder });
      }}
    />
  );
  const rows = (
    <>
      {draft && (
        <Row label={t("Enable computer use")}>
          {computerBadge}
          <Toggle
            label={t("Enable computer use")}
            on={switchOn}
            // Off is the emergency stop, so it stays available while a change is being saved.
            disabled={stopping || (pending && !switchOn)}
            onChange={(enabled) => {
              if (!enabled && hostMayBeOn) {
                void turnOff();
                return;
              }
              setDraft({ ...draft, enabled });
              // Standalone: turning on waits for the verified helper; embedded, for the shell save.
              if (!saveRef) switchOnWhenReady.current = enabled;
            }}
          />
        </Row>
      )}

      {draft?.enabled && systemPermissions}
      <DesktopHelperSetup
        key={draft?.driver ?? "agent-desktop"}
        refreshCount={refreshCount}
        onRetryStatus={() => void perform("status")}
        statusUnavailable={statusFailed || !draft}
        driver={draft?.driver ?? "agent-desktop"}
        disabled={pending || stopping}
        autoPrepare={!checking && !statusFailed && !!draft?.enabled}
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
    </>
  );
  const byPilot = showByPilot && (
    <Row
      id="computer-use-bypilot"
      label="ByPilot"
      description={t("Screen guidance")}
      info={
        <InfoTooltip>
          {t(
            "Reads the foreground window through the active driver and points to visible controls without clicking or taking focus.",
          )}
        </InfoTooltip>
      }
    >
      <StatusText tone={byPilotStatus.tone}>{byPilotStatus.label}</StatusText>
    </Row>
  );
  const permissionMode = draft && (
    <Row
      label={t("Permission")}
      description={permissionModeLabels(draft.permissionMode).description}
      info={
        draft.permissionMode === "full" ? (
          <InfoTooltip>
            {t(
              "The assistant can use any app, launch apps, use the clipboard and use physical input without asking, even while you are away. Stop computer use and the emergency shortcut always work.",
            )}
          </InfoTooltip>
        ) : undefined
      }
    >
      <StatusText wrap tone={draft.permissionMode === "full" ? "needs-you" : "idle"}>
        {permissionModeLabels(draft.permissionMode).label}
      </StatusText>
      <Button
        size="sm"
        variant="secondary"
        onClick={() =>
          window.dispatchEvent(
            new CustomEvent("bycoda:open-assistant", { detail: { tab: "settings" } }),
          )
        }
      >
        {t("Assistant settings")}
      </Button>
    </Row>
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
        styles.errorLine,
      )}
    >
      <InlineError details={error.includes("target-elevated") ? undefined : error}>
        {error.includes("target-elevated")
          ? t("Windows asks for approval each time ByPilot clicks in an administrator window.")
          : t("Computer use could not complete this.")}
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
      <Group title={t("Computer use")} action={refresh} layout="full">
        {rows}
        {draft && (
          <Disclosure summary={t("Advanced helper settings")} variant="row" chevron="end">
            {driverField}
            {custom}
          </Disclosure>
        )}
        {byPilot}
        {errorLine}
      </Group>
      {priorityRows && (
        <Group
          title={t("Priority")}
          layout="full"
          info={
            <InfoTooltip>
              {t("The voice assistant and sessions use the same priority order.")}
            </InfoTooltip>
          }
        >
          {priorityRows}
        </Group>
      )}
      {draft && (
        <Group title={t("Access")} layout="full">
          {permissionMode}
          {permissions}
          {!draft.enabled && systemPermissions}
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
          saveLabel={t("Save")}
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
