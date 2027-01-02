import type { ReactNode } from "react";
import { t } from "../../../../shared/i18n";
import { InlineError } from "../../../../shared/ui/InlineError";
import { useConnectionErrorShownCentrally } from "../../../../shared/ui/connectionErrorGate";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { Skeleton, SkeletonBar } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { Surface } from "../../../../shared/ui/Surface";
import {
  WorkConnectionNotice,
  useWorkflowsConnectionHeader,
} from "../../../tasks/public/WorkConnectionNotice";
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
  variant = "teams",
  children,
}: {
  state: CrewState;
  noProject: boolean;
  variant?: "teams" | "members";
  children: (data: ProjectCrews) => ReactNode;
}) {
  const data = state.data;
  const header = useWorkflowsConnectionHeader();
  if (state.connectionIssue && !noProject) {
    const retained = data && (variant === "teams" ? data.definitions : data.agents).length > 0;
    return (
      <>
        {!retained || !header.headerNoticeOwned ? (
          <WorkConnectionNotice
            machines={[{ ...state.connectionIssue, hasCachedData: !!retained }]}
            subject="crews"
            variant={retained ? "inline" : "panel"}
            onRetry={header.onRetry ?? (() => void state.refetch())}
            retrying={state.isFetching}
          />
        ) : null}
        {retained && data ? children(data) : null}
      </>
    );
  }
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
        ) : variant === "members" ? (
          <SkeletonList
            rows={4}
            groups={2}
            heading
            framed
            lines={2}
            trailing="control"
            density="comfortable"
            label={t("Loading crews…")}
          />
        ) : (
          <Skeleton
            label={t("Loading crews…")}
            placeholder={
              <div className="flex w-full flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <SkeletonBar
                    width="14rem"
                    height="var(--ui-control-height-compact)"
                    className="max-w-full"
                  />
                  <div className="flex flex-wrap items-center gap-1.5">
                    <SkeletonBar
                      shape="pill"
                      width="3.5rem"
                      height="var(--ui-control-height-compact)"
                    />
                    <SkeletonBar
                      shape="pill"
                      width="6rem"
                      height="var(--ui-control-height-compact)"
                    />
                    <SkeletonBar
                      shape="pill"
                      width="4rem"
                      height="var(--ui-control-height-compact)"
                    />
                    <SkeletonBar
                      shape="pill"
                      width="3.5rem"
                      height="var(--ui-control-height-compact)"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3">
                  {[0, 1, 2].map((card) => (
                    <Surface key={card} variant="canvas" frame="card" radius="card" padding="md">
                      <div className="flex flex-col gap-3">
                        <div className="grid gap-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <SkeletonBar width="52%" height="0.875rem" />
                            <SkeletonBar shape="pill" width="3rem" height="0.75rem" />
                          </div>
                          <SkeletonBar width="64%" height="0.625rem" />
                        </div>
                        <SkeletonBar width="100%" height="5rem" />
                        <div className="flex items-center gap-2">
                          <SkeletonBar width="5.5rem" height="var(--ui-control-height-compact)" />
                          <SkeletonBar width="5.5rem" height="var(--ui-control-height-compact)" />
                        </div>
                      </div>
                    </Surface>
                  ))}
                </div>
              </div>
            }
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
