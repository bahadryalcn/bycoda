import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { observeResize } from "../lib/observeResize";
import { Select } from "./Select";
import ArcSegmentedControl, {
  type SegmentedControlProps as ArcSegmentedControlProps,
} from "./arc/segmented-control/segmented-control";

export type { Segment } from "./arc/segmented-control/segmented-control";
export type SegmentedControlProps = ArcSegmentedControlProps & { disabled?: boolean };

/**
 * Compact joined buttons for one exclusive choice, with radio semantics and arrow-key navigation.
 * The caller owns the value and search/navigation IDs.
 * @group choice
 * @use Adjust one content area's filter, presentation or immediate setting with two to four short fixed options, optionally with counts. Falls back to Select when the options do not fit.
 * @avoid Longer labels, more than four choices or data-driven options: Select. More than 12 choices or growing lists: SearchableSelect. Navigation between views: Tabs or TabStrip. Named form submission or described choices: RadioGroup.
 * @arc segmented-control
 */
export function SegmentedControl({
  className,
  disabled = false,
  options,
  selectionRole = "radio",
  ...props
}: SegmentedControlProps) {
  const rootClassName = ["bycoda-arc bycoda-arc-segmented", className].filter(Boolean).join(" ");
  const choices = disabled ? options.map((option) => ({ ...option, disabled: true })) : options;
  if (props.compact)
    return (
      <ArcSegmentedControl
        {...props}
        options={choices}
        selectionRole={selectionRole}
        className={rootClassName}
      />
    );
  return (
    <FittingSegments
      {...props}
      disabled={disabled}
      options={choices}
      selectionRole={selectionRole}
      className={rootClassName}
    />
  );
}

function FittingSegments({ className, disabled, ...props }: SegmentedControlProps) {
  const { label, optionIdPrefix, options, value, onValueChange } = props;
  const t = useT();
  const [useSelect, setUseSelect] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const warned = useRef(false);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- restores DOM focus when a pane resize replaces the control
  useLayoutEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    const next = useSelect
      ? trigger.current
      : probe.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]');
    next?.focus({ preventScroll: true });
  }, [useSelect]);

  const measure = useEffectEvent(() => {
    const container = root.current;
    const tray = probe.current?.firstElementChild as HTMLElement | null;
    const track = tray?.firstElementChild as HTMLElement | null;
    if (!container || !tray || !track) return;
    const available = container.clientWidth;
    if (!available) return;
    const borders = tray.offsetWidth - tray.clientWidth;
    const natural = track.scrollWidth + borders;
    const next = useSelect ? available < natural + 8 : natural > available;
    if (next === useSelect) return;
    if (
      import.meta.env.DEV &&
      next &&
      !warned.current &&
      options.some((option) => option.accessory != null)
    ) {
      warned.current = true;
      console.warn("SegmentedControl accessories are hidden in its Select fallback.", label);
    }
    const active = container.ownerDocument.activeElement;
    const listId = trigger.current?.getAttribute("aria-controls");
    restoreFocus.current =
      container.contains(active) ||
      Boolean(listId && container.ownerDocument.getElementById(listId)?.contains(active));
    setUseSelect(next);
  });

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reads committed DOM widths before paint and subscribes to subsequent resizes
  useLayoutEffect(() => {
    const container = root.current;
    const track = probe.current?.firstElementChild?.firstElementChild;
    if (!container || !track) return;
    measure();
    const stopContainer = observeResize(container, () => measure());
    const stopTrack = observeResize(track, () => measure());
    return () => {
      stopContainer();
      stopTrack();
    };
  }, [useSelect]);

  return (
    <div
      ref={root}
      className={`inline-grid min-w-0 max-w-full grid-cols-[minmax(0,max-content)] overflow-clip ${className ?? ""}`}
    >
      <div
        ref={probe}
        className={`col-start-1 row-start-1 ${useSelect ? "invisible h-0 min-w-0 overflow-clip pe-[8px]" : ""}`}
        inert={useSelect}
        aria-hidden={useSelect || undefined}
      >
        <ArcSegmentedControl {...props} className="w-max max-w-none" />
      </div>
      {useSelect ? (
        <div className="col-start-1 row-start-1 min-w-0 max-w-full">
          <Select
            ref={trigger}
            id={optionIdPrefix}
            hideLabel
            label={label ?? t("Options")}
            disabled={disabled || options.every((option) => option.disabled)}
            controlWidth="fill"
            fieldSize={props.size}
            options={options.map(
              ({ value, label, icon, disabled, tooltip, count, countLabel }) => ({
                value,
                label: count == null ? label : `${label} (${countLabel ?? count})`,
                icon,
                disabled,
                disabledReason: tooltip,
              }),
            )}
            value={value}
            onValueChange={onValueChange}
          />
        </div>
      ) : null}
    </div>
  );
}
