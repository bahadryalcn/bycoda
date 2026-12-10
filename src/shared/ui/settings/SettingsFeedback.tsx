import { EmptyState } from "../EmptyState";
import { ErrorDetails } from "../ErrorDetails";
import { resolveErrorPresentation } from "../errorPresentation";
import { Text } from "../Text";
import { LoadingText } from "../LoadingText";
import type { ComponentProps, ReactNode } from "react";
import { Alert } from "../Alert";
import { InlineError, InlineMessage } from "../InlineError";
import { NoticeLink, type NoticeAction } from "../Notice";
import { useT } from "../../i18n";
import "./settings.css";

export type SettingsFeedbackProps = {
  state: "loading" | "success" | "error" | "empty" | "warning" | "info";
  children: ReactNode;
  /** The one follow-up (Retry, Open settings); the notice renders it. */
  action?: NoticeAction;
  secondaryAction?: NoticeAction;
  /** Standard retry action for error/warning states (renders as "Try again" by default). */
  retry?: ComponentProps<typeof InlineError>["retry"];
  /**
   * Raw error text when state is "error". A repeat of the sentence is dropped; on `surface` a short
   * plain reason reads under the sentence, and long or technical text sits behind copyable Details.
   */
  details?: string;
  /** For state="empty": distinguishes an empty list from a filter with no matches. */
  emptyKind?: "empty" | "filtered";
  /** For state="empty" with emptyKind="filtered": resets active search/filters. */
  onReset?: () => void;
  /** Optional label for the filtered empty reset link. */
  resetLabel?: string;
  /** One non-button control after the actions (a menu or details trigger). */
  extra?: ReactNode;
  onDismiss?: () => void;
  presentation?: "quiet" | "surface" | "inset";
  /**
   * `state="loading"` waits for the shared loading delay and renders nothing before it, so a quick
   * load or save never flashes. A pressed action shows its own progress (Button `loading` with
   * `loadingLabel`), not this. Set `immediate` only for a request the user started whose control
   * cannot show progress and that must respond at once.
   */
  immediate?: boolean;
};

/**
 * Quiet, surface or inset feedback for one settings operation; SettingsFeedback is the entry point
 * that adds the inset empty presentation.
 * @group feedback
 * @status internal
 * @use Rendered by SettingsFeedback; import SettingsFeedback instead.
 * @avoid Direct use: SettingsFeedback. A page-level notice: Alert.
 */
export function SettingsOperationFeedback({
  state,
  children,
  action,
  secondaryAction,
  retry,
  details,
  emptyKind,
  onReset,
  resetLabel,
  extra,
  onDismiss,
  presentation = "quiet",
  immediate = false,
}: SettingsFeedbackProps) {
  const t = useT();
  if (state === "loading")
    return (
      <div className="settings-feedback" data-state="loading" data-presentation={presentation}>
        <LoadingText delay={!immediate}>
          {children}
          {action ? <NoticeLink action={action} /> : null}
          {extra}
        </LoadingText>
      </div>
    );
  if (state === "empty")
    return (
      <div className="settings-feedback" data-state="empty" data-presentation={presentation}>
        <EmptyState
          size="inline"
          kind={emptyKind}
          description={children}
          action={action}
          secondaryAction={secondaryAction}
          onReset={onReset}
          resetLabel={resetLabel}
          extra={extra}
        />
      </div>
    );
  const tone =
    state === "error"
      ? "danger"
      : state === "warning"
        ? "warning"
        : state === "success"
          ? "success"
          : "info";
  const live = state === "error" ? "assertive" : "polite";
  const dismiss: NoticeAction | undefined = onDismiss
    ? { label: t("Dismiss"), onClick: onDismiss }
    : undefined;
  // The sentence heads the banner: a repeat is dropped, a short plain reason reads under it, and
  // only long or technical text goes behind Details.
  const surfaceError =
    presentation === "surface" && state === "error"
      ? resolveErrorPresentation({ title: children, detail: details, surface: "banner" })
      : undefined;
  const surfaceReason = surfaceError?.disclosure === undefined ? surfaceError?.body : undefined;
  const surfaceExtra =
    extra ??
    (surfaceError?.disclosure ? (
      <ErrorDetails
        title={typeof children === "string" ? children : t("Error details")}
        detail={surfaceError.disclosure}
      />
    ) : undefined);
  const surfaceRetryAction: NoticeAction | undefined = retry
    ? {
        label: retry.label ?? t("Try again"),
        onClick: retry.onRetry,
        pending: retry.pending,
        disabled: retry.disabled,
      }
    : undefined;
  return (
    <div className="settings-feedback" data-state={state} data-presentation={presentation}>
      {presentation === "surface" ? (
        <Alert
          tone={tone}
          aria-live={live}
          aria-atomic="true"
          action={action ?? surfaceRetryAction}
          secondaryAction={action ? (secondaryAction ?? surfaceRetryAction) : secondaryAction}
          extra={surfaceExtra}
          onDismiss={onDismiss}
          open={onDismiss ? true : undefined}
        >
          {children}
          {surfaceReason ? (
            <Text as="span" size="inherit" tone="secondary" className="block select-text">
              {surfaceReason}
            </Text>
          ) : null}
        </Alert>
      ) : state === "error" ? (
        <InlineError
          live={live}
          details={details}
          retry={retry}
          action={action}
          secondaryAction={secondaryAction ?? dismiss}
          extra={extra}
        >
          {children}
        </InlineError>
      ) : (
        <InlineMessage
          tone={tone}
          live={live}
          retry={retry}
          action={action}
          secondaryAction={secondaryAction ?? dismiss}
          extra={extra}
        >
          {children}
        </InlineMessage>
      )}
    </div>
  );
}
