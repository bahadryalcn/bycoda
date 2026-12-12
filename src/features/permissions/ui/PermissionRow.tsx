import { PermissionStatusBadge } from "./PermissionStatusBadge";
import { useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { Row } from "../../../shared/ui/settings";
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
 * One OS permission. A ready permission shows only its badge. "Allow" shows
 * the OS prompt in place and opens the guide only when access is still
 * missing afterwards; "Review access" opens the guide, which launches the
 * settings pane and watches for the grant. Access switched on in the OS that
 * applies only after a restart offers "Restart now". A failed status read
 * offers only "Check again".
 */
export function PermissionRow({
  id,
  helperState,
  recheck = true,
}: {
  id: PermissionId;
  helperState?: PermissionState;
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
  const action =
    ready || initialLoading ? null : failed ? (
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
      >
        <PermissionRowTrailing
          status={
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
