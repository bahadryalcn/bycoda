import { t } from "../../../../../shared/i18n";
import { StatusText, type StatusTextTone } from "../../../../../shared/ui/StatusText";
import type { HalfState } from "./accountForm";
import styles from "./connections.module.css";

const TONE: Record<HalfState, StatusTextTone> = { rest: "idle", works: "done", failed: "failed" };

/** Mail and calendar as two separate facts, so a half that failed never hides the one that works. */
export function ServiceStatus({
  mail,
  calendar,
  readOnly = false,
}: {
  /** Undefined when the account does not carry this half. */
  mail?: HalfState;
  calendar?: HalfState;
  /** The calendar comes from a private link. */
  readOnly?: boolean;
}) {
  return (
    <>
      {mail && (
        <StatusText tone={TONE[mail]}>
          {mail === "works" ? t("Mail works") : mail === "failed" ? t("Mail failed") : t("Mail")}
        </StatusText>
      )}
      {calendar && (
        <StatusText tone={TONE[calendar]}>
          {calendar === "works"
            ? t("Calendar works")
            : calendar === "failed"
              ? t("Calendar failed")
              : readOnly
                ? t("Calendar (read only)")
                : t("Calendar")}
        </StatusText>
      )}
    </>
  );
}

export function ServiceStatusLine(props: Parameters<typeof ServiceStatus>[0]) {
  return (
    <div className={styles.facts}>
      <ServiceStatus {...props} />
    </div>
  );
}
