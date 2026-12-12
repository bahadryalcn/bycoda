import { SkeletonBar } from "../../../shared/ui/Skeleton";

/** Content-shaped placeholder for a note that is still loading: title, tags and a few document lines. */
export function NoteDetailPlaceholder() {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      <SkeletonBar width="42%" height="1.25rem" />
      <div className="flex gap-2">
        <SkeletonBar shape="pill" width="5rem" height="1.5rem" />
        <SkeletonBar shape="pill" width="4rem" height="1.5rem" />
      </div>
      <div className="flex flex-col gap-3 pt-4">
        <SkeletonBar width="38%" />
        <SkeletonBar width="92%" />
        <SkeletonBar width="84%" />
        <SkeletonBar width="64%" />
      </div>
    </div>
  );
}
