import { useSyncExternalStore } from "react";

/**
 * Where provider usage sits beside the navigation. The sidebar pane and the account footer
 * render a slot while they are on screen; the workspace portals usage into the best one, so
 * the window needs no status band for it. Without a slot (hidden sidebar, detached window)
 * the workspace shows usage with the window controls instead.
 */
export type SidebarUsagePlace = "pane" | "footer" | "rail";

export interface SidebarUsageHost {
  element: HTMLElement;
  /** A rail one control wide: usage is a single icon button. */
  single: boolean;
}

interface MountedHost extends SidebarUsageHost {
  rank: number;
}

// Object fields instead of reassigned module `let`s: the values are read through the store.
const store: { mounted: MountedHost[]; current: SidebarUsageHost | null } = {
  mounted: [],
  current: null,
};
const listeners = new Set<() => void>();

function publish() {
  // The pane has room for percentages, so it wins over the account footer beside it.
  const best = store.mounted.reduce<MountedHost | null>(
    (first, host) => (first && first.rank <= host.rank ? first : host),
    null,
  );
  if (best === store.current) return;
  store.current = best;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** One stable ref per place, so a re-render never re-registers the slot. */
function hostRef(rank: number, single: boolean) {
  return (element: HTMLElement | null) => {
    if (!element) return;
    const host: MountedHost = { element, single, rank };
    store.mounted.push(host);
    publish();
    return () => {
      store.mounted = store.mounted.filter((entry) => entry !== host);
      publish();
    };
  };
}

const HOST_REFS: Record<SidebarUsagePlace, ReturnType<typeof hostRef>> = {
  pane: hostRef(0, false),
  footer: hostRef(1, false),
  rail: hostRef(1, true),
};

/** The slot usage renders into, or null when no navigation surface hosts one. */
export function useSidebarUsageHost(): SidebarUsageHost | null {
  return useSyncExternalStore(
    subscribe,
    () => store.current,
    () => null,
  );
}

/** Render only while the surrounding surface is on screen: a mounted slot claims usage. */
export function SidebarUsageSlot({
  place,
  className,
}: {
  place: SidebarUsagePlace;
  className?: string;
}) {
  return <div ref={HOST_REFS[place]} data-sidebar-usage={place} className={className} />;
}
