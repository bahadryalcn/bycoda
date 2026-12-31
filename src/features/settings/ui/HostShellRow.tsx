import { ActionHost } from "../../../shared/ui/ActionHost";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { StatusText } from "../../../shared/ui/StatusText";
import { Text } from "../../../shared/ui/Text";
import { MonitorSmartphone, Server, RefreshCw } from "../../../shared/ui/icons";
import { InfoTooltip } from "../../../shared/ui/InfoPopover";
import { t } from "../../../shared/i18n";
import { type ShellProfiles } from "../../terminal/public/terminalProfiles";
import { RevealedSetting, SettingsFeedback, settingDomId } from "../../../shared/ui/settings";
import { useContext, type ReactNode } from "react";

type HostKind = "local" | "synced" | "remote";

/**
 * One host in the shell list: identity, detection/connection status, the effective
 * profile and the choice.
 */
export function HostShellRow({
  settingId,
  name,
  kind,
  saveState,
  listed,
  chosen,
  effectiveId,
  missing,
  loading,
  disabled,
  refreshDisabled,
  selectLabel,
  refreshLabel,
  onChoose,
  onRefresh,
  feedback,
}: {
  /** Search id for the host's default-shell row. */
  settingId?: string;
  name: string;
  kind: HostKind;
  saveState?: "saving" | "saved";
  listed: ShellProfiles | null;
  /** Saved pick, "" for Automatic. */
  chosen: string;
  effectiveId: string | undefined;
  missing: boolean;
  loading: boolean;
  /** Blocks choosing a shell (saving, or a read-back is required first). */
  disabled: boolean;
  /** Blocks re-reading the machine (saving). */
  refreshDisabled: boolean;
  selectLabel: string;
  refreshLabel: string;
  onChoose: (id: string) => void;
  onRefresh: () => void;
  feedback?: ReactNode;
}) {
  const revealed = useContext(RevealedSetting);
  const flash = settingId != null && revealed === settingId;
  // A machine with no shells keeps its install guidance in view: it is a recovery state, not detail.
  const noShells = !!listed && listed.profiles.length === 0;
  const systemDefault = listed?.profiles.find((profile) => profile.id === listed.defaultId);
  const missingValue = missing ? chosen || "__missing__" : "";
  const hasFeedback = Boolean(missing || noShells || feedback);

  return (
    <div
      id={settingId ? settingDomId(settingId) : undefined}
      data-setting-id={settingId}
      data-revealed={flash || undefined}
      tabIndex={-1}
      {...surfaceAttributes(
        { radius: "control", variant: flash ? "selected" : undefined },
        "terminal-host",
      )}
    >
      <ActionHost
        {...surfaceAttributes(
          { radius: "none", separator: "block" },
          "settings-collection-row terminal-host-row",
        )}
      >
        <div className="settings-collection-main terminal-host-identity">
          <Text
            as="p"
            size="secondary"
            tone="primary"
            weight="medium"
            leading="normal"
            className="settings-collection-title terminal-host-name"
          >
            <span>{name}</span>
            {kind === "remote" ? (
              <Server aria-label={t("Remote server")} className="icon-sm" />
            ) : kind === "synced" ? (
              <InfoTooltip
                label={t("Local sync")}
                icon={<MonitorSmartphone aria-hidden className="icon-sm" />}
              >
                {t("Local sync")}
              </InfoTooltip>
            ) : (
              <MonitorSmartphone aria-hidden className="icon-sm" />
            )}
            {saveState ? (
              <StatusText tone={saveState === "saved" ? "done" : "running"}>
                {saveState === "saved" ? t("Saved") : t("Saving…")}
              </StatusText>
            ) : null}
          </Text>
        </div>
        <div className="terminal-host-controls">
          <div className="terminal-host-select">
            <SearchableSelect
              hideLabel
              label={selectLabel}
              disabled={disabled || loading || !listed}
              value={listed ? (missing ? missingValue : chosen) : ""}
              options={
                listed
                  ? [
                      ...(missing
                        ? [
                            {
                              value: missingValue,
                              label: systemDefault
                                ? t("Unavailable (using {p0})", { p0: systemDefault.name })
                                : t("Unavailable"),
                              description: chosen || undefined,
                              disabled: true,
                            },
                          ]
                        : []),
                      {
                        value: "",
                        label: systemDefault
                          ? t("Automatic ({p0})", { p0: systemDefault.name })
                          : t("Automatic"),
                      },
                      ...listed.profiles.map((profile) => ({
                        value: profile.id,
                        label: profile.name,
                        description: profile.path,
                        meta: profile.id === effectiveId ? t("Default") : undefined,
                      })),
                    ]
                  : // Nothing was read yet, so no choice may pose as the saved one.
                    [{ value: "", label: loading ? t("Loading…") : t("Unavailable") }]
              }
              onChange={onChoose}
            />
          </div>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            className="shrink-0"
            label={refreshLabel}
            loading={loading}
            disabled={refreshDisabled || loading}
            disabledReason={
              refreshDisabled && !loading
                ? t("Wait for the current operation to finish")
                : undefined
            }
            onClick={onRefresh}
          >
            <RefreshCw aria-hidden className="icon-sm" strokeWidth={1.5} />
          </Button>
        </div>
      </ActionHost>
      {hasFeedback ? (
        <div className="settings-collection-feedback terminal-host-feedback grid gap-2">
          {missing ? (
            <SettingsFeedback
              state="warning"
              action={{
                label: t("Restore default"),
                disabled: disabled || loading,
                onClick: () => onChoose(""),
              }}
            >
              {t("The shell you picked is no longer installed, so the system default is used.")}
            </SettingsFeedback>
          ) : null}
          {noShells ? (
            <EmptyState
              size="inline"
              className="settings-collection-empty"
              descriptionText={{ size: "caption", tone: "secondary", leading: "normal" }}
              title={t("No shells found")}
              description={t(
                "Install PowerShell, Git for Windows or another shell, then look again.",
              )}
            />
          ) : null}
          {feedback}
        </div>
      ) : null}
    </div>
  );
}
