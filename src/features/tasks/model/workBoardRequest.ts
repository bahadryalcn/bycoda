import { useSyncExternalStore } from "react";
import { createStore } from "../../../shared/lib/store";
import type { WorkSourceFilter } from "./workSource";
import type { AutomationOpenTarget } from "./taskLinks";

/** Ask the workspace to show the Work board; the board applies the pending filter itself. */
export const OPEN_WORK_BOARD_EVENT = "bycoda:open-work-board";

/** Where the Work board should land: the filters another tool links to. */
export type WorkBoardTarget = {
  automation?: AutomationOpenTarget;
  source?: WorkSourceFilter;
  /** A crew definition id: the work that crew runs. */
  crewId?: string;
  /** One epic. The board clears its other filters, so the epic is in view. */
  epic?: { machineId: string; epicId: string };
  /** One task. The board clears its other filters and opens the task. */
  task?: { machineId: string; taskId: string };
};
export type WorkBoardRequest = WorkBoardTarget & { nonce: number };

let request: WorkBoardRequest | null = null;
let nonce = 0;
const store = createStore();

export function pendingWorkBoardRequest() {
  return request;
}

/** Called by the board once it has applied the request. */
export function consumeWorkBoardRequest(handled: WorkBoardRequest) {
  if (request !== handled) return;
  request = null;
  store.notify();
}

export function usePendingWorkBoardRequest() {
  return useSyncExternalStore(store.subscribe, pendingWorkBoardRequest, pendingWorkBoardRequest);
}

/** Opens the Work board filtered to `target`, even when the board was closed. */
export function openWorkBoardAt(target: WorkBoardTarget) {
  request = { ...target, nonce: ++nonce };
  store.notify();
  window.dispatchEvent(new Event(OPEN_WORK_BOARD_EVENT));
}
