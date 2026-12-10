import type { SavedTheme } from "../../../model/savedThemes";

type ShareTarget = { kind: "saved"; theme: SavedTheme } | { kind: "current" };

type ShareListener = (target: ShareTarget) => void;
type ImportListener = (initialInput?: string) => void;

const shareListeners = new Set<ShareListener>();
const importListeners = new Set<ImportListener>();

/** Open the Share Appearance dialog for a saved theme or the active look. */
export function openShareAppearance(theme?: SavedTheme): void {
  const target: ShareTarget = theme ? { kind: "saved", theme } : { kind: "current" };
  for (const listener of shareListeners) listener(target);
}

/** Open the Import Appearance by link/code dialog. */
export function openImportAppearance(initialInput?: string): void {
  for (const listener of importListeners) listener(initialInput);
}

export function subscribeShareAppearance(listener: ShareListener): () => void {
  shareListeners.add(listener);
  return () => {
    shareListeners.delete(listener);
  };
}

export function subscribeImportAppearance(listener: ImportListener): () => void {
  importListeners.add(listener);
  return () => {
    importListeners.delete(listener);
  };
}

export type { ShareTarget };
