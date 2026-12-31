import { Avatar } from "../../../shared/ui/identity/Avatar";
import { HarnessIcon } from "../../../shared/ui/identity/HarnessIcon";
import { Bot } from "../../../shared/ui/icons";
import type { DockAgent } from "../model/activityDock";
import { modelMaker } from "../model/modelDisplayName";
import type { HarnessId } from "../model/session";

/**
 * Overlapping circular avatars for a session's subagents, each with its model's logo (`SubagentMarks`).
 * Active runs render first in full color; finished/inactive runs render in silent monochrome.
 */
export function SubagentAvatarStack({
  agents,
  fallbackHarness,
  maxVisible = 3,
  extraCount = 0,
}: {
  agents: readonly (Pick<DockAgent, "blockId" | "harness" | "model"> & {
    status: DockAgent["status"] | undefined;
  })[];
  fallbackHarness?: HarnessId;
  /** Cap before showing a `+N` overflow disc (4 items show all 4 so `+1` never wastes a slot). */
  maxVisible?: number;
  /** Additional opaque provider-reported runs without individual rows yet. */
  extraCount?: number;
}) {
  if (agents.length === 0) return null;
  const total = agents.length + Math.max(0, extraCount);
  const visibleLimit =
    total <= maxVisible + 1 ? agents.length : Math.min(agents.length, maxVisible);
  // Running runs first, each group in its given order; only the few shown are collected.
  const running: (typeof agents)[number][] = [];
  const others: (typeof agents)[number][] = [];
  for (const agent of agents) {
    if (running.length === visibleLimit) break;
    if (agent.status === "running") running.push(agent);
    else if (others.length < visibleLimit) others.push(agent);
  }
  const visible = [...running, ...others].slice(0, visibleLimit);
  const overflow = total - visible.length;
  return (
    <span
      // The block margins let a one-line row hold the 24px avatars without growing.
      className="-my-1 inline-flex shrink-0 items-center"
      aria-hidden="true"
      data-avatar-stack=""
      data-avatar-stack-total={total}
    >
      {visible.map((agent, index) => {
        const active = agent.status === "running";
        const provider = agent.harness ?? fallbackHarness;
        const logo = modelMaker(agent.model) ?? provider;
        return (
          <Avatar
            key={agent.blockId}
            shape="circle"
            tone={active ? "neutral" : "muted"}
            data-avatar-stack-item={active ? "active" : "silent"}
            data-subagent-provider={provider}
            className={index > 0 ? "-ms-1.5" : undefined}
          >
            {logo ? (
              <HarnessIcon harness={logo} size="avatar" />
            ) : (
              <Bot aria-hidden className="icon-sm" />
            )}
          </Avatar>
        );
      })}
      {overflow > 0 ? (
        <Avatar
          shape="circle"
          tone="muted"
          fallback={`+${overflow}`}
          data-avatar-stack-overflow=""
          className="-ms-1.5"
        />
      ) : null}
    </span>
  );
}
