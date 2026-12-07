import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "../../../shared/ui/Button";
import { Moon, Sun } from "../../../shared/ui/icons";
import { t, useLocale } from "../../../shared/i18n/technical";

export type SurfaceTheme = "light" | "dark";

const remembered = new Map<string, SurfaceTheme>();
const listeners = new Map<string, Set<() => void>>();

function setSurfaceThemeOverride(key: string, next: SurfaceTheme) {
  remembered.set(key, next);
  listeners.get(key)?.forEach((listener) => listener());
}

function readAppTheme(): SurfaceTheme {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.classList.contains("theme-light") ? "light" : "dark";
}

function useAppTheme(): SurfaceTheme {
  const [theme, setTheme] = useState<SurfaceTheme>(readAppTheme);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- observes html.class mutations so per-file theme defaults stay in sync with the global app theme
  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const root = document.documentElement;
    const sync = () => setTheme(readAppTheme());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

/**
 * Per-file light/dark surface override. Defaults to following the app theme
 * (`surfaceTheme === undefined`), and toggles locally without changing the rest of the app.
 */
export function useSurfaceTheme(key: string): {
  surfaceTheme: SurfaceTheme | undefined;
  effectiveTheme: SurfaceTheme;
  toggle: () => void;
} {
  const appTheme = useAppTheme();
  const subscribe = useCallback(
    (listener: () => void) => {
      const set = listeners.get(key) ?? new Set();
      set.add(listener);
      listeners.set(key, set);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(key);
      };
    },
    [key],
  );
  const override = useSyncExternalStore(
    subscribe,
    () => remembered.get(key),
    () => undefined,
  );
  const effectiveTheme = override ?? appTheme;
  const toggle = useCallback(() => {
    setSurfaceThemeOverride(key, effectiveTheme === "dark" ? "light" : "dark");
  }, [key, effectiveTheme]);
  return { surfaceTheme: override, effectiveTheme, toggle };
}

/** Compact toolbar toggle that switches only the owning file viewer between light and dark. */
export function SurfaceThemeToggle({
  effectiveTheme,
  onToggle,
}: {
  effectiveTheme: SurfaceTheme;
  onToggle: () => void;
}) {
  useLocale();
  const isDark = effectiveTheme === "dark";
  const label = isDark ? t("Switch file view to light mode") : t("Switch file view to dark mode");
  return (
    <Button
      size="sm"
      variant="ghost"
      iconOnly
      label={label}
      tooltip={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onToggle}
    >
      {isDark ? (
        <Sun className="icon-sm" strokeWidth={1.75} />
      ) : (
        <Moon className="icon-sm" strokeWidth={1.75} />
      )}
    </Button>
  );
}
