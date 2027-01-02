import { t } from "../../../shared/i18n";
import { EVENT_RUNS_PER_DAY } from "../../../shared/model/host-contracts/automations";
import type { AutomationDraft } from "./automations";

export const GRACE_OPTIONS = [
  {
    value: "0",
    get label() {
      return t("Do not catch up");
    },
  },
  {
    value: "30",
    get label() {
      return t("30 minutes");
    },
  },
  {
    value: "120",
    get label() {
      return t("2 hours");
    },
  },
  {
    value: "720",
    get label() {
      return t("12 hours");
    },
  },
  {
    value: "1440",
    get label() {
      return t("24 hours");
    },
  },
] as const;

export const RUN_TIME_LIMIT_OPTIONS = [
  {
    value: "0",
    get label() {
      return t("Host default");
    },
  },
  {
    value: "15",
    get label() {
      return t("15 minutes");
    },
  },
  {
    value: "30",
    get label() {
      return t("30 minutes");
    },
  },
  {
    value: "60",
    get label() {
      return t("1 hour");
    },
  },
  {
    value: "120",
    get label() {
      return t("2 hours");
    },
  },
  {
    value: "240",
    get label() {
      return t("4 hours");
    },
  },
  {
    value: "480",
    get label() {
      return t("8 hours");
    },
  },
] as const;

export const RUNS_PER_DAY_OPTIONS = [
  {
    value: "0",
    get label() {
      return t("No limit");
    },
  },
  { value: "1", label: "1" },
  { value: "3", label: "3" },
  { value: "5", label: "5" },
  { value: "10", label: "10" },
  { value: "20", label: "20" },
] as const;

export function optionLabel(
  options: readonly { value: string; label: string }[],
  value: number,
): string {
  return options.find((option) => option.value === String(value))?.label ?? String(value);
}

/** The daily limits, naming what the Host really applies to an event or repeating plan without one. */
export function runsPerDayOptions(
  draft: Pick<AutomationDraft, "hostTrigger">,
  newPlan = false,
): readonly { value: string; label: string }[] {
  if (!newPlan && draft.hostTrigger?.kind !== "event") return RUNS_PER_DAY_OPTIONS;
  const label = t("Up to {p0} a day", { p0: newPlan ? 1 : EVENT_RUNS_PER_DAY });
  return RUNS_PER_DAY_OPTIONS.map((option) =>
    option.value === "0" ? { value: option.value, label } : option,
  );
}
