import { useEffect, useRef, useState, type ReactNode } from "react";
import { useFormat, useT } from "../../../shared/i18n";
import { scrollParent, scrollToStartWithin } from "../../../shared/lib/scrollWithin";
import type { PullRequestDetail } from "../../../shared/model/host-contracts/pull-requests";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { PrChecksActions } from "./PrChecksActions";
import { PrPeopleSection } from "./PrPeopleSection";

type Props = {
  cwd: string;
  /** Undefined while the first read runs; the people rows wait for it. */
  detail: PullRequestDetail | undefined;
  /** Load or refresh problems of the pull request, shown above everything else. */
  notice?: ReactNode;
  /** The description reader (the inbox's collapsible description summary). */
  description: ReactNode;
  /** The checks list with its log and annotation drawer. */
  checks: ReactNode;
  /** Comments and the comment form. */
  comments: ReactNode;
  /** Conversation comments, for the section heading; null while unknown. */
  commentCount: number | null;
  /** Approve / Request changes entry. The review form (`PrReviewSubmit`) renders here. */
  review?: ReactNode;
  /** Increments when the owner asks for the checks (the tab row's pill): opens and shows them. */
  revealChecks?: number;
};

/**
 * The pull request's first tab: reviewers and labels, the description, every check (with logs),
 * and the conversation with its comment form. Owners pass the parts they render themselves.
 */
export function PrSummaryTab({
  cwd,
  detail,
  notice,
  description,
  checks,
  comments,
  commentCount,
  review,
  revealChecks = 0,
}: Props) {
  const t = useT();
  const { formatNumber } = useFormat();
  const checksSection = useRef<HTMLElement>(null);
  const [checksOpen, setChecksOpen] = useState(true);
  const [revealed, setRevealed] = useState(revealChecks);
  if (revealed !== revealChecks) {
    setRevealed(revealChecks);
    setChecksOpen(true);
  }
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- scrolls the DOM to the Checks section after a reveal request has rendered it open.
  useEffect(() => {
    const section = checksSection.current;
    if (revealChecks === 0 || !section) return;
    // Only the panel's own scroller moves: scrollIntoView would also scroll the app shell.
    const scroller = scrollParent(section);
    if (scroller) scrollToStartWithin(section, scroller);
  }, [revealChecks]);

  return (
    <div className="flex min-w-0 flex-col gap-4" data-pr-summary>
      {notice}
      {detail ? <PrPeopleSection cwd={cwd} detail={detail} /> : null}
      <Disclosure summary={t("Description")} defaultOpen variant="plain" weight="medium">
        <div className="pt-1">{description}</div>
      </Disclosure>
      <section
        ref={checksSection}
        aria-label={t("Checks")}
        className="scroll-mt-2"
        data-pr-summary-checks
      >
        <Disclosure
          summary={t("Checks")}
          open={checksOpen}
          onOpenChange={setChecksOpen}
          variant="plain"
          weight="medium"
        >
          <div className="pt-1">
            {detail ? <PrChecksActions cwd={cwd} detail={detail} /> : null}
            {checks}
          </div>
        </Disclosure>
      </section>
      <section aria-label={t("Comments")} className="flex min-w-0 flex-col gap-2" data-pr-comments>
        <SectionLabel
          as="h2"
          count={commentCount}
          countLabel={
            commentCount === null
              ? undefined
              : commentCount === 1
                ? t("{p0} comment", { p0: formatNumber(commentCount) })
                : t("{p0} comments", { p0: formatNumber(commentCount) })
          }
        >
          {t("Comments")}
        </SectionLabel>
        {comments}
      </section>
      {review}
    </div>
  );
}
