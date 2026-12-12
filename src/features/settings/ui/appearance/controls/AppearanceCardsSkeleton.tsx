import { Skeleton, SkeletonBar } from "../../../../../shared/ui/Skeleton";
import { skeletonSpread } from "../../../../../shared/ui/SkeletonList";
import community from "../community/CommunitySection.module.css";
import card from "./AppearanceCard.module.css";
import library from "./BackgroundLibrary.module.css";

/**
 * First-load placeholder for a gallery of `AppearanceCard`s (image library, community, shared and
 * saved looks): the loaded grid's columns, a preview at the card's aspect and a title bar, so the
 * cards replace it in place. `size` picks the gallery's minimum card width. The one busy status
 * is the labelled Skeleton, which also waits out the shared loading delay.
 */
export function AppearanceCardsSkeleton({
  label,
  count = 6,
  size = "gallery",
}: {
  label: string;
  count?: number;
  size?: "gallery" | "library";
}) {
  return (
    <Skeleton
      label={label}
      placeholder={
        <div className={size === "library" ? library.grid : community.grid} aria-hidden="true">
          {Array.from({ length: count }, (_, index) => (
            <div className="grid min-w-0 gap-1 p-1" key={index}>
              <SkeletonBar width="100%" height="auto" className={card.preview} />
              <span className="grid min-h-7 min-w-0 content-center">
                <SkeletonBar width={`${skeletonSpread(index, 3000, 40, 75)}%`} height="0.75rem" />
              </span>
            </div>
          ))}
        </div>
      }
    />
  );
}
