import type { ComponentPropsWithRef } from "react";
import styles from "./Code.module.css";
import { textAttributes, type TextSize, type TextTone, type TextRoles } from "./Text";

type CodeAppearance = {
  /**
   * - `plain` (default): monospaced text in the line, no box.
   * - `chip`: a quiet filled box around a short value (a command, a flag, an id).
   * - `block`: the value on its own line in the one code ground (muted, control radius, caption
   *   mono), selectable as a whole; the same ground as OutputBlock `filled`.
   */
  variant?: "plain" | "chip" | "block";
  /** Type size from the shared scale; `inherit` (default) follows the surrounding text, `block` defaults to `caption`. */
  size?: TextSize;
  /** Ink; `inherit` (default) follows the surrounding text. */
  tone?: TextTone;
  /** Literal weight; unset inherits. */
  weight?: TextRoles["weight"];
  /** Literal tracking; unset inherits, wider suits device codes. */
  tracking?: TextRoles["tracking"];
};

export type CodeProps = CodeAppearance &
  (
    | ({ as?: "code" } & ComponentPropsWithRef<"code">)
    | ({ as: "button" } & ComponentPropsWithRef<"button">)
  );

/**
 * A short literal value in the monospaced face: a command, a flag, a path fragment, a key, an id.
 * `className` is for placement and wrapping (margin, `break-all`, `select-all`).
 * @group text
 * @use A literal the reader may type or copy, inside a sentence or on its own line.
 * @avoid Several lines of output or a log: OutputBlock. Highlighted source: the code viewer. A keyboard shortcut: ShortcutKbd. A path that must fit a row: MiddleTruncate.
 * @example
 * <Code>{flag}</Code>
 * <Code variant="chip" size="caption" tone="secondary">{command}</Code>
 * <Code variant="block" tone="primary">{url}</Code>
 * <Code as="button" onClick={copyValue}>{value}</Code>
 */
export function Code({
  variant = "plain",
  size: sizeProp,
  tone = "inherit",
  weight,
  tracking,
  className,
  ...props
}: CodeProps) {
  const size = sizeProp ?? (variant === "block" ? "caption" : "inherit");
  const attributes = textAttributes(
    { size, tone, weight, tracking },
    [styles.code, className].filter(Boolean).join(" "),
  );
  if (props.as === "button") {
    const { as: _as, children, ...button } = props;
    return (
      <button {...button} type="button" className={styles.action}>
        <code {...attributes} data-variant={variant}>
          {children}
        </code>
      </button>
    );
  }
  const { as: _as, ...code } = props;
  return <code {...code} {...attributes} data-variant={variant} />;
}
