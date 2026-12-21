import type { ReactNode } from "react";
import { t } from "../../../shared/i18n";
import { useDragResize } from "../../../shared/hooks/useDragResize";
import { Sash } from "../../../shared/ui/Sash";
import { surfaceAttributes } from "../../../shared/ui/Surface";

let rememberedWidth = 440;
export function InboxBoardInspector({ label, children }: { label?: string; children: ReactNode }) {
  const resize = useDragResize({
    direction: "left",
    min: 280,
    max: () => Math.min(840, window.innerWidth * 0.65),
    defaultWidth: 440,
    initial: rememberedWidth,
    onCommit: (width) => {
      rememberedWidth = width;
    },
  });
  return (
    <aside
      ref={resize.setPaneRef}
      {...surfaceAttributes(
        { frame: "pane", edge: "responsive-start" },
        "jira-board-detail relative",
      )}
      aria-label={label}
    >
      <Sash
        {...resize.sashProps}
        label={t("Resize issue details")}
        className="absolute inset-y-0 start-0 @max-[44rem]/inbox:hidden"
      />
      {children}
    </aside>
  );
}
