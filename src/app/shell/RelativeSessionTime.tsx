import { useFormat } from "../../shared/i18n";
import { useMinuteNow } from "../../shared/hooks/useMinuteNow";

export function RelativeSessionTime({ at }: { at: number }) {
  const format = useFormat();
  const now = useMinuteNow();
  return <span>{format.formatRecentRelative(at, now)}</span>;
}
