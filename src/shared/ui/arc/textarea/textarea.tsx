"use client";
import {
  forwardRef,
  useCallback,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from "react";
import type { CSSProperties, TextareaHTMLAttributes, ReactNode } from "react";
import { FieldMessage } from "../lib/field-message";
import { FieldDescription, FieldLabelRow } from "../lib/field-description";
import { fieldDescribedBy, fieldMessageIds } from "../lib/field-ids";
import { FieldControl } from "../../Field";
import styles from "./textarea.module.css";
export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label: string;
  description?: string;
  /** Render the description as a visible subline. Default: behind the info (i) affordance; use it only for scope or consequence. */
  descriptionVisible?: boolean;
  error?: string;
  fieldClassName?: string;
  /** `form` (default) is comfortable; `compact` is the toolbar/inline composition. */
  fieldVariant?: "form" | "compact";
  /** Keep `label` as the accessible name only (editor-like fields with their own visible context). */
  hideLabel?: boolean;
  endAdornment?: ReactNode;
  startAdornment?: ReactNode;
  /** `bare` draws no frame, for an editor that fills its own panel (pair with `fill`). */
  appearance?: "default" | "quiet" | "bare";
  /** Take the parent's height (a flex or grid item) and scroll inside instead of sizing to rows. */
  fill?: boolean;
  /** Box density: `md` (default) is the form box; `sm` is the tighter inline/editor box. */
  fieldSize?: "sm" | "md";
  /** Smallest height in text lines. Replaces the fixed minimum box height. */
  minRows?: number;
  /** Tallest height in text lines; the field scrolls beyond it. */
  maxRows?: number;
  /** Disable manual resizing in a bounded editor; fill and autosize already disable it. */
  resize?: "vertical" | "none";
  /** Grow and shrink with the content between `minRows` and `maxRows`; the manual resize handle is removed. */
  autosize?: boolean;
  /** Code, paths, JSON and logs: the shared monospace face. */
  monospace?: boolean;
}

/** What the last full fit measured, so typing at the end can skip the next one. */
const lastFit = new WeakMap<HTMLTextAreaElement, { value: string; maxHeight: string }>();

/** Height that fits the content, capped by the computed `max-height` (set from `maxRows`). */
export function fitTextareaHeight(field: HTMLTextAreaElement) {
  lastFit.delete(field);
  if (!field.isConnected) return;
  const style = window.getComputedStyle(field);
  const border =
    style.boxSizing === "border-box"
      ? (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0)
      : 0;
  const cap = parseFloat(style.maxHeight);
  // Hold the parent's occupied space while measuring, so a scrolling ancestor cannot clamp its
  // scroll position during the momentary `height: auto`.
  const parent = field.parentElement;
  const parentMin = parent?.style.minHeight ?? "";
  if (parent) parent.style.minHeight = `${parent.offsetHeight}px`;
  try {
    field.style.height = "auto";
    // A hidden tab has no layout box; keep the natural height until it is shown.
    if (field.scrollHeight === 0) {
      field.style.height = "";
      return;
    }
    const natural = field.scrollHeight + border;
    const height = Number.isFinite(cap) ? Math.min(natural, cap) : natural;
    field.style.height = `${height}px`;
    field.style.overflowY = Number.isFinite(cap) && natural > cap ? "auto" : "hidden";
    lastFit.set(field, { value: field.value, maxHeight: style.maxHeight });
  } finally {
    if (parent) parent.style.minHeight = parentMin;
  }
}

/**
 * Fit after a text change. Appended text never needs a smaller box, so when it still fits, or the
 * field already scrolls at its cap, this skips the full fit and the layouts it forces on every key.
 * An empty field is measured in full: its placeholder can be taller than the first character.
 * shortcut: deleting and typing mid-text still measure in full; revisit if those edits feel slow.
 */
export function fitTextareaAfterInput(field: HTMLTextAreaElement) {
  const last = lastFit.get(field);
  if (
    last?.value &&
    field.isConnected &&
    field.value.startsWith(last.value) &&
    window.getComputedStyle(field).maxHeight === last.maxHeight &&
    field.clientHeight > 0 &&
    (field.style.overflowY === "auto" || field.scrollHeight <= field.clientHeight)
  ) {
    last.value = field.value;
    return;
  }
  fitTextareaHeight(field);
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  {
    label,
    description,
    descriptionVisible,
    error,
    id,
    className,
    fieldClassName,
    fieldVariant = "form",
    hideLabel = false,
    endAdornment,
    startAdornment,
    appearance = "default",
    fill = false,
    fieldSize,
    minRows,
    maxRows,
    resize,
    autosize = false,
    monospace = false,
    rows,
    style,
    onInput,
    ...props
  },
  ref,
) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const { description: hintId, error: errorId } = fieldMessageIds(controlId, {
    description,
    error,
  });
  const field = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => field.current!, []);
  const fit = useCallback(() => {
    if (autosize && field.current) fitTextareaAfterInput(field.current);
  }, [autosize]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Row bounds and font changes can shrink the DOM field, so they always measure it in full before paint.
  useLayoutEffect(() => {
    if (autosize && field.current) fitTextareaHeight(field.current);
  }, [autosize, minRows, maxRows, monospace, fieldSize]);
  // Controlled values fit before paint; typing at the end skips the full measure.
  useLayoutEffect(fit, [fit, props.value]);
  useLayoutEffect(() => {
    const node = field.current;
    if (!autosize || !node || typeof ResizeObserver === "undefined") return;
    // Width changes rewrap the text; ignore the height-only changes the fit itself causes.
    let width = node.clientWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (node.clientWidth === width) return;
      width = node.clientWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fitTextareaHeight(node));
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [autosize]);
  const rowStyle: CSSProperties & Record<`--${string}`, string | number> = { ...style };
  if (minRows) rowStyle["--textarea-min-rows"] = minRows;
  if (maxRows) rowStyle["--textarea-max-rows"] = maxRows;
  return (
    <div
      className={[styles.field, fieldClassName].filter(Boolean).join(" ")}
      data-variant={fieldVariant}
      data-fill={fill ? "" : undefined}
    >
      {!hideLabel && (
        <FieldLabelRow description={description} visible={descriptionVisible}>
          <label htmlFor={controlId}>{label}</label>
        </FieldLabelRow>
      )}
      <FieldControl
        startAdornment={startAdornment}
        endAdornment={endAdornment}
        appearance={appearance}
        size={fieldSize}
      >
        <textarea
          {...props}
          rows={rows ?? minRows}
          style={rowStyle}
          data-field-size={fieldSize}
          data-min-rows={minRows ? "" : undefined}
          data-max-rows={maxRows ? "" : undefined}
          data-resize={resize}
          data-autosize={autosize ? "" : undefined}
          data-monospace={monospace ? "" : undefined}
          onInput={(event) => {
            onInput?.(event);
            // Uncontrolled fields have no value prop to re-measure on.
            if (props.value === undefined) fit();
          }}
          aria-label={props["aria-label"] ?? (hideLabel ? label : undefined)}
          id={controlId}
          ref={field}
          className={[styles.control, className].filter(Boolean).join(" ")}
          aria-invalid={error ? true : props["aria-invalid"]}
          aria-describedby={fieldDescribedBy(
            controlId,
            { description, error },
            props["aria-describedby"],
          )}
        />
      </FieldControl>
      <FieldMessage id={errorId} text={error} className={styles.error} alert />
      <FieldDescription
        id={hintId}
        text={description}
        visible={descriptionVisible || hideLabel}
        className={styles.hint}
      />
    </div>
  );
});
