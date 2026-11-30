/** Resolves on acceptance or an explicit queue release, never provider completion. */
export type QueueActionResult = boolean | void | { kind: "accepted" | "waiting"; message?: string };
export type QueueAction = QueueActionResult | Promise<QueueActionResult>;

/** Removal may return an owner-scoped receipt that restores the retained message. */
export type QueueRemoval = void | boolean | { undo: () => QueueAction; dispose?: () => void };

/** A row that waits for the turn (another model) answers a press, so it needs no mid-turn input support. */
export function canSendQueueMessage(
  message: { intent?: string; deliveryUnknown?: boolean },
  state: {
    blocked: boolean;
    busy: boolean;
    steerSupported: boolean;
    route: "join" | "wait";
  },
): boolean {
  if (state.blocked || message.deliveryUnknown) return false;
  if (!state.busy) return true;
  if (message.intent === "plan" || message.intent === "orchestrate") return false;
  return state.steerSupported || state.route !== "join";
}
