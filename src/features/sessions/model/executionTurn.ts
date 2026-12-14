import type { Block } from "./session";

/** Follow explicit continuation ownership; an untimed imported user is a boundary. */
export function executionUserIndex(
  blocks: readonly Block[],
  includeUser?: (block: Block) => boolean,
): number {
  let owner: string | undefined;
  for (let index = blocks.length - 1; index >= 0; index--) {
    const block = blocks[index];
    if (block.role !== "user" || (owner && block.id !== owner)) continue;
    if (includeUser && !includeUser(block)) continue;
    owner = block.continuationOf;
    if (!owner) return index;
  }
  return -1;
}
