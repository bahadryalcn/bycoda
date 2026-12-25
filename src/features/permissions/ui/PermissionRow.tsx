import { PermissionStatusBadge } from "./PermissionStatusBadge";
import { useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { Row, SettingsFeedback } from "../../../shared/ui/settings";
import { openPrivacySettings } from "../../../platform/tauri/privacySettings";
import {
  requestSystemPermission,
  type PermissionId,
  type PermissionState,
} from "../../../platform/tauri/systemPermissions";
import { usePermissionStatus } from "../hooks/usePermissionStatus";
import {
  permissionBadge,
  permissionCanAddAppInSettings,
  permissionInfo,
  permissionNeedsRestart,
  permissionReady,
} from "../model/permissions";
import { PermissionRestartButton } from "./PermissionRestartButton";
import { PermissionRowTrailing } from "./PermissionRowTrailing";
import { PermissionSetupDialog } from "./PermissionSetupDialog";

/**
 * The Permissions page offers a single action for known, changeable grants.
 * Embedded rows retain the status and recovery guide. "Allow" shows
 * the OS prompt in place and opens the guide only when access is still
 * missing afterwards; "Review access" opens the guide, which launches the
 * settings pane and watches for the grant. Access switched on in the OS that
 * applies only after a restart offers "Restart now". A failed status read
 * offers only "Check again".
 */
export function PermissionRow({
  id,
  helperState,
  accessActions = false,
  recheck = true,
}: {
  id: PermissionId;
  helperState?: PermissionState;
  accessActions?: boolean;
  /** `false` when the page offers one "Check again" for every row. */
  recheck?: boolean;
}) {
  useLocale();
  const {
    report,
    entries: [entry],
    loading,
    failed,
    refresh,
  } = usePermissionStatus([id]);
  const [setup, setSetup] = useState(false);
  // The guide opened after the OS prompt failed to grant access: it leads with settings, not Allow.
  const [afterPrompt, setAfterPrompt] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [settingsFailed, setSettingsFailed] = useState(false);
  const info = permissionInfo(id);
  const ready = permissionReady(entry.state);
  const restart = !failed && permissionNeedsRestart(entry);
  const promptInPlace =
    entry.canRequest &&
    !(entry.canOpenSettings && permissionCanAddAppInSettings(id, report?.platform));

  async function allow() {
    if (requesting) return;
    setRequesting(true);
    try {
      const next = await requestSystemPermission(id);
      if (!permissionReady(next.state)) {
        setAfterPrompt(true);
        setSetup(true);
      }
    } catch {
      setSetup(true);
    } finally {
      setRequesting(false);
      void refresh();
    }
  }

  const initialLoading = !report && loading && !failed;
  const revoke = entry.state === "granted" && entry.canOpenSettings;
  const grant =
    (entry.state === "denied" || entry.state === "not-determined") &&
    (promptInPlace || entry.canOpenSettings);
  const direct = accessActions && !initialLoading && !failed && !restart && (grant || revoke);

  async function changeAccess() {
    if (requesting) return;
    setSettingsFailed(false);
    if (grant && promptInPlace) return allow();
    if (grant && permissionCanAddAppInSettings(id, report?.platform)) {
      setSetup(true);
      return;
    }
    setRequesting(true);
    try {
      await openPrivacySettings(id);
      await refresh();
    } catch {
      setSettingsFailed(true);
    } finally {
      setRequesting(false);
    }
  }

  const action = direct ? (
    <Button
      size="sm"
      fullWidth
      loading={requesting}
      tooltip={revoke || !promptInPlace ? t("Open settings") : undefined}
      onClick={() => void changeAccess()}
    >
      {revoke ? t("Revoke access") : t("Give access")}
    </Button>
  ) : ready || initialLoading ? null : failed ? (
    recheck ? (
      <Button size="sm" fullWidth loading={loading} onClick={() => void refresh()}>
        {t("Check again")}
      </Button>
    ) : null
  ) : restart ? (
    <PermissionRestartButton fullWidth />
  ) : promptInPlace ? (
    <Button size="sm" fullWidth loading={requesting} onClick={() => void allow()}>
      {t("Allow")}
    </Button>
  ) : (
    <Button size="sm" fullWidth onClick={() => setSetup(true)}>
      {t("Review access")}
    </Button>
  );

  return (
    <>
      <Row
        id={`permission-${id}`}
        label={info.label}
        description={t("Used by: {p0}", { p0: info.usedBy })}
        descriptionVisible
        descriptionTone="muted"
        controlWidth="fill"
        feedback={
          direct && settingsFailed ? (
            <SettingsFeedback state="error">
              {t("Could not open system settings.")}
            </SettingsFeedback>
          ) : undefined
        }
      >
        <PermissionRowTrailing
          status={
            direct || (failed && !recheck) ? null : (
              <>
                <PermissionStatusBadge
                  state={initialLoading ? "checking" : failed ? "unknown" : entry.state}
                  restart={restart}
                  animate
                />
                {helperState && helperState !== entry.state && (
                  <Badge size="sm" tone={permissionBadge(helperState).tone}>
                    {t("Helper: {p0}", { p0: permissionBadge(helperState).label })}
                  </Badge>
                )}
              </>
            )
          }
          action={action}
        />
      </Row>
      {setup && (
        <PermissionSetupDialog
          id={id}
          requested={afterPrompt}
          onClose={() => {
            setSetup(false);
            setAfterPrompt(false);
          }}
        />
      )}
    </>
  );
}
