import { useSyncExternalStore } from "react";
import { createStore } from "../../../shared/lib/store";
import type { DesignKind } from "./designs";

export type StudioKind = "themes" | DesignKind;
export type StudioTarget = {
  kind: StudioKind;
  initialView?: "activity";
  /** Opened for this project's background, so designs can apply to it too. */
  project?: string;
  onApplied?: () => void;
};

/** Which studio is open in this window. The app shell renders it, so any screen can open it. */
let target: StudioTarget | null = null;
let last: StudioTarget | null = null;
const changes = createStore();

export function openAiStudio(next: StudioTarget) {
  // Reopened from the toast for the same project, it still tells that project's dialog.
  const onApplied =
    next.onApplied ?? (next.project && last?.project === next.project ? last.onApplied : undefined);
  target = last = { ...next, onApplied };
  changes.notify();
}

export function closeAiStudio() {
  target = null;
  changes.notify();
}

export function setStudioKind(kind: StudioKind) {
  if (!target || target.kind === kind) return;
  target = { ...target, kind };
  changes.notify();
}

export function useAiStudio(): StudioTarget | null {
  return useSyncExternalStore(
    changes.subscribe,
    () => target,
    () => null,
  );
}
