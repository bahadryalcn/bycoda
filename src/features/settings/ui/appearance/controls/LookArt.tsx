import type { CSSProperties, ReactNode } from "react";
import { Skeleton, SkeletonBar } from "../../../../../shared/ui/Skeleton";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";

/**
 * The miniature art of a look card: its image (or canvas colour, or a kind icon on the canvas)
 * above the look's swatches. While `drawing`, the shared image shimmer covers the art, the same
 * one a chat image shows while it generates.
 */
export function LookArt({
  swatches,
  image = null,
  icon,
  drawing,
}: {
  /** Canvas, surface, line and accent; empty for a design without colours. */
  swatches: readonly string[];
  image?: string | null;
  /** Shown on the canvas when there is no image, such as a scene or motion preset. */
  icon?: ReactNode;
  /** Accessible label of the shimmer while an image is being drawn; unset when idle. */
  drawing?: string;
}) {
  return (
    <span className="look-art" data-swatches={swatches.length ? "" : undefined}>
      {image ? (
        <img src={image} alt="" loading="lazy" decoding="async" draggable={false} />
      ) : (
        <span
          {...surfaceAttributes(swatches[0] ? { variant: "user-color" } : {}, "look-art-canvas")}
          style={
            swatches[0] ? ({ "--surface-user-color": swatches[0] } as CSSProperties) : undefined
          }
        >
          {icon}
        </span>
      )}
      {swatches.length ? (
        <span className="look-art-swatches">
          {swatches.map((color, index) => (
            <span
              key={index}
              {...surfaceAttributes({ variant: "user-color" })}
              style={{ "--surface-user-color": color } as CSSProperties}
            />
          ))}
        </span>
      ) : null}
      {drawing ? (
        <Skeleton
          delay={false}
          label={drawing}
          className="absolute inset-0"
          placeholder={<SkeletonBar height="100%" className="absolute inset-0" />}
        />
      ) : null}
    </span>
  );
}
