import type { ComponentProps, CSSProperties } from "react";
import { Button } from "./Button";
import { CountBadge } from "./CountBadge";
import { Bell, BellOff } from "./icons";

type Props = Pick<
  ComponentProps<typeof Button>,
  "ref" | "onClick" | "aria-expanded" | "aria-controls"
> & {
  label: string;
  count: number;
  countId: string;
  tone: "warning" | "accent";
  muted?: boolean;
  /** `sm` matches the workspace footer rhythm; `md` matches the sidebar Settings icon. */
  iconSize?: "sm" | "md";
};

/**
 * Notification trigger with a count at the bell's upper corner.
 * @group actions
 * @use Open the notification center and show its waiting or unread count.
 * @avoid Ordinary icon actions: Button. Static row counts: Badge.
 */
export function NotificationBell({
  label,
  count,
  countId,
  tone,
  muted,
  iconSize = "md",
  ...buttonProps
}: Props) {
  const Icon = muted ? BellOff : Bell;
  return (
    <Button
      {...buttonProps}
      iconOnly
      label={label}
      aria-describedby={count > 0 ? countId : undefined}
      variant="ghost"
      motion="none"
      style={{ "--button-icon-size": `var(--ui-icon-${iconSize})` } as CSSProperties}
      badge={
        count > 0 ? <CountBadge count={count} tone={tone} data-notification-badge="" /> : undefined
      }
    >
      <Icon aria-hidden />
      {count > 0 ? (
        <span id={countId} data-notification-count="" className="sr-only">
          {count}
        </span>
      ) : null}
    </Button>
  );
}
