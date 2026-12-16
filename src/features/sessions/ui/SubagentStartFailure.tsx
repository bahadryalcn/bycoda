import { useT } from "../../../shared/i18n";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { Text } from "../../../shared/ui/Text";
import { delegatedChildIdOf } from "../model/delegatedBlockId";
import { modelNameBesideIcon } from "../model/modelDisplayName";
import type { Block } from "../model/session";
import { subagentReport } from "../model/transcriptActivity";
import styles from "./SubagentRow.module.css";

type FailureGroup = {
  reason: string;
  blocks: Block[];
};

/** Asks that never started, grouped by reason in first-seen order so identical errors never repeat. */
function groupFailures(blocks: readonly Block[]): FailureGroup[] {
  const groups = new Map<string, FailureGroup>();
  for (const block of blocks) {
    const reason = subagentReport(block) ?? "";
    const group = groups.get(reason);
    if (group) group.blocks.push(block);
    else groups.set(reason, { reason, blocks: [block] });
  }
  return [...groups.values()];
}

function taskLabel(block: Block, t: ReturnType<typeof useT>): string {
  const name = block.agentRun?.name?.trim();
  if (!name || name === "Subagent") return t("Subagent");
  if (name === "Advisor") return t("Advisor");
  return name;
}

/**
 * Delegated asks the Host refused before any child session existed. Nothing ran, so there is
 * no card, status or trail: one line per reason says how many asks could not start and why,
 * and a grouped failure expands to list each affected task.
 */
export function SubagentStartFailures({
  blocks,
  embedded = false,
}: {
  blocks: readonly Block[];
  embedded?: boolean;
}) {
  const t = useT();
  // Only a later, named Host child in this group confirms a retry started.
  const started = new Set<string>();
  const history: Block[] = [];
  const unresolved: Block[] = [];
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    const name = block.agentRun?.name?.trim();
    if (block.agentRun?.unstarted) {
      if (name && started.has(name)) history.push(block);
      else unresolved.push(block);
    } else if (
      delegatedChildIdOf(block.id) &&
      block.agentRun?.role !== "advisor" &&
      name &&
      name !== "Advisor" &&
      name !== "Subagent"
    ) {
      started.add(name);
    }
  }
  return (
    <div className={`flex min-w-0 flex-col gap-1 ${embedded ? "" : "px-4"}`}>
      {history.length ? (
        <Disclosure
          variant="step"
          chevron="end"
          className={styles.summary}
          data-subagent-start-history
          summary={t("History")}
          count={history.length}
        >
          <ul className={styles.summaryBody}>
            {history.reverse().map((block) => (
              <li key={block.id}>
                <Text as="span" size="caption" tone="secondary">
                  {taskLabel(block, t)}: {subagentReport(block)}
                </Text>
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
      {groupFailures(unresolved.reverse()).map(({ reason, blocks: groupBlocks }) => {
        const count = groupBlocks.length;
        const allAdvisors = groupBlocks.every((block) => block.agentRun?.name === "Advisor");
        const summary = allAdvisors
          ? count > 1
            ? t("{p0} advisors could not start", { p0: count })
            : t("Advisor could not start")
          : count > 1
            ? t("{p0} subagents could not start", { p0: count })
            : t("Subagent could not start");
        const notice = (
          <ErrorNotice
            variant="inline"
            live="off"
            data-subagent-start-failure
            detail={reason ? `${summary}: ${reason}` : summary}
          />
        );
        if (count === 1) return <div key={reason}>{notice}</div>;
        return (
          <Disclosure
            key={reason}
            variant="step"
            chevron="end"
            className={styles.summary}
            data-subagent-start-failure-group
            summary={notice}
          >
            <ul className={`${styles.summaryBody} flex min-w-0 flex-col gap-0.5 py-1`}>
              {groupBlocks.map((block) => {
                const model = block.agentRun?.model
                  ? modelNameBesideIcon(block.agentRun.model)
                  : undefined;
                return (
                  <li
                    key={block.id}
                    data-subagent-start-failure-item
                    className="flex min-w-0 items-baseline gap-2 ps-5"
                  >
                    <Text as="span" size="caption" tone="secondary" truncate className="min-w-0">
                      {taskLabel(block, t)}
                    </Text>
                    {model ? (
                      <Text as="span" size="caption" tone="muted" truncate className="shrink-0">
                        {model}
                      </Text>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </Disclosure>
        );
      })}
    </div>
  );
}
