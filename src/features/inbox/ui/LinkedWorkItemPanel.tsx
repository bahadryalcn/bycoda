import { surfaceAttributes } from "../../../shared/ui/Surface";
import { t, useLocale } from "../../../shared/i18n";
import { useDragResize } from "../../../shared/hooks/useDragResize";
import { Button } from "../../../shared/ui/Button";
import { Sash } from "../../../shared/ui/Sash";
import { InboxDetailSkeleton } from "./InboxLoadingSkeletons";
import { Text } from "../../../shared/ui/Text";
import { hasActiveOverlay } from "../../../shared/ui/overlay";
import type { LinkedWorkItem } from "../../sessions";
import { useEffect, useRef } from "react";
import { X } from "../../../shared/ui/icons";
import { lazySurface } from "../../../shared/ui/lazySurface";
import type { WorkItemDocumentProps } from "./WorkItemDocument";

const WorkItemDocument = lazySurface(
  async () => ({ default: (await import("./WorkItemDocument")).WorkItemDocument }),
  {
    fallback: (
      <div className="p-4">
        <InboxDetailSkeleton />
      </div>
    ),
  },
);

const LINKED_PANEL_MIN_WIDTH = 360;
const LINKED_PANEL_DEFAULT_WIDTH = 520;
let rememberedLinkedPanelWidth = LINKED_PANEL_DEFAULT_WIDTH;

export const LinkedWorkItemPanel = Object.assign(LinkedPanel, {
  preload: WorkItemDocument.preload,
});

function LinkedPanel({
  target,
  visible = true,
  onClose,
  ...props
}: Omit<WorkItemDocumentProps, "target"> & { target: LinkedWorkItem; onClose: () => void }) {
  useLocale();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const kindLabel = target.kind === "pr" ? t("pull request") : t("issue");
  const resize = useDragResize({
    min: LINKED_PANEL_MIN_WIDTH,
    max: () =>
      Math.max(
        LINKED_PANEL_MIN_WIDTH,
        Math.round(
          (typeof window === "undefined" ? LINKED_PANEL_DEFAULT_WIDTH / 0.65 : window.innerWidth) *
            0.65,
        ),
      ),
    defaultWidth: LINKED_PANEL_DEFAULT_WIDTH,
    initial: rememberedLinkedPanelWidth,
    direction: "left",
    onCommit: (width) => {
      rememberedLinkedPanelWidth = width;
    },
  });

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sync the window Escape listener with panel visibility.
  useEffect(() => {
    if (!visible) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || hasActiveOverlay()) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [visible]);

  return (
    <Text
      as="aside"
      size="inherit"
      tone="neutral"
      ref={resize.setPaneRef}
      aria-label={t("Linked {p0} #{p1}", { p0: kindLabel, p1: target.number })}
      aria-hidden={!visible}
      inert={!visible || undefined}
      data-linked-work-item-panel
      {...surfaceAttributes(
        { variant: "opaque-canvas", frame: "pane", edge: "left" },
        `relative min-h-0 max-w-full shrink-0 flex-col @max-[950px]/main-row:absolute @max-[950px]/main-row:inset-y-0 @max-[950px]/main-row:right-0 @max-[950px]/main-row:z-(--layer-pane-sheet) @max-[950px]/main-row:shadow-(--ui-elevation-floating) ${visible ? "flex linked-work-item-enter" : "hidden"}`,
      )}
    >
      <Sash
        {...resize.sashProps}
        appearance="hidden"
        label={t("Resize linked {p0} panel", { p0: kindLabel })}
        className="absolute inset-y-0 start-0"
      />
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        label={t("Close {p0} panel", { p0: kindLabel })}
        onClick={onClose}
        className="absolute end-2 top-1 z-1"
      >
        <X className="icon-sm" strokeWidth={1.5} />
      </Button>
      <WorkItemDocument {...props} target={target} visible={visible} />
    </Text>
  );
}
