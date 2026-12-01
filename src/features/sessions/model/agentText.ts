import type { Block } from "./session";

/**
 * Whether a user message holds text the owner did not write: the Host stamped its author, or
 * marked text whose author is not known. Sending such text again from this app would make it the
 * owner's, so commands and references in it would act.
 */
export const writtenByAgent = (block: Pick<Block, "author" | "agentText">): boolean =>
  !!block.author || block.agentText === true;
