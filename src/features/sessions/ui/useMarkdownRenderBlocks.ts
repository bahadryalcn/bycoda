import { startTransition, useEffect, useState } from "react";
import { usePresentationVisible } from "./presentationVisibility";

const BLOCKS_PER_FRAME = 64;

/** Preserve mounted blocks while large documents fill in between browser paints. */
export function useMarkdownRenderBlocks(blocks: string[], stream: string) {
  const [progress, setProgress] = useState({ stream, count: BLOCKS_PER_FRAME });
  const count = progress.stream === stream ? progress.count : BLOCKS_PER_FRAME;
  const pending = count < blocks.length;
  const visible = usePresentationVisible(pending);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Own the next render-batch timer and cancel it when the document changes or unmounts.
  useEffect(() => {
    if (!pending || !visible) return;
    const timer = setTimeout(() => {
      startTransition(() => setProgress({ stream, count: count + BLOCKS_PER_FRAME }));
    }, 16);
    return () => clearTimeout(timer);
  }, [count, pending, stream, visible]);
  return { blocks: pending ? blocks.slice(0, count) : blocks, pending };
}
