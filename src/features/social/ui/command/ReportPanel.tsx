import { EmptyState } from "../../../../shared/ui/EmptyState";
import { Text } from "../../../../shared/ui/Text";
import { ErrorDetails } from "../../../../shared/ui/ErrorDetails";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Heading } from "../../../../shared/ui/Heading";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { SegmentedControl } from "../../../../shared/ui/SegmentedControl";
import { surfaceAttributes, Surface } from "../../../../shared/ui/Surface";
import type { AiReport } from "../../model/socialActions";
import type { ReportState } from "./useCommandScreen";

export type ReportPanelProps = {
  report: ReportState | undefined;
  busy: boolean;
  disabled?: boolean;
  onLoad: (period: "day" | "week") => void;
};

function ReportList({ title, lines }: { title: string; lines: string[] }) {
  if (!lines.length) return null;
  return (
    <div className="command-report-group">
      <SectionLabel as="h4" className="command-report-title">
        {title}
      </SectionLabel>
      <Text
        as="ul"
        size="secondary"
        tone="primary"
        leading="inherit"
        className="command-report-lines"
      >
        {lines.map((line, index) => (
          <li key={`${title}-${index}`}>{line}</li>
        ))}
      </Text>
    </div>
  );
}

/** Day or week report: what was done, the results that need a look, and suggestions. */
export function ReportPanel({ report, busy, disabled, onLoad }: ReportPanelProps) {
  const [period, setPeriod] = useState<"day" | "week">(report?.period ?? "day");
  const data: AiReport | undefined = report?.data;
  return (
    <Surface
      as="section"
      variant="card"
      frame="card"
      radius="card"
      className="command-frame"
      aria-label={t("Report")}
    >
      <header className="command-frame-header">
        <Heading size="section">{t("Report")}</Heading>
        <div className="command-report-controls">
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
            variant="secondary"
            size="sm"
            loading={busy}
            disabled={disabled}
            disabledReason={disabled ? t("Wait for the current action to finish.") : undefined}
            onClick={() => onLoad(period)}
          >
            {t("Create report")}
          </Button>
        </div>
      </header>
      {data ? (
        <div
          {...surfaceAttributes(
            { frame: "pane", edge: "block-start" },
            "command-frame-body command-report-body",
          )}
        >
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
              className="command-muted"
              description={t("No AI activity in this period.")}
            />
          ) : null}
        </div>
      ) : null}
    </Surface>
  );
}
