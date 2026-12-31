import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { ColorPickerPopover } from "../../../../../shared/ui/ColorPickerPopover";
import { Popover } from "../../../../../shared/ui/Popover";
import { SegmentedControl } from "../../../../../shared/ui/SegmentedControl";
import { workspaceBackgroundImage } from "../../../../../shared/theme/workspaceBackground";
import {
  WORKSPACE_BACKGROUND_PRESETS,
  type WorkspaceBackground,
} from "../../../model/workspaceBackground";
import { backgroundGradientChange } from "../../../model/backgroundGradient";
import { Row, Slider } from "../../../../../shared/ui/settings";
import { BackgroundGenerator } from "./BackgroundGenerator";
import { generatorSession } from "./themeGeneratorSession";
import styles from "./GradientStrip.module.css";

/** Names of the built-in gradient presets, one literal per preset id. */
function presetNames(): Record<string, string> {
  return {
    aurora: t("Aurora"),
    ocean: t("Ocean"),
    dusk: t("Dusk"),
    forest: t("Forest"),
    ember: t("Ember"),
    rose: t("Rose"),
  };
}

function ColorStop({
  index,
  color,
  onChange,
}: {
  index: number;
  color: string;
  onChange: (color: string) => void;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const label = t("Color {p0}", { p0: index + 1 });
  const hex = color.toUpperCase();
  return (
    <div ref={anchor}>
      <Button
        variant="chip"
        aria-label={label}
        aria-description={hex}
        aria-expanded={open}
        startIcon={
          <span
            {...surfaceAttributes(
              { frame: "content-strong", radius: "circle", variant: "user-color" },
              styles.stopDot,
            )}
            style={{ "--surface-user-color": color } as React.CSSProperties}
            aria-hidden
          />
        }
        onClick={() => setOpen(!open)}
      >
        {hex}
      </Button>
      {open && (
        <Popover
          anchor={anchor}
          side="bottom"
          align="end"
          width={248}
          flow="scroll"
          onDismiss={() => setOpen(false)}
          variant="compact"
        >
          <ColorPickerPopover value={color} onChange={onChange} />
        </Popover>
      )}
    </div>
  );
}

export function GradientStrip({
  value,
  onChange,
}: {
  value: WorkspaceBackground;
  onChange: (change: Partial<WorkspaceBackground>) => void;
}) {
  const pending = useRef<Partial<WorkspaceBackground>>({});
  const frame = useRef<number | null>(null);
  const latestChange = useRef(onChange);
  useLayoutEffect(() => {
    latestChange.current = onChange;
  });
  const update = (change: Partial<WorkspaceBackground>) => {
    pending.current = { ...pending.current, ...change };
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const next = pending.current;
      pending.current = {};
      latestChange.current(next);
    });
  };
  const edit = (change: Partial<WorkspaceBackground>) => {
    generatorSession.invalidateImageIntent();
    // Editing a layer that is off turns it on, as picking a preset does; otherwise nothing shows.
    update(value.enabled ? change : { enabled: true, ...change });
  };
  useEffect(
    () => () => {
      if (frame.current !== null) {
        cancelAnimationFrame(frame.current);
        latestChange.current(pending.current);
      }
    },
    [],
  );
  const presetLabels = presetNames();
  const angleLocked = value.style !== "linear";
  return (
    <div className={styles.editor}>
      <div
        {...surfaceAttributes({ radius: "card", frame: "pane", edge: "all" }, styles.gradient)}
        style={{ "--gradient-image": workspaceBackgroundImage(value) } as React.CSSProperties}
        aria-hidden
      />
      <div className={styles.stops}>
        {(value.style === "solid" ? value.colors.slice(0, 1) : value.colors).map((color, index) => (
          <ColorStop
            key={index}
            index={index}
            color={color}
            onChange={(next) => {
              const colors: [string, string, string] = [...value.colors];
              colors[index] = next;
              edit({ colors });
            }}
          />
        ))}
      </div>
      <div className={styles.controlRow}>
        <SegmentedControl
          label={t("Gradient type")}
          value={value.style}
          options={[
            { value: "linear", label: t("Linear") },
            { value: "radial", label: t("Radial") },
            { value: "solid", label: t("Solid") },
          ]}
          onValueChange={(style) => edit({ style: style as WorkspaceBackground["style"] })}
        />
        {angleLocked ? null : (
          <Slider
            label={t("Gradient angle")}
            value={value.angle}
            display={`${value.angle}°`}
            min={0}
            max={360}
            onChange={(angle) => edit({ angle })}
          />
        )}
      </div>
      <div className={styles.presetRow}>
        <div className={styles.presets} aria-label={t("Background preset")}>
          {WORKSPACE_BACKGROUND_PRESETS.map((preset) => (
            <Button
              key={preset.id}
              variant="secondary"
              size="sm"
              shape="pill"
              startIcon={
                <span
                  {...surfaceAttributes({ radius: "circle", frame: "pane" }, styles.presetDot)}
                  style={
                    {
                      "--gradient-image": `linear-gradient(135deg, ${preset.value.colors[0]}, ${preset.value.colors[1]})`,
                    } as React.CSSProperties
                  }
                  aria-hidden
                />
              }
              onClick={() => {
                const { style, colors, angle, strength } = preset.value;
                edit({ style, colors, angle, strength });
              }}
            >
              {presetLabels[preset.id] ?? preset.label}
            </Button>
          ))}
        </div>
      </div>
      <BackgroundGenerator
        onGenerated={(suggestion) => update(backgroundGradientChange(suggestion))}
      />
      <Row label={t("Strength")} info={t("How strongly the color shows through.")}>
        <Slider
          label={t("Background strength")}
          value={value.strength}
          display={`${value.strength}%`}
          min={0}
          max={100}
          onChange={(strength) => edit({ strength })}
        />
      </Row>
    </div>
  );
}
