import { Text } from "../../../shared/ui/Text";
import { HarnessIcon } from "../../../shared/ui/identity/HarnessIcon";
import { useT } from "../../../shared/i18n";
import { useRecordedModelName, useResolvedModelName } from "../model/reactiveReads";
import { HARNESS_TITLE, type HarnessId } from "../model/session";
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
  // Keep the latest appearance of each provider. The tooltip retains every handoff.
  const stages = [...new Set(stagesOf(history).slice().reverse())].slice(0, maximum).reverse();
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

export function SessionProviderTimeline({
  history,
  sessionHarness,
  sessionModel,
}: {
  history: SessionProviderHistory;
  sessionHarness: HarnessId;
  sessionModel?: string;
}) {
  const t = useT();
  const recordedModel = useRecordedModelName(history.activeModel, history.activeHarness);
  const savedModel = useResolvedModelName(
    sessionModel && history.activeHarness === sessionHarness ? sessionHarness : undefined,
    sessionModel,
  );
  const activeModel = recordedModel ?? savedModel;
  return (
    <div className="mt-2">
      <Text as="p" size="caption" tone="muted">
        {t("Providers")}
      </Text>
      <ol className="mt-1 grid gap-0.5">
        {[...stagesOf(history)].reverse().map((harness, index) => {
          // The current provider shows its model in place of its name; the icon already shows
          // the provider and keeps its name for screen readers.
          const model = index === 0 ? activeModel : undefined;
          return (
            <li key={index} className="flex min-w-0 items-center gap-1.5">
              <span
                className="inline-flex"
                data-provider-active={index === 0 ? "true" : "false"}
                {...(model ? { role: "img", "aria-label": HARNESS_TITLE[harness] } : {})}
              >
                <HarnessIcon harness={harness} size="md" />
              </span>
              <Text
                size="caption"
                tone={index === 0 ? "primary" : "muted"}
                weight={index === 0 ? "medium" : undefined}
              >
                {model ?? HARNESS_TITLE[harness]}
              </Text>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
