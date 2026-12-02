import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { useRef, useState, useSyncExternalStore } from "react";
import { themePalette } from "../../../../../shared/theme/palette";
import { t, useLocale } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { ColorPickerPopover } from "../../../../../shared/ui/ColorPickerPopover";
import { Popover } from "../../../../../shared/ui/Popover";
import { RadioGroup } from "../../../../../shared/ui/RadioGroup";
import { Text } from "../../../../../shared/ui/Text";
import { WorkingIndicator } from "../../../../../shared/ui/WorkingIndicator";
import { APPEARANCE_CHOICES } from "../../../model/themeRanges";
import {
  WORKING_INDICATOR_DEFAULT,
  WORKING_INDICATOR_STRENGTH_MAX,
  WORKING_INDICATOR_STRENGTH_MIN,
  isWorkingIndicatorStyle,
  loadWorkingIndicator,
  saveWorkingIndicator,
  subscribeWorkingIndicator,
  type WorkingIndicatorColor,
  type WorkingIndicatorStyle,
} from "../../../model/workingIndicator";
import { Group, Row, Segmented, Slider } from "../../../../../shared/ui/settings";
import "./ThemeControls.css";

const snapshot = () => JSON.stringify(loadWorkingIndicator());
const DEFAULT_SNAPSHOT = JSON.stringify(WORKING_INDICATOR_DEFAULT);

/** Working projects share their sample decoration, color and strength with the project rail. */
export function WorkingIndicatorGroup() {
  useLocale();
  const raw = useSyncExternalStore(subscribeWorkingIndicator, snapshot, snapshot);
  const value = JSON.parse(raw) as ReturnType<typeof loadWorkingIndicator>;
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const update = (change: Partial<typeof value>) => saveWorkingIndicator({ ...value, ...change });
  const customColor = value.customColor ?? themePalette.active;
  const styleLabels = {
    pulse: t("Pulse"),
    sweep: t("Sweep"),
    glow: t("Glow"),
    ripple: t("Ripple"),
    beacon: t("Beacon"),
    steady: t("Steady"),
    off: t("Off"),
  } satisfies Record<WorkingIndicatorStyle, string>;
  return (
    <Group
      title={t("Working projects")}
      modified={raw !== DEFAULT_SNAPSHOT}
      resetLabel={t("Reset working projects")}
      onReset={() => saveWorkingIndicator(WORKING_INDICATOR_DEFAULT)}
    >
      <Row
        id="working-indicator-style"
        label={t("Working animation")}
        description={t(
          "Choose how active project rows move. Steady keeps the tint. Off shows only the working status.",
        )}
        stacked
      >
        <RadioGroup
          variant="tiles"
          tileLayout="preview"
          className="w-full"
          tile={{ layout: "stacked" }}
          label={t("Working animation")}
          value={value.style}
          options={APPEARANCE_CHOICES.workingStyle.map((style) => ({
            value: style,
            content: (
              <span className="grid w-full gap-1.5">
                <span
                  aria-hidden="true"
                  data-project-working="true"
                  data-working-preview={style}
                  {...surfaceAttributes(
                    { radius: "row", variant: "inset" },
                    "relative flex h-(--ui-control-height-compact) w-full items-center px-2",
                  )}
                >
                  <WorkingIndicator />
                </span>
                <Text size="secondary">{styleLabels[style]}</Text>
              </span>
            ),
          }))}
          onValueChange={(style) => {
            if (isWorkingIndicatorStyle(style)) update({ style });
          }}
        />
      </Row>
      <Row
        id="working-indicator-color"
        controlWidth="fill"
        label={t("Working color")}
        description={t("Automatic follows the accent color of your theme.")}
      >
        <div ref={anchor} className="state-ladder-source">
          <Segmented<WorkingIndicatorColor>
            label={t("Working color")}
            value={value.color}
            options={[
              { value: "auto", label: t("Automatic") },
              { value: "theme", label: t("Theme") },
              { value: "custom", label: t("Custom") },
            ]}
            onChange={(color) => {
              update({
                color,
                customColor: color === "custom" ? customColor : value.customColor,
              });
              setOpen(color === "custom");
            }}
          />
          {value.color === "custom" && (
            <Button
              variant="secondary"
              size="sm"
              inset="icon"
              aria-label={t("Custom color")}
              onClick={() => setOpen(true)}
            >
              <span
                {...surfaceAttributes(
                  { frame: "pane", edge: "all", radius: "circle", variant: "user-color" },
                  "state-custom-dot",
                )}
                style={{ "--surface-user-color": customColor } as React.CSSProperties}
              />
            </Button>
          )}
          {open && (
            <Popover
              anchor={anchor}
              side="bottom"
              align="end"
              width={248}
              flow="scroll"
              onDismiss={() => setOpen(false)}
            >
              <ColorPickerPopover
                value={customColor}
                onChange={(next) => update({ color: "custom", customColor: next })}
              />
            </Popover>
          )}
        </div>
      </Row>
      <Row id="working-indicator-strength" label={t("Working strength")}>
        <Slider
          label={t("Working strength")}
          value={value.strength}
          display={`${value.strength}%`}
          min={WORKING_INDICATOR_STRENGTH_MIN}
          max={WORKING_INDICATOR_STRENGTH_MAX}
          step={10}
          disabled={value.style === "off"}
          onChange={(strength) => update({ strength })}
        />
      </Row>
    </Group>
  );
}
