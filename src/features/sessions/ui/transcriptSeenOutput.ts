import type { Block } from "../model/session";
import { streamingBlockUpdate } from "../model/stableBlocks";

/**
 * The ids of blocks that already had output in a committed frame, so a block
 * mounting later knows whether to play its reveal. Mutated only from a commit
 * effect through `update`; render reads it through `has`.
 */
export class SeenOutput {
  private readonly ids = new Set<string>();
  private previous: Block[] | null = null;
  private sessionId?: string;
  private runningPrompt?: string;

  watched(sessionId: string | undefined, prompt: string | undefined): boolean {
    return !!prompt && this.sessionId === sessionId && this.runningPrompt === prompt;
  }

  has(id: string): boolean {
    return this.ids.has(id);
  }

  /** Records the blocks of a committed frame. */
  update(blocks: Block[], sessionId?: string, runningPrompt?: string): void {
    this.sessionId = sessionId;
    this.runningPrompt = runningPrompt;
    const previous = this.previous;
    if (previous === blocks) return;
    this.previous = blocks;
    const update = previous ? streamingBlockUpdate(previous, blocks)?.index : undefined;
    if (update !== undefined && blocks[update]) {
      // A streaming frame can only add the streamed block's id.
      if (blocks[update].text) this.ids.add(blocks[update].id);
      return;
    }
    // Keep only the loaded page's ids: paging must not create an unbounded cache.
    this.ids.clear();
    for (const block of blocks) if (block.text) this.ids.add(block.id);
  }
}
