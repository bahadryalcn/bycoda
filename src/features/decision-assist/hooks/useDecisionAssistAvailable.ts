import { useSyncExternalStore } from "react";
import {
  readDecisionAssistAvailable,
  subscribeDecisionAssistAvailability,
} from "../model/decisionAssistAvailability";

const noopSubscribe = () => () => {};
const alwaysTrue = () => true;
const alwaysFalse = () => false;

/**
 * Whether `decision.assist` has at least one eligible remote HTTPS API source on the target Host.
 * Defaults to `false` until confirmed so suggestion actions stay hidden when the service is off.
 */
export function useDecisionAssistAvailable({
  cwd,
  machineId,
  bypass = false,
}: {
  cwd?: string;
  machineId?: string;
  /** True when a caller injects a custom request sender (e.g. unit tests). */
  bypass?: boolean;
} = {}): boolean {
  return useSyncExternalStore(
    bypass
      ? noopSubscribe
      : (listener) => subscribeDecisionAssistAvailability({ cwd, machineId }, listener),
    bypass ? alwaysTrue : () => readDecisionAssistAvailable({ cwd, machineId }),
    bypass ? alwaysTrue : alwaysFalse,
  );
}
