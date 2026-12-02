import { useEffect, useMemo, useRef, useState } from "react";
import { parseStreamingMarkdown } from "./streamingMarkdown";
import { MarkdownParseQueue } from "./markdownParseQueue";
import { createMarkdownWorker } from "./markdownWorker";
import { usePresentationVisible } from "./presentationVisibility";

export const LARGE_MARKDOWN_CHARS = 128 * 1024;
const queue = new MarkdownParseQueue(createMarkdownWorker);

/** Large replies keep their last complete parse while a bounded worker catches up. */
export function useParsedMarkdown(text: string, stream: string) {
  const [failed, setFailed] = useState(false);
  const [parsed, setParsed] = useState<{ stream: string; source: string; blocks: string[] } | null>(
    null,
  );
  const previous = useRef<typeof parsed>(null);
  const large = text.length > LARGE_MARKDOWN_CHARS;
  const canUseWorker = !failed && large && typeof Worker !== "undefined";
  const visible = usePresentationVisible(canUseWorker);
  const active = canUseWorker && visible;
  const alreadyParsed = parsed?.stream === stream && parsed.source === text;
  const synchronous = useMemo(
    () => (large ? null : parseStreamingMarkdown(text, stream)),
    [large, text, stream],
  );
  if (synchronous) previous.current = { stream, source: text, blocks: synchronous };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribe to the shared parser while the reply is visible.
  useEffect(() => {
    if (!active) return;
    return queue.subscribe(stream, {
      result: (source, blocks) => setParsed({ stream, source, blocks }),
      error: () => setFailed(true),
    });
  }, [active, stream]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Send changed visible source to the parser and reuse a completed result on return.
  useEffect(() => {
    if (active && !alreadyParsed) queue.request(stream, text);
  }, [active, alreadyParsed, stream, text]);
  const fromWorker = parsed?.stream === stream && text.startsWith(parsed.source) ? parsed : null;
  const fromPrevious =
    previous.current?.stream === stream && text.startsWith(previous.current.source)
      ? previous.current
      : null;
  const compatible =
    fromWorker && (!fromPrevious || fromWorker.source.length >= fromPrevious.source.length)
      ? fromWorker
      : fromPrevious;
  return {
    blocks: synchronous ?? compatible?.blocks ?? [],
    pending: canUseWorker && compatible?.source !== text,
    sourceFallback: large && !canUseWorker,
  };
}
