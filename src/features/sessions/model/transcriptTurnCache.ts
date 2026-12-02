import {
  sameBlocksIgnoringStreamingText,
  shallowArrayEqual,
  streamingBlockUpdate,
} from "./stableBlocks";
import type { Block } from "./session";
import { coveredHandoffBlocks } from "./modelSwitchHistory";
import { groupTurnItems, groupTurnsStable, type TurnItem } from "./transcriptActivity";
import { stoppedReplyIdsWithoutNotice } from "./turnInterruption";

/** Reuse unchanged history while immutable updates replace the live blocks. */
export class TranscriptTurnCache {
  private blocks: Block[] | undefined;
  private managed = false;
  private grouped: Block[][] = [];
  private turns: Block[][] = [];
  private stoppedReplyIds: ReadonlySet<string> = new Set();
  private coveredHandoffs = new Set<Block>();
  private items = new WeakMap<Block[], Map<boolean, TurnItem[]>>();

  group(blocks: Block[], managed = false): Block[][] {
    if (this.blocks === blocks && this.managed === managed) return this.turns;
    const previous = this.blocks;
    const update = previous && this.managed === managed && streamingBlockUpdate(previous, blocks);
    // Text-only streaming frames reuse every turn array but the live one.
    const grouped = groupTurnsStable(blocks, managed, this.grouped);
    if (update && previous) {
      if (this.coveredHandoffs.delete(previous[update.index]))
        this.coveredHandoffs.add(blocks[update.index]);
    } else if (grouped.some((turn) => turn[0].role === "handoff")) {
      this.coveredHandoffs = coveredHandoffBlocks(blocks);
    } else {
      this.coveredHandoffs.clear();
    }
    const groupingChanged = grouped !== this.grouped;
    if (!update || groupingChanged) {
      const shown = this.coveredHandoffs.size
        ? grouped.filter((turn) => !this.coveredHandoffs.has(turn[0]))
        : grouped;
      if (groupingChanged || !shallowArrayEqual(shown, this.turns)) this.turns = shown;
    }
    // Only a system block's text can add or remove an explicit Stop notice.
    // A streaming reply can replace its turn array, so keep the result by prompt ID.
    if (!update || (update.kind === "text" && blocks[update.index].role === "system")) {
      this.stoppedReplyIds = stoppedReplyIdsWithoutNotice(this.turns);
    }
    this.grouped = grouped;
    this.blocks = blocks;
    this.managed = managed;
    return this.turns;
  }

  showsStoppedStatus(promptId: string): boolean {
    return this.stoppedReplyIds.has(promptId);
  }

  private live?: { key: string; turn: Block[]; items: TurnItem[] };

  turnItems(turn: Block[], settled: boolean): TurnItem[] {
    let variants = this.items.get(turn);
    const previous = variants?.get(settled);
    if (previous) return previous;
    const key = `${turn[0]?.id}:${turn.length}`;
    const live = this.live;
    // Only a nonempty assistant tail is grouping-neutral. Reasoning, blank-to-
    // prose transitions and metadata edits must use the canonical grouper.
    const tail = turn[turn.length - 1];
    const oldTail = live?.turn[live.turn.length - 1];
    if (
      !settled &&
      live?.key === key &&
      tail !== oldTail &&
      tail?.role === "assistant" &&
      !!tail.text.trim() &&
      !!oldTail?.text.trim() &&
      sameBlocksIgnoringStreamingText(live.turn, turn)
    ) {
      const items = live.items.map((item) =>
        item.type === "block" && item.block === oldTail ? { ...item, block: tail } : item,
      );
      this.live = { key, turn, items };
      this.items.set(turn, new Map([[false, items]]));
      return items;
    }
    const items = groupTurnItems(
      turn.filter((block) => !block.orchestration),
      { settled },
    );
    if (!variants) {
      variants = new Map();
      this.items.set(turn, variants);
    }
    variants.set(settled, items);
    if (!settled) this.live = { key, turn, items };
    return items;
  }
}
