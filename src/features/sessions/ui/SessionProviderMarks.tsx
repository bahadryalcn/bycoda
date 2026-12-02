import { Text } from "../../../shared/ui/Text";
import { HarnessIcon } from "../../../shared/ui/identity/HarnessIcon";
import { useT } from "../../../shared/i18n";
import { HARNESS_TITLE } from "../model/session";
import type { SessionProviderHistory } from "../model/sessionProviderHistory";

function stagesOf(history: SessionProviderHistory) {
  // Older Hosts report only the last handoff; the unique-provider list is not a timeline.
  return (
    history.stages ??
    (history.handedOffFrom
      ? [history.handedOffFrom, history.activeHarness]
      : [history.activeHarness])
  );
}

export function SessionProviderMarks({
  history,
  maximum,
}: {
  history: SessionProviderHistory;
  maximum: number;
}) {
  const stages = stagesOf(history).slice(-maximum);
  return (
    <span className="session-provider-stack flex shrink-0 items-center" aria-hidden="true">
      {stages.map((harness, index) => {
        const active = index === stages.length - 1;
        return (
          <span
            key={index}
            className="inline-flex size-5 items-center justify-center"
            data-session-provider={harness}
            data-provider-active={active ? "true" : "false"}
          >
            <HarnessIcon harness={harness} size="md" />
          </span>
        );
      })}
    </span>
  );
}

export function SessionProviderTimeline({ history }: { history: SessionProviderHistory }) {
  const t = useT();
  return (
    <div className="mt-2">
      <Text as="p" size="caption" weight="medium">
        {t("Providers")}
      </Text>
      <ol className="mt-1 grid gap-0.5">
        {[...stagesOf(history)].reverse().map((harness, index) => (
          <li key={index} className="flex min-w-0 items-center gap-1.5">
            <span className="inline-flex" data-provider-active={index === 0 ? "true" : "false"}>
              <HarnessIcon harness={harness} size="md" />
            </span>
            <Text size="caption" weight={index === 0 ? "medium" : undefined}>
              {HARNESS_TITLE[harness]}
            </Text>
          </li>
        ))}
      </ol>
    </div>
  );
}
