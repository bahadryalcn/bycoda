import { useRef, type ReactNode } from "react";
import { defaultRangeExtractor } from "@tanstack/react-virtual";
import { useCollectionWindow } from "../../../shared/hooks/useCollectionVirtualizer";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { useT } from "../../../shared/i18n";
import { Text } from "../../../shared/ui/Text";
import { groupDockAgents, type DockAgent } from "../model/activityDock";

/** About two viewports of rows; a long session gathers hundreds of finished runs. */
const DOCK_WINDOW_THRESHOLD = 24;

type DockEntry = {
  key: string;
  /** Standalone rows and phase headings stand 2px apart; rows inside a phase touch. */
  spaced: boolean;
} & ({ agent: DockAgent } | { heading: string });

/** Running rows lead, so their Stop buttons are not buried under finished ones. The sort is stable. */
function dockEntries(agents: readonly DockAgent[], workflowLabel: string): DockEntry[] {
  const { standalone, phases } = groupDockAgents(
    [...agents].sort((a, b) => Number(b.status === "running") - Number(a.status === "running")),
  );
  const entries: DockEntry[] = standalone.map((agent, index) => ({
    key: agent.blockId,
    spaced: index > 0,
    agent,
  }));
  for (const { id, phase, agents: members } of phases) {
    entries.push({
      key: `phase:${id}`,
      spaced: entries.length > 0,
      heading: phase ? `${workflowLabel}, ${phase}` : workflowLabel,
    });
    for (const agent of members) entries.push({ key: agent.blockId, spaced: false, agent });
  }
  return entries;
}

/**
 * The dock's scrolling run list. A long history renders only the rows near the viewport, so
 * scrolling and each live update cost the same however many runs the session has had. It owns the
 * scroll position: a scroll renders this list, never the dock around it.
 */
export function DockAgentList({
  agents,
  renderRow,
}: {
  agents: readonly DockAgent[];
  renderRow: (agent: DockAgent) => ReactNode;
}) {
  const t = useT();
  const scroller = useRef<HTMLDivElement | null>(null);
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  // Read only by the range below, so moving focus does not render the rows.
  const focusedKey = useRef<string | null>(null);
  const entries = dockEntries(agents, t("Workflow"));
  const windowed = entries.length > DOCK_WINDOW_THRESHOLD;
  const { items, totalSize, measureElement, isScrolling } = useCollectionWindow<
    HTMLDivElement,
    HTMLDivElement
  >({
    count: entries.length,
    enabled: windowed,
    getScrollElement: () => scroller.current,
    getItemKey: (index) => entries[index]!.key,
    estimateSize: () => 36,
    // The focused row stays mounted while the wheel moves it out of view.
    rangeExtractor: (range) => {
      const indexes = new Set(defaultRangeExtractor(range));
      const focused = focusedKey.current;
      const index = focused === null ? -1 : entries.findIndex(({ key }) => key === focused);
      if (index >= 0) indexes.add(index);
      return [...indexes].sort((a, b) => a - b);
    },
  });
  const visible = windowed ? items : entries.map((_, index) => ({ index, start: 0 }));
  return (
    <div
      ref={(node) => {
        scroller.current = node;
        lockOverscroll(node);
      }}
      className="activity-dock-list flex max-h-[min(26rem,45vh)] flex-col overflow-x-hidden overflow-y-auto overscroll-none px-1 py-1"
    >
      <div
        className="relative shrink-0"
        // Hover transitions rest while the rows move; see Motion.module.css.
        data-motion-still={(windowed && isScrolling) || undefined}
        style={windowed ? { height: totalSize } : undefined}
      >
        {visible.map(({ index, start }) => {
          const entry = entries[index]!;
          return (
            <div
              key={entry.key}
              ref={windowed ? measureElement : undefined}
              data-index={index}
              className={`${windowed ? "absolute inset-x-0 top-0" : ""} ${entry.spaced ? "pt-0.5" : ""}`}
              style={windowed ? { transform: `translateY(${start}px)` } : undefined}
              onFocusCapture={() => {
                focusedKey.current = entry.key;
              }}
              onBlurCapture={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) focusedKey.current = null;
              }}
            >
              {"agent" in entry ? (
                renderRow(entry.agent)
              ) : (
                <Text size="caption" tone="muted" className="px-2 py-1">
                  {entry.heading}
                </Text>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
