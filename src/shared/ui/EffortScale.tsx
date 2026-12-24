import { useId, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { useT } from "../i18n";
import { effortHeat, effortStepAt } from "../model/effortHeat";
import { isEffortMode } from "../model/host-contracts/delegation";
import { effortDescription } from "./effortDescription";
import { Brain, CodeBlock, GitBranch, InfinityLoop, Sparkles } from "./icons";
import { RadioGroup } from "./RadioGroup";
import { Switch } from "./Switch";
import { Text } from "./Text";
import styles from "./EffortScale.module.css";

export interface EffortScaleOption {
  value: string;
  label: string;
}

export interface EffortScaleAutomatic {
  /** Automatic is in effect; no level is the saved choice. */
  on: boolean;
  /** Called with `true` when the switch turns on; the caller clears its saved level. Turning the
   *  switch off, or choosing a level, sends that level through `onValueChange` instead. */
  onChange: (on: boolean) => void;
  /** Switch text; defaults to "Automatic". */
  label?: string;
}

/** Pointer travel, in CSS pixels, that turns a press into a drag. */
const DRAG_START = 4;

const MODE_ICONS: Record<string, typeof Sparkles> = {
  ultra: GitBranch,
  persistent: InfinityLoop,
  ultracode: CodeBlock,
  ultrathink: Brain,
};

/**
 * Reasoning levels as one capsule that fills and changes colour as the level rises, lowest first.
 * Press a level or drag along the capsule; the line above names the level under the pointer and
 * says what it is for, and a drag sends one value when it ends. Special modes (Ultra, Persistent,
 * Ultracode, Ultrathink) are separate buttons after the capsule, because they work differently
 * rather than deeper. With `automatic`, an Automatic switch joins the line above: while it is on
 * nothing is chosen (any `inheritedValue` fills the capsule faintly), and choosing a level turns
 * it off by sending that level.
 * Callers supply catalog order and translated labels.
 * @group choice
 * @use Choosing a model effort or subagent effort ceiling, optionally left to Automatic.
 * @avoid Unordered settings or modes: SegmentedControl. Continuous values: Slider.
 */
export function EffortScale({
  options,
  value,
  label,
  disabled,
  describedBy,
  showLabel = true,
  keepFocus,
  inheritedValue,
  defaultValue,
  automatic,
  onValueChange,
}: {
  /** Levels only, lowest first. */
  options: readonly EffortScaleOption[];
  value: string;
  label: string;
  disabled?: boolean;
  describedBy?: string;
  /** Hide the visible label when a surrounding row already names the scale; it stays the accessible name. */
  showLabel?: boolean;
  keepFocus?: boolean;
  /** Level that applies while no level is chosen (Automatic on, or an empty value). */
  inheritedValue?: string;
  /** The model's own level, so its description can say it is the default. */
  defaultValue?: string;
  automatic?: EffortScaleAutomatic;
  onValueChange: (value: string) => void;
}) {
  const t = useT();
  const aboutId = useId();
  const track = useRef<HTMLDivElement>(null);
  const press = useRef<{ id: number; x: number } | null>(null);
  const dragged = useRef(false);
  // The level under a mouse, and the level and exact place under a drag.
  const [hovered, setHovered] = useState<string | undefined>(undefined);
  const [drag, setDrag] = useState<{ step: number; fraction: number } | undefined>(undefined);

  const auto = automatic?.on ?? false;
  const levels = options.filter((option) => !isEffortMode(option.value));
  const modes = options.filter((option) => isEffortMode(option.value));
  const ordered = [...levels, ...modes];
  const chosen = auto ? undefined : ordered.find((option) => option.value === value);
  const inherited = chosen ? undefined : ordered.find((option) => option.value === inheritedValue);
  const dragging = drag ? levels[drag.step] : undefined;
  const filled = dragging ?? chosen ?? inherited;
  const previewed = dragging ?? ordered.find((option) => option.value === hovered);
  const named = previewed ?? filled;
  const step = filled ? levels.indexOf(filled) : -1;
  const previewStep = previewed ? levels.indexOf(previewed) : -1;
  const share = (index: number) => (index + 1) / Math.max(1, levels.length);
  let heat: string | undefined;
  if (filled) heat = step < 0 ? "mode" : String(effortHeat(filled.value, step, levels.length));
  // Leaving Automatic lands on the level that was in effect, else the middle of the scale.
  const scale = levels.length ? levels : ordered;
  const manualStart =
    ordered.find((option) => option.value === inheritedValue)?.value ??
    scale[Math.floor((scale.length - 1) / 2)]?.value;
  const about = (level: string) =>
    [effortDescription(t, level), level === defaultValue ? t("Default") : undefined]
      .filter(Boolean)
      .join(" · ");

  const placeOf = (clientX: number) => {
    const node = track.current;
    const box = node?.getBoundingClientRect();
    if (!node || !box?.width) return { step: 0, fraction: 0 };
    const rtl = getComputedStyle(node).direction === "rtl";
    const along = (rtl ? box.right - clientX : clientX - box.left) / box.width;
    const fraction = Math.min(1, Math.max(0, along));
    return { step: effortStepAt(fraction, levels.length), fraction };
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    dragged.current = false;
    const onLevel = (event.target as Element).closest("[data-effort-level]");
    press.current =
      onLevel && !disabled && event.button === 0 ? { id: event.pointerId, x: event.clientX } : null;
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const started = press.current;
    if (!started || event.buttons === 0) {
      press.current = null;
      const tile = (event.target as Element).closest<HTMLElement>('[role="radio"]');
      setHovered(event.pointerType === "mouse" ? tile?.dataset.effort : undefined);
      return;
    }
    if (event.pointerId !== started.id) return;
    if (!dragged.current) {
      if (Math.abs(event.clientX - started.x) < DRAG_START) return;
      dragged.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    setHovered(undefined);
    setDrag(placeOf(event.clientX));
  };
  const endDrag = (event: PointerEvent<HTMLDivElement>, commit: boolean) => {
    const active = press.current?.id === event.pointerId && dragged.current;
    press.current = null;
    if (!active) return;
    setDrag(undefined);
    const next = levels[placeOf(event.clientX).step];
    if (commit && next && next !== chosen) onValueChange(next.value);
  };

  return (
    <div
      className={styles.scale}
      data-automatic={auto || undefined}
      data-disabled={disabled || undefined}
    >
      {showLabel ? (
        <Text as="div" size="caption" tone="secondary" wrap="anywhere" className={styles.label}>
          {label}
        </Text>
      ) : null}
      <div className={styles.head}>
        <div className={styles.readout} data-effort-readout aria-hidden>
          <Text
            weight="medium"
            tone={chosen || previewed ? "primary" : "secondary"}
            truncate
            className={styles.name}
          >
            {named?.label}
          </Text>
          <Text size="caption" tone="secondary" truncate className={styles.about}>
            {named ? about(named.value) : null}
          </Text>
        </div>
        {automatic ? (
          <Switch
            label={automatic.label ?? t("Automatic")}
            checked={auto}
            disabled={disabled}
            onCheckedChange={(on) => {
              if (on) automatic.onChange(true);
              else if (manualStart !== undefined) onValueChange(manualStart);
            }}
          />
        ) : null}
      </div>
      <div
        role="presentation"
        className={styles.control}
        data-dragging={drag ? "" : undefined}
        style={{ "--effort-modes": modes.length } as CSSProperties}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(event) => endDrag(event, true)}
        onPointerCancel={(event) => endDrag(event, false)}
        onPointerLeave={() => setHovered(undefined)}
        onClickCapture={(event) => {
          // The click that ends a drag would choose the level under the pointer a second time.
          // A click from the keyboard has no press count and always passes.
          if (!dragged.current || event.detail === 0) return;
          dragged.current = false;
          event.stopPropagation();
        }}
      >
        {levels.length ? (
          <div
            ref={track}
            aria-hidden
            className={styles.track}
            data-heat={heat}
            data-inherited={filled && filled === inherited ? "" : undefined}
            style={
              {
                "--effort-fill": drag?.fraction ?? (heat === "mode" ? 1 : share(step)),
                "--effort-target": previewStep < 0 ? 0 : share(previewStep),
              } as CSSProperties
            }
          >
            <div className={styles.target} />
            <div className={styles.fill}>
              <span className={styles.sheen} />
              <span className={styles.grip} />
            </div>
            <div className={styles.stops}>
              {levels.map((option, index) => (
                <span
                  key={option.value}
                  data-under={index < step ? "" : undefined}
                  data-edge={index === step && !drag ? "" : undefined}
                />
              ))}
            </div>
            <Text as="div" size="caption" tone="secondary" className={styles.ends}>
              <span>{t("Faster")}</span>
              <span>{t("Deeper")}</span>
            </Text>
          </div>
        ) : null}
        <RadioGroup
          variant="tiles"
          label={label}
          aria-describedby={describedBy}
          value={chosen?.value ?? ""}
          disabled={disabled}
          keepFocus={keepFocus}
          tileLayout="list"
          className={styles.tiles}
          tile={{ variant: "ghost", motion: "none", tooltipWhen: "overflow" }}
          options={ordered.map((option, index) => {
            const special = index >= levels.length;
            const text = about(option.value);
            const Icon = MODE_ICONS[option.value.toLowerCase()] ?? Sparkles;
            return {
              value: option.value,
              ariaLabel: option.label,
              ariaDescribedBy: text ? `${aboutId}-${index}` : undefined,
              className: special ? styles.mode : styles.level,
              data: {
                "data-effort": option.value,
                "data-effort-level": special ? undefined : "",
                "data-effort-mode": special ? "" : undefined,
                "data-inherited": option === inherited ? "" : undefined,
              },
              content: (
                <>
                  {special ? (
                    <span className={styles.modeFace}>
                      <span className={styles.modeIcon}>
                        <Icon className="icon-md" aria-hidden />
                      </span>
                      <Text size="caption" tone="inherit" truncate className={styles.modeName}>
                        {option.label}
                      </Text>
                    </span>
                  ) : null}
                  <span id={`${aboutId}-${index}`} hidden>
                    {text}
                  </span>
                </>
              ),
            };
          })}
          onValueChange={onValueChange}
        />
      </div>
    </div>
  );
}
