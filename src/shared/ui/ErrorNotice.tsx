import { useRef, useState, type ReactNode } from "react";
import { useT } from "../i18n";
import { Alert } from "./Alert";
import { CopyButton } from "./CopyButton";
import { ErrorDetails } from "./ErrorDetails";
import styles from "./ErrorNotice.module.css";
import { resolveErrorPresentation, type ErrorSurface } from "./errorPresentation";
import { FailureState } from "./FailureState";
import { InlineMessage } from "./InlineError";
import { NoticeButton, type NoticeAction, type StateInset } from "./Notice";
import { NoticeCard } from "./NoticeCard";
import type { IllustrationName } from "./StateIllustration";
import { Text } from "./Text";
import { Toast, type ToastPlacement } from "./ToastRegion";
import { useConnectionErrorShownCentrally } from "./connectionErrorGate";

export type ErrorNoticeRetry = {
  /** The caller owns the operation. A returned promise shows progress and blocks a second press. */
  onRetry: () => void | Promise<unknown>;
  /** Omit for the shared "Try again" wording. */
  label?: string;
  /** A retry the caller already runs. */
  pending?: boolean;
  disabled?: boolean;
};

export type ErrorNoticeProps = {
  /** The surface: `inline` row or field line, `banner` strip, `card` box, `state` failed region, `toast`. */
  variant?: ErrorSurface;
  tone?: "danger" | "warning";
  /** Heading. `banner`, `state` and `toast` take text only. */
  title?: ReactNode;
  /** The readable sentence under the heading; `children` is the same slot. */
  message?: ReactNode;
  children?: ReactNode;
  /**
   * Raw backend, command or transport text. Plain prose that fits the surface reads as the body;
   * long or technical text goes behind Details; a repeat of the title or message is dropped.
   */
  detail?: string;
  retry?: ErrorNoticeRetry;
  action?: NoticeAction;
  secondaryAction?: NoticeAction;
  /** Escape for one non-button control after the actions. */
  extra?: ReactNode;
  onDismiss?: () => void;
  dismissLabel?: string;
  /** `off` renders no live role, for a failure already present when its surface opens. */
  live?: "assertive" | "polite" | "off";
  /** `inline`: inner spacing on the Surface padding scale. */
  inset?: StateInset;
  /** `inline`: the line sits on the dark overlay scrim. */
  overlay?: boolean;
  /** `card`: opaque ground and floating shadow over scrolling content. */
  elevated?: boolean;
  /** `state`: a whole-app failure (h1 title; the connection gate does not hide it). */
  fullScreen?: boolean;
  /** `state`: pixel-guide scene above the title; `false` drops it. */
  illustration?: IllustrationName | false;
  /** `state`: mascot and spacing for a page or a panel. */
  context?: "page" | "panel";
  /** `state`: decorative identity above a whole-app failure. */
  brand?: ReactNode;
  /** `toast`: where the toast stacks. */
  placement?: ToastPlacement;
  /** `toast`: auto-dismiss delay; `null` keeps it until dismissed. */
  durationMs?: number | null;
  /** `toast`: plain-text summary for the notification log. */
  historyMessage?: string;
  /** `card`: a quiet icon-only Copy for long or linked plain text. Defaults on when nothing is disclosed. */
  copyable?: boolean;
  className?: string;
  [data: `data-${string}`]: string | number | boolean | undefined;
};

const present = (node: ReactNode) =>
  node !== undefined && node !== null && node !== false && node !== "";
const textOf = (node: ReactNode) => (typeof node === "string" && node ? node : undefined);

/** Promise-aware retry: a pending promise blocks a second activation until it settles. */
function useRetryAction(retry: ErrorNoticeRetry | undefined, label: string) {
  const [running, setRunning] = useState(false);
  const guard = useRef(false);
  if (!retry) return undefined;
  const run = () => {
    if (guard.current || retry.pending) return;
    let result: void | Promise<unknown>;
    try {
      result = retry.onRetry();
    } catch {
      // The caller owns the operation and reports its own failure.
      return;
    }
    if (!result || typeof result.then !== "function") return;
    guard.current = true;
    setRunning(true);
    result.then(
      () => {
        guard.current = false;
        setRunning(false);
      },
      () => {
        // The caller reports a failed retry; the notice only stops showing progress.
        guard.current = false;
        setRunning(false);
      },
    );
  };
  const action: NoticeAction = {
    label: retry.label ?? label,
    onClick: run,
    pending: retry.pending || running,
    disabled: retry.disabled,
  };
  return { action, run, pending: retry.pending || running };
}

/**
 * The one error presenter for every surface. It routes `detail` through the shared presentation
 * decision: readable prose that fits shows as written (a 200-character reason is a sentence, not a
 * Details drawer), long or technical text shows a clean headline with Details, and nothing repeats.
 * `inline` is the InlineMessage line, `banner` an Alert strip, `card` a NoticeCard whose sole
 * sentence reads at regular weight with a quiet Copy, `state` a FailureState region and `toast` a
 * Toast. A machine connection failure renders nothing while the central connection notice
 * explains it (except `fullScreen`).
 * @group feedback
 * @use Any failure whose raw text comes from a Host, command, provider or transport: pick the `variant` for the place and pass the raw text as `detail`.
 * @avoid A non-error note: InlineMessage or Alert. Nothing to show: EmptyState. Never pre-truncate `detail` or wrap it in your own Details; never a Button in `action`.
 * @action Pass `retry={{ onRetry }}`, `action` and `secondaryAction`; the component renders them.
 *
 * ```tsx
 * <ErrorNotice variant="card" title={t("Couldn’t start the turn")} detail={error} retry={{ onRetry: resend }} />
 * ```
 */
export function ErrorNotice({
  variant = "banner",
  tone = "danger",
  title,
  message,
  children,
  detail,
  retry,
  action,
  secondaryAction,
  extra,
  onDismiss,
  dismissLabel,
  live,
  inset,
  overlay,
  elevated,
  fullScreen = false,
  illustration,
  context,
  brand,
  placement,
  durationMs,
  historyMessage,
  copyable,
  className,
  ...data
}: ErrorNoticeProps) {
  const t = useT();
  const body = present(message) ? message : children;
  const retryAction = useRetryAction(retry, t("Try again"));
  const gateConnection = variant === "inline" || (variant === "state" && !fullScreen);
  const shownCentrally = useConnectionErrorShownCentrally(
    gateConnection ? (detail ?? textOf(body)) : undefined,
  );
  if (shownCentrally) return null;
  const resolved = resolveErrorPresentation({ title, message: body, detail, surface: variant });
  const shownTitle = present(title) ? title : resolved.title;
  const shownBody = present(body) ? body : resolved.body;
  const titleText = textOf(shownTitle);
  const details = resolved.disclosure ? (
    <ErrorDetails title={titleText ?? textOf(shownBody)} detail={resolved.disclosure} />
  ) : null;
  const attributes = { ...data, "data-error-variant": variant };

  if (variant === "inline") {
    return (
      <InlineMessage
        {...attributes}
        tone={tone}
        live={live}
        inset={inset}
        overlay={overlay}
        className={className}
        retry={
          retryAction
            ? {
                onRetry: retryAction.run,
                label: retryAction.action.label,
                pending: retryAction.pending,
                disabled: retry?.disabled,
              }
            : undefined
        }
        action={action}
        secondaryAction={secondaryAction}
        extra={
          details || extra ? (
            <>
              {details}
              {details && extra ? " " : null}
              {extra}
            </>
          ) : undefined
        }
      >
        {present(shownTitle) && present(shownBody) ? (
          <>
            <strong>{shownTitle}</strong> {shownBody}
          </>
        ) : (
          (shownBody ?? shownTitle)
        )}
      </InlineMessage>
    );
  }

  if (variant === "banner") {
    const first = action ?? retryAction?.action;
    const second = action ? (secondaryAction ?? retryAction?.action) : secondaryAction;
    return (
      <Alert
        {...attributes}
        tone={tone}
        role={live === "off" ? "note" : live === "polite" ? "status" : undefined}
        title={titleText}
        action={first}
        secondaryAction={second}
        extra={
          details || extra ? (
            <>
              {details}
              {extra}
            </>
          ) : undefined
        }
        onDismiss={onDismiss}
        open={onDismiss ? true : undefined}
        dismissLabel={dismissLabel}
        className={className}
      >
        {present(shownTitle) && !titleText ? <strong>{shownTitle} </strong> : null}
        {present(shownBody) ? <span className="select-text">{shownBody}</span> : null}
      </Alert>
    );
  }

  if (variant === "card") {
    const copyText = resolved.disclosure ? undefined : resolved.copyText;
    const showCopy = (copyable ?? true) && Boolean(copyText);
    const hasTitle = present(shownTitle);
    return (
      <NoticeCard
        {...attributes}
        kind={tone === "warning" ? "warning" : "error"}
        title={hasTitle ? shownTitle : undefined}
        live={live}
        elevated={elevated}
        onDismiss={onDismiss}
        dismissLabel={dismissLabel}
        trying={retryAction?.pending}
        className={className}
        extra={
          !present(shownBody) && (details || extra) ? (
            <>
              {details}
              {extra}
            </>
          ) : undefined
        }
        actions={
          retryAction || action || secondaryAction || showCopy ? (
            <>
              {showCopy && copyText ? (
                <CopyButton
                  type="button"
                  iconOnly
                  size="sm"
                  label={t("Copy message")}
                  resetKeys={[copyText]}
                  text={copyText}
                />
              ) : null}
              {action ? <NoticeButton action={action} /> : null}
              {secondaryAction ? <NoticeButton action={secondaryAction} /> : null}
              {retryAction ? <NoticeButton action={retryAction.action} /> : null}
            </>
          ) : undefined
        }
      >
        {present(shownBody) ? (
          <Text
            as="p"
            size="secondary"
            tone={hasTitle ? "secondary" : "neutral"}
            leading={hasTitle ? "normal" : "relaxed"}
            className={[styles.prose, hasTitle ? styles.titled : null].filter(Boolean).join(" ")}
          >
            {shownBody}
          </Text>
        ) : null}
        {present(shownBody) && (details || extra) ? (
          <Text
            as="div"
            size="caption"
            tone="inherit"
            className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1"
          >
            {details}
            {extra}
          </Text>
        ) : null}
      </NoticeCard>
    );
  }

  if (variant === "state") {
    return (
      <FailureState
        {...attributes}
        title={textOf(title)}
        description={body}
        error={detail}
        onRetry={retry ? retry.onRetry : undefined}
        retrying={retry?.pending}
        retryLabel={retry?.label}
        action={action}
        secondaryAction={secondaryAction}
        extra={extra}
        fullScreen={fullScreen}
        illustration={illustration}
        context={context}
        brand={brand}
        className={className}
      />
    );
  }

  // Toast: a caller heading keeps the raw detail for the card's own clamp; a bare detail is split here.
  const callerCopy = present(title) || present(body);
  const toastActions = [secondaryAction, action ? retryAction?.action : undefined].filter(
    (item): item is NoticeAction => item !== undefined,
  );
  return (
    <Toast
      tone={tone}
      title={callerCopy ? textOf(title) : resolved.title}
      message={callerCopy ? body : resolved.body}
      detail={callerCopy ? detail : resolved.disclosure}
      action={action ?? retryAction?.action}
      actions={toastActions.length ? toastActions : undefined}
      extra={extra}
      onDismiss={onDismiss}
      durationMs={durationMs}
      placement={placement}
      historyMessage={historyMessage}
    />
  );
}
