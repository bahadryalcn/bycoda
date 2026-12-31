import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { useState, useSyncExternalStore } from "react";
import { themePalette } from "../../../../../shared/theme/palette";
import { t, useLocale } from "../../../../../shared/i18n";
import { RadioGroup } from "../../../../../shared/ui/RadioGroup";
import { Select } from "../../../../../shared/ui/Select";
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
import {
  WORKING_MASCOT_DEFAULT,
  loadWorkingMascot,
  saveWorkingMascot,
  subscribeWorkingMascot,
  type WorkingMascot,
} from "../../../model/settings";
import { Group, Row, Slider, Toggle } from "../../../../../shared/ui/settings";
import { ColorSourceControl } from "./ColorSourceControl";
import "./CrewStageCard.css";

type AnimatedStyle = Exclude<WorkingIndicatorStyle, "off">;

const snapshot = () => JSON.stringify(loadWorkingIndicator());
const DEFAULT_SNAPSHOT = JSON.stringify(WORKING_INDICATOR_DEFAULT);
const ANIMATED_STYLES = APPEARANCE_CHOICES.workingStyle.filter(
  (style): style is AnimatedStyle => style !== "off",
);
const FALLBACK_STYLE: AnimatedStyle = "pulse";

/** The animation the switch turns back on: the stored one, or the one in use before it was turned off. */
function restoredWorkingStyle(
  current: WorkingIndicatorStyle,
  remembered: AnimatedStyle | null,
): AnimatedStyle {
  return current !== "off" ? current : (remembered ?? FALLBACK_STYLE);
}

/** Working projects share their sample decoration, color and strength with the project rail. */
export function WorkingIndicatorGroup() {
  useLocale();
  const raw = useSyncExternalStore(subscribeWorkingIndicator, snapshot, snapshot);
  const value = JSON.parse(raw) as ReturnType<typeof loadWorkingIndicator>;
  const mascot = useSyncExternalStore(subscribeWorkingMascot, loadWorkingMascot, loadWorkingMascot);
  // The animation in use when the switch went off, so turning it back on restores it this session.
  const [remembered, setRemembered] = useState<AnimatedStyle | null>(null);
  const update = (change: Partial<typeof value>) => saveWorkingIndicator({ ...value, ...change });
  const customColor = value.customColor ?? themePalette.active;
  const animated = value.style !== "off";
  const styleLabels = {
    pulse: t("Pulse"),
    sweep: t("Sweep"),
    glow: t("Glow"),
    ripple: t("Ripple"),
    beacon: t("Beacon"),
    steady: t("Steady"),
  } satisfies Record<AnimatedStyle, string>;
  return (
    <Group
      title={t("Working projects")}
      modified={raw !== DEFAULT_SNAPSHOT || mascot !== WORKING_MASCOT_DEFAULT}
      resetLabel={t("Reset working projects")}
      onReset={() => {
        saveWorkingIndicator(WORKING_INDICATOR_DEFAULT);
        saveWorkingMascot(WORKING_MASCOT_DEFAULT);
      }}
    >
      <Row
        id="working-animation-enabled"
        label={t("Working animation")}
        info={t(
          "Highlight active project rows in the sidebar with the style below. Off shows only the working status.",
        )}
      >
        <Toggle
          label={t("Working animation")}
          on={animated}
          onChange={(on) => {
            if (on) {
              update({ style: restoredWorkingStyle(value.style, remembered) });
              return;
            }
            if (value.style !== "off") setRemembered(value.style);
            update({ style: "off" });
          }}
        />
      </Row>
      <Row id="working-indicator-style" label={t("Animation style")} stacked dependsOn={animated}>
        <RadioGroup
          variant="tiles"
          tileLayout="preview"
          className="working-animation-tiles w-full"
          tile={{ layout: "stacked" }}
          label={t("Animation style")}
          value={restoredWorkingStyle(value.style, remembered)}
          disabled={!animated}
          options={ANIMATED_STYLES.map((style) => ({
            value: style,
            content: (
              <span className="grid w-full gap-1.5">
                <span
                  aria-hidden="true"
                  data-project-working="true"
                  data-working-preview={style}
                  {...surfaceAttributes(
                    { radius: "row", variant: "inset", frame: "pane" },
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
        info={t("Automatic follows the accent color of your theme.")}
        dependsOn={animated}
      >
        <ColorSourceControl<WorkingIndicatorColor>
          label={t("Working color")}
          value={value.color}
          disabled={!animated}
          options={[
            { value: "auto", label: t("Automatic") },
            { value: "theme", label: t("Theme") },
            { value: "custom", label: t("Custom") },
          ]}
          onChange={(color) =>
            update({
              color,
              customColor: color === "custom" ? customColor : value.customColor,
            })
          }
          customColor={customColor}
          customLabel={t("Custom color")}
          onCustomColorChange={(next) => update({ color: "custom", customColor: next })}
        />
      </Row>
      <Row id="working-indicator-strength" label={t("Working strength")} dependsOn={animated}>
        <Slider
          label={t("Working strength")}
          value={value.strength}
          display={`${value.strength}%`}
          min={WORKING_INDICATOR_STRENGTH_MIN}
          max={WORKING_INDICATOR_STRENGTH_MAX}
          step={10}
          disabled={!animated}
          onChange={(strength) => update({ strength })}
        />
      </Row>
      <Row
        id="working-mascot"
        controlWidth="fill"
        label={t("Working mascot")}
        info={t(
          "Walking character in the active session bar. Follow agent crew uses the crew theme when Agent crew is on, or Classic crew when it is off.",
        )}
      >
        <Select
          hideLabel
          label={t("Working mascot")}
          value={mascot}
          options={[
            { value: "follow-crew", label: t("Follow agent crew") },
            { value: "off", label: t("Off") },
            { value: "classic", label: t("Classic crew") },
            { value: "star-wars", label: t("Star Wars") },
            { value: "lotr", label: t("The Lord of the Rings") },
            { value: "matrix", label: t("The Matrix") },
          ]}
          onValueChange={(next) => saveWorkingMascot(next as WorkingMascot)}
        />
      </Row>
    </Group>
  );
}
