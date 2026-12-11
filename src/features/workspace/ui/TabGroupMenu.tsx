import { errorText } from "../../../shared/lib/errors";
import { InfoTooltip } from "../../../shared/ui/InfoPopover";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { Text } from "../../../shared/ui/Text";
import { Alert } from "../../../shared/ui/Alert";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { TextField } from "../../../shared/ui/TextField";
import { Button } from "../../../shared/ui/Button";
import { StatusDot } from "../../../shared/ui/StatusDot";
import { t, useLocale } from "../../../shared/i18n";
import {
  AppWindow,
  ImagePlus,
  Pencil,
  RefreshCw,
  SquarePlus,
  Trash2,
  Ungroup,
  X,
  type IconComponent,
} from "../../../shared/ui/icons";
import { useRef, useState, type ReactNode } from "react";
import { normalizeHex } from "../../../shared/lib/colorUtils";
import { projectKey } from "../../../shared/lib/paths";
import { clearProjectLogo, pickAndSetProjectLogo } from "../../projects/model/projectLogos";
import { TAB_GROUP_COLORS } from "../model/tabGroups";
import { ColorPickerPopover, ColorSwatchRow } from "../../../shared/ui/ColorPickerPopover";
import {
  DropdownMenu,
  type DropdownMenuAction,
  type DropdownMenuItem,
} from "../../../shared/ui/DropdownMenu";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { ProjectLogoIcon } from "../../projects/ui/ProjectLogoIcon";
import { cycleProjectMonogramVariant, ProjectMascot } from "../../projects/public/ProjectMascot";
import { RailBackgroundControls } from "../../projects/ui/RailBackgroundControls";
import type { RailBackgrounds } from "../model/tabGroups";
import { MOD } from "../../../platform/tauri/platform";
import type { ContextMenuItem } from "../../../shared/ui/ContextMenu";

export type TabGroupMenuAction =
  | "new-tab"
  | "new-window"
  | "close-group"
  | "ungroup"
  | "delete-group";

export type TabGroupMenuExtraItem = {
  id: string;
  label: string;
  description?: string;
  /** Current value shown muted at the row end, on the label's line (a tag such as Work). */
  value?: string;
  icon: IconComponent;
  /** A status dot on the icon's corner; `label` names it for assistive tech. */
  badge?: { tone: "success" | "warning" | "danger"; label: string };
  danger?: boolean;
  sepBefore?: boolean;
  disabled?: boolean;
  submenu?: ContextMenuItem[];
};

type Props = {
  x: number;
  y: number;
  groupId: string;
  label: string;
  colorIndex: number | null;
  customColor: string | null;
  currentColor: string;
  logoPath: string | null;
  /** Original project directory for the logo picker. */
  logoProject?: string | null;
  /** @deprecated Legacy mascot pick prop kept optional for call-site compatibility. */
  mascotName?: string | null;
  /** Name seed for the automatic monogram preview. */
  mascotProject: string;
  onRename: (groupId: string, label: string) => void;
  /** Why a changed name cannot be saved, or null. A rejected name is not saved and keeps the menu open. */
  validateName?: (name: string) => string | null;
  onColorChange: (groupId: string, colorIndex: number | null) => void;
  onCustomColorChange: (groupId: string, color: string) => void;
  /** @deprecated Legacy mascot callback kept optional for call-site compatibility. */
  onMascotChange?: (groupId: string, name: string | null) => void;
  onLogoChange: () => void;
  onPick: (action: TabGroupMenuAction) => void;
  onClose: () => void;
  ariaLabel?: string;
  /** When false, only name / logo / color controls are shown. */
  showActions?: boolean;
  /** Active state action shown before the name and appearance controls. */
  leadingAction?: Pick<TabGroupMenuExtraItem, "id" | "label" | "description" | "icon">;
  extraItems?: TabGroupMenuExtraItem[];
  /** Return false to keep the menu open after validation or persistence errors. */
  onExtraPick?: (id: string) => void | boolean;
  footer?: ReactNode;
  /** Name field caption and accessible name; "Group name" unless the menu is for a project. */
  nameLabel?: string;
  /** Read-only line under the name, such as the project's Git changes. */
  info?: ReactNode;
  railBackgrounds?: RailBackgrounds;
  onRailBackgroundChange?: (value: RailBackgrounds) => void;
  groupBackground?: boolean;
  compactAppearance?: boolean;
  /** Project appearance actions share the compact appearance flyout. */
  appearanceItems?: Pick<TabGroupMenuExtraItem, "id" | "label" | "icon" | "disabled" | "danger">[];
};

const APPEARANCE_WIDTH = 296;

type MenuItem = {
  id: string;
  label: string;
  shortcut?: string;
  danger?: boolean;
  icon: IconComponent;
};

const ITEMS: MenuItem[] = [
  {
    id: "new-tab",
    get label() {
      return t("New tab in group");
    },
    shortcut: `${MOD}T`,
    icon: SquarePlus,
  },
  {
    id: "new-window",
    get label() {
      return t("Move group to new window");
    },
    icon: AppWindow,
  },
  {
    id: "close-group",
    get label() {
      return t("Close group");
    },
    shortcut: `${MOD}W`,
    icon: X,
  },
  {
    id: "ungroup",
    get label() {
      return t("Ungroup");
    },
    icon: Ungroup,
  },
  {
    id: "delete-group",
    get label() {
      return t("Delete group");
    },
    danger: true,
    icon: Trash2,
  },
];

export function TabGroupMenu({
  x,
  y,
  groupId,
  label,
  colorIndex,
  customColor,
  currentColor,
  logoPath,
  logoProject,
  mascotProject,
  onRename,
  validateName,
  onColorChange,
  onCustomColorChange,
  onLogoChange,
  onPick,
  onClose,
  ariaLabel = "Tab group actions",
  showActions = true,
  leadingAction,
  extraItems,
  onExtraPick,
  footer,
  nameLabel,
  info,
  railBackgrounds,
  onRailBackgroundChange,
  groupBackground = false,
  compactAppearance = false,
  appearanceItems,
}: Props) {
  useLocale();
  const pickExtra = (id: string) => {
    if (onExtraPick?.(id) !== false) onClose();
  };
  const nameCaption = nameLabel ?? t("Group name");
  const [name, setName] = useState(label);
  const [customPickerOpen, setCustomPickerOpen] = useState(false);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [logoBusy, setLogoBusy] = useState<false | "pick" | "remove">(false);
  const logoOperation = useRef(false);

  const trimmedName = name.trim();
  const nameProblem =
    validateName && trimmedName !== label.trim() ? validateName(trimmedName) : null;

  const commitName = () => {
    if (nameProblem) return false;
    onRename(groupId, trimmedName);
    return true;
  };

  // One inner edge for every appearance section: the panel flyout's inset, or the row column
  // (surface + content + px-1) when the form sits in a submenu beside rows.
  const appearanceBody = (
    <>
      {logoProject ? (
        <div className="flex items-center gap-2">
          <Button
            iconOnly
            label={logoPath ? t("Change project logo") : t("Add project logo")}
            variant="ghost"
            motion="none"
            type="button"
            loading={logoBusy === "pick"}
            disabled={Boolean(logoBusy)}
            disabledReason={t("Wait for the current operation to finish")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (logoOperation.current) return;
              logoOperation.current = true;
              setLogoBusy("pick");
              setLogoError(null);
              void (async () => {
                try {
                  const path = await pickAndSetProjectLogo(logoProject);
                  if (path) {
                    onLogoChange();
                    onClose();
                  }
                } catch (error) {
                  setLogoError(errorText(error));
                } finally {
                  logoOperation.current = false;
                  setLogoBusy(false);
                }
              })();
            }}
            className="grid shrink-0 place-items-center"
          >
            <ProjectLogoIcon
              path={logoPath}
              className="size-5"
              imageClassName="size-5"
              fallback={ImagePlus}
              fallbackStrokeWidth={1.75}
            />
          </Button>
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <Text as="p" size="caption" tone="muted">
              {t("Logo")}
            </Text>
            <InfoTooltip>
              {logoPath
                ? t("Shown in tabs and composer")
                : t("Optional. Replaces the folder icon.")}
            </InfoTooltip>
          </div>
          {logoPath ? (
            <Button
              iconOnly
              label={t("Remove project logo")}
              variant="ghost"
              motion="none"
              type="button"
              loading={logoBusy === "remove"}
              disabled={Boolean(logoBusy)}
              disabledReason={t("Wait for the current operation to finish")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (logoOperation.current) return;
                logoOperation.current = true;
                setLogoBusy("remove");
                setLogoError(null);
                void clearProjectLogo(projectKey(logoProject))
                  .then(onLogoChange, (error) => {
                    setLogoError(errorText(error));
                  })
                  .finally(() => {
                    logoOperation.current = false;
                    setLogoBusy(false);
                  });
              }}
              className="grid shrink-0 place-items-center"
            >
              <Trash2 className="icon-sm" strokeWidth={1.5} />
            </Button>
          ) : null}
        </div>
      ) : null}
      {logoError ? (
        <ErrorNotice
          variant="banner"
          title={t("Could not update the project logo.")}
          detail={logoError}
        />
      ) : null}

      <div className="flex items-center gap-2" data-project-icon-preview="">
        <ProjectMascot
          project={name.trim() || mascotProject || label}
          color={
            customColor ??
            (colorIndex != null && colorIndex >= 0 && colorIndex < TAB_GROUP_COLORS.length
              ? TAB_GROUP_COLORS[colorIndex]
              : undefined)
          }
          className="size-6 shrink-0"
        />
        <Text truncate as="p" size="caption" tone="secondary" className="min-w-0 flex-1">
          {t("Project icon")}
        </Text>
        <Button
          variant="ghost"
          size="xs"
          motion="none"
          type="button"
          onClick={() => cycleProjectMonogramVariant(name.trim() || mascotProject || label)}
        >
          <RefreshCw className="icon-xs shrink-0" strokeWidth={1.5} aria-hidden="true" />
          {t("Change")}
        </Button>
      </div>

      <div className="flex flex-col gap-1" data-appearance-color="">
        <SectionLabel as="div">{t("Color")}</SectionLabel>
        {/* Compact 2×5 grid; the negative start margin puts the first dot (not its hit area) on the edge. */}
        <ColorSwatchRow
          className="-ms-[calc((var(--ui-control-height-sm)-var(--ui-icon-sm))/2)] grid w-max grid-cols-5 justify-items-center gap-x-1.5 gap-y-1 px-0"
          colors={TAB_GROUP_COLORS}
          colorIndex={colorIndex}
          customColor={customColor}
          customPickerOpen={customPickerOpen}
          onPickIndex={(index) => {
            setCustomPickerOpen(false);
            onColorChange(groupId, index === 0 ? null : index);
          }}
          onToggleCustom={() => setCustomPickerOpen((open) => !open)}
        />
      </div>

      {customPickerOpen ? (
        <ColorPickerPopover
          value={customColor ?? normalizeHex(currentColor)}
          onChange={(color) => onCustomColorChange(groupId, color)}
        />
      ) : null}

      {railBackgrounds && onRailBackgroundChange ? (
        <RailBackgroundControls
          value={railBackgrounds}
          color={normalizeHex(currentColor)}
          group={groupBackground}
          onChange={onRailBackgroundChange}
        />
      ) : null}
    </>
  );
  const appearance = (inset: boolean) => (
    <div className={`flex flex-col gap-3 ${inset ? "px-1 py-1" : ""}`} data-appearance-form="">
      {appearanceBody}
    </div>
  );

  const action = (
    item: Pick<
      TabGroupMenuExtraItem,
      "id" | "label" | "icon" | "description" | "value" | "danger" | "disabled" | "badge"
    >,
    extra: Partial<DropdownMenuAction> = {},
  ): DropdownMenuAction => {
    const Icon = item.icon;
    return {
      kind: "item",
      id: item.id,
      label: item.label,
      description: item.description,
      value: item.value,
      danger: item.danger,
      disabled: item.disabled || Boolean(logoBusy),
      icon: item.badge ? (
        <span className="relative grid shrink-0 place-items-center">
          <Icon className="icon-sm" strokeWidth={1.5} />
          <StatusDot
            label={item.badge.label}
            tone={item.badge.tone}
            className="absolute -right-0.5 -bottom-0.5"
          />
        </span>
      ) : (
        <Icon className="icon-sm" strokeWidth={1.5} />
      ),
      ...extra,
    };
  };
  const SEP: DropdownMenuItem = { kind: "sep" };
  const appearanceForm: DropdownMenuItem = {
    kind: "content",
    id: "appearance-form",
    node: appearance(true),
  };
  const appearanceActions = appearanceItems?.length
    ? [SEP, ...appearanceItems.map((item) => action(item))]
    : [];
  const items: DropdownMenuItem[] = [
    ...(leadingAction ? [action(leadingAction), SEP] : []),
    {
      kind: "content",
      id: "name",
      // px-1 puts the field on the row column: its edges meet the row icons and chevrons.
      node: (
        <div className="flex flex-col gap-1 px-1 pb-1">
          <TextField
            fieldClassName="min-w-0 flex-1"
            label={nameCaption}
            startAdornment={<Pencil className="icon-sm" strokeWidth={1.5} />}
            value={name}
            disabled={Boolean(logoBusy)}
            onChange={(e) => setName(e.target.value)}
            // A typed name is saved when the field loses focus, so clicking away never loses it.
            onBlur={() => void commitName()}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || isImeComposition(e.nativeEvent)) return;
              e.preventDefault();
              if (commitName()) onClose();
            }}
            aria-label={nameCaption}
            aria-invalid={nameProblem ? true : undefined}
          />
          {nameProblem ? <Alert tone="danger">{nameProblem}</Alert> : null}
        </div>
      ),
    },
    ...(info ? [{ kind: "content", id: "info", node: info } as const] : []),
    ...(compactAppearance
      ? [
          action(
            { id: "appearance", label: t("Appearance"), icon: ImagePlus },
            appearanceActions.length
              ? { submenu: [appearanceForm, ...appearanceActions], submenuWidth: APPEARANCE_WIDTH }
              : { panel: appearance(false), submenuWidth: APPEARANCE_WIDTH },
          ),
        ]
      : [appearanceForm, ...appearanceActions]),
    ...(showActions
      ? [
          SEP,
          ...ITEMS.slice(0, 2).map((item) => action(item, { shortcut: item.shortcut })),
          SEP,
          ...ITEMS.slice(2, 4).map((item) => action(item, { shortcut: item.shortcut })),
          SEP,
          ...ITEMS.slice(4).map((item) => action(item, { shortcut: item.shortcut })),
        ]
      : []),
    ...(extraItems?.length
      ? [
          SEP,
          ...extraItems.flatMap((item): DropdownMenuItem[] => [
            ...(item.sepBefore ? [SEP] : []),
            action(item, item.submenu ? { submenu: item.submenu } : {}),
          ]),
        ]
      : []),
    ...(footer ? [{ kind: "content", id: "footer", node: footer } as const] : []),
  ];
  const standard = new Set(ITEMS.map((item) => item.id));
  return (
    <DropdownMenu
      anchor={{ x, y }}
      side="right"
      align="start"
      gap={0}
      size="md"
      label={ariaLabel}
      items={items}
      // Standard actions are closed by the caller; extras close unless onExtraPick vetoes.
      closeOnSelect={false}
      onPick={(id) => {
        if (!logoBusy) {
          if (standard.has(id)) onPick(id as TabGroupMenuAction);
          else pickExtra(id);
        }
      }}
      onClose={logoBusy ? () => {} : onClose}
    />
  );
}
