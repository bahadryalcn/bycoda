import type { ReactNode } from "react";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Tooltip } from "../../../shared/ui/Tooltip";
import type { DockAgentStatus } from "../model/activityDock";
import type { HarnessId } from "../model/session";
import type { ModelAccountIdentity } from "./ModelAccountIdentity";
import { SubagentMarks } from "./SubagentAnatomy";
import styles from "./SubagentRow.module.css";

/**
 * One delegated run as a card. Cards of a grid row share its tracks: the title (two lines at
 * most) with the card's actions beside it, the provider and model, a failure or retry line and the
 * state line each line up across the row, and its cards are equally tall.
 * The whole card is one button that opens the run in its workspace tab (or sheet). Actions sit
 * above it and keep their own clicks.
 */
export function SubagentCardFace({
  name,
  active,
  failed,
  lifecycle,
  harness,
  model,
  account,
  identity,
  badge,
  details,
  status,
  description,
  openLabel,
  onOpen,
  reason,
  notice,
  actions,
}: {
  /** A role mark before the model, such as the advisor's. */
  badge?: ReactNode;
  /** Accessible name for opening the run in its tab or sheet. */
  openLabel: string;
  onOpen: () => void;
  name: string;
  active: boolean;
  failed: boolean;
  lifecycle: DockAgentStatus;
  harness?: HarnessId;
  /** Model id; names the provider when `harness` is not known. */
  model?: string;
  account?: ModelAccountIdentity;
  /** The provider and account behind the logo; the card's tooltip, since its button covers the logo. */
  identity?: string;
  details: readonly (string | undefined)[];
  /** A `SubagentRunStatus` in its card layout: the state line. */
  status: ReactNode;
  description: string;
  /** A failed run's reason, on the card; every card keeps its track, so they stay aligned. */
  reason?: string;
  /** Retry or a failed stop, under the reason. */
  notice?: ReactNode;
  /** Stop action beside the title. */
  actions?: ReactNode;
}) {
  const detail = details.filter(Boolean).join(" · ");
  const titleText = (
    <Text
      size="body"
      weight="medium"
      tone={active || failed ? "primary" : "secondary"}
      lines={2}
      className="min-w-0 text-start font-sans"
    >
      {name}
    </Text>
  );
  return (
    <div
      {...surfaceAttributes(
        { frame: "card", edge: "all", radius: "card" },
        `${styles.card} font-sans`,
      )}
      data-subagent-card
      data-subagent-lifecycle={lifecycle}
    >
      <Tooltip asChild describe={false} label={identity}>
        <Button
          variant="item"
          type="button"
          controlHeight="fill"
          className={styles.cardAction}
          label={openLabel}
          title=""
          aria-description={description}
          data-subagent-card-action
          onClick={onOpen}
        />
      </Tooltip>
      <span className={styles.cardTitle}>
        {titleText}
        {actions ? <span className={styles.cardActions}>{actions}</span> : null}
      </span>
      <span className={styles.cardModel} data-subagent-identity>
        {badge}
        <SubagentMarks
          className={styles.cardMark}
          harness={harness}
          model={model}
          account={account}
        />
        {detail ? (
          <Text size="caption" tone="muted" truncate className="min-w-0">
            {detail}
          </Text>
        ) : null}
      </span>
      <div className={styles.cardReason} data-subagent-reason>
        {/* A long reason keeps its Details control independently clickable. */}
        {reason ? <InlineError live="off" details={reason} /> : null}
        {notice}
      </div>
      {status}
    </div>
  );
}
