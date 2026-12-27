import type { ByPilotAppEntry } from "./bypilot-windows";

/** The Start menu, the Dock and the owner say "Hesap Makinesi" or "Calculator"; the running app
 * reports another of its names, such as "CalculatorApp.exe". Installed apps list all their names,
 * and each name leads to one identity: the bundle ID on macOS, otherwise the executable. */
const known = new Map<string, Map<string, string>>();

/** macOS file names are decomposed Unicode; the running app reports composed names. */
export const foldAppName = (name: string) =>
  name
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replace(/\.(?:exe|app)$/, "");

/** Replaces the names learned earlier. An entry without an identity teaches nothing. */
export function learnDesktopApps(entries: readonly ByPilotAppEntry[]) {
  known.clear();
  for (const entry of entries) {
    const id = entry.bundleId ?? entry.executable;
    if (!id) continue;
    for (const name of [entry.name, id, ...(entry.aliases ?? [])]) {
      const key = foldAppName(name);
      if (!key) continue;
      const ids = known.get(key) ?? new Map<string, string>();
      if (!ids.has(foldAppName(id))) ids.set(foldAppName(id), id);
      known.set(key, ids);
    }
  }
}

/** Undefined for an unknown name, and for a name two different apps share. */
export function desktopAppIdentity(name: string): string | undefined {
  const ids = known.get(foldAppName(name));
  return ids?.size === 1 ? [...ids.values()][0] : undefined;
}
