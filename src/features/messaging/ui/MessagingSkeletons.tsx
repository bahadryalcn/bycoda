import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { skeletonSpread } from "../../../shared/ui/SkeletonList";
import { surfaceAttributes } from "../../../shared/ui/Surface";

/**
 * First-load rows shaped like MessageThreadList: a stacked record per conversation with the
 * heading and time on one line, then the mail subject and one-line preview, or the chat's
 * two-line preview and its participants line.
 * Mail rows indent under the unread-dot column; chat rows start with the provider mark.
 */
export function MessageThreadListSkeleton({
  mail,
  label,
  rows = 8,
}: {
  mail: boolean;
  label: string;
  rows?: number;
}) {
  const shapes = (
    <div className="flex min-w-0 flex-col p-1.5" aria-hidden="true">
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="flex min-w-0 flex-col gap-1.5 px-2 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {mail ? (
              <span className="w-2 shrink-0" />
            ) : (
              <SkeletonBar shape="square" width="var(--ui-icon-sm)" height="var(--ui-icon-sm)" />
            )}
            <div className="min-w-0 flex-1">
              <SkeletonBar width={`${skeletonSpread(5, row, 34, 62)}%`} height="0.75rem" />
            </div>
            <SkeletonBar width="1.75rem" height="0.625rem" />
          </div>
          <div
            className={
              mail ? "flex min-w-0 flex-col gap-1.5 ps-3.5" : "flex min-w-0 flex-col gap-1.5"
            }
          >
            {mail ? (
              <SkeletonBar width={`${skeletonSpread(5, row + 100, 48, 82)}%`} height="0.75rem" />
            ) : null}
            <SkeletonBar width={`${skeletonSpread(5, row + 200, 62, 94)}%`} height="0.625rem" />
            {mail ? null : (
              <>
                <SkeletonBar width={`${skeletonSpread(5, row + 300, 30, 58)}%`} height="0.625rem" />
                <SkeletonBar width={`${skeletonSpread(5, row + 400, 22, 40)}%`} height="0.5rem" />
              </>
            )}
          </div>
        </div>
      ))}
    </div>
  );
  return <Skeleton label={label} placeholder={shapes} className="min-w-0" />;
}

/** Body line widths per mail card: full lines, then a short closing line. */
const MAIL_BODY_LINES = [
  [96, 91, 94, 52],
  [93, 88, 44],
] as const;

/** Chat bubbles: other people start-aligned with name and time under, the owner end-aligned with time. */
const CHAT_BUBBLES = [
  { own: false, width: 46, tall: false },
  { own: true, width: 34, tall: false },
  { own: false, width: 64, tall: true },
  { own: false, width: 38, tall: false },
  { own: true, width: 52, tall: false },
] as const;

/**
 * First-load body of a conversation in the layout it will open in: mail as MailReader cards
 * (avatar, sender and address, date, then body lines at a reading measure), chat as
 * MessageTimeline bubbles alternating between other people (start) and the owner (end).
 * The wrapper repeats the loaded timeline gutter so nothing shifts when messages arrive.
 */
export function ThreadMessagesSkeleton({ mail, label }: { mail: boolean; label?: string }) {
  const shapes = mail ? (
    <div className="px-5 py-4" aria-hidden="true">
      <div className="mx-auto flex w-full max-w-4xl min-w-0 flex-col gap-3">
        {[0, 1].map((card) => (
          <div
            key={card}
            {...surfaceAttributes(
              { variant: "card", frame: "card", radius: "card" },
              "flex min-w-0 flex-col gap-4 px-5 py-4",
            )}
          >
            <div className="flex min-w-0 items-center gap-3">
              <SkeletonBar
                shape="pill"
                width="var(--ui-space-8, 2rem)"
                height="var(--ui-space-8, 2rem)"
              />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <SkeletonBar width={`${skeletonSpread(7, card, 22, 36)}%`} height="0.875rem" />
                <SkeletonBar width={`${skeletonSpread(7, card + 10, 30, 46)}%`} height="0.625rem" />
              </div>
              <SkeletonBar width="5.5rem" height="0.625rem" className="self-start" />
            </div>
            <div className="flex max-w-prose min-w-0 flex-col gap-2.5">
              {MAIL_BODY_LINES[card]!.map((width, line) => (
                <SkeletonBar key={line} width={`${width}%`} height="0.75rem" />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  ) : (
    <div className="flex min-w-0 flex-col gap-3 px-4 py-3" aria-hidden="true">
      {CHAT_BUBBLES.map(({ own, width, tall }, index) => (
        <div
          key={index}
          className={
            own
              ? "flex min-w-0 flex-col items-end gap-1"
              : "flex min-w-0 flex-col items-start gap-1"
          }
        >
          <SkeletonBar width={`${width}%`} height={tall ? "3.5rem" : "2.25rem"} />
          <SkeletonBar width={own ? "2.5rem" : "5rem"} height="0.5rem" />
        </div>
      ))}
    </div>
  );
  if (!label) return shapes;
  return <Skeleton label={label} placeholder={shapes} className="min-w-0" />;
}
