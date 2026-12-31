import type { ReactNode } from "react";
import { cn } from "../../../../../shared/lib/utils";
import styles from "./AppearancePreviewLayout.module.css";

export type AppearancePreviewWidth = "compact" | "balanced" | "wide";

export type AppearancePreviewLayoutProps = {
  /** The live sample. It sits beside the controls in a wide pane and above them in a narrow one. */
  preview: ReactNode;
  /** The controls the preview follows. */
  children: ReactNode;
  /** Dock width beside the controls: `compact` 16–20rem, `balanced` 18–23rem (default), `wide` 2/5. */
  previewWidth?: AppearancePreviewWidth;
  className?: string;
};

/**
 * Appearance topic layout: controls with a live preview dock. From 62rem of settings width the
 * dock stays beside the controls and sticks below the toolbar; narrower, it stacks above them so
 * a change shows without scrolling. Layout only: the preview and controls keep their own look.
 */
export function AppearancePreviewLayout({
  preview,
  children,
  previewWidth = "balanced",
  className,
}: AppearancePreviewLayoutProps) {
  return (
    <div
      className={cn(styles.layout, "grid min-inline-0 gap-(--settings-group-gap)", className)}
      data-preview-width={previewWidth}
    >
      <div className={cn(styles.controls, "grid min-inline-0 gap-(--settings-group-gap)")}>
        {children}
      </div>
      <div
        // Stacked above the controls, a tall dock scrolls so the first control stays on screen.
        className={cn(
          styles.dock,
          "order-[-1] grid min-inline-0 self-start gap-(--space-2)",
          "@max-[62rem]/settings:max-h-64 @max-[62rem]/settings:overflow-y-auto",
        )}
        data-appearance-preview-dock=""
      >
        {preview}
      </div>
    </div>
  );
}
