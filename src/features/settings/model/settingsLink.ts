import type { SettingsSectionId } from "./settings";

export const OPEN_SETTINGS_EVENT = "bycoda:open-settings";

/** The event's detail: a section, or a section with the setting row to reveal. */
export type OpenSettingsDetail = SettingsSectionId | { section: SettingsSectionId; anchor: string };

/** Open through the workspace surface, preserving its return view and reveal state. */
export function openSettingsSection(section: SettingsSectionId, anchor?: string) {
  window.dispatchEvent(
    new CustomEvent<OpenSettingsDetail>(OPEN_SETTINGS_EVENT, {
      detail: anchor ? { section, anchor } : section,
    }),
  );
}
