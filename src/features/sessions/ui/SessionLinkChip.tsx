import type { ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { Text } from "../../../shared/ui/Text";
import { useSenderSession } from "../hooks/useSenderSession";

/** A chip naming another session; selecting it opens that session, and says why when it is gone. */
export function SessionLinkChip({
  targetId,
  sessionId,
  label,
  icon,
  children,
  className = "",
}: {
  targetId: string;
  /** The session the chip is shown in: the target is looked up on its Host. */
  sessionId: string | undefined;
  label: string;
  icon?: ReactNode;
  /** What is shown instead of the label, in the same words. */
  children?: ReactNode;
  /** Placement only. */
  className?: string;
}) {
  const t = useT();
  const target = useSenderSession(targetId, sessionId);
  // An element child, not a string: that is what lets a long title end in an ellipsis.
  const text = (
    <OverflowTooltip label={label}>
      {children ?? (
        <Text size="inherit" tone="inherit" truncate className="min-w-0">
          {label}
        </Text>
      )}
    </OverflowTooltip>
  );
  return target.open ? (
    <Button
      variant="chip"
      size="sm"
      motion="none"
      className={`max-w-full ${className}`}
      startIcon={icon}
      disabled={target.missing}
      disabledReason={target.missing ? t("This session is no longer available.") : undefined}
      onClick={target.open}
    >
      {text}
    </Button>
  ) : (
    <Text
      as="span"
      size="caption"
      tone="inherit"
      className={`inline-flex max-w-full items-center gap-1.5 font-sans text-(--transcript-ink-faint) ${className}`}
    >
      {icon}
      {text}
    </Text>
  );
}
