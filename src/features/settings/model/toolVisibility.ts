import { createStoredSetting } from "../../../shared/lib/storedSetting";

export type ToolVisibility = "all" | "hide-successful" | "hide-all" | "zen";

export const toolVisibility = createStoredSetting<ToolVisibility>({
  key: "bycoda.toolVisibility",
  event: "bycoda:toolvisibilitychange",
  storageEvents: true,
  fallback: "all",
  parse: (value) =>
    value === "hide-successful" || value === "hide-all" || value === "zen" ? value : "all",
  serialize: (value) => value,
});
