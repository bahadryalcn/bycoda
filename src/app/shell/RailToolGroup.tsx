import type { ReactNode } from "react";
import { useT } from "../../shared/i18n";
import { Button } from "../../shared/ui/Button";
import { ButtonGroup, ButtonGroupSelection } from "../../shared/ui/ButtonGroup";
import { StatusDot } from "../../shared/ui/StatusDot";
import "./toolNavigation.css";

export type RailTool = {
  id: string;
  label: string;
  icon: ReactNode;
  active: boolean;
  onSelect?: () => void;
  onIntent?: () => void;
  disabledReason?: string;
  shortcut?: string | null;
  /** Unseen items: a dot on the icon and an extra tooltip line. */
  dot?: string;
  /** Guide spotlight target name (`data-usage-guide`). */
  guide?: string;
  onOpenContextMenu?: (x: number, y: number) => void;
};

/** Joined workspace tool buttons with an optional final overflow action. */
export function RailToolGroup({
  label,
  tools,
  overflow,
}: {
  label: string;
  tools: readonly RailTool[];
  overflow: ReactNode;
}) {
  const t = useT();
  return (
    <ButtonGroup
      aria-label={label}
      surface="navigation"
      selection="plate"
      className="w-full"
      data-rail-tool-group=""
    >
      {tools.map((tool) => (
        <Button
          key={tool.id}
          iconOnly
          label={tool.dot ? `${tool.label}, ${tool.dot}` : tool.label}
          tooltip={tool.label}
          tooltipDetails={tool.dot ? [tool.dot] : undefined}
          shortcut={tool.shortcut}
          variant="ghost"
          size="sm"
          motion="none"
          type="button"
          selected={tool.active}
          aria-current={tool.active ? "page" : undefined}
          disabled={!tool.onSelect}
          disabledReason={
            !tool.onSelect ? (tool.disabledReason ?? t("Not available yet.")) : undefined
          }
          onClick={tool.onSelect}
          onPointerEnter={tool.onIntent}
          onFocus={tool.onIntent}
          data-usage-guide={tool.guide}
          className="min-w-0 flex-1"
          onContextMenu={
            tool.onOpenContextMenu
              ? (event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  tool.onOpenContextMenu?.(event.clientX, event.clientY);
                }
              : undefined
          }
          onKeyDown={
            tool.onOpenContextMenu
              ? (event) => {
                  if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))
                    return;
                  event.preventDefault();
                  event.stopPropagation();
                  const rect = event.currentTarget.getBoundingClientRect();
                  tool.onOpenContextMenu?.(rect.left, rect.bottom);
                }
              : undefined
          }
        >
          {tool.active ? <ButtonGroupSelection /> : null}
          {/* The dot is anchored to the icon, selected or not. */}
          <span className="relative inline-flex">
            {tool.icon}
            {tool.dot ? (
              <StatusDot label={tool.dot} aria-hidden className="absolute -end-0.5 -top-0.5" />
            ) : null}
          </span>
        </Button>
      ))}
      {overflow}
    </ButtonGroup>
  );
}
