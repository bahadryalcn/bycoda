import { useFormat } from "../../../shared/i18n";
import type { HTMLAttributes, SVGAttributes } from "react";
import { Badge } from "../../../shared/ui/Badge";
import { CircleAlert } from "../../../shared/ui/icons";
import { Text } from "../../../shared/ui/Text";

export type ModelAccountIdentity = {
  accountNumber?: number;
  accountColor?: string;
  accountLabel?: string;
};

export function ModelAccountNumber({
  account,
  compact = false,
  className,
}: {
  account?: ModelAccountIdentity;
  /** Small enough to stand beside or on the corner of a provider logo; see ProviderMark. */
  compact?: boolean;
  className?: string;
}) {
  const { formatNumber } = useFormat();
  if (account?.accountNumber === undefined) return null;
  return (
    <Badge
      size="xs"
      leading="none"
      identityColor={account.accountColor}
      className={
        compact
          ? `min-h-0 h-3.5 min-w-3.5 justify-center px-0.5 scale-90 tabular-nums ${className ?? ""}`.trim()
          : className
      }
      data-model-account-number
      aria-hidden
    >
      {formatNumber(account.accountNumber)}
    </Badge>
  );
}

/** Compact circular exclamation indicator for exhausted model/agent states (always warning tone). */
export function LimitAlertIcon({
  size = "sm",
  className,
  ...rest
}: {
  size?: "xs" | "sm";
  className?: string;
} & Omit<SVGAttributes<SVGSVGElement>, "className" | "color">) {
  return (
    <CircleAlert
      {...rest}
      tone="warning"
      size={size === "xs" ? 11 : undefined}
      className={
        size === "xs"
          ? `shrink-0 ${className ?? ""}`.trim()
          : `icon-xs shrink-0 ${className ?? ""}`.trim()
      }
      aria-hidden
    />
  );
}

/**
 * The account a model runs on, as everywhere a model is listed: its number badge, then its label
 * as plain text. The caller sets the type size and tone around it.
 */
export function ModelAccountLabel({
  account,
  className,
  ...rest
}: {
  account: ModelAccountIdentity & { accountLabel: string };
  className?: string;
} & Omit<HTMLAttributes<HTMLSpanElement>, "className" | "children">) {
  return (
    <span {...rest} className={`inline-flex min-w-0 items-center gap-1 ${className ?? ""}`.trim()}>
      <ModelAccountNumber account={account} />
      <Text size="inherit" tone="inherit" truncate className="min-w-0">
        {account.accountLabel}
      </Text>
    </span>
  );
}
