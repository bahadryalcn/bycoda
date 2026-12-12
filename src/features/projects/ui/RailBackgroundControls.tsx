import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { useRef, useState } from "react";
import { Button } from "../../../shared/ui/Button";
import { ColorPickerPopover } from "../../../shared/ui/ColorPickerPopover";
import { Popover } from "../../../shared/ui/Popover";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Slider } from "../../../shared/ui/Slider";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { useT } from "../../../shared/i18n";
import type { RailBackgrounds } from "../../workspace/model/tabGroups";

function ColorSwatchButton({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  disabled: boolean;
  onChange: (hex: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={trigger}
        variant="ghost"
        iconOnly
        label={label}
        disabled={disabled}
        disabledReason={disabled ? t("Not available right now.") : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span
          aria-hidden="true"
          {...surfaceAttributes(
            { frame: "pane", edge: "all", variant: "user-color" },
            "block icon-md rounded-(--ui-radius-control) border-(--ui-pane-border)",
          )}
          style={{ "--surface-user-color": value } as React.CSSProperties}
        />
      </Button>
      {open ? (
        // Rendered inside the appearance popover, so the overlay stack treats it as a child:
        // picking a colour does not dismiss the menu it belongs to.
        <Popover
          anchor={trigger}
          kind="dialog"
          side="right"
          align="start"
          aria-label={label}
          width={232}
          variant="panel"
          onDismiss={() => setOpen(false)}
        >
          <div>
            <ColorPickerPopover value={value} onChange={onChange} />
          </div>
        </Popover>
      ) : null}
    </>
  );
}

export function RailBackgroundControls({
  value,
  color,
  group,
  headerLabel,
  onChange,
}: {
  value: RailBackgrounds;
  color: string;
  group: boolean;
  headerLabel?: string;
  onChange: (value: RailBackgrounds) => void;
}) {
  const t = useT();
  const parts = group ? (["header", "body"] as const) : (["header"] as const);
  return (
    // Same inner edge and caption as the sections above it: no own inline inset, an even
    // divider gap (the parent's gap above, pt-3 below).
    <div {...surfaceAttributes({ frame: "pane", edge: "top" }, "flex flex-col gap-1 pt-3")}>
      <SectionLabel as="div">{t("Background colors")}</SectionLabel>
      <div className="flex flex-col">
        {parts.map((part) => {
          const current = value[part];
          const label =
            part === "body"
              ? t("Expanded contents")
              : (headerLabel ?? (group ? t("Group header") : t("Project row")));
          const opacity = current?.opacity ?? 15;
          const update = (patch: Partial<NonNullable<typeof current>>) =>
            onChange({
              ...value,
              [part]: { color: current?.color ?? color, opacity, ...patch },
            });
          return (
            <div key={part}>
              <div className="flex min-h-7 items-center gap-2">
                <Checkbox
                  checked={!!current}
                  onChange={(event) =>
                    onChange({
                      ...value,
                      [part]: event.target.checked ? { color, opacity: 15 } : undefined,
                    })
                  }
                  label={
                    <Text size="inherit" tone="inherit" truncate>
                      {label}
                    </Text>
                  }
                  size="caption"
                  className="flex min-w-0 flex-1 items-center gap-2"
                />
                <ColorSwatchButton
                  label={`${label}: ${t("Color")}`}
                  value={current?.color ?? color}
                  disabled={!current}
                  onChange={(hex) => update({ color: hex })}
                />
              </div>
              {current ? (
                <Text as="div" size="caption" tone="muted" className="flex items-center gap-2">
                  <span className="shrink-0">{t("Opacity")}</span>
                  <Slider
                    hideLabel
                    label={`${label}: ${t("Opacity")}`}
                    min={0}
                    max={100}
                    value={opacity}
                    onValueChange={(next) => update({ opacity: next })}
                    className="min-w-0 flex-1"
                  />
                  <span className="w-9 shrink-0 text-end tabular-nums">{opacity}%</span>
                </Text>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
