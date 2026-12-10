import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import type { NoticeAction } from "../../../shared/ui/Notice";
import type { RemoteErrorView } from "../model/remoteFailure";

/**
 * Boxed failure of an action the user started (a dialog's save, a launch, a folder listing), as
 * `describeRemoteError` presents it. A localized sentence that differs from the raw Host or
 * transport text is the body and the raw text sits behind Details; when the sentence is the raw
 * text itself, ErrorNotice shows readable prose as written and only long or technical text behind
 * Details. Pass `title` (what could not be done) so a raw native message never becomes the
 * headline. `action` is the one recovery step (Try again); the caller keeps drafts and Retry.
 * A failed read in a row or field uses InlineError with `details` instead.
 */
export function RemoteActionError({
  error,
  title,
  action,
  className,
}: {
  error: RemoteErrorView;
  title?: string;
  action?: NoticeAction;
  className?: string;
}) {
  // RemoteErrorView.message is already the localized sentence from describeRemoteError.
  const { message: sentence, details } = error;
  const translated = !details || details !== sentence;
  return (
    <ErrorNotice
      variant="banner"
      title={title}
      message={translated ? sentence : undefined}
      detail={details || sentence}
      action={action}
      className={className}
    />
  );
}
