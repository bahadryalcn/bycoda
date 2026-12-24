import { OverflowTooltip } from "./Tooltip";
import { memo, type ComponentPropsWithoutRef } from "react";
import styles from "./MiddleTruncate.module.css";
import { optionalTextAttributes, type TextSize, type TextTone } from "./Text";

export type MiddleTruncateMode = "auto" | "path" | "text";

export type MiddleTruncateProps = Omit<ComponentPropsWithoutRef<"span">, "children" | "title"> & {
  /** Type size from the shared scale; unset keeps the surrounding size. */
  size?: TextSize;
  /** Ink; unset keeps the surrounding colour. */
  tone?: TextTone;
  /** The complete value; it stays in the accessibility tree and in the overflow hint. */
  children: string;
  /** `path` keeps the final segment (including its separator), `text` keeps the last `tail` characters,
   *  `auto` picks `path` when the value contains a `/` or `\` separator. */
  mode?: MiddleTruncateMode;
  /** Maximum number of characters kept visible at the end. Defaults to 28 for a path segment and 10 for text. */
  tail?: number;

  /** Full-value hint on clipping. Pass `false` when the parent already provides one. */
  title?: string | false;
};

const PATH_TAIL = 28;
const TEXT_TAIL = 10;
/** A short tail (branch or model suffix) can still give up its start to an ellipsis, down to these characters. */
const MIN_TAIL_END = 6;
/** Grapheme clusters rarely exceed a handful of UTF-16 units; this bounds segmentation work per call. */
const UNITS_PER_CLUSTER = 8;

type GraphemeSegmenter = {
  segment(value: string): Iterable<{ segment: string }>;
};
/** Lazy cache of the one default-locale segmenter; filling it never changes any result. */
const segmenterCache: { value?: GraphemeSegmenter | null } = {};

function graphemes(value: string): string[] {
  if (segmenterCache.value === undefined) {
    const Segmenter = (
      Intl as unknown as {
        Segmenter?: new (
          locale?: string,
          options?: { granularity: "grapheme" },
        ) => GraphemeSegmenter;
      }
    ).Segmenter;
    segmenterCache.value = Segmenter ? new Segmenter(undefined, { granularity: "grapheme" }) : null;
  }
  const segmenter = segmenterCache.value;
  return segmenter
    ? Array.from(segmenter.segment(value), (part) => part.segment)
    : Array.from(value);
}

/** The last `count` user-perceived characters of `value`, never splitting a surrogate pair or emoji sequence. */
function lastCharacters(value: string, count: number): string {
  if (count <= 0) return "";
  if (value.length <= count) return value;
  const window =
    value.length > count * UNITS_PER_CLUSTER ? value.slice(-count * UNITS_PER_CLUSTER) : value;
  return graphemes(window).slice(-count).join("");
}

/** Splits a value into the shrinking head and the always-visible tail. An empty tail means no truncation split. */
export function splitMiddle(
  value: string,
  { mode = "auto", tail }: { mode?: MiddleTruncateMode; tail?: number } = {},
): { head: string; tail: string } {
  const limit =
    tail !== undefined && Number.isFinite(tail) ? Math.max(0, Math.floor(tail)) : undefined;
  const textLimit = limit ?? TEXT_TAIL;
  if (!limit && limit !== undefined) return { head: value, tail: "" };
  if (value.length <= textLimit) return { head: value, tail: "" };
  const separator = Math.max(
    value.lastIndexOf("/", value.length - 2),
    value.lastIndexOf("\\", value.length - 2),
  );
  const path = mode === "path" || (mode === "auto" && separator > 0);
  if (path && separator > 0) {
    const pathLimit = limit ?? PATH_TAIL;
    const segment = value.slice(separator);
    const kept = segment.length <= pathLimit ? segment : lastCharacters(value, pathLimit);
    return kept
      ? { head: value.slice(0, value.length - kept.length), tail: kept }
      : { head: value, tail: "" };
  }
  const kept = lastCharacters(value, textLimit);
  return kept.length >= value.length || !kept
    ? { head: value, tail: "" }
    : { head: value.slice(0, value.length - kept.length), tail: kept };
}

/**
 * Keeps the meaningful end of a long path, branch or model name while the middle collapses into an ellipsis.
 * Pure CSS fitting (no observer); the full value stays accessible and shows as an overflow tooltip. Needs a bounded parent (`min-w-0`).
 * @group text
 * @use Paths, branches, model ids and file names in rows or chips where the end matters.
 * @avoid Prose or titles where the start matters: `truncate` class. Multi-line clamping: line-clamp. Ordinary one-line end truncation: Text truncate.
 */
export const MiddleTruncate = memo(function MiddleTruncate({
  children,
  mode = "auto",
  tail,

  title,
  size,
  tone,
  className,
  ...props
}: MiddleTruncateProps) {
  const parts = splitMiddle(children, { mode, tail });
  const tooltip = title === false ? undefined : (title ?? children);
  // A tail wider than a very narrow container collapses at its own start, so its last characters stay readable.
  // Short tails keep fewer characters protected, otherwise they could never ellipsize and would be clipped.
  const tailEnd = parts.tail
    ? lastCharacters(parts.tail, parts.tail.length > TEXT_TAIL ? TEXT_TAIL : MIN_TAIL_END)
    : "";
  // A head of up to four characters is narrower than the reserved "x..." room, which would leave a gap
  // inside an untruncated value ("fea ture/graph"); only longer heads keep that room.
  const headClass =
    Array.from(parts.head).length > 4 ? `${styles.head} ${styles.headReserve}` : styles.head;
  const type = optionalTextAttributes(
    { size, tone },
    [parts.tail ? styles.root : styles.plain, className].filter(Boolean).join(" "),
  );
  if (!parts.tail)
    return (
      <OverflowTooltip label={tooltip}>
        <span {...props} {...type}>
          {children}
        </span>
      </OverflowTooltip>
    );
  return (
    <OverflowTooltip label={tooltip}>
      <span {...props} {...type} data-middle-truncate="">
        <span className={styles.full}>{children}</span>
        <span aria-hidden="true" className={headClass}>
          {parts.head}
        </span>
        <span aria-hidden="true" className={styles.tail}>
          {tailEnd.length < parts.tail.length ? (
            <>
              <span className={styles.tailHead}>{parts.tail.slice(0, -tailEnd.length)}</span>
              <span className={styles.tailEnd}>{tailEnd}</span>
            </>
          ) : (
            parts.tail
          )}
        </span>
      </span>
    </OverflowTooltip>
  );
});
