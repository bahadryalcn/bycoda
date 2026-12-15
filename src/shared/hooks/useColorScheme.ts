import { useEffect, useState } from "react";
import {
  hasAppliedColorScheme,
  isLightScheme,
  loadThemePreference,
  resolveColorScheme,
  SCHEME_CHANGE_EVENT,
  type ColorScheme,
} from "../../features/settings/model/appearance";

function readActiveColorScheme(): ColorScheme {
  if (typeof document !== "undefined" && hasAppliedColorScheme()) {
    return isLightScheme() ? "light" : "dark";
  }
  return resolveColorScheme(loadThemePreference());
}

/** Subscribes to color scheme changes triggered by applyThemePreference(). */
export function useColorScheme(): ColorScheme {
  const [scheme, setScheme] = useState<ColorScheme>(readActiveColorScheme);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- subscribes to window color-scheme events and syncs any pre-mount theme change
  useEffect(() => {
    setScheme(readActiveColorScheme());
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<ColorScheme>).detail;
      setScheme(detail === "light" ? "light" : "dark");
    };
    window.addEventListener(SCHEME_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(SCHEME_CHANGE_EVENT, onChange);
  }, []);
  return scheme;
}
