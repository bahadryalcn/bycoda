import { t } from "../../../../shared/i18n";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { Row } from "../../../../shared/ui/settings";
import styles from "./settings.module.css";
import type { AccessException } from "./assistantAccess";

/** The translated name of a power the owner can keep asking for; call it while rendering. */
function accessExceptionLabel(key: AccessException): string {
  switch (key) {
    case "pushMain":
      return t("Push to main");
    case "deleteProject":
      return t("Delete projects");
    case "deleteSession":
      return t("Delete conversations");
    case "sendMessages":
      return t("Send messages");
    case "computerUse":
      return t("Computer use");
    case "spend":
      return t("Spend money");
    case "physicalInput":
      return t("Physical input");
    case "commands":
      return t("Commands");
    case "fileChanges":
      return t("File changes");
  }
}

/** Checked items are allowed. Only the storage contract uses the inverse, an exception list. */
export function AssistantAccessExceptions<K extends AccessException>({
  keys,
  value,
  onChange,
  pending,
}: {
  keys: readonly K[];
  value: readonly K[];
  onChange: (key: K | "all", ask: boolean) => void;
  /** A save or section load is running; the choices wait for it. */
  pending: boolean;
}) {
  return (
    <Row label={null} stacked>
      <Checkbox
        label={t("Allow all without asking")}
        disabled={pending}
        checked={value.length === 0}
        indeterminate={value.length > 0 && value.length < keys.length}
        onChange={(event) => onChange("all", !event.target.checked)}
      />
      <div className={styles.consentChoices}>
        {keys.map((key) => (
          <Checkbox
            key={key}
            label={accessExceptionLabel(key)}
            disabled={pending}
            checked={!value.includes(key)}
            onChange={(event) => onChange(key, !event.target.checked)}
          />
        ))}
      </div>
    </Row>
  );
}
