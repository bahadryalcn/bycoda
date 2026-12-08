import { useEffect, useMemo, useRef, useState } from "react";
import { t, useLocale, warmSourceMessages } from "../../../shared/i18n";
import { ExpandingSearch } from "../../../shared/ui/ExpandingSearch";
import { searchSettings, type SettingsSectionId } from "../model/settings";
import { EXPERIMENTAL_FEATURE_IDS, useExperimentalFeatures } from "../model/experimentalFeatures";

/** Jumps to any setting by name, including ones on another page. */
export function SettingsSearch({
  onReveal,
}: {
  onReveal: (section: SettingsSectionId, settingId: string | null) => void;
}) {
  const locale = useLocale();
  const experimental = useExperimentalFeatures();
  const experimentalKey = EXPERIMENTAL_FEATURE_IDS.map((id) => (experimental[id] ? "1" : "0")).join(
    "",
  );
  const [query, setQuery] = useState("");
  const revealFrame = useRef<number | null>(null);
  const matches = useMemo(() => {
    if (!query.trim()) return [];
    warmSourceMessages();
    return searchSettings(query);
  }, [query, locale, experimentalKey]);
  const results = useMemo(
    () =>
      matches.map((result) => ({
        id: `${result.section}:${result.settingId ?? "*"}`,
        title: result.label,
        group:
          result.settingId && result.label !== result.sectionLabel
            ? result.sectionLabel
            : undefined,
      })),
    [matches, locale],
  );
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
