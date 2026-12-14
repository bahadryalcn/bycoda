import { useState } from "react";
import { formatDate, formatNumber, useT } from "../../../shared/i18n";
import type { BykitUsageAudit } from "../../../shared/model/host-contracts/usage-ledger";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { StatRow, StatTile } from "../../../shared/ui/StatTile";
import { LiveText } from "../../../shared/ui/LiveText";
import { checkBykitUsage } from "../data/usageSources";
import { formatUsagePercent } from "./UsageCharts";

export function BykitUsage() {
  const t = useT();
  const [report, setReport] = useState<BykitUsageAudit>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  async function check() {
    setOpen(true);
    setLoading(true);
    setFailed(false);
    try {
      const next = await checkBykitUsage();
      setReport(next);
      setFailed(!next);
    } catch {
      setReport(undefined);
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  const label = ["Bykit", t("This computer"), t("24 hours")].join(" · ");
  const mcp = report?.mcp;
  const scope = mcp ? "MCP" : "bykit_batch";
  const matched = mcp ? mcp.matched : (report?.matched ?? 0);
  const total = mcp ? mcp.calls : (report?.batches ?? 0);
  const transcriptFull = mcp ? mcp.transcriptFull : report?.transcriptFull;
  const transcriptPartial = mcp ? mcp.transcriptPartial : report?.transcriptPartial;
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
      {failed && <LiveText mode="assertive" text={t("Unavailable")} />}
      {report && (
        <>
          <StatRow label={label}>
            <StatTile
              label={`${scope} · Codex ${t("Verified")} / ${t("Total")}`}
              value={`${formatNumber(matched)} / ${formatNumber(total)}`}
            />
            <StatTile label={t("Recorded turns")} value={formatNumber(report.turns)} />
            <StatTile label={t("Runs")} value={formatNumber(report.measured)} />
            <StatTile
              label={`${t("Raw")} − ${t("Output")} (B)`}
              value={report.measured ? formatNumber(report.raw - report.printed) : "—"}
            />
          </StatRow>
          <LiveText
            size="caption"
            tone="muted"
            text={[
              "Bykit " + report.version,
              transcriptFull !== undefined && transcriptPartial !== undefined
                ? [
                    t("{p0}: {p1}", { p0: `Codex ${scope}`, p1: t("Transcript") }),
                    [t("Full"), t("Partial"), t("Unverified")].join(" / "),
                    [
                      transcriptFull,
                      transcriptPartial,
                      matched - transcriptFull - transcriptPartial,
                    ]
                      .map((n) => formatNumber(n))
                      .join(" / "),
                  ].join(" · ")
                : null,
              formatDate(report.sampledAt, { hour: "2-digit", minute: "2-digit" }),
              report.partial ? t("Partial") : null,
              report.raw > 0
                ? `${t("Raw")} − ${t("Output")} · ${formatUsagePercent(((report.raw - report.printed) / report.raw) * 100)}`
                : null,
              report.measured
                ? t("{p0}: {p1}", { p0: t("Raw"), p1: formatNumber(report.raw) + " B" })
                : null,
              report.measured
                ? t("{p0}: {p1}", { p0: t("Output"), p1: formatNumber(report.printed) + " B" })
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          />
        </>
      )}
    </Disclosure>
  );
}
