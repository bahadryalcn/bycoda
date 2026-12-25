import { t } from "../../../../shared/i18n";
import { Text } from "../../../../shared/ui/Text";
import { ContentStateDot, contentStateLabel, type ContentState } from "./ContentStatus";

/** Dot and word of a post's state. "Late" replaces "Scheduled" once its time has passed. */
export function DeliveryState({
  state,
  late = false,
  size,
}: {
  state: ContentState;
  late?: boolean;
  size: "caption" | "secondary";
}) {
  return (
    <>
      <ContentStateDot state={state} late={late} />
      <Text size={size} tone="secondary">
        {late && state === "queued" ? t("Late") : contentStateLabel(state)}
      </Text>
    </>
  );
}
