import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { ErrorDetails } from "../../../../shared/ui/ErrorDetails";
import { Heading } from "../../../../shared/ui/Heading";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { SegmentedControl } from "../../../../shared/ui/SegmentedControl";
import { Surface } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import type { AiReport } from "../../model/socialActions";

export type ReportState = {
  period: "day" | "week";
  data: AiReport;
};

export type ReportPanelProps = {
  report: ReportState | undefined;
  busy: boolean;
  disabled?: boolean;
  error?: string;
  /** Omit outer card frame and heading when already hosted inside a Modal. */
  bare?: boolean;
  onLoad: (period: "day" | "week") => void;
};

function ReportList({ title, lines }: { title: string; lines: string[] }) {
  if (!lines.length) return null;
  return (
    <div className="flex min-w-0 flex-col gap-(--space-1)">
      <SectionLabel as="h4">{title}</SectionLabel>
      <Text
        as="ul"
        size="secondary"
        tone="primary"
        leading="inherit"
        className="m-0 flex min-w-0 list-none flex-col gap-(--space-1) p-0"
      >
        {lines.map((line, index) => (
          <li key={`${title}-${index}`}>{line}</li>
        ))}
      </Text>
    </div>
  );
}

/** Day or week report: what was done, the results that need a look, and suggestions. */
export function ReportPanel({
  report,
  busy,
  disabled,
  error,
  bare = false,
  onLoad,
}: ReportPanelProps) {
  const [period, setPeriod] = useState<"day" | "week">(report?.period ?? "day");
  const data: AiReport | undefined = report?.data;

  const controls = (
    <div className="flex min-w-0 flex-wrap items-center gap-(--space-2)">
      <SegmentedControl
        label={t("Report period")}
        value={period}
        options={[
          { value: "day", label: t("Day"), disabled: busy || disabled },
          { value: "week", label: t("Week"), disabled: busy || disabled },
        ]}
        onValueChange={(value) => {
          const next = value === "week" ? "week" : "day";
          setPeriod(next);
          // A report is already on screen: switching the period refreshes it instead of leaving a stale one.
          if (report && next !== period) onLoad(next);
        }}
      />
      <Button
        variant="primary"
        size="sm"
        loading={busy}
        disabled={disabled}
        disabledReason={disabled ? t("Wait for the current action to finish.") : undefined}
        onClick={() => onLoad(period)}
      >
        {t("Create report")}
      </Button>
    </div>
  );

  const body = (
    <>
      {error ? <InlineError details={error}>{t("Could not create report.")}</InlineError> : null}
      {data ? (
        <div data-report-body className="flex min-w-0 flex-col gap-(--space-3) pt-(--space-2)">
          {report?.period !== period ? (
            <SectionLabel as="h4">
              {report?.period === "week" ? t("Weekly") : t("Daily")}
            </SectionLabel>
          ) : null}
          <ReportList title={t("Done")} lines={data.done} />
          <ReportList title={t("Results")} lines={data.results} />
          {data.suggestionsError ? (
            <InlineMessage
              tone="warning"
              extra={
                <ErrorDetails
                  detail={data.suggestionsError}
                  title={t("Suggestions could not be generated.")}
                />
              }
            >
              {t("Suggestions could not be generated.")}
            </InlineMessage>
          ) : null}
          <ReportList title={t("Suggestions")} lines={data.suggestions} />
          {!data.done.length && !data.results.length ? (
            <EmptyState
              size="inline"
              kind="empty"
              description={t("No AI activity in this period.")}
            />
          ) : null}
        </div>
      ) : null}
    </>
  );

  if (bare) {
    return (
      <div className="flex min-w-0 flex-col gap-(--space-3)">
        {controls}
        {body}
      </div>
    );
  }

  return (
    <Surface
      as="section"
      variant="card"
      padding="md"
      aria-label={t("Report")}
      className="flex min-w-0 flex-col gap-(--space-2)"
    >
      <header className="flex min-w-0 flex-wrap items-center justify-between gap-(--space-2)">
        <Heading size="section">{t("Report")}</Heading>
        {controls}
      </header>
      {body}
    </Surface>
  );
}
