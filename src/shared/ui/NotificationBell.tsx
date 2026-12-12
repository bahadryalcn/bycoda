import type { ComponentProps } from "react";
import { Button } from "./Button";
import { Bell, BellOff } from "./icons";
import { StatusDot } from "./StatusDot";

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
 * Notification trigger with an unread dot at the bell's upper-right corner.
 * @group actions
 * @use Open the notification center and signal waiting or unread items with a quiet dot.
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
  const iconClass = iconSize === "sm" ? "icon-sm" : "icon-md";
  return (
    <Button
      {...buttonProps}
      iconOnly
      size="sm"
      label={label}
      aria-describedby={count > 0 ? countId : undefined}
      variant="ghost"
      motion="none"
      iconSize={iconSize}
    >
      <span className="relative inline-flex">
        <Icon className={iconClass} strokeWidth={1.5} aria-hidden />
        {count > 0 ? (
          <StatusDot
            tone={tone}
            aria-hidden
            data-notification-badge=""
            className="absolute -end-0.5 -top-0.5"
          />
        ) : null}
      </span>
      {count > 0 ? (
        <span id={countId} data-notification-count="" className="sr-only">
          {count}
        </span>
      ) : null}
    </Button>
  );
}
