import { useSyncExternalStore } from "react";

/**
 * The composer's draft text, held outside React state so a keystroke re-renders only what
 * reads the whole text. Everything else selects the one value it needs from it.
 */
export type DraftTextStore = {
  get(): string;
  set(text: string): void;
  subscribe(listener: () => void): () => void;
};

export function createDraftTextStore(initial: string): DraftTextStore {
  let text = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => text,
    set(next) {
      if (next === text) return;
      text = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** Re-renders the caller only when the selected value changes. Select primitives. */
export function useDraftValue<T extends string | number | boolean | undefined>(
  store: DraftTextStore,
  select: (text: string) => T,
): T {
  const read = () => select(store.get());
  return useSyncExternalStore(store.subscribe, read, read);
}
