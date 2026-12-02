import { LiveStreamPanel } from "../../../live-stream";
import { useT } from "../../../../shared/i18n";
import { PaneHeader } from "../../../../shared/ui/PaneHeader";

/** Live streaming uses this computer's OBS and accounts in every Social workspace. */
export function LiveScreen() {
  const t = useT();
  return (
    <div className="social-shell-panel">
      <PaneHeader title={t("This computer")} />
      <LiveStreamPanel />
    </div>
  );
}
