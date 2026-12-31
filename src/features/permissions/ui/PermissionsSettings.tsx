import { useContext, type ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { InfoTooltip } from "../../../shared/ui/InfoPopover";
import { InlineMessage } from "../../../shared/ui/InlineError";
import {
  Group,
  RevealedSetting,
  settingDomId,
  SettingsFeedback,
} from "../../../shared/ui/settings";
import { usePermissionStatus } from "../hooks/usePermissionStatus";
import { PRODUCT_IDENTITY } from "../../../shared/lib/productIdentity";
import { linuxPermissionInstructions, PERMISSION_IDS, permissionInfo } from "../model/permissions";
import { PermissionRow } from "./PermissionRow";
import styles from "./PermissionRow.module.css";

export function PermissionsSettings({ children }: { children?: ReactNode }) {
  useLocale();
  const { report, failed, loading, refresh } = usePermissionStatus();
  const revealed = useContext(RevealedSetting);
  const initialLoading = !report && loading && !failed;
  // Group capabilities without an OS gate in the section help.
  const notRequired = PERMISSION_IDS.filter(
    (id) => report?.entries.find((entry) => entry.id === id)?.state === "not-required",
  );
  const permissionHelp = [];
  const helpTarget =
    revealed && notRequired.some((id) => revealed === `permission-${id}`) ? revealed : undefined;
  if (notRequired.length > 0) {
    permissionHelp.push(
      t("This system does not ask for these permissions: {p0}", {
        p0: notRequired.map((id) => permissionInfo(id).label).join(", "),
      }),
    );
  }
  if (report?.platform === "windows") {
    permissionHelp.push(
      report.elevated
        ? t("{p0} is running as administrator.", { p0: PRODUCT_IDENTITY.displayName })
        : t("Windows asks for approval each time ByPilot clicks in an administrator window."),
    );
  }
  return (
    <div className={`settings-topics ${styles.page}`}>
      {/* The page applies to this computer only; one failed read is rechecked once for all rows. */}
      <Group
        title={t("This computer")}
        info={
          permissionHelp.length > 0 ? (
            <span className="inline-flex" id={helpTarget ? settingDomId(helpTarget) : undefined}>
              <InfoTooltip>
                {permissionHelp.map((note) => (
                  <div key={note}>{note}</div>
                ))}
              </InfoTooltip>
            </span>
          ) : undefined
        }
        feedback={
          failed ? (
            <SettingsFeedback
              state="error"
              action={{ label: t("Check again"), pending: loading, onClick: () => void refresh() }}
            >
              {t("Permission status is unavailable. Check again from the desktop app.")}
            </SettingsFeedback>
          ) : initialLoading ? (
            <SettingsFeedback state="loading">{t("Checking permission status…")}</SettingsFeedback>
          ) : undefined
        }
      >
        {!initialLoading &&
          PERMISSION_IDS.filter((id) => !notRequired.includes(id)).map((id) => (
            <PermissionRow key={id} id={id} accessActions recheck={false} />
          ))}
      </Group>
      {children}
      {report?.platform === "macos" && report.signing === "ad-hoc" && (
        <InlineMessage tone="warning">
          {t(
            "This build is not signed with a stable identity, so macOS forgets these permissions after each update.",
          )}
        </InlineMessage>
      )}
      {report?.platform === "linux" && (
        <InlineMessage>{linuxPermissionInstructions()}</InlineMessage>
      )}
    </div>
  );
}
