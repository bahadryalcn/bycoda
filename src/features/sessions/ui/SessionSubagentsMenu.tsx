import { useState } from "react";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Divider } from "../../../shared/ui/Divider";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { ChevronRight } from "../../../shared/ui/icons";
import { groupDockAgents, type DockAgent } from "../model/activityDock";
import type { HarnessId } from "../model/session";
import { AgentStatusDot } from "./AgentStatusDot";
import { DockAgentCard } from "./DockAgentCard";
import { SubagentAvatarStack } from "./SubagentAvatarStack";
import { toggleSubagentDrawer, useSubagentDrawerOpen } from "./subagentDrawerStore";
import { lifecycleLabel } from "./SubagentAnatomy";

/**
 * The session's subagents, past and running, behind one composer control. It
 * stays after the turn ends, so an old run can still be opened in its sheet.
 * Renders nothing when the session has none. Hidden while the activity dock lists
 * the same runs (`data-dock-subagents`), so one control shows them at a time.
 *
 * When paired with `ActivityDock` via `sessionId`, clicking opens the same
 * standard docked subagent panel above the composer instead of a floating menu.
 */
export function SessionSubagentsMenu({
  besideDraft = false,
  sessionId,
  harness,
  agents,
  onOpen,
}: {
  sessionId?: string;
  besideDraft?: boolean;
  harness?: HarnessId;
  /** Newest first; see `sessionSubagents`. */
  agents: readonly DockAgent[];
  onOpen: (agent: DockAgent) => void;
}) {
  const t = useT();
  const [localOpen, setLocalOpen] = useState(false);
  const drawerOpen = useSubagentDrawerOpen(sessionId);
  const open = sessionId ? drawerOpen : localOpen;
  if (agents.length === 0) return null;
  const running = agents.filter((agent) => agent.status === "running").length;
  const label =
    running > 0
      ? t("Session subagents: {p0} running of {p1}", { p0: running, p1: agents.length })
      : t("Session subagents: {p0}", { p0: agents.length });
  const { standalone, phases } = groupDockAgents(
    [...agents].sort((a, b) => Number(b.status === "running") - Number(a.status === "running")),
  );
  const renderRow = (agent: DockAgent) => {
    const provider = agent.harness ?? harness;
    const statusWord = lifecycleLabel(agent.status, t);
    const summary = [agent.name, agent.model, statusWord].filter(Boolean).join(", ");
    return (
      <div
        key={agent.blockId}
        className="activity-dock-item grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center py-0.5"
      >
        <Button
          variant="item"
          type="button"
          aria-label={t("Open {p0}", { p0: summary })}
          data-dock-agent={agent.blockId}
          data-dock-agent-kind={agent.kind}
          data-dock-agent-state={agent.status}
          onClick={() => {
            setLocalOpen(false);
            onOpen(agent);
          }}
          className="activity-dock-agent col-span-full row-start-1 min-w-0 items-center text-start"
        >
          <DockAgentCard agent={agent} provider={provider} />
          <span
            className="activity-dock-agent-status ms-auto flex min-w-0 shrink-0 items-center justify-end gap-1"
            data-dock-agent-status
          >
            <AgentStatusDot status={agent.status} />
            <Text size="inherit" tone="secondary" truncate>
              {statusWord}
            </Text>
          </span>
          <span aria-hidden="true" className="w-6 shrink-0" />
        </Button>
        <ChevronRight
          className="pointer-events-none col-start-2 row-start-1 me-2 icon-xs shrink-0 self-center"
          tone="secondary"
          strokeWidth={1.5}
          aria-hidden
        />
      </div>
    );
  };
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        selected={open}
        aria-label={label}
        aria-expanded={open}
        data-composer-subagents-trigger
        controlHeight={besideDraft ? "auto" : undefined}
        padding={besideDraft ? { inline: "none", block: "xxs" } : undefined}
        className={
          besideDraft
            ? "gap-0! tall-draft:[&_[data-avatar-stack]]:flex-col [&_[data-avatar-stack]>:not(:first-child)]:hidden! tall-draft:[&_[data-avatar-stack]>:not(:first-child)]:inline-flex! tall-draft:[&_[data-avatar-stack]>*]:ms-0 tall-draft:[&_[data-avatar-stack-item]:not(:first-child)]:-mt-2"
            : undefined
        }
        onClick={() => {
          if (sessionId) toggleSubagentDrawer(sessionId);
          else setLocalOpen((value) => !value);
        }}
      >
        <SubagentAvatarStack agents={agents} fallbackHarness={harness} />
        {besideDraft && agents.length > 1 ? (
          <Text
            size="caption"
            tone="inherit"
            className="tall-draft:hidden"
            aria-hidden
            data-composer-agent-remainder
          >
            +{agents.length - 1}
          </Text>
        ) : null}
      </Button>
      {!sessionId && open ? (
        <Text
          as="section"
          tone="inherit"
          aria-label={t("Session subagents")}
          data-activity-dock="history"
          {...surfaceAttributes(
            { radius: "card", variant: "floating", material: "glass" },
            "activity-dock overflow-hidden font-sans",
          )}
        >
          <Divider inset="md" decorative />
          <div className="activity-dock-list flex max-h-[min(26rem,45vh)] flex-col gap-0.5 overflow-x-hidden overflow-y-auto overscroll-none px-1 py-1">
            {standalone.map(renderRow)}
            {phases.map(({ id, phase, agents: phaseAgents }) => (
              <div key={id}>
                <Text size="caption" tone="muted" className="px-2 py-1">
                  {phase ? `${t("Workflow")} · ${phase}` : t("Workflow")}
                </Text>
                {phaseAgents.map(renderRow)}
              </div>
            ))}
          </div>
        </Text>
      ) : null}
    </>
  );
}
