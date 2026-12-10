import { useEffect, useRef, useState } from "react";
import { Button } from "../../../../../shared/ui/Button";
import { ColorPickerPopover } from "../../../../../shared/ui/ColorPickerPopover";
import { Popover } from "../../../../../shared/ui/Popover";
import { Segmented } from "../../../../../shared/ui/settings";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";

export type ColorSourceOption<T extends string> = { value: T; label: string };

export type ColorSourceControlProps<T extends string> = {
  /** Accessible name of the source choice. */
  label: string;
  value: T;
  options: ColorSourceOption<T>[];
  onChange: (next: T) => void;
  /** The option that shows the custom colour swatch and picker. Default `"custom"`. */
  customValue?: T;
  /** The stored custom colour the picker edits. */
  customColor: string;
  /** The colour the swatch shows when it differs from the stored one (a contrast-guarded ink). */
  displayColor?: string;
  /** Accessible name of the swatch button that opens the picker. */
  customLabel: string;
  /** Stores a custom colour. With `onCustomColorPreview`, called once when the picker closes. */
  onCustomColorChange: (hex: string) => void;
  /** Shows a colour while the picker is open without storing it. */
  onCustomColorPreview?: (hex: string) => void;
  /** Blocks the source choice; the swatch still opens the picker, read-only, to show the colour. */
  disabled?: boolean;
};

/**
 * A colour source row control: a segmented source choice and, while the custom source is chosen,
 * a swatch that opens the shared colour picker. Choosing the custom source opens the picker.
 */
export function ColorSourceControl<T extends string>({
  label,
  value,
  options,
  onChange,
  customValue = "custom" as T,
  customColor,
  displayColor,
  customLabel,
  onCustomColorChange,
  onCustomColorPreview,
  disabled = false,
}: ColorSourceControlProps<T>) {
  const anchor = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  // The previewed colour and the store callback it waits for, written by the picker handler.
  const pending = useRef<{ hex: string; store: (hex: string) => void } | null>(null);
  const commit = () => {
    const held = pending.current;
    pending.current = null;
    setDraft(null);
    if (held) onCustomColorChange(held.hex);
  };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- stores a previewed colour held until unmount, so closing the page with the picker open never drops it
  useEffect(
    () => () => {
      const held = pending.current;
      pending.current = null;
      if (held) held.store(held.hex);
    },
    [],
  );
  const custom = value === customValue;
  return (
    <div
      ref={anchor}
      className="flex min-inline-0 flex-wrap items-center justify-end gap-(--space-2)"
    >
      <Segmented<T>
        label={label}
        value={value}
        options={options}
        disabled={disabled}
        onChange={(next) => {
          if (next !== customValue) commit();
          onChange(next);
          setOpen(next === customValue);
        }}
      />
      {custom ? (
        <Button
          variant="secondary"
          size="sm"
          inset="icon"
          aria-label={customLabel}
          onClick={() => setOpen(true)}
        >
          <span
            {...surfaceAttributes(
              { frame: "pane", edge: "all", radius: "circle", variant: "user-color" },
              "block inline-3.5 block-3.5",
            )}
            style={
              {
                "--surface-user-color": displayColor ?? draft ?? customColor,
              } as React.CSSProperties
            }
          />
        </Button>
      ) : null}
      {open && custom ? (
        <Popover
          anchor={anchor}
          side="bottom"
          align="end"
          width={248}
          flow="scroll"
          onDismiss={() => {
            setOpen(false);
            commit();
          }}
        >
          <ColorPickerPopover
            value={customColor}
            readOnly={disabled}
            onChange={(hex) => {
              if (!onCustomColorPreview) {
                onCustomColorChange(hex);
                return;
              }
              pending.current = { hex, store: onCustomColorChange };
              setDraft(hex);
              onCustomColorPreview(hex);
            }}
          />
        </Popover>
      ) : null}
    </div>
  );
}
