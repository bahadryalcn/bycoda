import { emitTo } from "@tauri-apps/api/event";
import { currentWindowLabel } from "../../../platform/tauri/listenWindow";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import type { DictationState } from "./dictation";

export type IslandView = {
  id: string;
  title: string;
  state: Exclude<DictationState, "idle"> | "result" | "error" | "done";
  detail?: string;
  canCopy?: boolean;
  canCancel?: boolean;
  started: number;
};
export type IslandAction = "stop" | "cancel" | "dismiss" | "copy";
export const ISLAND_LEVEL = "dictation-island-level";
export const ISLAND_STATUS = "dictation-island-status";
export const ISLAND_ACTION = "dictation-island-action";

let lastLevel = 0;
let visible = false;
export function islandVisible(value: boolean) {
  visible = value;
}

// Forward a bounded number of samples. No session text or audio crosses this channel.
export function reportIslandLevel(level: number) {
  if (!visible || (level && elapsedSince(lastLevel) < 50)) return;
  lastLevel = monotonicNow();
  void emitTo(
    `dictation-island-${currentWindowLabel()}`,
    ISLAND_LEVEL,
    Math.min(1, level * 7),
  ).catch(() => {});
}

let notify: ((message: string) => void) | undefined;
export function onIslandError(handler?: (message: string) => void) {
  notify = handler;
}

export function reportIslandError(message: string) {
  notify?.(message);
}
