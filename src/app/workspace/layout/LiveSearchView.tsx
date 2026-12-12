import { useLockSnapshot } from "../../../features/group-lock/hooks/useGroupLock";
import { isProjectLockedIn } from "../../../features/group-lock/model/lockState";
import {
  useSessionsSelector,
  isTextOnlyChange,
} from "../../../features/sessions/model/sessionsStore";
import { useLocale, useT } from "../../../shared/i18n";
import { RecoveryBoundary } from "../../../shared/ui/RecoveryBoundary";
import { PaneHeader } from "../../../shared/ui/PaneHeader";
import { SurfaceLoading } from "../../../shared/ui/SurfaceLoading";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { IS_MAC } from "../../../platform/tauri/platform";
import { OverlayNav } from "../../shell/TitleBar";
import { WindowControls } from "../../shell/WindowControls";
import { Heading } from "../../../shared/ui/Heading";
import { SearchView } from "../surfaces/lazySurfaces";
import { type ComponentProps, Suspense, useMemo } from "react";
import { isListedConversation } from "../../../shared/model/host-contracts/delegation";

type Props = Omit<ComponentProps<typeof SearchView>, "sessions"> & {
  lockSnapshot: ReturnType<typeof useLockSnapshot>;
};

/** Keep the boundary mounted so opening a dialog can wait without showing a
 * placeholder window. Expanding the same search keeps its results and focus. */
export function LiveSearchView(props: Props) {
  const t = useT();
  const page = props.presentation !== "dialog";
  return (
    <>
      {props.open && page ? (
        <Heading as="h1" size="heading" className="sr-only">
          {t("Search")}
        </Heading>
      ) : null}
      <Suspense fallback={page ? <SearchLoading {...props} /> : null}>
        {props.open ? (
          <RecoveryBoundary onBack={props.onClose}>
            <SearchWithSessions {...props} />
          </RecoveryBoundary>
        ) : null}
      </Suspense>
    </>
  );
}

/** Search adopts accumulated streamed text with the next structural update. */
function SearchWithSessions({ lockSnapshot, ...props }: Props) {
  useLocale();
  const live = useSessionsSelector((sessions) => sessions, isTextOnlyChange);
  const sessions = useMemo(
    () =>
      live.filter(
        (session) =>
          !session.inboxAsk &&
          isListedConversation(session) &&
          !isProjectLockedIn(lockSnapshot, session.cwd),
      ),
    [live, lockSnapshot],
  );
  return <SearchView {...props} sessions={sessions} />;
}

function SearchLoading({
  besideRail,
  compactRail,
  onClose,
  onToggleSidebar,
}: Pick<
  ComponentProps<typeof SearchView>,
  "besideRail" | "compactRail" | "onClose" | "onToggleSidebar"
>) {
  const t = useT();
  const body = (
    <SurfaceLoading
      title={t("Loading…")}
      slowDescription={t("{p0} is taking longer to load. You can return to the workspace.", {
        p0: t("Search"),
      })}
    />
  );
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PaneHeader
        dragRegion
        chromeInset={!besideRail ? true : compactRail ? "compact" : false}
        leading={
          besideRail ? null : <OverlayNav onBack={onClose} onToggleSidebar={onToggleSidebar} />
        }
        trailing={IS_MAC ? null : <WindowControls />}
      >
        <div className="min-w-0 flex-1 px-2">
          <Skeleton
            aria-hidden
            placeholder={<SkeletonBar height="var(--ui-control-height-compact)" />}
          />
        </div>
      </PaneHeader>
      {body}
    </div>
  );
}
