import { useFormat, useT } from "../../../shared/i18n";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { ChatPending, Check, Square, X } from "../../../shared/ui/icons";
import { Progress } from "../../../shared/ui/Progress";
import { Text } from "../../../shared/ui/Text";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { WorkingIndicator } from "../../../shared/ui/WorkingIndicator";
import {
  mcpExecuteErrorLine,
  mcpExecuteLabel,
  mcpExecuteMetricItems,
  mcpProgressStage,
  type McpExecuteCall,
  type McpExecuteMetricItem,
} from "../model/mcpExecuteCall";
import type { Block } from "../model/session";
import { hasToolInspection, ToolInspectionPanel } from "./ToolInspectionPanel";
import { useRetainedDisclosure } from "./useRetainedDisclosure";

const COMPACT_ROW_KEYS = new Set(["processedRows", "rows", "total", "sourcePages", "elapsedMs"]);

function compactMetricSummary(items: readonly McpExecuteMetricItem[]): string {
  return items
    .filter((item) => COMPACT_ROW_KEYS.has(item.key))
    .map((item) => (item.value ? `${item.label}: ${item.value}` : item.label))
    .join(" · ");
}

/**
 * Transcript row for an `mcp.execute` / MCP workflow call. Shows live progress when
 * reported, truthful cancellation/interruption/failure states, and actual available
 * metrics without inventing missing values.
 */
export function McpExecuteCallRow({
  block,
  call,
  live = false,
  bare = false,
}: {
  block: Block;
  call: McpExecuteCall;
  live?: boolean;
  /** Inset like the other rows of a phase rail. */
  bare?: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const [open, setOpen] = useRetainedDisclosure<boolean>(`McpExecuteCallRow:${block.id}`, false);
  const label = mcpExecuteLabel(call);
  const runningLabel =
    call.phase === "running" && call.progress?.stage
      ? `${label} · ${mcpProgressStage(call.progress.stage, t)}`
      : label;
  const metrics = mcpExecuteMetricItems(call, t, format);
  const compactMetrics = compactMetricSummary(metrics);
  const progressCounts =
    call.phase === "running" &&
    call.progress?.completed !== undefined &&
    call.progress.total !== undefined
      ? {
          completed: call.progress.completed,
          total: call.progress.total,
          text: t("{p0} of {p1}", {
            p0: format.formatNumber(call.progress.completed),
            p1: format.formatNumber(call.progress.total),
          }),
        }
      : undefined;
  const hasError = call.phase === "failed" && !!call.error;
  const inspectable = hasToolInspection(block) || metrics.length > 0 || hasError;
  const statusMark =
    call.phase === "stopped" ? (
      <Text size="caption" tone="muted" className="shrink-0">
        {t("Stopped")}
      </Text>
    ) : call.phase === "cancelled" ? (
      <Text size="caption" tone="muted" className="shrink-0">
        {t("Cancelled")}
      </Text>
    ) : call.phase === "interrupted" ? (
      <Text size="caption" tone="warning" className="shrink-0">
        {t("Interrupted")}
      </Text>
    ) : call.phase === "failed" ? (
      <Text size="caption" tone="danger" className="shrink-0">
        {t("Failed")}
      </Text>
    ) : null;

  const summary = (
    <span className="flex min-w-0 flex-1 items-center gap-1.5">
      {bare ? null : call.phase === "running" ? (
        <ChatPending className="icon-sm shrink-0" tone="secondary" strokeWidth={1.5} aria-hidden />
      ) : call.phase === "failed" ? (
        <X className="icon-sm shrink-0" tone="danger" strokeWidth={1.5} aria-hidden />
      ) : call.phase === "completed" ? (
        <Check className="icon-sm shrink-0" tone="secondary" strokeWidth={1.5} aria-hidden />
      ) : (
        <Square className="icon-sm shrink-0" tone="secondary" strokeWidth={1.5} aria-hidden />
      )}
      {call.phase === "running" ? (
        live ? (
          <WorkingIndicator
            className="min-w-0 flex-1"
            text={{ size: "body" }}
            truncate
            glyph={false}
          >
            {runningLabel}
          </WorkingIndicator>
        ) : (
          <Text size="body" tone="secondary" truncate className="min-w-0 flex-1">
            {runningLabel}
          </Text>
        )
      ) : (
        <OverflowTooltip label={label}>
          <Text size="body" tone="secondary" truncate className="min-w-0 flex-1">
            {label}
          </Text>
        </OverflowTooltip>
      )}
      {progressCounts ? (
        <Text size="caption" tone="muted" className="shrink-0">
          {progressCounts.text}
        </Text>
      ) : null}
      {compactMetrics ? (
        <Text size="caption" tone="muted" className="shrink-0">
          {compactMetrics}
        </Text>
      ) : null}
      {statusMark}
    </span>
  );

  const summaryLabel = open
    ? hasError
      ? t("Hide error details for {p2}", { p2: label })
      : t("Hide output for {p2}", { p2: label })
    : hasError
      ? t("Show error details for {p2}", { p2: label })
      : t("Show output for {p2}", { p2: label });

  return (
    <div data-mcp-execute-call={call.phase} className="transcript-tool-row flex min-w-0 flex-col">
      {inspectable ? (
        <Disclosure
          variant="step"
          chevron="end"
          open={open}
          onOpenChange={setOpen}
          summaryLabel={summaryLabel}
          summary={summary}
        >
          {open ? (
            <div className={`min-w-0 pt-1 pb-2 pe-2 ${bare ? "ps-2" : "transcript-step-body"}`}>
              <ToolInspectionPanel block={block} active={open} />
            </div>
          ) : null}
        </Disclosure>
      ) : (
        <Disclosure
          variant="step"
          collapsible={false}
          summaryLabel={t("Tool call: {p0}", { p0: label })}
          summary={summary}
        />
      )}
      {progressCounts ? (
        <div className={`pt-1 pe-2 ${bare ? "ps-2" : "transcript-step-body"}`}>
          <Progress value={progressCounts.completed} max={progressCounts.total} label={label} />
        </div>
      ) : null}
      {hasError && call.error && !open ? (
        <div className={`min-w-0 pb-1.5 pe-2 ${bare ? "ps-2" : "transcript-step-body"}`}>
          <Text as="p" size="caption" tone="secondary" truncate className="font-mono">
            {mcpExecuteErrorLine(call.error)}
          </Text>
        </div>
      ) : null}
    </div>
  );
}
