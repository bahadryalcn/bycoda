import { formatNumber, useT } from "../../../shared/i18n";
import type { ReviewGuideStop } from "../../../shared/model/host-contracts/pull-requests";
import { Button } from "../../../shared/ui/Button";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Text } from "../../../shared/ui/Text";
import { Check } from "../../../shared/ui/icons";

type Props = {
  stops: readonly ReviewGuideStop[];
  current: number;
  /** Indexes of the stops the reader has opened. */
  seen: readonly number[];
  onSelect: (index: number) => void;
};

/** The guide's stops in reading order: number, title, a check once opened, and how many were. */
export function PrGuideRail({ stops, current, seen, onSelect }: Props) {
  const t = useT();
  const seenCount = seen.length;
  return (
    <nav aria-label={t("Guide stops")} className="flex min-w-0 flex-col gap-1" data-pr-guide-rail>
      <div className="flex min-w-0 items-baseline justify-between gap-2 px-2">
        <SectionLabel as="h2">{t("Stops")}</SectionLabel>
        <Text size="caption" tone="secondary" className="tabular-nums" data-pr-guide-progress>
          {t("{p0} of {p1} seen", {
            p0: formatNumber(seenCount),
            p1: formatNumber(stops.length),
          })}
        </Text>
      </div>
      <ol className="flex min-w-0 flex-col gap-0.5">
        {stops.map((stop, index) => {
          const opened = seen.includes(index);
          return (
            <li key={index} className="min-w-0">
              <Button
                variant="item"
                selected={index === current}
                aria-current={index === current ? "step" : undefined}
                onClick={() => onSelect(index)}
                className="w-full"
                data-pr-guide-rail-stop={index}
              >
                <span className="flex w-full min-w-0 items-center gap-2">
                  <Text
                    as="span"
                    size="caption"
                    tone="secondary"
                    leading="inherit"
                    className="w-5 shrink-0 text-end tabular-nums"
                  >
                    {formatNumber(index + 1)}
                  </Text>
                  <Text as="span" size="inherit" tone="inherit" leading="inherit" truncate>
                    {stop.title}
                  </Text>
                  {opened ? (
                    <span className="ms-auto inline-flex shrink-0 items-center">
                      <Check className="icon-sm" strokeWidth={1.5} aria-hidden="true" />
                      <span className="sr-only">{t("Seen")}</span>
                    </span>
                  ) : null}
                </span>
              </Button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
