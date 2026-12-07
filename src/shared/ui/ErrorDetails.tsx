import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useT } from "../i18n";
import { truncateGraphemes } from "../lib/text/truncate";
import { Button } from "./Button";
import { CopyButton } from "./CopyButton";
import { ChevronDown } from "./icons";
import { OutputBlock } from "./OutputBlock";
import { Popover } from "./Popover";
import { Portal } from "./Portal";
import { Text } from "./Text";

/** NoticeCard provides a full-width footer host so ErrorDetails expands cleanly across the card. */
export const errorDetailsInlineContext = createContext<HTMLElement | null>(null);

/**
 * "Details" link that reveals the complete technical error text (selectable, scrollable, copyable)
 * and optional recovery `actions`. Inside a NoticeCard it expands inline directly underneath the
 * notice; in tight toolbars, banners or rows it opens a dialog Popover so the host keeps its height.
 * @group feedback
 * @use The raw error text behind a short, plain failure message in an Alert, NoticeCard, banner or row. InlineError renders it for you through `details`.
 * @avoid Failed pane or route: FailureState (it owns its details). Help that is not an error: InfoPopover. An error short enough for its line: show it directly.
 *
 * ```tsx
 * <Alert tone="danger" title={title} extra={<ErrorDetails title={title} detail={error} />} />
 * ```
 */
export function ErrorDetails({
  detail,
  title,
  label,
  actions,
  children,
  width = 360,
  className,
}: {
  /** The complete technical text. Shown as written and copied in full. */
  detail: string;
  /** The visible failure this explains; names the trigger and the dialog for assistive tech. */
  title?: string;
  /** Trigger text. Defaults to "Details". */
  label?: string;
  /** Recovery controls shown under the text. Call `close` when one opens another surface. */
  actions?: (close: () => void) => ReactNode;
  /** Plain explanation shown above the technical text. */
  children?: ReactNode;
  width?: number;
  /** Layout hook for the trigger only (e.g. `shrink-0`). */
  className?: string;
}) {
  const t = useT();
  const inlineHost = useContext(errorDetailsInlineContext);
  const inline = inlineHost !== null;
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const inlineRegion = useRef<HTMLDivElement>(null);
  const contentId = useId();
  const text = label ?? t("Details");
  const name = title ? `${text}: ${title}` : text;
  const close = () => setOpen(false);
  const dismissInline = () => {
    close();
    anchor.current?.focus();
  };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the expanded inline region scrolled into view and closes it on Escape
  useEffect(() => {
    if (!inline || !open) return;
    const node = inlineRegion.current;
    if (!node) return;
    node.scrollIntoView?.({ block: "nearest" });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      anchor.current?.focus();
    };
    node.addEventListener("keydown", onKeyDown);
    return () => node.removeEventListener("keydown", onKeyDown);
  }, [inline, open]);
  const popoverBody = (
    <>
      <div className="flex items-center justify-between gap-[var(--space-2)]">
        <Text size="secondary" tone="primary" weight="medium" truncate className="min-w-0">
          {t("Technical details")}
        </Text>
        <CopyButton
          type="button"
          iconOnly
          size="sm"
          className="shrink-0"
          label={t("Copy details")}
          resetKeys={[detail]}
          text={detail}
        />
      </div>
      {children}
      <OutputBlock aria-label={t("Error details")} frame="filled" className="shrink-0">
        {detail}
      </OutputBlock>
      {actions ? (
        <div className="flex flex-wrap items-center gap-[var(--space-2)]">{actions(close)}</div>
      ) : null}
    </>
  );
  return (
    <>
      <Button
        ref={anchor}
        type="button"
        variant={inline ? "ghost" : "link"}
        size={inline ? "sm" : undefined}
        layout={inline ? undefined : "text"}
        className={className}
        aria-label={name}
        aria-expanded={open}
        aria-haspopup={inline ? undefined : "dialog"}
        aria-controls={open ? contentId : undefined}
        onKeyDown={
          inline && open
            ? (event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  dismissInline();
                }
              }
            : undefined
        }
        onClick={() => setOpen((current) => !current)}
      >
        {text}
        <ChevronDown
          className={
            open
              ? "ms-0.5 inline size-3 rotate-180 align-middle transition-transform"
              : "ms-0.5 inline size-3 align-middle transition-transform"
          }
          aria-hidden="true"
        />
      </Button>
      {open ? (
        inlineHost ? (
          <Portal target={inlineHost}>
            <div
              ref={inlineRegion}
              id={contentId}
              role="region"
              aria-label={name}
              className="mt-1.5 flex min-w-0 flex-col gap-[var(--space-2)] border-t border-[var(--ui-card-border)] pt-2"
            >
              {children}
              <div className="flex min-w-0 items-start gap-[var(--space-2)]">
                <OutputBlock
                  aria-label={t("Error details")}
                  frame="none"
                  scroll
                  className="max-h-56 min-w-0 flex-1"
                >
                  {detail}
                </OutputBlock>
                <CopyButton
                  type="button"
                  iconOnly
                  size="sm"
                  className="shrink-0"
                  label={t("Copy details")}
                  resetKeys={[detail]}
                  text={detail}
                />
              </div>
              {actions ? (
                <div className="flex flex-wrap items-center gap-[var(--space-2)]">
                  {actions(close)}
                </div>
              ) : null}
            </div>
          </Portal>
        ) : (
          <Popover
            id={contentId}
            anchor={anchor}
            width={width}
            maxHeight={320}
            align="start"
            kind="dialog"
            aria-label={name}
            tabIndex={-1}
            flow="scroll"
            solid
            onDismiss={close}
            variant="panel"
            className="flex flex-col gap-[var(--space-2)]"
          >
            {popoverBody}
          </Popover>
        )
      ) : null}
    </>
  );
}

/** Longest raw error shown whole in a row; anything longer or multi-line goes behind Details. */
export const ERROR_HEADLINE_CHARS = 120;

/** Whether raw error text fits one short line, so it can be shown as written. */
export function fitsOneLine(error: string): boolean {
  return error.length <= ERROR_HEADLINE_CHARS && !/[\r\n]/.test(error);
}

/** First line of raw error text, shortened to fit one row. */
export function errorHeadline(error: string): string {
  return truncateGraphemes(error.trimStart().split(/[\r\n]/, 1)[0], ERROR_HEADLINE_CHARS);
}
