import { Skeleton } from "../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { ModelList } from "./ModelList";
import { automaticSources, sameSource } from "../model/presentation";
import { t } from "../../../shared/i18n";
import type { DecisionModelsState } from "../hooks/useDecisionModels";
import type { DecisionSource, SourceTestResult } from "../model/decisionTypes";
import { ErrorNotice } from "./ErrorNotice";
import { SourceRow } from "./SourceRow";

type Actions = DecisionModelsState["actions"];

/** The connected sources, one row each. Loading, empty and failed reads each have their own state. */
export function SourcesList({
  sources,
  testResults = {},
  removing = {},
  sourcesError,
  onRetry,
  actions,
  isPending,
  onEdit,
  onRemove,
}: {
  sources: DecisionSource[] | null;
  testResults?: Record<string, SourceTestResult>;
  removing?: Record<string, "source" | "local">;
  sourcesError: unknown;
  onRetry: () => void;
  actions: Actions;
  isPending: (key: string) => boolean;
  onEdit: (source: DecisionSource) => void;
  onRemove: (source: DecisionSource, mode: "source" | "local") => void;
}) {
  if (sourcesError !== null && (sources === null || sources.length === 0)) {
    return (
      <div className="px-4 py-2.5">
        <ErrorNotice error={sourcesError} onRetry={onRetry} />
      </div>
    );
  }
  if (sources === null) {
    return (
      <Skeleton
        className="px-2"
        placeholder={<SkeletonList rows={2} leading="icon" lines={2} trailing="control" />}
      />
    );
  }
  if (sources.length === 0) {
    // The section's Add model menu is the one way to add; the empty state only says there is none.
    return (
      <EmptyState
        size="inline"
        kind="empty"
        description={t("No decision model is connected yet.")}
      />
    );
  }
  const ordered = automaticSources(sources);
  return (
    <>
      {sourcesError !== null ? (
        <div className="px-4 py-2.5">
          <ErrorNotice error={sourcesError} onRetry={onRetry} />
        </div>
      ) : null}
      <ModelList
        label={t("Connected decision models")}
        items={ordered}
        searchText={(source) => source.name}
      >
        {(source) => (
          <SourceRow
            key={source.id}
            source={source}
            testResult={testResults[source.id]}
            removing={removing[source.id]}
            usedFirst={source === ordered[0]}
            duplicate={
              sources.find((other) => other.id !== source.id && sameSource(source, other))?.name
            }
            actions={actions}
            isPending={isPending}
            onEdit={onEdit}
            onRemove={onRemove}
          />
        )}
      </ModelList>
    </>
  );
}
