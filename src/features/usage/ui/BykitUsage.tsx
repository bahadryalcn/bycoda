import { useState } from "react";
import { formatDate, formatNumber, useT } from "../../../shared/i18n";
import type { BykitUsageAudit } from "../../../shared/model/host-contracts/usage-ledger";
import { Button } from "../../../shared/ui/Button";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { InlineError } from "../../../shared/ui/InlineError";
import { StatRow, StatTile } from "../../../shared/ui/StatTile";
import { Text } from "../../../shared/ui/Text";
import { SortableDataTable } from "../../../shared/ui/SortableDataTable";
import { checkBykitUsage } from "../data/usageSources";
import { formatUsagePercent } from "./UsageCharts";

export function BykitUsage() {
  const t = useT();
  const [report, setReport] = useState<BykitUsageAudit>();
  const [loading, setLoading] = useState(false);
  const [issue, setIssue] = useState<"error" | "unavailable" | null>(null);
  const [open, setOpen] = useState(false);
  async function check() {
    setOpen(true);
    setLoading(true);
    setIssue(null);
    try {
      const next = await checkBykitUsage();
      setReport(next);
      setIssue(next ? null : "unavailable");
    } catch {
      setReport(undefined);
      setIssue("error");
    } finally {
      setLoading(false);
    }
  }
  const label = `Bykit, ${t("24 hours")}`;
  const mcp = report?.mcp;
  const scope = mcp ? "MCP" : "bykit_batch";
  const matched = mcp ? mcp.matched : (report?.matched ?? 0);
  const total = mcp ? mcp.calls : (report?.batches ?? 0);
  const transcriptFull = mcp ? mcp.transcriptFull : report?.transcriptFull;
  const transcriptPartial = mcp ? mcp.transcriptPartial : report?.transcriptPartial;
  const byteDifference = report ? report.raw - report.printed : 0;
  return (
    <Disclosure
      size="sm"
      tone="muted"
      className="usage-details-disclosure"
      summary={label}
      open={open}
      onOpenChange={setOpen}
      summaryActions={
        <Button size="xs" loading={loading} disabled={loading} onClick={check}>
          {report ? t("Refresh") : t("Verify")}
        </Button>
      }
    >
      {issue === "error" && (
        <InlineError>
          {t("Could not run the Bykit usage check. Choose Verify to try again.")}
        </InlineError>
      )}
      {issue === "unavailable" && (
        <InlineError>
          {t("Bykit usage report is unavailable right now. Choose Verify to try again.")}
        </InlineError>
      )}
      {report && (
        <>
          <StatRow label={label}>
            <StatTile
              label={`${scope}, Codex ${t("Verified")} / ${t("Total")}`}
              value={`${formatNumber(matched)} / ${formatNumber(total)}`}
            />
            <StatTile label={t("Recorded turns")} value={formatNumber(report.turns)} />
            <StatTile label={t("Runs")} value={formatNumber(report.measured)} />
            <StatTile
              label={t("Bytes saved (input − output)")}
              value={report.measured ? t("{p0} bytes", { p0: formatNumber(byteDifference) }) : "—"}
            />
          </StatRow>
          <DescriptionList size="sm">
            <DescriptionItem term="Bykit">{report.version}</DescriptionItem>
            <DescriptionItem term={t("Checked")}>
              {[
                formatDate(report.sampledAt, { hour: "2-digit", minute: "2-digit" }),
                report.partial ? t("Partial") : null,
              ]
                .filter(Boolean)
                .join(", ")}
            </DescriptionItem>
            {transcriptFull !== undefined && transcriptPartial !== undefined ? (
              <DescriptionItem term={t("Codex {p0} transcript coverage", { p0: scope })}>
                {t("{p0} full, {p1} partial, {p2} unverified", {
                  p0: formatNumber(transcriptFull),
                  p1: formatNumber(transcriptPartial),
                  p2: formatNumber(matched - transcriptFull - transcriptPartial),
                })}
              </DescriptionItem>
            ) : null}
            {report.measured ? (
              <DescriptionItem term={t("Measured bytes")}>
                {report.raw > 0
                  ? t("Input {p0} bytes, output {p1} bytes ({p2})", {
                      p0: formatNumber(report.raw),
                      p1: formatNumber(report.printed),
                      p2: formatUsagePercent((byteDifference / report.raw) * 100),
                    })
                  : t("Input {p0} bytes, output {p1} bytes", {
                      p0: formatNumber(report.raw),
                      p1: formatNumber(report.printed),
                    })}
              </DescriptionItem>
            ) : null}
          </DescriptionList>
          {report.activity && (
            <>
              <Text as="p" tone="muted">
                {t(
                  "Tokens cover entire recorded turns with visible Bykit calls. Repeats count the same recorded CLI command within a turn. The last column counts repeats after a failure.",
                )}
                {report.activity.partial && <> {t("Partial")}</>}
              </Text>
              <SortableDataTable
                caption={["Bykit", t("Recorded turns")].join(", ")}
                rows={report.activity.rows}
                rowKey={(row) => JSON.stringify([row.sessionId, row.provider, row.model])}
                columns={[
                  {
                    key: "model",
                    label: t("Model"),
                    sortable: true,
                    render: (_, row) => row.model || t("Unknown"),
                  },
                  {
                    key: "sessionId",
                    label: t("Session ID"),
                    sortable: true,
                    render: (_, row) => (
                      <Text as="span" family="mono" wrap="anywhere">
                        {row.sessionId}
                      </Text>
                    ),
                  },
                  {
                    key: "calls",
                    label: t("Tool calls"),
                    render: (_, row) =>
                      Object.entries(row.calls)
                        .map(([name, n]) => name + " × " + formatNumber(n))
                        .join(", "),
                  },
                  {
                    key: "turns",
                    label: t("Recorded turns"),
                    numeric: true,
                    sortable: true,
                    render: (_, row) => formatNumber(row.turns),
                  },
                  {
                    key: "tokens",
                    label: t("Total tokens"),
                    numeric: true,
                    sortable: true,
                    render: (_, row) => (row.tokens === null ? "—" : formatNumber(row.tokens)),
                  },
                  {
                    key: "failed",
                    label: t("Failed"),
                    numeric: true,
                    sortable: true,
                    render: (_, row) => formatNumber(row.failed),
                  },
                  {
                    key: "repeated",
                    label: t("Repeat"),
                    numeric: true,
                    sortable: true,
                    render: (_, row) => formatNumber(row.repeated),
                  },
                  {
                    key: "repeatedAfterFailure",
                    label: t("After failure"),
                    numeric: true,
                    sortable: true,
                    render: (_, row) => formatNumber(row.repeatedAfterFailure),
                  },
                ]}
              />
            </>
          )}
        </>
      )}
    </Disclosure>
  );
}
