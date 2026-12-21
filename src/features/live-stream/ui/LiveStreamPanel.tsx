import { useRef } from "react";
import { useT } from "../../../shared/i18n";
import { FailureState } from "../../../shared/ui/FailureState";
import { InlineError } from "../../../shared/ui/InlineError";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { useLiveStream } from "../hooks/useLiveStream";
import type { LiveSectionTarget } from "../model/liveOverview";
import { LiveGoLive } from "./LiveGoLive";
import { LiveStreamActivity } from "./LiveStreamActivity";
import { LiveStreamConnection } from "./LiveStreamConnection";
import { LiveStreamOverview } from "./LiveStreamOverview";
import { ObsControls } from "./ObsControls";

/** Live streaming controls for this computer, shown as a section of the Social workspace. */
export function LiveStreamPanel() {
  const t = useT();
  const { status, report, live, accounts, feedback } = useLiveStream();
  const sourceRef = useRef<HTMLElement>(null);
  const obsRef = useRef<HTMLElement>(null);
  const goLiveRef = useRef<HTMLElement>(null);
  const reportRef = useRef<HTMLElement>(null);

  const focusSection = (target: LiveSectionTarget) => {
    const element =
      target === "source"
        ? sourceRef.current
        : target === "obs"
          ? obsRef.current
          : target === "go-live"
            ? goLiveRef.current
            : reportRef.current;
    if (!element) return;
    element.scrollIntoView?.({ block: "start" });
    element.focus({ preventScroll: true });
  };

  if (!status.data)
    return status.isError ? (
      <FailureState
        context="page"
        illustration="load-failed"
        title={t("Could not load live streaming")}
        error={status.error}
        onRetry={async () => {
          await status.refetch();
        }}
      />
    ) : (
      <div className="@container min-h-0 flex-1 overflow-y-auto">
        <Skeleton
          label={t("Loading…")}
          placeholder={
            <div className="mx-auto grid max-w-6xl gap-6 px-4 py-5 @4xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] @4xl:px-6">
              <div className="col-span-full grid grid-cols-2 gap-4 @4xl:grid-cols-4">
                {[0, 1, 2, 3].map((slot) => (
                  <div key={slot} className="flex flex-col gap-2 py-2">
                    <SkeletonBar />
                    <SkeletonBar />
                    <SkeletonBar />
                  </div>
                ))}
              </div>
              <SkeletonList groups={3} rows={6} heading framed trailing="control" />
              <SkeletonList groups={2} rows={4} heading framed lines={1} trailing="text" seed={1} />
            </div>
          }
        />
      </div>
    );
  return (
    <div className="@container min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto grid max-w-6xl gap-6 px-4 py-5 @4xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] @4xl:px-6">
        {status.isError ? (
          <InlineError className="col-span-full" details={status.error.message}>
            {t("Could not refresh live streaming")}
          </InlineError>
        ) : null}
        <LiveStreamOverview
          status={status.data}
          live={live}
          accounts={accounts}
          onFocusSection={focusSection}
        />
        <div className="flex min-w-0 flex-col gap-4">
          <LiveStreamConnection status={status.data} feedback={feedback} sectionRef={sourceRef} />
          <ObsControls status={status.data} feedback={feedback} live={live} sectionRef={obsRef} />
          <LiveGoLive
            status={status.data}
            feedback={feedback}
            live={live}
            accounts={accounts}
            sectionRef={goLiveRef}
          />
        </div>
        <LiveStreamActivity status={status.data} report={report} reportRef={reportRef} />
      </div>
    </div>
  );
}
