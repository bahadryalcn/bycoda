import type { ReactNode } from "react";

import type { BadgeTone } from "../../../../shared/ui/Badge";
import { StatusDot } from "../../../../shared/ui/StatusDot";
import { Tab } from "../../../../shared/ui/Tabs";
import type { ServiceState, ServiceSummary } from "./useServiceSummaries";

const TONE: Record<ServiceState, BadgeTone> = {
  loading: "neutral",
  connected: "success",
  disconnected: "neutral",
  attention: "warning",
  error: "danger",
};

/** Keep account details available without repeating the active provider's connection row. */
export function ServiceTab({
  id,
  name,
  icon,
  summary,
}: {
  id: string;
  name: string;
  icon: ReactNode;
  summary: ServiceSummary;
}) {
  const detail = [summary.label, summary.account].filter(Boolean).join(" · ");
  return (
    <Tab value={id} data-service={id} icon={icon} tooltip={detail} aria-description={detail}>
      {name}
      <StatusDot tone={TONE[summary.state]} hollow={summary.state === "disconnected"} />
    </Tab>
  );
}
