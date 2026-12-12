import type { ReactNode } from "react";
import { t } from "../../../../shared/i18n";
import { InlineError } from "../../../../shared/ui/InlineError";
import { useConnectionErrorShownCentrally } from "../../../../shared/ui/connectionErrorGate";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import type { ProjectCrews, useProjectCrews } from "../../model/crewClient";

type CrewState = ReturnType<typeof useProjectCrews>;

function RetryAlert({ state }: { state: CrewState }) {
  const shownCentrally = useConnectionErrorShownCentrally(state.error);
  if (shownCentrally) return null;
  return (
    <InlineError
      details={state.visibleError}
      retry={{ onRetry: () => void state.refetch(), pending: state.isFetching, label: t("Retry") }}
    />
  );
}

/** Loading, error and no-project states around the crew data; a failed refresh keeps the last list. */
export function CrewsLoadState({
  state,
  noProject,
  children,
}: {
  state: CrewState;
  noProject: boolean;
  children: (data: ProjectCrews) => ReactNode;
}) {
  const data = state.data;
  if (!data)
    return (
      <div className="flex flex-1 flex-col p-4" aria-busy={state.pendingFailure || undefined}>
        {state.visibleError ? (
          <RetryAlert state={state} />
        ) : noProject ? (
          // The query is disabled without a real project folder: say so instead of loading forever.
          <EmptyState
            context="page"
            illustration="no-projects"
            title={t("Open a project to manage its crews.")}
            description={t("Crews belong to a project folder. Pick or add a project first.")}
          />
        ) : (
          <SkeletonList
            rows={5}
            groups={2}
            heading
            leading="avatar"
            trailing="badge"
            label={t("Loading crews…")}
          />
        )}
      </div>
    );
  return (
    <>
      {state.visibleError ? (
        <div className="px-4 pt-4">
          <RetryAlert state={state} />
        </div>
      ) : state.pendingFailure ? (
        <LoadingText inset="panel">{t("Loading crews…")}</LoadingText>
      ) : null}
      {children(data)}
    </>
  );
}
