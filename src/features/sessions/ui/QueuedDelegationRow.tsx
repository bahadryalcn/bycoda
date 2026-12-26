import type { Ref } from "react";
import { useT } from "../../../shared/i18n";
import { Bot, Trash2 } from "../../../shared/ui/icons";
import { Button } from "../../../shared/ui/Button";
import { Text } from "../../../shared/ui/Text";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { delegationNoticeSections, isSessionNotice } from "../model/delegationNotice";
import type { QueuedMessage } from "../model/session";

/**
 * A subagent result whose delivery needs the owner (see `queueProblemRows`). The Host wrote it,
 * not the owner, so it has no reorder handle and no edit; it can only be removed. A result that
 * is merely waiting is never listed.
 */
export function QueuedDelegationRow({
  message,
  itemRef,
  problem,
  disabled,
  disabledReason,
  onRemove,
}: {
  message: QueuedMessage;
  itemRef: Ref<HTMLDivElement>;
  /**
   * `unconfirmed`: the Host cannot say whether it was delivered. `rejected`: it was not accepted.
   * `held`: it is first in a held queue, whose header names the reason.
   */
  problem: "unconfirmed" | "rejected" | "held";
  disabled: boolean;
  /** Shown while `disabled`, naming why the result cannot be removed. */
  disabledReason?: string;
  onRemove: () => void;
}) {
  const t = useT();
  if (message.author?.kind !== "delegation") return null;
  const sections = delegationNoticeSections(message.text, message.author);
  const titles = [...new Set(sections.map((section) => section.title).filter(Boolean))].join(", ");
  // A started session is not a subagent. The queue header names the problem.
  const session = isSessionNotice(message);
  const label = session
    ? t("Result from {p0}", { p0: titles })
    : problem === "unconfirmed"
      ? t("Subagent result delivery is not confirmed")
      : problem === "rejected"
        ? t("Subagent result could not be delivered")
        : t("Subagent result");
  const names = session ? "" : titles;
  return (
    <Text
      ref={itemRef}
      as="div"
      size="caption"
      tone="inherit"
      data-queue-notice={message.id}
      className="grid min-h-7 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 ps-1"
    >
      <Bot className="icon-sm shrink-0" aria-hidden />
      <OverflowTooltip label={names ? `${label}, ${names}` : label}>
        <Text as="div" size="inherit" tone="secondary" truncate>
          {label}
          {names ? (
            <Text size="inherit" tone="muted">
              {" "}
              {names}
            </Text>
          ) : null}
        </Text>
      </OverflowTooltip>
      <Button
        variant="ghost"
        iconOnly
        label={t("Remove queued message")}
        disabled={disabled}
        disabledReason={disabledReason}
        onClick={onRemove}
      >
        <Trash2 className="icon-sm" />
      </Button>
    </Text>
  );
}
