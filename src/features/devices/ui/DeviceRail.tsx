import { useState, type ComponentProps, type ReactNode } from "react";
import { formatNumber } from "../../../shared/i18n";
import { t, useLocale } from "../../../shared/i18n/technical";
import { Button } from "../../../shared/ui/Button";
import { DropdownMenu, type DropdownMenuItem } from "../../../shared/ui/DropdownMenu";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import {
  AiIdea,
  AppWindow,
  ArrowLeft,
  CaseSensitive,
  CursorMagicSelection,
  Download,
  Home,
  ImagePlus,
  Keyboard,
  MessageSquarePlus,
  Moon,
  Palette,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Search,
  Smartphone,
  Square,
  Sun,
} from "../../../shared/ui/icons";
import type { DeviceAction, DevicePlatform } from "../types";

type Orientation = Extract<DeviceAction, { type: "rotate" }>["orientation"];
type Appearance = Extract<DeviceAction, { type: "appearance" }>["mode"];
type TextSize = Extract<DeviceAction, { type: "textSize" }>["size"];
type Key = Extract<DeviceAction, { type: "key" }>["key"];
type Menu = "rotate" | "appearance" | "textSize" | "zoom";

/** The settings this panel last applied to the device; the Host does not report them back. */
export type DeviceAppliedSettings = {
  rotate?: Orientation;
  appearance?: Appearance;
  textSize?: TextSize;
};

/** One rail control's state, decided by the panel that owns the operation. */
export type DeviceRailControl = {
  loading?: boolean;
  disabled: boolean;
  disabledReason?: string;
  onClick: (anchor: HTMLElement) => void;
};

export const DEVICE_ZOOM_STEPS = [1, 1.5, 2, 3] as const;

/**
 * The vertical control rail beside the device screen: device picker, navigation, device settings,
 * inspect, mark, capture and view groups. The panel owns every operation, lease and pending state;
 * the rail only places the controls and owns which of its own menus is open.
 */
export function DeviceRail({
  picker,
  platform,
  operation,
  controlUnavailable,
  controlReason,
  applied,
  onAction,
  textInput,
  openApp,
  inspect,
  mark,
  addMarked,
  review,
  capture,
  screenshot,
  live,
  more,
  frame,
  zoom,
  onFrame,
  onZoom,
}: {
  picker: ReactNode;
  platform?: DevicePlatform;
  operation?: string;
  /** Whether a controlling action of this type cannot run now (lease, busy, marking). */
  controlUnavailable: (name: DeviceAction["type"]) => boolean;
  controlReason?: string;
  applied: DeviceAppliedSettings;
  onAction: (action: DeviceAction) => void;
  textInput: DeviceRailControl & { expanded: boolean };
  openApp: DeviceRailControl & { expanded: boolean };
  inspect: DeviceRailControl & { selected: boolean; details: string };
  mark: DeviceRailControl & { pressed: boolean };
  addMarked?: DeviceRailControl;
  /** Sends the shown screen to the chat for review; absent when there is no chat or screen. */
  review?: DeviceRailControl;
  capture: DeviceRailControl;
  screenshot: DeviceRailControl;
  live: DeviceRailControl & { on: boolean };
  more: ReactNode;
  frame: boolean;
  zoom: number;
  onFrame: (on: boolean) => void;
  onZoom: (zoom: number) => void;
}) {
  useLocale();
  const [menu, setMenu] = useState<{ id: Menu; anchor: HTMLElement }>();
  // Back and Recents share one action type; the pending spinner stays on the pressed key.
  const [pressedKey, setPressedKey] = useState<Key>();
  const android = platform === "android";
  const toggleMenu = (id: Menu, anchor: HTMLElement) =>
    setMenu((current) => (current?.id === id ? undefined : { id, anchor }));
  const menuTrigger = (id: Menu) => ({
    "aria-haspopup": "menu" as const,
    "aria-expanded": menu?.id === id,
  });
  const controlButton = (
    name: DeviceAction["type"],
    label: string,
    details: string,
    icon: ReactNode,
    onClick: (anchor: HTMLElement) => void,
    extra: { loading?: boolean; menu?: Menu } = {},
  ) => (
    <Button
      variant="ghost"
      iconOnly
      tooltipSide="left"
      label={label}
      tooltipDetails={[details]}
      loading={extra.loading ?? operation === name}
      disabled={controlUnavailable(name)}
      disabledReason={controlReason}
      {...(extra.menu ? menuTrigger(extra.menu) : {})}
      onClick={(event) => onClick(event.currentTarget)}
    >
      {icon}
    </Button>
  );
  const railButton = (
    control: DeviceRailControl,
    label: string,
    details: string,
    icon: ReactNode,
    props: Partial<ComponentProps<typeof Button>> = {},
  ) => (
    <Button
      variant="ghost"
      iconOnly
      tooltipSide="left"
      label={label}
      tooltipDetails={[details]}
      loading={control.loading}
      disabled={control.disabled}
      disabledReason={control.disabledReason}
      {...props}
      onClick={(event) => control.onClick(event.currentTarget)}
    >
      {icon}
    </Button>
  );
  const choice = <T extends string | number>(
    prefix: Menu,
    value: T,
    label: string,
    current: T | undefined,
    icon?: ReactNode,
  ): DropdownMenuItem => ({
    kind: "item",
    id: `${prefix}:${value}`,
    label,
    icon,
    selectionRole: "radio",
    checked: current === value,
  });
  const menuItems: Record<Menu, DropdownMenuItem[]> = {
    rotate: [
      choice(
        "rotate",
        "portrait",
        t("Portrait"),
        applied.rotate,
        <Smartphone className="icon-sm" strokeWidth={1.5} aria-hidden />,
      ),
      choice(
        "rotate",
        "landscape",
        t("Landscape"),
        applied.rotate,
        <Smartphone className="icon-sm -rotate-90" strokeWidth={1.5} aria-hidden />,
      ),
    ],
    appearance: [
      choice(
        "appearance",
        "light",
        t("Light"),
        applied.appearance,
        <Sun className="icon-sm" strokeWidth={1.5} aria-hidden />,
      ),
      choice(
        "appearance",
        "dark",
        t("Dark"),
        applied.appearance,
        <Moon className="icon-sm" strokeWidth={1.5} aria-hidden />,
      ),
    ],
    textSize: [
      choice("textSize", "small", t("Small"), applied.textSize),
      choice("textSize", "default", t("Default"), applied.textSize),
      choice("textSize", "large", t("Large"), applied.textSize),
      choice("textSize", "extraLarge", t("Extra large"), applied.textSize),
    ],
    zoom: DEVICE_ZOOM_STEPS.map((step) =>
      choice(
        "zoom",
        step,
        step === 1 ? t("Fit to panel") : formatNumber(step, { style: "percent" }),
        zoom,
      ),
    ),
  };
  const menuLabels: Record<Menu, string> = {
    rotate: t("Rotate device"),
    appearance: t("Device appearance"),
    textSize: t("Device text size"),
    zoom: t("Zoom"),
  };
  const pick = (id: string) => {
    setMenu(undefined);
    const [kind, value] = id.split(":") as [Menu, string];
    if (kind === "rotate") onAction({ type: "rotate", orientation: value as Orientation });
    else if (kind === "appearance") onAction({ type: "appearance", mode: value as Appearance });
    else if (kind === "textSize") onAction({ type: "textSize", size: value as TextSize });
    else onZoom(Number(value));
  };
  const pressKey = (key: Key) => {
    setPressedKey(key);
    onAction({ type: "key", key });
  };
  return (
    <ScrollArea
      axis="both"
      scrollbar="hidden"
      {...surfaceAttributes(
        {
          frame: "pane",
          edge: "all",
          radius: "pill",
          variant: "floating",
          elevation: "floating",
        },
        "device-panel-toolbar device-panel-rail",
      )}
      role="toolbar"
      aria-orientation="vertical"
      aria-label={t("Device actions")}
    >
      {picker}
      <div
        {...surfaceAttributes({ separator: "pane-block" }, "device-panel-group")}
        role="group"
        aria-label={t("Navigation")}
      >
        {controlButton(
          "home",
          t("Home"),
          t("Send the device to its home screen."),
          <Home className="icon-sm" aria-hidden />,
          () => onAction({ type: "home" }),
        )}
        {android &&
          controlButton(
            "key",
            t("Back"),
            t("Go back on the device."),
            <ArrowLeft className="icon-sm" aria-hidden />,
            () => pressKey("back"),
            { loading: operation === "key" && pressedKey === "back" },
          )}
        {android &&
          controlButton(
            "key",
            t("Recent apps"),
            t("Show the device's recent apps."),
            <Square className="icon-sm" aria-hidden />,
            () => pressKey("appSwitcher"),
            { loading: operation === "key" && pressedKey === "appSwitcher" },
          )}
        {controlButton(
          "rotate",
          t("Rotate device"),
          t("Turn the device to portrait or landscape."),
          <RotateCcw className="icon-sm" aria-hidden />,
          (anchor) => toggleMenu("rotate", anchor),
          { menu: "rotate" },
        )}
      </div>
      <div
        {...surfaceAttributes({ separator: "pane-block" }, "device-panel-group")}
        role="group"
        aria-label={t("Device")}
      >
        {controlButton(
          "appearance",
          t("Device appearance"),
          t("Switch the device between light and dark."),
          <Palette className="icon-sm" aria-hidden />,
          (anchor) => toggleMenu("appearance", anchor),
          { menu: "appearance" },
        )}
        {controlButton(
          "textSize",
          t("Device text size"),
          t("Change the device's font size."),
          <CaseSensitive className="icon-sm" aria-hidden />,
          (anchor) => toggleMenu("textSize", anchor),
          { menu: "textSize" },
        )}
        {railButton(
          textInput,
          t("Device text input"),
          t("Enter text on the controlled device."),
          <Keyboard className="icon-sm" aria-hidden />,
          { "aria-haspopup": "dialog", "aria-expanded": textInput.expanded },
        )}
        {railButton(
          openApp,
          t("Choose app to open"),
          t("Open an app by name or bundle ID."),
          <AppWindow className="icon-sm" aria-hidden />,
          { "aria-haspopup": "dialog", "aria-expanded": openApp.expanded },
        )}
      </div>
      {railButton(
        inspect,
        t("Inspect device screen"),
        inspect.details,
        <CursorMagicSelection className="icon-sm" aria-hidden />,
        {
          ...surfaceAttributes({ separator: "pane-block" }),
          tone: "info",
          selected: inspect.selected,
        },
      )}
      <div
        {...surfaceAttributes({ separator: "pane-block" }, "device-panel-group")}
        role="group"
        aria-label={t("Mark")}
      >
        {railButton(
          mark,
          t("Mark device screen"),
          t("Pause live view and mark a captured frame."),
          <Pencil className="icon-sm" aria-hidden />,
          { pressed: mark.pressed },
        )}
        {addMarked && (
          <Button
            variant="ghost"
            iconOnly
            tooltipSide="left"
            label={t("Add marked image to draft")}
            loading={addMarked.loading}
            disabled={addMarked.disabled}
            disabledReason={addMarked.disabledReason}
            onClick={(event) => addMarked.onClick(event.currentTarget)}
          >
            <MessageSquarePlus className="icon-sm" aria-hidden />
          </Button>
        )}
        {review && (
          <Button
            variant="ghost"
            iconOnly
            tooltipSide="left"
            label={t("Add screenshot to chat for review")}
            tooltip={t("Add screenshot to chat for review")}
            loading={review.loading}
            disabled={review.disabled}
            disabledReason={review.disabledReason}
            onClick={(event) => review.onClick(event.currentTarget)}
          >
            <AiIdea className="icon-sm" strokeWidth={1.5} aria-hidden />
          </Button>
        )}
      </div>
      <div
        {...surfaceAttributes({ separator: "pane-block" }, "device-panel-group")}
        role="group"
        aria-label={t("View")}
      >
        {railButton(
          capture,
          t("Capture"),
          t("Capture one fresh frame without changing live view."),
          <ImagePlus className="icon-sm" aria-hidden />,
        )}
        {railButton(
          screenshot,
          t("Save screenshot"),
          t("Save the current screen as a PNG file."),
          <Download className="icon-sm" aria-hidden />,
        )}
        {railButton(
          live,
          t("Live view"),
          live.on
            ? t("Pause live updates and keep the current frame.")
            : t("Resume live updates from the device."),
          live.on ? (
            <Pause className="icon-sm" aria-hidden />
          ) : (
            <Play className="icon-sm" aria-hidden />
          ),
          { pressed: live.on },
        )}
        {more}
      </div>
      <div
        {...surfaceAttributes({ separator: "pane-block" }, "device-panel-group")}
        role="group"
        aria-label={t("Layout")}
      >
        <Button
          variant="ghost"
          iconOnly
          tooltipSide="left"
          label={t("Zoom")}
          tooltipDetails={[formatNumber(zoom, { style: "percent" })]}
          {...menuTrigger("zoom")}
          onClick={(event) => toggleMenu("zoom", event.currentTarget)}
        >
          <Search className="icon-sm" aria-hidden />
        </Button>
        <Button
          variant="ghost"
          iconOnly
          tooltipSide="left"
          label={t("Device frame")}
          tooltipDetails={[t("Draw a phone frame around the screen.")]}
          pressed={frame}
          onClick={() => onFrame(!frame)}
        >
          <Smartphone className="icon-sm" aria-hidden />
        </Button>
      </div>
      {menu && (
        <DropdownMenu
          anchor={menu.anchor}
          label={menuLabels[menu.id]}
          side="left"
          align="center"
          items={menuItems[menu.id]}
          onPick={pick}
          onClose={() => setMenu(undefined)}
        />
      )}
    </ScrollArea>
  );
}
