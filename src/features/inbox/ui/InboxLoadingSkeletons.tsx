import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../shared/ui/SkeletonList";

/** The Inbox list column while its first page loads: rows shaped like cards (icon, title, preview, time). */
export function InboxListSkeleton({ label }: { label: string }) {
  return (
    <SkeletonList
      rows={8}
      leading="icon"
      lines={2}
      trailing="text"
      density="comfortable"
      seed={7}
      className="p-1.5"
      label={label}
    />
  );
}

/** A work item's detail pane while it loads: title, meta line, then description lines. */
export function InboxDetailSkeleton({ label }: { label?: string }) {
  return (
    <Skeleton
      label={label}
      placeholder={
        <div className="flex min-w-0 flex-col gap-3 py-1" aria-hidden="true">
          <SkeletonBar width="58%" height="1rem" />
          <SkeletonBar width="32%" />
          <div className="flex flex-col gap-2 pt-3">
            <SkeletonBar width="96%" />
            <SkeletonBar width="88%" />
            <SkeletonBar width="92%" />
            <SkeletonBar width="64%" />
          </div>
        </div>
      }
    />
  );
}

/** The Code tab while its diff loads: file header rows with change counts. */
export function InboxCodeSkeleton({ label }: { label: string }) {
  return <SkeletonList rows={5} lines={1} leading="icon" trailing="text" seed={3} label={label} />;
}
