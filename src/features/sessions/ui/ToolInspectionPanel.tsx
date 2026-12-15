import { OutputBlock } from "../../../shared/ui/OutputBlock";
import { Badge } from "../../../shared/ui/Badge";
import { InlineError } from "../../../shared/ui/InlineError";
import { LiveText } from "../../../shared/ui/LiveText";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { Text } from "../../../shared/ui/Text";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Surface, surfaceAttributes } from "../../../shared/ui/Surface";
import { useEffect, useRef, useState } from "react";
import { useFormat, useT } from "../../../shared/i18n";
import { useOutputWrap } from "../../../shared/hooks/useOutputWrap";
import { FloatingButtonGroup } from "../../../shared/ui/FloatingButtonGroup";
import { Check, Copy, RotateCcw, WrapText } from "../../../shared/ui/icons";
import { copyMessage } from "../../../platform/tauri/clipboard";
import { useCopyFeedback } from "../../../shared/hooks/useCopyFeedback";
import { isExecuteTool, isWeakToolTitle } from "../../../integrations/harness/core/preview";
import { catalogText } from "../model/catalogText";
import type { Block } from "../model/session";
import { toolResultTexts } from "../model/commandInspection";
import { mcpExecuteCall, mcpExecuteMetricItems } from "../model/mcpExecuteCall";
import { boundedToolPreview } from "../model/toolInspection";
import { ToolInspectionDiff } from "./ToolInspectionDiff";
import { ToolInspectionSplitDiff } from "./ToolInspectionSplitDiff";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { observeResize } from "../../../shared/lib/observeResize";
import { diffLineCount, resolveDiffLayout, type DiffLayoutChoice } from "../model/toolDiffSplit";
import { JsonViewer } from "../../../shared/ui/JsonViewer";
import { AnsiText } from "../../../shared/ui/AnsiText";
import { stripAnsi } from "../../../shared/lib/ansi";
import { useRemoteBlockLoad, type RemoteBlockLoader } from "./useRemoteBlockLoad";
import "./chat-controls.css";

/** Only complete saved JSON objects/arrays qualify. Plain text and diffs stay intact. */
export function inspectionJson(text: string): { data: unknown } | null {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) return null;
  try {
    return { data: JSON.parse(text) };
  } catch {
    return null;
  }
}

/**
 * A non-shell tool call recorded as `name: {json}` (MCP and other tools) shows its arguments
 * as a JSON tree instead of one long line. Shell commands keep their literal text.
 */
export function toolCallArguments(text: string): { data: unknown } | null {
  const match = /^[\w.:@/-]+:\s*([{[][\s\S]*)$/.exec(text.trim());
  const parsed = match ? inspectionJson(match[1]) : null;
  return parsed && typeof parsed.data === "object" && parsed.data !== null ? parsed : null;
}

/** Payloads with at most this many nodes (keys and values, root included) read at a glance, so they get no search or expand controls. */
const JSON_TOOLBAR_MIN_NODES = 12;

/** Counts nodes, stopping once the count passes `limit`. */
export function jsonNodeCount(data: unknown, limit: number): number {
  let count = 0;
  const visit = (value: unknown) => {
    count += 1;
    if (count > limit || typeof value !== "object" || value === null) return;
    for (const child of Object.values(value)) {
      visit(child);
      if (count > limit) return;
    }
  };
  visit(data);
  return count;
}

function isShellCommandBlock(block: Block): boolean {
  const tool = block.tool;
  return tool?.preview?.kind === "shell" || isExecuteTool(tool?.kind, block.text || tool?.title);
}

/** A persisted or preview-less execute block still keeps its command text inspectable. */
function fallbackShellCommand(block: Block): string | undefined {
  const text = block.tool?.title?.trim() || block.text?.trim();
  if (!text || isWeakToolTitle(text)) return undefined;
  return isShellCommandBlock(block) ? text : undefined;
}

export function hasToolInspection(block: Block): boolean {
  const tool = block.tool;
  return !!(
    tool?.preview?.inspection ||
    (tool?.preview?.kind === "shell" && tool.preview.title) ||
    fallbackShellCommand(block) ||
    tool?.preview?.lines?.length ||
    tool?.preview?.contentOnly ||
    tool?.detail ||
    tool?.output ||
    tool?.preview?.output ||
    tool?.outputTruncated ||
    block.remoteContent
  );
}

type InspectionSection = {
  title: string;
  text: string;
  diff?: boolean;
  truncated?: boolean;
  legacy?: boolean;
  error?: boolean;
};

/** The sections the inspector shows for a tool call, in display order. */
export function toolInspectionSections(block: Block): InspectionSection[] {
  const preview = boundedToolPreview(block.tool?.preview);
  const inspection = preview?.inspection;
  const items: InspectionSection[] = [];
  // Same reconciliation as Command details and Copy (commandInspection.ts).
  const { error, output: outputs } = toolResultTexts(block);
  if (error) items.push({ title: "Error", text: error, error: true });
  if (inspection) {
    items.push({
      title:
        inspection.kind === "diff"
          ? "Changes"
          : inspection.kind === "content"
            ? "Written content"
            : "Command",
      text: inspection.text,
      diff: inspection.kind === "diff",
      truncated: inspection.truncated,
    });
  } else if (preview?.lines?.length || preview?.contentOnly) {
    items.push({
      title: "Saved preview",
      text: (preview.lines ?? [])
        .map((line) => `${line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}${line.text}`)
        .join("\n"),
      diff: !preview.contentOnly,
      legacy: true,
    });
  }
  // Shell titles may be human-readable summaries; the preview retains the actual command.
  if (!inspection && preview?.kind === "shell" && preview.title) {
    items.unshift({ title: "Command", text: preview.title });
  }
  if (outputs.length) {
    items.push({
      title: "Output",
      text: outputs.join("\n\n"),
      truncated: block.tool?.outputTruncated,
    });
  }
  if (!items.length) {
    const command = fallbackShellCommand(block);
    if (command) items.push({ title: "Command", text: command });
  }
  return items;
}

const comparable = (text: string) => stripAnsi(text).replace(/\s+/g, " ").trim();
// Some providers record the call as `Bash: <command>`; the tool name adds nothing to the command.
const withoutToolName = (text: string) => text.replace(/^[\w.@/-]+:\s+/, "");

/**
 * Whether an approval's inspector shows more than the request it already prints: a diff, written
 * content, output, an error or structured arguments. A panel that only repeats the command is dropped.
 */
export function approvalHasInspection(block: Block, detail: string): boolean {
  if (!hasToolInspection(block)) return false;
  const request = comparable(detail);
  return toolInspectionSections(block).some((section) => {
    if (section.diff || section.error || section.legacy || section.truncated) return true;
    const text = comparable(section.text);
    return text !== request && withoutToolName(text) !== request;
  });
}

type InspectionPresentation = {
  section: InspectionSection;
  json: { data: unknown } | null;
};

type CachedToolInspection = {
  sections: InspectionSection[];
  presentation: InspectionPresentation[];
};

const toolInspectionCache = new WeakMap<Block, CachedToolInspection>();

/** Cached per immutable block so copy, wrap, and resize re-renders never re-parse saved JSON. */
function cachedToolInspection(block: Block): CachedToolInspection {
  const cached = toolInspectionCache.get(block);
  if (cached) return cached;
  const sections = toolInspectionSections(block);
  const presentation = sections.map((section) => ({
    section,
    json:
      section.diff || section.error || section.truncated || section.title === "Written content"
        ? null
        : section.title === "Command"
          ? isShellCommandBlock(block)
            ? null
            : toolCallArguments(section.text)
          : inspectionJson(section.text),
  }));
  const entry = { sections, presentation };
  toolInspectionCache.set(block, entry);
  return entry;
}

/** Mounted only after an explicit disclosure; never reads today's file as historical output. */
export function ToolInspectionPanel({
  block,
  active = true,
  onLoadRemoteBlock,
}: {
  block: Block;
  /** False while a closing disclosure lingers for its collapse animation; skips starting a new remote load. */
  active?: boolean;
  onLoadRemoteBlock?: RemoteBlockLoader;
}) {
  const t = useT();
  const format = useFormat();
  const mcpExecute = mcpExecuteCall(block);
  const mcpMetrics = mcpExecute ? mcpExecuteMetricItems(mcpExecute, t, format) : [];
  const {
    remote,
    status: remoteStatus,
    canLoad: canLoadRemote,
    retry: retryRemote,
  } = useRemoteBlockLoad(block, { active, onLoadRemoteBlock });
  const { sections, presentation } = cachedToolInspection(block);
  // Copy states its own scope: shortened or summary-only text carries a notice so
  // the clipboard never presents an incomplete body as the full result.
  const copyNotices = [
    sections.some((section) => section.truncated)
      ? t("[Shortened: some text was left out to keep this conversation responsive.]")
      : null,
    sections.some((section) => section.legacy)
      ? t("[Only a shortened preview was saved for this older tool call.]")
      : null,
    block.remoteContent ? t("[Only a summary of the output is kept here.]") : null,
  ].filter((notice): notice is string => !!notice);
  const bodyText = sections.map((section) => stripAnsi(section.text)).join("\n\n");
  const copyText = bodyText ? [bodyText, ...copyNotices].join("\n\n") : "";
  // Streaming output changes the copied text, so any outcome or copy in flight belongs to the old text.
  const feedback = useCopyFeedback({
    resetKeys: [block.id, copyText],
    successMs: 2000,
  });
  const [wrap, setWrap] = useOutputWrap();
  // The conversation always shows unified; the reader's split choice lasts only while this inspector is open.
  const [diffChoice, setDiffChoice] = useState<DiffLayoutChoice>("unified");
  const surface = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(0);
  // Split needs room: follow the inspector's own width so the choice survives a resize.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- observes the inspector element's size (ResizeObserver) while mounted
  useEffect(() => {
    const node = surface.current;
    return node ? observeResize(node, (entry) => setWidth(entry.contentRect.width)) : undefined;
  }, []);
  const copy = () => {
    feedback.copy(() => copyMessage(copyText));
  };
  // JsonViewer owns its own layout, so the wrap choice only matters when some section is plain text.
  const hasWrappable = presentation.some(({ json }) => json === null);
  const layoutOf = (section: { diff?: boolean; text: string }) =>
    section.diff
      ? resolveDiffLayout(diffChoice, {
          width,
          lines: diffLineCount(section.text),
        })
      : null;
  // The card's copy is the one copy-everything action; say so when the whole body is JSON.
  const allJson = presentation.length > 0 && presentation.every(({ json }) => json !== null);
  const actions = [
    {
      id: "copy",
      label: feedback.copied
        ? t("Copied")
        : feedback.failed
          ? t("Retry copy")
          : allJson
            ? t("Copy JSON")
            : t("Copy"),
      icon: feedback.copied ? <Check /> : feedback.failed ? <RotateCcw /> : <Copy />,
      tone: feedback.copied
        ? ("success" as const)
        : feedback.failed
          ? ("danger" as const)
          : undefined,
      disabled: !copyText,
      loading: feedback.pending,
      onSelect: copy,
    },
    ...(hasWrappable
      ? [
          {
            id: "wrap",
            label: t("Wrap lines"),
            icon: <WrapText />,
            pressed: wrap,
            selectionIndicator: "dot" as const,
            onSelect: () => setWrap(!wrap),
          },
        ]
      : []),
  ];

  const hasSectionHeadings = presentation.length > 1;
  const hasError = sections.some((section) => section.error) || mcpExecute?.phase === "failed";
  return (
    <Surface
      ref={surface}
      variant="card"
      frame={hasError ? "danger" : "card"}
      tone={hasError ? "danger" : undefined}
      padding="none"
      data-tool-inspection
      className="flex min-w-0 flex-col gap-2 overflow-clip"
    >
      {mcpMetrics.length > 0 ? (
        <div data-mcp-execute-stats className="flex flex-wrap items-center gap-1.5 px-3 pt-2">
          {mcpMetrics.map((item) => (
            <Badge key={item.key} size="xs" tone="neutral" data-mcp-stat={item.key}>
              {item.value ? `${item.label}: ${item.value}` : item.label}
            </Badge>
          ))}
        </div>
      ) : null}
      {presentation.map(({ section, json }, index) => {
        const layout = layoutOf(section);
        const inlineActions = !hasSectionHeadings && !layout && !json;
        return (
          <section
            key={index}
            className={inlineActions ? "grid min-w-0 grid-cols-[minmax(0,1fr)_auto]" : "min-w-0"}
          >
            <div
              className={
                inlineActions
                  ? "col-start-2 row-start-1 self-start py-1 pe-1.5"
                  : "flex min-h-7 items-center justify-end gap-2 pt-1 pe-1.5 ps-3"
              }
            >
              {hasSectionHeadings || layout ? (
                <div className="me-auto flex min-w-0 items-center gap-2">
                  {hasSectionHeadings ? (
                    <SectionLabel as="h4">{catalogText(t, section.title)}</SectionLabel>
                  ) : null}
                  {layout ? (
                    <SegmentedControl
                      size="sm"
                      label={t("Diff view")}
                      value={layout.layout}
                      onValueChange={(value) => setDiffChoice(value as DiffLayoutChoice)}
                      options={[
                        { value: "unified", label: t("Unified") },
                        {
                          value: "split",
                          label: t("Split"),
                          disabled: !layout.splitAvailable,
                        },
                      ]}
                    />
                  ) : null}
                </div>
              ) : null}
              {index === 0 ? (
                <div className="flex items-center gap-2">
                  <FloatingButtonGroup
                    label={t("Output actions")}
                    // Same bare icon row as the message actions: no tray padding.
                    variant="muted"
                    padding="none"
                    size="xs"
                    iconOnly
                    items={actions}
                  />
                  <LiveText
                    className="sr-only"
                    text={feedback.copied ? t("Copied") : feedback.failed ? t("Copy failed") : ""}
                  />
                </div>
              ) : null}
            </div>
            {layout?.layout === "split" ? (
              <div
                // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the capped split diff must stay keyboard-scrollable
                tabIndex={0}
                {...surfaceAttributes(
                  { focusRing: "inset" },
                  "max-h-80 overflow-auto overscroll-contain pt-1 pb-2",
                )}
              >
                <ToolInspectionSplitDiff text={section.text} wrap={wrap} />
              </div>
            ) : json ? (
              <JsonViewer
                data={json.data}
                label={catalogText(t, section.title)}
                maxHeight={320}
                pageSize={50}
                // The card's Copy action already copies the whole document.
                copyRoot={false}
                toolbar={jsonNodeCount(json.data, JSON_TOOLBAR_MIN_NODES) > JSON_TOOLBAR_MIN_NODES}
              />
            ) : (
              <OutputBlock
                tabIndex={0}
                size="caption"
                density="comfortable"
                tone={section.error ? "danger" : "secondary"}
                wrap={wrap}
                {...surfaceAttributes(
                  { focusRing: "inset" },
                  "max-h-80 overflow-auto overscroll-contain " +
                    (inlineActions
                      ? "col-start-1 row-start-1 self-start py-1.5 ps-3 pe-2"
                      : "px-3 pt-1 pb-2"),
                )}
              >
                {section.diff ? (
                  <ToolInspectionDiff text={section.text} />
                ) : section.text ? (
                  <AnsiText text={section.text} />
                ) : section.truncated ? (
                  t("Output left out to keep this run small.")
                ) : (
                  t("Empty file")
                )}
              </OutputBlock>
            )}
            {(section.truncated && section.text && !remote) || section.legacy ? (
              <Text
                as="p"
                size="caption"
                tone="secondary"
                className="col-span-full px-3 pt-0.5 pb-2"
              >
                {section.legacy
                  ? t("Only a shortened preview was saved for this older tool call.")
                  : t("Content shortened to keep this conversation responsive.")}
              </Text>
            ) : null}
          </section>
        );
      })}
      {!sections.length && block.tool?.outputTruncated && !remote ? (
        <Text as="p" size="caption" tone="secondary" className="px-3 py-2">
          {t("Output left out to keep this run small.")}
        </Text>
      ) : null}
      {remote ? (
        remoteStatus === "pending" ? (
          <Skeleton lines={3} label={t("Loading full output…")} className="px-3 py-2" />
        ) : remoteStatus === "failed" ? (
          <div className="px-3 py-2">
            <InlineError
              retry={
                canLoadRemote
                  ? { onRetry: retryRemote, label: t("Retry"), pending: false }
                  : undefined
              }
            >
              {t("Could not load the full output.")}
            </InlineError>
          </div>
        ) : !canLoadRemote ? (
          <Text as="p" size="caption" tone="secondary" className="px-3 pt-1">
            {t("Only a summary of this output is kept here.")}
          </Text>
        ) : null
      ) : null}
    </Surface>
  );
}
