import { SkeletonBar } from "../../../shared/ui/Skeleton";

const COMPACT_CONTROL = "var(--ui-control-height-compact)";

function DocumentLines() {
  return (
    <div className="flex flex-col gap-3">
      <SkeletonBar width="38%" height="0.875rem" />
      <SkeletonBar width="92%" />
      <SkeletonBar width="84%" />
      <SkeletonBar width="88%" />
      <SkeletonBar width="64%" />
    </div>
  );
}

/**
 * Content-shaped placeholder for a library note that is still loading. It reuses the loaded
 * editor's layout classes (header with title and actions, project and tag meta row, document pane
 * at the reading measure), so the responsive padding and wrapping match when the note arrives.
 */
export function NoteDetailPlaceholder() {
  return (
    <div className="note-detail-content" aria-hidden="true">
      <div className="note-detail-header">
        <div className="note-detail-titlerow">
          <div className="note-detail-title flex min-h-(--ui-control-height) items-center">
            <SkeletonBar width="46%" height="1.25rem" />
          </div>
          <div className="note-detail-actions">
            <SkeletonBar width="6rem" height={COMPACT_CONTROL} />
            <SkeletonBar shape="square" width={COMPACT_CONTROL} height={COMPACT_CONTROL} />
          </div>
        </div>
        <div className="note-detail-meta">
          <SkeletonBar shape="pill" width="7rem" height="1.5rem" />
          <div className="note-detail-tags flex gap-2">
            <SkeletonBar shape="pill" width="4rem" height="1.5rem" />
            <SkeletonBar shape="pill" width="3.25rem" height="1.5rem" />
          </div>
        </div>
      </div>
      <div className="note-editor-pane" data-document="">
        <div className="note-pane-content">
          <DocumentLines />
        </div>
      </div>
    </div>
  );
}

/**
 * The session notes dock while its notes load. The dock opens the session's note under the
 * header it already shows, so the placeholder is that editor's tag row and document lines with
 * the dock's own gutters.
 */
export function SessionNotePlaceholder() {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" aria-hidden="true">
      <div className="session-note-meta flex gap-2">
        <SkeletonBar shape="pill" width="4rem" height="1.5rem" />
      </div>
      <div className="session-note-document">
        <div className="note-pane-content">
          <DocumentLines />
        </div>
      </div>
    </div>
  );
}
