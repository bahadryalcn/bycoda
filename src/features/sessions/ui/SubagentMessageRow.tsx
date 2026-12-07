import type { ReactNode, Ref } from "react";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { ClampText } from "../../../shared/ui/ClampText";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { Bot, Trash2 } from "../../../shared/ui/icons";
import { Text } from "../../../shared/ui/Text";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import type { Block, QueuedMessage } from "../model/session";
import { subagentRelayMessage } from "../model/subagentRelay";

/** The owner's message for a subagent, not for the main agent that was asked to pass it on. */
export function SubagentMessageRow({
  block,
  embedded = false,
}: {
  block: Block;
  /** True inside the reply surface, which owns the gutter: the step icon sits on the prose edge. */
  embedded?: boolean;
}) {
  const t = useT();
  if (block.author?.kind !== "subagent") return null;
  return (
    <div
      data-outline-anchor={block.id}
      data-subagent-message
      className={`min-w-0 font-sans pbs-1 pbe-2 ${embedded ? "-mx-(--ui-space-2)" : "px-4"}`}
    >
      <Disclosure
        variant="step"
        chevron="end"
        tone="secondary"
        summary={
          <span className="flex min-w-0 items-center gap-2">
            <Bot className="icon-sm shrink-0" tone="muted" aria-hidden />
            <Text size="inherit" tone="inherit" truncate className="min-w-0">
              {t("Message for {p0}", { p0: block.author.name })}
            </Text>
          </span>
        }
      >
        <ClampText
          as="div"
          lines={8}
          size="caption"
          tone="secondary"
          {...surfaceAttributes(
            { frame: "pane", edge: "left" },
            "ms-1.5 ps-4 whitespace-pre-wrap [overflow-wrap:anywhere]",
          )}
        >
          {subagentRelayMessage(block.text)}
        </ClampText>
      </Disclosure>
    </div>
  );
}

/** The same message while it waits. The Host wrote the request, so it can only be removed. */
export function QueuedSubagentMessageRow({
  message,
  itemRef,
  disabled,
  disabledReason,
  onRemove,
  review,
}: {
  message: QueuedMessage;
  itemRef: Ref<HTMLDivElement>;
  disabled: boolean;
  disabledReason?: string;
  onRemove: () => void;
  /** The warning and choices of a message that may have been delivered. */
  review?: ReactNode;
}) {
  const t = useT();
  if (message.author?.kind !== "subagent") return null;
  const label = t("Message for {p0}", { p0: message.author.name });
  const text = subagentRelayMessage(message.text);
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
      <OverflowTooltip label={`${label} · ${text}`}>
        <Text as="div" size="inherit" tone="secondary" truncate>
          {label}
          <Text size="inherit" tone="muted">
            {" · "}
            {text}
          </Text>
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
      {review ? <div className="col-span-full pbe-1">{review}</div> : null}
    </Text>
  );
}
