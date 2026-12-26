import { HARNESS_TITLE } from "../../../shared/model/harnessIdentity";
import { ProviderMark } from "../../sessions/public/ProviderMark";
import { t } from "../../../shared/i18n";
import { Text } from "../../../shared/ui/Text";

function knownProvider(provider: string): provider is keyof typeof HARNESS_TITLE {
  return Object.prototype.hasOwnProperty.call(HARNESS_TITLE, provider);
}

/** Keep provider identities canonical without changing model or project names. */
export function usageProviderLabel(provider: string): string {
  return knownProvider(provider) ? HARNESS_TITLE[provider] : provider;
}

/** Labels the usage model emits as English constants; real folder and account names pass through. */
export function usageLabel(label: string): string {
  switch (label) {
    case "Unknown folder":
      return t("Unknown folder");
    case "Not in a group":
      return t("Not in a group");
    case "Other":
      return t("Other");
    case "Default account":
      return t("Default account");
    case "This machine":
      return t("This machine");
    case "Personal":
      return t("Personal");
    case "Work":
      return t("Work");
    case "Shared":
      return t("Shared");
    case "Main":
      return t("Main");
    case "Provider subagent":
      return t("Provider subagent");
    case "Delegated":
      return t("Delegated");
    case "Crew":
      return t("Crew");
    case "Task":
      return t("Task");
    case "Automation":
      return t("Automation");
    default:
      return usageAccountLabel(label);
  }
}

/** Account names are owner-chosen ("Work", "Main"); only the model's default constant is translated, also after a machine name. */
export function usageAccountLabel(label: string): string {
  return label.replace(/(^|, )Default account$/, (_, lead: string) => lead + t("Default account"));
}

/** Provider of a usage account key (`codex:default`, `claude:machine/work`); a bare provider passes through. */
export function providerFromAccountKey(key: string): string {
  const separator = key.indexOf(":");
  return separator < 0 ? key : key.slice(0, separator);
}

export function UsageProviderIdentity({
  provider: key,
  label,
}: {
  provider: string;
  label?: string;
}) {
  const provider = knownProvider(key) ? key : providerFromAccountKey(key);
  const iconOnly = label === "";
  return (
    <span
      className={
        iconOnly ? "inline-flex shrink-0 items-center" : "inline-flex min-w-0 items-center gap-1.5"
      }
    >
      {knownProvider(provider) && <ProviderMark harness={provider} />}
      <Text
        size="inherit"
        tone="inherit"
        truncate={!iconOnly}
        className={iconOnly ? "sr-only" : undefined}
      >
        {label || usageProviderLabel(provider)}
      </Text>
    </span>
  );
}
