import { createElement } from "react";
import type { t } from "../../shared/i18n";
import type { ExplorerMenuItem } from "../../features/files/ui/ExplorerMenu";
import {
  LayoutGrid,
  PanelBottom,
  PanelLeft,
  PanelTop,
  SlidersHorizontal,
  SplitSquare,
} from "../../shared/ui/icons";
import {
  LAYOUT_PRESETS,
  suggestedPaneCount,
  type LayoutPreset,
} from "../../features/workspace/model/layoutPresets";

const PRESET_ICONS: Record<LayoutPreset, typeof LayoutGrid> = {
  columns: SplitSquare,
  rows: PanelBottom,
  grid: LayoutGrid,
  "main-left": PanelLeft,
  "main-top": PanelTop,
  equalize: SlidersHorizontal,
};

function menuIcon(Icon: typeof LayoutGrid) {
  return createElement(Icon, { className: "icon-sm", strokeWidth: 1.5 });
}

/** `translate` is the caller's `useT()` in render, so the wording follows a language change. */
export function layoutNeedsSplitHint(translate: typeof t): string {
  return translate("Split a pane first (Ctrl+D) or drop a session onto a pane edge");
}

const PRESET_PREFIX = "layout:";

export const SPLIT_RIGHT_ID = "split-right";
export const SPLIT_DOWN_ID = "split-down";

export function layoutPresetMenuId(preset: LayoutPreset): string {
  return `${PRESET_PREFIX}${preset}`;
}

/** The preset a menu id stands for, or null for any other id. */
export function layoutPresetFromMenuId(id: string): LayoutPreset | null {
  if (!id.startsWith(PRESET_PREFIX)) return null;
  const preset = id.slice(PRESET_PREFIX.length);
  return LAYOUT_PRESETS.some((entry) => entry.id === preset) ? (preset as LayoutPreset) : null;
}

export type LayoutMenuOptions = {
  /** Preset the active tab currently matches, if any. */
  current: LayoutPreset | null;
  /** The active tab has two or more panes to arrange. */
  canArrange: boolean;
  /** Include "Split Right" / "Split Down" entries. */
  withSplits?: boolean;
  splitRightShortcut?: string;
  splitDownShortcut?: string;
  /** Show descriptions under the presets (roomy menus only). */
  withDescriptions?: boolean;
};

/**
 * Items of the Layout menu, shared by the title bar and the menu bar. `translate` is the
 * caller's `useT()`, so the menu follows a language change.
 */
export function buildLayoutMenuItems(
  {
    current,
    canArrange,
    withSplits = true,
    splitRightShortcut,
    splitDownShortcut,
    withDescriptions = false,
  }: LayoutMenuOptions,
  translate: typeof t,
): ExplorerMenuItem[] {
  const items: ExplorerMenuItem[] = [];
  if (withSplits) {
    items.push(
      {
        kind: "item",
        id: SPLIT_RIGHT_ID,
        label: translate("Split Right"),
        icon: menuIcon(SplitSquare),
        shortcut: splitRightShortcut,
      },
      {
        kind: "item",
        id: SPLIT_DOWN_ID,
        label: translate("Split Down"),
        icon: menuIcon(PanelBottom),
        shortcut: splitDownShortcut,
      },
      { kind: "sep" },
    );
  }
  for (const preset of LAYOUT_PRESETS) {
    items.push({
      kind: "item",
      id: layoutPresetMenuId(preset.id),
      label: preset.label,
      icon: menuIcon(PRESET_ICONS[preset.id]),
      description: withDescriptions
        ? canArrange
          ? preset.description
          : translate("Create {p0} panes, keeping the current session", {
              p0: suggestedPaneCount(preset.id),
            })
        : undefined,
      checked: canArrange && current === preset.id,
      disabled: !canArrange && preset.id === "equalize",
      title: canArrange
        ? preset.description
        : preset.id === "equalize"
          ? layoutNeedsSplitHint(translate)
          : translate("Create {p0} panes, keeping the current session", {
              p0: suggestedPaneCount(preset.id),
            }),
    });
  }
  return items;
}
