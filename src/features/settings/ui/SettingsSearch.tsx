import { useEffect, useRef, useState } from "react";
import { t, useLocale, warmSourceMessages } from "../../../shared/i18n";
import { ExpandingSearch } from "../../../shared/ui/ExpandingSearch";
import { searchSettings, type SettingsSectionId } from "../model/settings";
import { toolSettingsResultMeta } from "../model/toolSettingsSections";
import { useExperimentalFeatures } from "../model/experimentalFeatures";
import { useVoiceSettings } from "../../voice/public/settings";
import { supportsBrowserProfileSignIn } from "./BrowserProfileSettings";

/** Jumps to any setting by name, including ones on another page. */
export function SettingsSearch({
  onReveal,
  rail = false,
}: {
  rail?: boolean;
  onReveal: (section: SettingsSectionId, settingId: string | null) => void;
}) {
  useLocale();
  useExperimentalFeatures();
  const [query, setQuery] = useState("");
  const revealFrame = useRef<number | null>(null);
  if (query.trim()) warmSourceMessages();
  const { enabled, replyMode } = useVoiceSettings();
  const matches = searchSettings(query, undefined, enabled, {
    silent: replyMode === "silent",
    browserSignIn: supportsBrowserProfileSignIn(),
  });
  const results = matches.map((result) => ({
    id: `${result.section}:${result.settingId ?? "*"}`,
    title: result.label,
    meta: result.section === "tools" ? toolSettingsResultMeta(result.settingId) : undefined,
    group:
      result.settingId && result.label !== result.sectionLabel ? result.sectionLabel : undefined,
  }));
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Cancels any pending reveal animation frame on unmount.
  useEffect(
    () => () => {
      if (revealFrame.current != null) cancelAnimationFrame(revealFrame.current);
    },
    [],
  );

  return (
    <ExpandingSearch
      className="settings-search"
      anchor={rail ? "start" : "end"}
      constrainToSlot={rail ? "persistent" : false}
      variant="ghost"
      expandedWidth={240}
      label={t("Search settings")}
      clearLabel={t("Clear settings search")}
      resultsLabel={t("Settings search results")}
      emptyLabel={t("No matching settings")}
      items={[]}
      query={query}
      onQueryChange={setQuery}
      results={results}
      onSelect={(item) => {
        const result = matches.find(
          (candidate) => `${candidate.section}:${candidate.settingId ?? "*"}` === item.id,
        );
        if (!result) return;
        if (revealFrame.current != null) cancelAnimationFrame(revealFrame.current);
        revealFrame.current = requestAnimationFrame(() => {
          revealFrame.current = null;
          onReveal(result.section, result.settingId);
        });
      }}
    />
  );
}
