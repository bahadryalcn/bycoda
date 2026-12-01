import type { Block } from "../model/session";
import { useT } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { Spinner } from "../../../shared/ui/Spinner";
import { Text } from "../../../shared/ui/Text";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { isAppRequestId } from "../../../shared/lib/id/appRequestId";

/**
 * The row under a message that is not settled. A message being sent only says so, and one in doubt
 * gives the reason and can go back to the composer. The owner's saved draft is shown here only
 * while the composer does not hold it; it is edited and sent there. A draft that someone else
 * wrote is sent here, because in the composer its text would look like the owner's.
 */
export function UserDraftFooter({
  block,
  delivery,
  deliveryLabel,
  deliveryDescription,
  deliveryActive,
  heldActionTitle,
  onEditDraft,
  onRemoveDraft,
  onSendDraft,
}: {
  block: Block;
  delivery: Block["followUpDelivery"];
  deliveryLabel?: string;
  deliveryDescription?: string;
  deliveryActive: boolean;
  heldActionTitle?: string;
  onEditDraft?: (block: Block) => boolean | void;
  onRemoveDraft?: (block: Block) => boolean | void;
  onSendDraft?: (block: Block) => boolean | void;
}) {
  const t = useT();
  const heldReason = deliveryActive
    ? (heldActionTitle ?? t("Wait for the current action to finish."))
    : undefined;
  const tone = delivery === "uncertain" ? "warning" : "neutral";
  const proposed = !delivery && (!!block.agentText || isAppRequestId(block.id));
  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      <Tooltip label={deliveryDescription} asChild>
        <span role={delivery ? "status" : undefined}>
          <Badge
            size="sm"
            appearance="subtle"
            tone={tone}
            icon={delivery === "pending" ? <Spinner size="xs" /> : undefined}
          >
            {deliveryLabel}
          </Badge>
        </span>
      </Tooltip>
      <span className="flex items-center gap-1">
        {delivery !== "pending" && !proposed && onEditDraft ? (
          <Button
            motion="none"
            variant="ghost"
            size="sm"
            type="button"
            disabled={deliveryActive}
            disabledReason={heldReason}
            onClick={() => onEditDraft(block)}
          >
            {t("Put in message box")}
          </Button>
        ) : null}
        {!delivery && onRemoveDraft ? (
          <Button
            motion="none"
            variant="ghost"
            size="sm"
            type="button"
            onClick={() => onRemoveDraft(block)}
          >
            {t("Remove draft")}
          </Button>
        ) : null}
        {proposed && onSendDraft ? (
          <Button
            motion="none"
            variant="secondary"
            size="sm"
            type="button"
            onClick={() => onSendDraft(block)}
          >
            {t("Send draft")}
          </Button>
        ) : null}
      </span>
      {delivery === "uncertain" ? (
        <Text as="span" size="caption" tone="secondary" className="basis-full text-end font-sans">
          {deliveryDescription}
        </Text>
      ) : null}
    </div>
  );
}
