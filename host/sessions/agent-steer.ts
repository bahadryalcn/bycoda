import type { HostEngine } from "../engine";

/** Engine refusals that precede persistence and provider submission: nothing was offered. */
const NOTHING_OFFERED = ["This provider cannot steer an active turn", "This turn was stopped"];

/**
 * Writes a message no owner's client sent into a running turn. The Host only parks the steer; it
 * is `steered` once the Host wrote it into the turn. Such a steer is run-only: it never runs from
 * the queue, so `not-taken` means certainly not written and the caller may queue it instead.
 * With `fallback`, a turn that cannot be steered is `not-taken` too. Throws when the Host cannot
 * tell whether the turn took it; the message is never sent again.
 */
export async function steerRunningTurn(
  engine: Pick<HostEngine, "command" | "commandDelivery">,
  steer: {
    sessionId: string;
    runId: string;
    commandId: string;
    text: string;
    authorityGeneration?: number;
  },
  fallback: boolean,
): Promise<"steered" | "not-taken"> {
  try {
    await engine.command({ type: "steer", ...steer });
  } catch (error) {
    if (fallback && error instanceof Error && NOTHING_OFFERED.includes(error.message))
      return "not-taken";
    throw error;
  }
  const delivery = await engine.commandDelivery(
    steer.sessionId,
    steer.runId,
    steer.commandId,
    true,
    new AbortController().signal,
  );
  if (delivery === "delivered") return "steered";
  if (delivery === "unknown")
    throw new Error(
      "The Host could not confirm that the message reached the running turn. It was not sent again.",
    );
  return "not-taken";
}
