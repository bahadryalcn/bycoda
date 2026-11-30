import type { Session } from "../../src/features/sessions/model/session";
import { isSessionNotFound } from "./session-authority";
import type { SessionQueues } from "./session-queue";
import { HOST_STEER_CLIENT } from "./session-queue";

/** What a restart finds in the transcript for a steer the Host had claimed. */
export type SteerBlockState = "missing" | "pending" | "uncertain" | "delivered";

/**
 * Reads the block of a claimed steer. Only a conversation that does not exist is `missing`
 * ("not written"); any other read error leaves the steer in doubt (`uncertain`), so it is held
 * and never sent again.
 */
export function steerBlockReader(
  read: (sessionId: string) => Promise<{ session: Pick<Session, "blocks"> }>,
): (sessionId: string, blockId: string) => Promise<SteerBlockState> {
  return async (id, blockId) => {
    try {
      const block = (await read(id)).session.blocks.find((item) => item.id === blockId);
      if (!block) return "missing";
      if (block.followUpDelivery) return block.followUpDelivery;
      return block.draft ? "missing" : "delivered";
    } catch (error) {
      return isSessionNotFound(error) ? "missing" : "uncertain";
    }
  };
}

/**
 * A steer the Host had claimed when it stopped: the claim is settled from its transcript block.
 * No block, or one that was still `pending`, was never written, so its row runs next. An
 * `uncertain` block may have been written: the row is held and never sent again. A block that
 * lost its delivery mark was delivered, so its row goes.
 */
export async function reconcileSteerClaims(
  queues: SessionQueues,
  blockState: (sessionId: string, blockId: string) => Promise<SteerBlockState>,
): Promise<number> {
  let settled = 0;
  for (const id of await queues.pending()) {
    const claim = (await queues.get(id)).claim;
    if (claim?.clientId !== HOST_STEER_CLIENT) continue;
    const state = await blockState(id, claim.id);
    await queues.settleParked(
      id,
      claim.token,
      state === "delivered" ? "delivered" : state === "uncertain" ? "unknown" : "not_delivered",
    );
    settled++;
  }
  return settled;
}
