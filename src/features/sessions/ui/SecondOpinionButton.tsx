import { Text } from "../../../shared/ui/Text";
import { Button } from "../../../shared/ui/Button";
import type { ExpandingButtonGroupTriggerProps } from "../../../shared/ui/ButtonGroup";
import { useT } from "../../../shared/i18n";
import {
  ChevronDown,
  MessageMultiple,
  Replace,
  type IconComponent,
} from "../../../shared/ui/icons";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  getHarnessAvailabilitySnapshot,
  hasProbedHarnessAvailability,
  isHarnessAvailable,
  probeHarnessAvailability,
  subscribeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import {
  getPickerVisibilitySnapshot,
  isPickerProviderVisible,
  mergeModelSettings,
  modelEffortSetting,
  preferredModelId,
  subscribePickerVisibility,
} from "../model/models";
import { useModelCatalog } from "../model/modelHooks";
import { secondOpinionTargets } from "../model/secondOpinion";
import { HARNESS_TITLE, type HarnessId, type ModelTarget } from "../model/session";
import { HarnessIcon } from "./HarnessIcon";
import {
  DropdownMenu,
  type DropdownMenuAction,
  type DropdownMenuItem,
} from "../../../shared/ui/DropdownMenu";

type Props = {
  from: HarnessId;
  fromModel?: string;
  fromSettings?: Record<string, string>;
  onPick: (target: ModelTarget) => void;
  icon?: IconComponent;
  title?: string;
  disabledTitle?: string;
  menuLabel?: string;
  includeCurrent?: boolean;
  /**
   * Hide `fromModel` from `from`'s own model list instead of offering it
   * back as a target. Only the plain "Second opinion" button sets this —
   * `BuildTargetButton` still needs to reselect the same model to change
   * its effort, so it leaves this off.
   */
  excludeFromModel?: boolean;
  disabled?: boolean;
  /** Why the caller disabled it; replaces the tooltip while `disabled` is set. */
  disabledReason?: string;
  triggerClassName?: string;
  triggerVariant?: "ghost" | "secondary";
  renderTrigger?: (props: ExpandingButtonGroupTriggerProps) => ReactNode;
};

const SUBMENU_WIDTH = 240;
const SUBMENU_MAX_HEIGHT = 288;

export function HandoffButton({
  from,
  onPick,
  renderTrigger,
}: Pick<Props, "from" | "onPick" | "renderTrigger">) {
  const t = useT();
  return (
    <SecondOpinionButton
      from={from}
      onPick={onPick}
      renderTrigger={renderTrigger}
      icon={Replace}
      title={t("Handoff")}
      disabledTitle={t("Install another provider to hand off")}
      menuLabel={t("Hand this session to another agent")}
    />
  );
}

export function BuildTargetButton({
  from,
  model,
  settings,
  disabled,
  disabledReason,
  onPick,
}: {
  from: HarnessId;
  model?: string;
  settings?: Record<string, string>;
  disabled?: boolean;
  disabledReason?: string;
  onPick: (target: ModelTarget) => void;
}) {
  const t = useT();
  return (
    <SecondOpinionButton
      from={from}
      fromModel={model}
      fromSettings={settings}
      onPick={onPick}
      icon={ChevronDown}
      title={t("Build with another model")}
      disabledTitle={t("No build providers are available")}
      menuLabel={t("Build this plan with another model or provider")}
      includeCurrent
      disabled={disabled}
      disabledReason={disabledReason}
      triggerVariant="secondary"
    />
  );
}

/**
 * The provider > model > effort rows of a model-target picker, shared by the picker button and by
 * menus that hold the picker as a submenu. Availability is probed and catalogs refreshed while
 * `open`. `pick` takes a row id from `items` and returns false for any other id.
 */
export function useModelTargetMenu({
  from,
  fromModel,
  fromSettings,
  includeCurrent = false,
  excludeFromModel = false,
  emptyText,
  idPrefix = "",
  open,
  onPick,
}: {
  /** The turn's harness; without one there is nothing to pick. */
  from: HarnessId | undefined;
  fromModel?: string;
  fromSettings?: Record<string, string>;
  includeCurrent?: boolean;
  excludeFromModel?: boolean;
  /** Shown in place of rows, and the reason the picker is unavailable. */
  emptyText: string;
  /** Keeps row ids apart when one menu holds several pickers. */
  idPrefix?: string;
  open: boolean;
  onPick: (target: ModelTarget) => void;
}) {
  const t = useT();
  const availabilityVersion = useSyncExternalStore(
    subscribeHarnessAvailability,
    getHarnessAvailabilitySnapshot,
    getHarnessAvailabilitySnapshot,
  );
  const visibilityVersion = useSyncExternalStore(
    subscribePickerVisibility,
    getPickerVisibilitySnapshot,
    getPickerVisibilitySnapshot,
  );
  const catalog = useModelCatalog();

  // The first probe finishing flips this once; `emitHarnessAvailability` follows the mark.
  const probed = useSyncExternalStore(
    subscribeHarnessAvailability,
    hasProbedHarnessAvailability,
    hasProbedHarnessAvailability,
  );
  const targets = useMemo(() => {
    void availabilityVersion;
    void visibilityVersion;
    if (!from) return [];
    return secondOpinionTargets(from, {
      installed: isHarnessAvailable,
      visible: isPickerProviderVisible,
      probed,
      includeCurrent,
    });
  }, [from, includeCurrent, probed, availabilityVersion, visibilityVersion]);

  useEffect(() => {
    if (!open) return;
    void probeHarnessAvailability();
  }, [open]);

  useEffect(() => {
    if (!open || targets.length === 0) return;
    void refreshHarnessCatalogs(targets);
  }, [open, targets]);

  // With the current model hidden, a target harness only counts as usable
  // if it still has a model left to offer once that exclusion is applied.
  // A harness whose catalog has not loaded yet (e.g. Codex, which has no
  // built-in fallback list) cannot be confirmed empty, so it gets the
  // benefit of the doubt rather than disabling the button before the menu
  // can even open to trigger `refreshHarnessCatalogs`.
  const hasSelectableModel =
    !excludeFromModel || !fromModel
      ? true
      : targets.some((harness) => {
          if (!catalog.hasLiveCatalog(harness)) return true;
          const list = catalog.modelsFor(harness);
          return harness === from ? list.some((model) => model.id !== fromModel) : list.length > 0;
        });
  const noTargets = targets.length === 0 || !hasSelectableModel;

  const modelsOf = (harness: HarnessId) => {
    const list = catalog.modelsFor(harness);
    // The current model is not a second opinion on itself, so it is not an
    // option once the picker lets the turn's own harness back in.
    return excludeFromModel && harness === from && fromModel
      ? list.filter((model) => model.id !== fromModel)
      : list;
  };
  const SEP = "\u0000";
  const pick = (id: string): boolean => {
    if (!id.startsWith(idPrefix)) return false;
    const [harness, modelId, effortValue] = id.slice(idPrefix.length).split(SEP);
    if (!targets.includes(harness as HarnessId)) return false;
    const model = modelsOf(harness as HarnessId).find((item) => item.id === modelId);
    if (!model) return false;
    const effort = modelEffortSetting(model);
    const modelSettings = mergeModelSettings(model, {
      ...(model.id === fromModel ? fromSettings : undefined),
      ...(effort && effortValue ? { [effort.id]: effortValue } : {}),
    });
    onPick({ harness: model.harness, model: model.id, modelSettings });
    return true;
  };
  const items = (): DropdownMenuItem[] =>
    targets.length === 0
      ? [
          {
            kind: "content" as const,
            id: `${idPrefix}empty`,
            node: (
              <Text as="div" size="caption" tone="secondary" className="px-1.5 py-1">
                {emptyText}
              </Text>
            ),
          },
        ]
      : targets.map((harness): DropdownMenuAction => {
          const list = modelsOf(harness);
          const preferred =
            harness === from && fromModel && !excludeFromModel
              ? fromModel
              : preferredModelId(harness);
          return {
            kind: "item",
            id: `${idPrefix}${harness}`,
            label: HARNESS_TITLE[harness],
            icon: <HarnessIcon harness={harness} size="sm" />,
            disabled: !isHarnessAvailable(harness) && probed,
            submenu: list.length
              ? list.map((model): DropdownMenuAction => {
                  const effort = modelEffortSetting(model);
                  const current = effort
                    ? model.id === fromModel
                      ? (fromSettings?.[effort.id] ?? effort.value)
                      : effort.value
                    : undefined;
                  return {
                    kind: "item",
                    id: idPrefix + [harness, model.id].join(SEP),
                    label: model.name,
                    checked: model.id === preferred,
                    selectionRole: "radio",
                    submenuWidth: SUBMENU_WIDTH,
                    submenuMaxHeight: SUBMENU_MAX_HEIGHT,
                    submenuLabel: t("{p0} effort", { p0: model.name }),
                    submenu: effort?.options.length
                      ? effort.options.map((option): DropdownMenuAction => ({
                          kind: "item",
                          id: idPrefix + [harness, model.id, option.value].join(SEP),
                          label: option.label,
                          checked: option.value === current,
                          selectionRole: "radio",
                        }))
                      : undefined,
                  };
                })
              : undefined,
            submenuLabel: t("{p0} models", { p0: HARNESS_TITLE[harness] }),
            submenuWidth: SUBMENU_WIDTH,
            submenuMaxHeight: SUBMENU_MAX_HEIGHT,
          };
        });

  return { unavailable: noTargets, items, pick };
}

export function SecondOpinionButton({
  from,
  fromModel,
  fromSettings,
  onPick,
  icon: Icon = MessageMultiple,
  title,
  disabledTitle,
  menuLabel,
  includeCurrent = false,
  excludeFromModel = false,
  disabled: disabledByCaller = false,
  disabledReason,
  triggerClassName,
  triggerVariant = "ghost",
  renderTrigger,
}: Props) {
  const t = useT();
  // Callers pass already-translated copy; these English fallbacks are translated here
  // so a caller that omits a prop still gets the active language.
  const titleText = title ?? t("Second opinion");
  const disabledText = disabledTitle ?? t("No different model available for a second opinion");
  const menuLabelText = menuLabel ?? t("Send this turn to another agent");
  const [open, setOpen] = useState(false);
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const menu = useModelTargetMenu({
    from,
    fromModel,
    fromSettings,
    includeCurrent,
    excludeFromModel,
    emptyText: disabledText,
    open,
    onPick,
  });

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("resize", close);
    return () => window.removeEventListener("resize", close);
  }, [open]);

  const disabled = disabledByCaller || menu.unavailable;
  const label = menu.unavailable
    ? disabledText
    : disabledByCaller && disabledReason
      ? disabledReason
      : titleText;

  return (
    <>
      {renderTrigger ? (
        renderTrigger({
          ref: setButton,
          ariaLabel: label,
          disabled,
          "aria-haspopup": "menu",
          "aria-expanded": open,
          onSelect: () => {
            if (!disabled) setOpen((value) => !value);
          },
        })
      ) : (
        <Button
          className={triggerClassName}
          iconOnly
          size="sm"
          label={label}
          variant={triggerVariant}
          ref={setButton}
          type="button"
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          disabledReason={disabled ? label : undefined}
          onClick={() => {
            if (disabled) return;
            setOpen((value) => !value);
          }}
        >
          <Icon className="icon-sm" strokeWidth={1.5} />
        </Button>
      )}
      {open && button ? (
        <DropdownMenu
          anchor={button}
          label={menuLabelText}
          items={menu.items()}
          side="top"
          align="center"
          size="sm"
          onPick={(id) => {
            if (menu.pick(id)) setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
