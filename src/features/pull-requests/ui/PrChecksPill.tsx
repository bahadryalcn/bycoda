import {
  formatNumber as appFormatNumber,
  useFormat,
  useT,
  type t as appT,
} from "../../../shared/i18n";
import type { ChecksSummary } from "../../../shared/model/host-contracts/pull-requests";
import { Badge, StatusGlyph, statusBadgeTone, type BadgeStatus } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";

type Translate = typeof appT;

export type ChecksPillText = {
  status: BadgeStatus;
  /** The short visible text: `1 of 21 running`, `2 failed`, `22/22`. */
  text: string;
  /** The same outcome as a sentence for assistive technology. */
  label: string;
};

/**
 * The tab row's one-line checks outcome. Running checks lead (the outcome is not settled yet),
 * then checks waiting for a workflow approval, then failures; a settled run reads passed/total.
 * The Host's failed bucket also holds cancelled checks: when nothing else failed, the pill says
 * so instead of claiming a failure. Null when the pull request has no checks.
 */
export function prChecksPillText(
  checks: ChecksSummary,
  t: Translate,
  formatNumber: (value: number) => string = appFormatNumber,
  cancelled = 0,
): ChecksPillText | null {
  if (checks.total === 0) return null;
  const total = formatNumber(checks.total);
  if (checks.running > 0) {
    const counts = { p0: formatNumber(checks.running), p1: total };
    return {
      status: "running",
      text: t("{p0} of {p1} running", counts),
      label: t("{p0} of {p1} checks running", counts),
    };
  }
  if (checks.awaitingApproval > 0) {
    const count = { p0: formatNumber(checks.awaitingApproval) };
    return {
      status: "queued",
      text: t("{p0} awaiting approval", count),
      label: t("{p0} checks awaiting approval", count),
    };
  }
  if (checks.failed > 0) {
    const failures = checks.failed - cancelled;
    if (failures <= 0) {
      const count = { p0: formatNumber(checks.failed) };
      return {
        status: "warning",
        text: t("{p0} cancelled", count),
        label:
          checks.failed === 1
            ? t("{p0} check cancelled", count)
            : t("{p0} checks cancelled", count),
      };
    }
    const count = { p0: formatNumber(failures) };
    return {
      status: "failed",
      text: t("{p0} failed", count),
      label: t("{p0} checks failed", count),
    };
  }
  const counts = { p0: formatNumber(checks.passed), p1: total };
  return {
    status: checks.passed === checks.total ? "done" : "warning",
    text: `${counts.p0}/${counts.p1}`,
    label: t("{p0} of {p1} checks passed", counts),
  };
}

/**
 * The checks outcome at the end of the pull request's tab row. Choosing it shows the Checks
 * section of the Summary tab, where every check and its log are.
 */
export function PrChecksPill({
  checks,
  cancelled = 0,
  onSelect,
}: {
  checks: ChecksSummary;
  /** How many of the failed bucket were cancelled (`checkRuns` of the detail). */
  cancelled?: number;
  onSelect: () => void;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const pill = prChecksPillText(checks, t, formatNumber, cancelled);
  if (!pill) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      type="button"
      aria-label={pill.label}
      tooltip={t("Show checks")}
      data-pr-checks-pill={pill.status}
      className="ms-auto shrink-0"
      onClick={onSelect}
    >
      <Badge
        appearance="subtle"
        size="xs"
        tone={statusBadgeTone(pill.status)}
        aria-hidden="true"
        icon={<StatusGlyph status={pill.status} />}
      />
      <span className="whitespace-nowrap tabular-nums">{pill.text}</span>
    </Button>
  );
}
