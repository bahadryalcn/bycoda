import { useSyncExternalStore, type ReactNode } from "react";
import type { DropdownMenuItem } from "../../shared/ui/DropdownMenu";

/** One element the title bar renders and another part of the window portals into. */
function createSlot() {
  // An object field instead of a reassigned `let`: the value is read through the store.
  const slot: { element: HTMLElement | null } = { element: null };
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return {
    subscribe,
    get: () => slot.element,
    set(element: HTMLElement | null) {
      if (slot.element === element) return;
      slot.element = element;
      for (const listener of listeners) listener();
    },
  };
}

const noElement = () => null;

/**
 * The title bar's slot for the active single chat's own actions (project quick actions,
 * background-work indicator, status). The title bar renders the slot; the chat pane
 * portals its actions into it, so a lone chat has one chrome row with tabs and
 * actions together instead of a second toolbar row. Without a slot (a test, or a
 * window with no title bar) the pane keeps rendering its actions inline.
 */
const { subscribe: subscribeActions, get: getActions, set: setActions } = createSlot();

/**
 * The title bar's slots for the window-wide controls (terminal, conversation tools) and
 * trailing overflow (the single merged `...` menu + dev badge), bracketing the Layout
 * split-panes button. Without a slot (a test, or a tool window with no title bar) the
 * workspace keeps them in its own footer.
 */
const { subscribe: subscribeControls, get: getControls, set: setControls } = createSlot();
const { subscribe: subscribeOverflow, get: getOverflow, set: setOverflow } = createSlot();
const {
  subscribe: subscribeNotifications,
  get: getNotifications,
  set: setNotifications,
} = createSlot();

export type TitleBarOverflowContribution = {
  items: readonly DropdownMenuItem[];
  onPick: (id: string, anchor: HTMLElement | null) => void;
};

type OverflowReader = () => TitleBarOverflowContribution;

const overflowStore: {
  ownerId: string | null;
  read: OverflowReader | null;
} = { ownerId: null, read: null };
const overflowListeners = new Set<() => void>();
const subscribeOverflowMenu = (listener: () => void) => {
  overflowListeners.add(listener);
  return () => {
    overflowListeners.delete(listener);
  };
};
const getOverflowMenu = () => overflowStore.read;

/**
 * Registers the active single chat's overflow actions with the title bar's single `...` menu
 * so the header never shows two `...` buttons side by side.
 */
export function setTitleBarOverflowMenu(ownerId: string, read: OverflowReader | null): void {
  if (read === null) {
    if (overflowStore.ownerId !== ownerId) return;
    overflowStore.ownerId = null;
    overflowStore.read = null;
  } else {
    if (overflowStore.ownerId === ownerId && overflowStore.read === read) return;
    overflowStore.ownerId = ownerId;
    overflowStore.read = read;
  }
  for (const listener of overflowListeners) listener();
}

/** Reader for the active single chat's overflow actions, when merged into the title bar. */
export function useTitleBarOverflowMenu(): OverflowReader | null {
  return useSyncExternalStore(subscribeOverflowMenu, getOverflowMenu, noElement);
}

/** The element chat actions render into, or null when no title bar is mounted. */
export function useTitleBarActionsSlot(): HTMLElement | null {
  return useSyncExternalStore(subscribeActions, getActions, noElement);
}

/** Render once inside the title bar, between the tab strip and the window controls. */
export function TitleBarActionsSlot() {
  return (
    <div
      ref={setActions}
      data-titlebar-actions
      className="flex min-w-0 shrink items-center gap-1 px-1 empty:hidden"
    />
  );
}

/** The element window-wide controls (Terminal, Conversation tools) render into, or null. */
export function useTitleBarControlsSlot(): HTMLElement | null {
  return useSyncExternalStore(subscribeControls, getControls, noElement);
}

/** The element the single merged `...` menu renders into after Split panes, or null. */
export function useTitleBarOverflowSlot(): HTMLElement | null {
  return useSyncExternalStore(subscribeOverflow, getOverflow, noElement);
}

/** The element the notification bell renders into at the title bar's trailing edge, or null. */
export function useTitleBarNotificationsSlot(): HTMLElement | null {
  return useSyncExternalStore(subscribeNotifications, getNotifications, noElement);
}

/**
 * Render once at the title bar's trailing edge, before the native window buttons:
 * Terminal -> Conversation tools -> Split panes (layoutControl) -> Notifications -> single merged `...`.
 */
export function TitleBarControlsSlot({ layoutControl }: { layoutControl?: ReactNode }) {
  return (
    <div
      data-titlebar-controls
      // Presses on these controls and the gaps between them never start a window drag.
      data-tauri-drag-region="false"
      className="flex shrink-0 items-center gap-0.5 px-1 empty:hidden"
    >
      <div ref={setControls} className="contents" />
      {layoutControl}
      <span ref={setNotifications} className="inline-flex empty:hidden" />
      <div ref={setOverflow} className="contents" />
    </div>
  );
}
