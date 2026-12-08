import { useContext, type ReactNode } from "react";
import type { BackgroundSessionTarget } from "../../../features/tasks/model/backgroundSession";
import { CrewsPage } from "../../../features/crews/ui/page/CrewsPage";
import { IS_MAC } from "../../../platform/tauri/platform";
import { OverlayNav } from "../../shell/TitleBar";
import { ToolNavigation, ToolNavigationContext } from "../../shell/ToolNavigation";
import { WindowControls } from "../../shell/WindowControls";

export type CrewsSurfaceProps = {
  cwd: string;
  embedded?: boolean;
  onClose?: () => void;
  onToggleSidebar?: () => void;
  besideRail?: boolean;
  compactRail?: boolean;
  onOpenSession?: (target: BackgroundSessionTarget) => void | Promise<void>;
  renderCoordinator?: (target: BackgroundSessionTarget) => ReactNode;
};

/** The app's window chrome around the Crews page, as the Social view does for its header. */
export function CrewsSurface({
  embedded = false,
  besideRail,
  compactRail,
  onClose,
  onToggleSidebar,
  ...page
}: CrewsSurfaceProps) {
  if (embedded) return <CrewsPage {...page} embedded />;
  const chromeInset = !besideRail ? true : compactRail ? "compact" : false;
  const leading =
    besideRail || !onClose ? null : (
      <OverlayNav onBack={onClose} onToggleSidebar={onToggleSidebar} />
    );
  const trailing = IS_MAC ? null : <WindowControls />;
  // With the grouped tool navigation the tool tabs take the page title's place, as in other tools.
  const grouped = !!useContext(ToolNavigationContext)?.active;
  return (
    <CrewsPage
      {...page}
      chromeInset={chromeInset}
      leading={leading}
      trailing={trailing}
      navigation={grouped ? <ToolNavigation /> : undefined}
    />
  );
}
