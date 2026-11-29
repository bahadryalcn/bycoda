import type { WorkExecutor } from "../../src/shared/model/host-contracts/work-executor";

/** When work begins: `now` runs at once, `later` waits on the board or for a manual start. */
export type WorkTiming = "now" | "later";

/**
 * The one defaults table for new work, whichever surface or source asked (S6, B34, K6).
 * Status and plan start follow the shape and timing; review is on unless the owner turned it off
 * or a crew runs the work and reviews it itself. An absent run time is the Host default.
 */
export function workDefaults(input: {
  shape: "task" | "plan";
  when: WorkTiming;
  executor?: WorkExecutor;
  review?: boolean;
}): { status: "queued" | "todo"; manualStart: boolean; review: boolean } {
  return {
    status: input.when === "now" ? "queued" : "todo",
    manualStart: input.shape === "plan" && input.when === "later",
    review: input.review ?? input.executor?.kind !== "crew",
  };
}
