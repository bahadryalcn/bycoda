import { Switch as ArcSwitch, type SwitchProps as ArcSwitchProps } from "./arc/switch/switch";
import type { Ref } from "react";
import { controlPaddingStyle, type ControlPadding } from "./Button";

export type SwitchProps = ArcSwitchProps & {
  ref?: Ref<HTMLButtonElement>;
  /** Blocks changes while a save is pending, with keyboard focus retained. */
  busy?: boolean;
  /** Token padding for the labeled setting row; the track keeps its own geometry. */
  padding?: ControlPadding;
  /** A labeled choice card owns its neutral frame and hover layer; checked state remains on the track. */
  appearance?: "card";
};

/**
 * Compact on/off toggle that applies immediately on change. Domain callbacks and sound belong to the consumer.
 * A switch with visible text uses `label` (`labelPosition="start"` puts the text before the track, `description` adds a secondary line); the text is part of the button. Never wrap a Switch in a raw `<label>`.
 * @group choice
 * @use A setting that takes effect the moment it flips (preferences, enable/disable a feature).
 * @avoid Choice committed with a form Save, or a selection among items: Checkbox. One of several modes: SegmentedControl or RadioGroup.
 * @arc switch
 */
export function Switch({
  className,
  type = "button",
  busy = false,
  onClick,
  onCheckedChange,
  padding,
  appearance,
  style,
  ...props
}: SwitchProps) {
  return (
    <ArcSwitch
      {...props}
      data-choice-appearance={appearance}
      type={type}
      aria-busy={busy || props["aria-busy"]}
      aria-disabled={busy || props["aria-disabled"]}
      onCheckedChange={(checked) => {
        if (!busy) onCheckedChange?.(checked);
      }}
      onClick={(event) => {
        if (busy) event.preventDefault();
        else onClick?.(event);
      }}
      style={{ ...style, ...controlPaddingStyle(props.label ? padding : undefined) }}
      className={["bycoda-arc bycoda-arc-switch", className].filter(Boolean).join(" ")}
    />
  );
}
