import type { ReactNode } from "react";
import type { ContextMenuItem } from "../../../shared/ui/ContextMenu";
import { formatShortcutLabel, usePlatform } from "../../../shared/ui/shortcut";

type Platform = ReturnType<typeof usePlatform>;

export function createEditorContextMenuItem(platform: Platform) {
  return (
    id: string,
    label: string,
    disabled = false,
    shortcut?: string,
    icon?: ReactNode,
  ): ContextMenuItem => ({
    kind: "item",
    id,
    label,
    disabled,
    shortcut: shortcut ? formatShortcutLabel(shortcut, platform).text : undefined,
    icon,
  });
}
