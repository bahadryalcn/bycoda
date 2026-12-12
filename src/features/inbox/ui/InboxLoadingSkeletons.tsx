import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { SkeletonList, skeletonSpread } from "../../../shared/ui/SkeletonList";
import { surfaceAttributes } from "../../../shared/ui/Surface";

/**
 * The Inbox list column while its first page loads, shaped like InboxCard: a stacked record with
 * the title and time on the first line, then the reference and source with the status mark at
 * the end. `comfortable` (GitHub's comfortable layout) gives the title two lines and a label row.
 */
export function InboxListSkeleton({
  label,
  comfortable = false,
  rows = 10,
}: {
  label: string;
  comfortable?: boolean;
  rows?: number;
}) {
  const shapes = (
    <div className="flex min-w-0 flex-col p-1.5" aria-hidden="true">
      {Array.from({ length: comfortable ? Math.ceil(rows * 0.65) : rows }, (_, row) => (
        <div key={row} className="flex min-w-0 flex-col gap-1.5 px-2 py-2">
          <div className="flex min-w-0 items-start gap-1.5">
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <SkeletonBar width={`${skeletonSpread(7, row, 58, 92)}%`} height="0.75rem" />
              {comfortable ? (
                <SkeletonBar width={`${skeletonSpread(7, row + 100, 28, 56)}%`} height="0.75rem" />
              ) : null}
            </div>
            <SkeletonBar width="1.75rem" height="0.625rem" />
          </div>
          <div className="flex min-w-0 items-center gap-1.5">
            <div className="min-w-0 flex-1">
              <SkeletonBar width={`${skeletonSpread(7, row + 200, 26, 48)}%`} height="0.5rem" />
            </div>
            <SkeletonBar shape="square" width="var(--ui-icon-xs)" height="var(--ui-icon-xs)" />
          </div>
          {comfortable && row % 2 === 0 ? (
            <div className="flex min-w-0 gap-1.5">
              <SkeletonBar shape="pill" width="3.5rem" height="1rem" />
              <SkeletonBar shape="pill" width="2.75rem" height="1rem" />
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
  return <Skeleton label={label} placeholder={shapes} className="min-w-0" />;
}

/** Description paragraph lines: the body of a work item whose header is already on screen. */
function DescriptionLines() {
  return (
    <div className="flex flex-col gap-2.5">
      <SkeletonBar width="96%" />
      <SkeletonBar width="88%" />
      <SkeletonBar width="92%" />
      <SkeletonBar width="64%" />
    </div>
  );
}

/**
 * A work item's body while its details load. The Inbox detail already shows the item's title and
 * meta from the list row, so it takes the description lines alone (`header={false}`); a linked or
 * chat-opened item that knows nothing yet also sketches the title and meta line.
 */
export function InboxDetailSkeleton({
  label,
  header = true,
}: {
  label?: string;
  header?: boolean;
}) {
  return (
    <Skeleton
      label={label}
      placeholder={
        <div className="flex min-w-0 flex-col gap-3 py-1" aria-hidden="true">
          {header ? (
            <>
              <SkeletonBar width="58%" height="1rem" />
              <SkeletonBar width="32%" />
              <div className="pt-3">
                <DescriptionLines />
              </div>
            </>
          ) : (
            <DescriptionLines />
          )}
        </div>
      }
    />
  );
}

/**
 * Comments while they load, shaped like the comment cards: a header with the small author avatar,
 * name and time over a hairline, then body lines.
 */
export function InboxCommentsSkeleton({ label }: { label: string }) {
  const shapes = (
    <div className="flex min-w-0 flex-col gap-2" aria-hidden="true">
      {[0, 1].map((card) => (
        <div
          key={card}
          {...surfaceAttributes({ variant: "card", frame: "card", radius: "card" }, "min-w-0")}
        >
          <div
            {...surfaceAttributes(
              { frame: "pane", edge: "bottom" },
              "flex min-w-0 items-center gap-2 px-3 py-2",
            )}
          >
            <SkeletonBar shape="pill" width="1.25rem" height="1.25rem" />
            <SkeletonBar width={`${skeletonSpread(4, card, 5, 8)}rem`} height="0.75rem" />
            <SkeletonBar width="2.5rem" height="0.625rem" />
          </div>
          <div className="flex min-w-0 flex-col gap-2 px-3 py-2.5">
            <SkeletonBar width={`${skeletonSpread(4, card + 10, 82, 96)}%`} />
            <SkeletonBar width={`${skeletonSpread(4, card + 20, 38, 64)}%`} />
          </div>
        </div>
      ))}
    </div>
  );
  return <Skeleton label={label} placeholder={shapes} className="min-w-0" />;
}

/** The Code tab while its diff loads: file header rows with change counts. */
export function InboxCodeSkeleton({ label }: { label: string }) {
  return <SkeletonList rows={5} lines={1} leading="icon" trailing="text" seed={3} label={label} />;
}
