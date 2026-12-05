import { useEffect, useState, type CSSProperties } from "react";
import { useT } from "../i18n";
import { WorkingIndicator } from "./WorkingIndicator";
import styles from "./ImageReveal.module.css";

const DEFAULT_COLS = 6;
const DEFAULT_ROWS = 4;
/** Total wall-clock time until the last staggered tile finishes dissolving. */
const REVEAL_CLEANUP_MS = 620;

type CellSpec = {
  readonly key: number;
  readonly accent: boolean;
  readonly style: CSSProperties;
};

function buildCells(cols: number, rows: number): readonly CellSpec[] {
  const cells: CellSpec[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const key = row * cols + col;
      // Diagonal shimmer with a deterministic organic offset so neighbors do not blink in lockstep.
      const waveMs = (col + row) * 95 + ((col * 7 + row * 13) % 5) * 45;
      // Staggered dissolve from top-left toward bottom-right with slight jitter (~320ms span).
      const outMs = col * 26 + row * 34 + ((col * 5 + row * 11) % 4) * 20;
      const accent = (col * 3 + row * 5) % 7 === 0;
      cells.push({
        key,
        accent,
        style: {
          "--image-reveal-wave": `${waveMs}ms`,
          "--image-reveal-out": `${outMs}ms`,
        } as CSSProperties,
      });
    }
  }
  return cells;
}

const DEFAULT_CELLS = buildCells(DEFAULT_COLS, DEFAULT_ROWS);

export type ImageRevealProps = {
  /** True while the image is generating, fetching or decoding; flipping to false triggers the grid dissolve. */
  loading: boolean;
  /** Accessible status label while loading. Defaults to localized "Loading…". */
  label?: string;
  /** Optional short visible status pill centered over the grid while loading (e.g. "Generating image…"). */
  caption?: string;
  className?: string;
};

/**
 * Mosaic grid loading surface and staggered tile-by-tile reveal overlay for images.
 * Renders a quiet, theme-bound tile wave while an image is generating or decoding, then
 * dissolves cell-by-cell once the image is ready and unmounts cleanly so idle images keep
 * zero extra DOM nodes or compositor layers. Respects reduced motion, decorative-motion off,
 * stepped 120 Hz motion and `pauseHiddenAnimations`.
 * @group feedback
 * @use Image generation, fetching or decoding placeholders inside a positioned media frame.
 * @avoid Text or layout skeletons: Skeleton. Generic pane loading: SurfaceLoading. Control busy: Spinner.
 */
export function ImageReveal({ loading, label, caption, className }: ImageRevealProps) {
  const t = useT();
  const [prevLoading, setPrevLoading] = useState(loading);
  const [revealing, setRevealing] = useState(false);

  if (loading !== prevLoading) {
    setPrevLoading(loading);
    if (prevLoading && !loading) setRevealing(true);
    else if (loading) setRevealing(false);
  }

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- unmounts the one-shot grid dissolve overlay after its CSS animation window ends
  useEffect(() => {
    if (!revealing) return;
    const timer = window.setTimeout(() => setRevealing(false), REVEAL_CLEANUP_MS);
    return () => window.clearTimeout(timer);
  }, [revealing]);

  if (!loading && !revealing) return null;

  const resolvedLabel = label ?? t("Loading…");
  const state = loading ? "loading" : "revealing";

  return (
    <span
      data-image-reveal=""
      data-state={state}
      role={loading ? "status" : undefined}
      aria-label={loading ? resolvedLabel : undefined}
      aria-busy={loading ? true : undefined}
      aria-hidden={loading ? undefined : true}
      className={[styles.overlay, className].filter(Boolean).join(" ")}
      style={
        {
          "--image-reveal-cols": DEFAULT_COLS,
          "--image-reveal-rows": DEFAULT_ROWS,
        } as CSSProperties
      }
    >
      {DEFAULT_CELLS.map((cell) => (
        <span
          key={cell.key}
          aria-hidden="true"
          data-cell=""
          data-accent={cell.accent ? "" : undefined}
          className={styles.cell}
          style={cell.style}
        />
      ))}
      {caption ? (
        <span aria-hidden="true" className={styles.caption}>
          <span className={styles.pill}>
            <WorkingIndicator size="xs" />
            <span>{caption}</span>
          </span>
        </span>
      ) : null}
    </span>
  );
}
