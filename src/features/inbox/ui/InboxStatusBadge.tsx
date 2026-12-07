import { StatusText } from "../../../shared/ui/StatusText";
import { statusTextTone, type InboxStatusMark } from "./InboxPresentation";

/** Lifecycle and owner attention remain separate meanings in detail headers. */
export function InboxStatusBadge({
  mark,
  label,
  attention,
}: {
  mark: InboxStatusMark;
  label: string;
  attention?: string;
}) {
  return (
    <>
      <StatusText tone={statusTextTone(mark.tone)} icon={<mark.Icon strokeWidth={1.75} />}>
        {label}
      </StatusText>
      {attention ? <StatusText tone="needs-you">{attention}</StatusText> : null}
    </>
  );
}
