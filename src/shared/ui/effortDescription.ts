import type { useT } from "../i18n";

/** What a reasoning level does, in one line; undefined for a level the app has not seen before. */
export function effortDescription(t: ReturnType<typeof useT>, value: string): string | undefined {
  switch (value.toLowerCase()) {
    case "none":
      return t("No extra thinking");
    case "minimal":
      return t("For the simplest work");
    case "low":
      return t("For quick answers");
    case "medium":
      return t("For everyday work");
    case "high":
      return t("For hard problems");
    case "xhigh":
    case "extra-high":
      return t("For very hard problems");
    case "max":
      return t("For the hardest problems");
    case "ultra":
      return t("Splits work across agents");
    case "persistent":
      return t("Keeps going on long tasks");
    case "ultracode":
      return t("Extra High, made for code");
    case "ultrathink":
      return t("Added to your message");
    default:
      return undefined;
  }
}
