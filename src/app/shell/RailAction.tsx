import { Text } from "../../shared/ui/Text";
import { Badge } from "../../shared/ui/Badge";
import { StatusDot } from "../../shared/ui/StatusDot";
import { useT } from "../../shared/i18n";
import { Button, type ButtonProps } from "../../shared/ui/Button";
import { CountBadge } from "../../shared/ui/CountBadge";
import { useKeybindingShortcut } from "../../features/settings/model/useKeybindingShortcut";
import type { IconComponent } from "../../shared/ui/icons";

type Props = {
  label: string;
  icon: IconComponent;
  onClick?: () => void;
  onOpenContextMenu?: (x: number, y: number) => void;
  active?: boolean;
  badge?: number;
  dot?: boolean;
  shortcut?: string;
  command?: string;
  ariaLabel?: string;
  /** Guide spotlight target name (`data-usage-guide`). */
  guide?: string;
};

export function RailAction({
  label,
  icon: Icon,
  onClick,
  onOpenContextMenu,
  active = false,
  badge,
  dot = false,
  shortcut: fallbackShortcut,
  command,
  ariaLabel,
  guide,
}: Props) {
  const t = useT();
  const currentShortcut = useKeybindingShortcut(command ?? "");
  const shortcut = command ? currentShortcut : fallbackShortcut;
  const hasCount = badge != null && badge > 0;
  const accessibleLabel = ariaLabel ?? (hasCount ? `${label} (${badge})` : label);
  // The Button's own shared tooltip: the name plus the live binding as key caps, right of
  // the rail. No wrapper and no `title=""` workaround.
  const buttonProps: ButtonProps = {
    tooltip: ariaLabel ?? label,
    tooltipWhen: ariaLabel && ariaLabel !== label ? "always" : "overflow",
    shortcut,
    tooltipSide: "right",
    selected: active,
    variant: "item",
    motion: "none",
    type: "button",
    onClick,
    onContextMenu: onOpenContextMenu
      ? (event) => {
          event.preventDefault();
          event.stopPropagation();
          onOpenContextMenu(event.clientX, event.clientY);
        }
      : undefined,
    onKeyDown: onOpenContextMenu
      ? (event) => {
          if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
          event.preventDefault();
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          onOpenContextMenu(rect.left, rect.bottom);
        }
      : undefined,
    disabled: !onClick,
    disabledReason: !onClick ? t("Not available yet.") : undefined,
    "aria-label": accessibleLabel,
    "aria-description": ariaLabel && hasCount ? String(badge) : undefined,
  };
  const icon = <Icon tone={active ? "primary" : "secondary"} strokeWidth={1.75} aria-hidden />;
  return (
    <>
      <Button
        {...buttonProps}
        data-usage-guide={guide}
        className={`relative flex w-full items-center gap-2 ${hasCount ? "@max-[140px]/rail:hidden" : "@max-[140px]/rail:justify-center"}`}
        trailing={
          badge != null || dot || shortcut ? (
            <span className="inline-flex items-center gap-2">
              {hasCount ? (
                <Badge variant="count" size="sm" aria-hidden className="shrink-0">
                  {badge}
                </Badge>
              ) : null}
              {dot ? (
                <StatusDot
                  aria-hidden
                  className="shrink-0 @max-[140px]/rail:absolute @max-[140px]/rail:right-2 @max-[140px]/rail:top-1.5"
                />
              ) : shortcut ? (
                <Text
                  data-tooltip-shortcut=""
                  aria-hidden
                  size="caption"
                  tone="secondary"
                  className="shrink-0 @max-[200px]/rail:hidden"
                >
                  {shortcut}
                </Text>
              ) : null}
            </span>
          ) : undefined
        }
      >
        <Icon
          className="icon-sm shrink-0"
          tone={active ? "primary" : "secondary"}
          strokeWidth={1.75}
        />
        <Text
          size="caption"
          tone="inherit"
          weight="medium"
          leading="tight"
          truncate
          className="min-w-0 flex-1 @max-[140px]/rail:hidden"
        >
          {label}
        </Text>
      </Button>
      {hasCount ? (
        <Button
          {...buttonProps}
          data-usage-guide={guide}
          iconOnly
          label={accessibleLabel}
          tooltipWhen="always"
          badge={<CountBadge count={badge} />}
          className="hidden @max-[140px]/rail:inline-flex"
        >
          {icon}
          {dot ? <StatusDot aria-hidden className="absolute end-2 top-1.5" /> : null}
        </Button>
      ) : null}
    </>
  );
}
