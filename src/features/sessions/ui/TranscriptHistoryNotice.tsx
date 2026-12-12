import { useT } from "../../../shared/i18n";
import { InlineError } from "../../../shared/ui/InlineError";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { SkeletonBar } from "../../../shared/ui/Skeleton";
import { useDelayedVisible } from "../../../shared/hooks/useDelayedVisible";

/** A quiet centred line above the first turn, not a card: it is a state of the page, not an event. */
const LINE = "justify-center [&>span:last-child]:flex-none";

type TranscriptHistoryNoticeProps = {
  /** Nothing is on screen yet, so the first read is the one loading or failing, not an older page. */
  initial: boolean;
  loading: boolean;
  /** The stored conversation could not be read in full. */
  loadFailed: boolean;
  /** A later page request failed; the message already says why. */
  pageError?: string;
  onRetryLoad?: () => void;
  onRetryPage?: () => void;
};

/**
 * The one history message at the top of a transcript: a failure with its Retry, or the wait. A failed
 * read wins over a failed page, and neither shows beside a spinner, so a single state is on screen.
 * Retrying clears the failure on its own; loaded turns, the cursor and the scroll stay where they are.
 */
export function TranscriptHistoryNotice({
  initial,
  loading,
  loadFailed,
  pageError,
  onRetryLoad,
  onRetryPage,
}: TranscriptHistoryNoticeProps) {
  const t = useT();
  if (loadFailed)
    return (
      <InlineError
        className={LINE}
        inset="panel"
        retry={onRetryLoad ? { label: t("Retry"), onRetry: onRetryLoad } : undefined}
      >
        {initial
          ? t("This conversation could not be loaded.")
          : t("Earlier messages could not be loaded.")}
      </InlineError>
    );
  if (pageError)
    return (
      <InlineError
        className={LINE}
        inset="panel"
        details={pageError}
        retry={onRetryPage ? { label: t("Retry"), onRetry: onRetryPage } : undefined}
      >
        {t("Earlier messages could not be loaded.")}
      </InlineError>
    );
  if (loading)
    return (
      <div className="flex flex-col gap-6">
        <LoadingText className={LINE} inset="panel">
          {initial ? t("Loading conversation…") : t("Loading earlier messages…")}
        </LoadingText>
        {initial ? <TranscriptSkeleton /> : null}
      </div>
    );
  return null;
}

/**
 * Decorative turns shaped like a transcript (a right-aligned request, a reply and a tool row) so
 * the first read of a conversation holds its layout instead of an empty page. It waits out the
 * shared loading delay like the status line above it, so a warm open never flashes it.
 */
export function TranscriptSkeleton() {
  const visible = useDelayedVisible(true);
  return (
    <div
      aria-hidden="true"
      className={["flex flex-col gap-6", visible ? "" : "invisible"].join(" ")}
      data-transcript-skeleton
    >
      {[0, 1].map((turn) => (
        <div key={turn} className="flex flex-col gap-4">
          <div className="flex justify-end">
            <SkeletonBar width={turn ? "32%" : "44%"} height="2.25rem" />
          </div>
          <div className="flex flex-col gap-2">
            <SkeletonBar width="94%" />
            <SkeletonBar width={turn ? "71%" : "86%"} />
            <SkeletonBar width={turn ? "48%" : "62%"} />
          </div>
          {turn ? null : <SkeletonBar width="100%" height="2.5rem" />}
        </div>
      ))}
    </div>
  );
}
