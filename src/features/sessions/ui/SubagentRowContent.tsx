import type { ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { actionContentAttributes } from "../../../shared/ui/ActionHost";
import { Badge } from "../../../shared/ui/Badge";
import { motionAttributes } from "../../../shared/ui/Motion";
import { Text } from "../../../shared/ui/Text";
import { WorkingIndicator } from "../../../shared/ui/WorkingIndicator";
import type { HarnessId } from "../model/session";
import type { ModelAccountIdentity } from "./ModelAccountIdentity";
import { SubagentMarks } from "./SubagentAnatomy";
import styles from "./SubagentRow.module.css";

/** Marks a delegated run that is the conversation's advisor, not a subagent doing work. */
export function AdvisorBadge() {
  const t = useT();
  return (
    <Badge size="xs" appearance="subtle" tone="accent" className="shrink-0" data-subagent-advisor>
      {t("Advisor")}
    </Badge>
  );
}

/**
 * The identity of one delegated run, in the transcript and in the activity dock. The dock leads
 * with the provider's avatar; a transcript list leads with the run's state and keeps the logo
 * beside the model name, in a column of its own or under the run's name when the list is narrow.
 * The name and detail give room back, so a run named with its whole brief keeps its state visible.
 */
export function SubagentRowContent({
  harness,
  model,
  account,
  name,
  active,
  failed,
  handle,
  badge,
  subtitle,
  details,
  status,
  layout,
}: {
  /** A role mark beside the name, such as the advisor's. */
  badge?: ReactNode;
  harness?: HarnessId;
  /** Model id; names the provider when `harness` is not known. */
  model?: string;
  account?: ModelAccountIdentity;
  name: string;
  active: boolean;
  failed: boolean;
  /** A Crew member's handle, beside the name. */
  handle?: string;
  /** The task, leading the detail line. */
  subtitle?: string;
  details: readonly (string | undefined)[];
  status?: ReactNode;
  /** `dock` leaves the actions to its host row. `list` puts the state, bar and counts in columns. */
  layout: "dock" | "list";
}) {
  const detail = details.filter(Boolean).join(" · ");
  const nameClass = "min-w-0 text-start font-sans";
  const list = layout === "list";
  const marks = (
    <SubagentMarks
      size={list ? "row" : "avatar"}
      className={styles.mark}
      harness={harness}
      model={model}
      account={account}
    />
  );
  return (
    <span className={styles.content} data-layout={layout}>
      {list ? null : marks}
      <span className={styles.identity} data-subagent-identity>
        <span className={styles.titleLine} data-subagent-title>
          {active ? (
            <WorkingIndicator
              glyph={false}
              className={nameClass}
              truncate
              text={{ size: "body", weight: "medium" }}
            >
              {name}
            </WorkingIndicator>
          ) : (
            <Text
              size="body"
              weight="medium"
              truncate
              tone={failed ? (list ? "primary" : "danger") : "secondary"}
              {...motionAttributes({ transition: "colors", duration: "standard" })}
              {...actionContentAttributes(
                { phase: "always", interactionTone: failed ? undefined : "neutral" },
                nameClass,
              )}
            >
              {name}
            </Text>
          )}
          {badge}
          {handle ? (
            <Text size="caption" tone="muted" truncate className="min-w-0 shrink-[8]">
              @{handle}
            </Text>
          ) : null}
        </span>
        {list || subtitle || detail ? (
          <span className={styles.meta}>
            {list ? marks : null}
            {subtitle ? (
              <Text size="caption" tone="muted" truncate className="max-w-[55%] shrink-0">
                {subtitle}
                {detail ? " ·" : ""}
              </Text>
            ) : null}
            {detail ? (
              <Text size="caption" tone="muted" truncate className="min-w-0 flex-1">
                {detail}
              </Text>
            ) : null}
          </span>
        ) : null}
      </span>
      {status}
    </span>
  );
}
