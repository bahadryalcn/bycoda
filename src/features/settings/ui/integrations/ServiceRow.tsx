import type { ReactNode } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { Badge, type BadgeTone } from "../../../../shared/ui/Badge";
import { Button } from "../../../../shared/ui/Button";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { Spinner } from "../../../../shared/ui/Spinner";
import { Text } from "../../../../shared/ui/Text";
import type { ServiceState, ServiceSummary } from "./useServiceSummaries";

const TONE: Record<ServiceState, BadgeTone> = {
  loading: "neutral",
  connected: "success",
  disconnected: "neutral",
  attention: "warning",
  error: "danger",
};

/** The one action a closed row offers; an open row hides it because its settings are in view. */
function actionLabel(state: ServiceState): string | null {
  if (state === "loading") return null;
  if (state === "error") return t("Retry");
  return state === "disconnected" ? t("Connect") : t("Manage");
}

/**
 * One service in the Services list: icon, name, account and connection state on a single row, with
 * its settings opening in place. The row toggles with Enter or Space; the action button opens the
 * same settings, or re-reads a failed status.
 */
export function ServiceRow({
  id,
  name,
  icon,
  summary,
  open,
  onOpenChange,
  onRetry,
  children,
}: {
  id: string;
  name: string;
  icon: ReactNode;
  summary: ServiceSummary;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Re-read the status after a failed check. */
  onRetry: () => void;
  /** The service's settings; mounted by the caller once the row was first opened. */
  children: ReactNode;
}) {
  useLocale();
  const action = open ? null : actionLabel(summary.state);
  const statusTone = TONE[summary.state];
  return (
    <Disclosure
      variant="card"
      data-service={id}
      className="service-row"
      open={open}
      onOpenChange={onOpenChange}
      summaryLabel={statusTone ? t("{p0}, {p1}", { p0: name, p1: summary.label }) : name}
      summary={
        <span className="service-row-summary">
          <span aria-hidden="true" className="service-row-icon">
            {icon}
          </span>
          <span className="service-row-text">
            <Text as="span" size="secondary" tone="primary" weight="medium" truncate>
              {name}
            </Text>
            {summary.account ? (
              <Text as="span" size="caption" tone="muted" truncate>
                {summary.account}
              </Text>
            ) : null}
          </span>
          {statusTone ? (
            <Badge
              size="sm"
              appearance="subtle"
              tone={statusTone}
              aria-busy={summary.state === "loading" || undefined}
              icon={summary.state === "loading" ? <Spinner size="sm" /> : undefined}
            >
              {summary.label}
            </Badge>
          ) : null}
        </span>
      }
      summaryActions={
        action ? (
          <Button
            size="sm"
            variant={summary.state === "disconnected" ? "secondary" : "ghost"}
            stableWidth
            onClick={() => {
              if (summary.state === "error") onRetry();
              else onOpenChange(true);
            }}
          >
            {action}
          </Button>
        ) : undefined
      }
    >
      {children}
    </Disclosure>
  );
}
