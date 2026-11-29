import { useLocale } from "../../../shared/i18n";
import { StatusText, type StatusTextTone } from "../../../shared/ui/StatusText";
import { WorkingIndicator } from "../../../shared/ui/WorkingIndicator";
import type { EpicStatus } from "../model/hostEpics";
import { epicStatusLabel } from "../model/statusLabels";

const TONES: Record<EpicStatus, StatusTextTone> = {
  planning: "running",
  "awaiting-approval": "needs-you",
  running: "running",
  done: "done",
  blocked: "failed",
  cancelled: "idle",
};

export function EpicStatusBadge({ status }: { status: EpicStatus }) {
  useLocale();
  return (
    <StatusText
      tone={TONES[status]}
      className="shrink-0"
      icon={status === "running" ? <WorkingIndicator /> : undefined}
    >
      {epicStatusLabel(status)}
    </StatusText>
  );
}
