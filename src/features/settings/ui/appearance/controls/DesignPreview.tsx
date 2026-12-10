import { convertFileSrc } from "@tauri-apps/api/core";
import { t } from "../../../../../shared/i18n";
import { Text } from "../../../../../shared/ui/Text";
import { WorkingIndicator } from "../../../../../shared/ui/WorkingIndicator";
import type { CSSProperties } from "react";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { chatBackgroundKind } from "../../../../../shared/lib/chatBackgroundKind";
import { CrewScene } from "../../../../sessions/public/CrewScene";
import { ChatBackgroundMedia } from "../../ChatBackgroundMedia";
import {
  loadMotionChoice,
  useBackgroundPlaybackEnabled,
  usePrefersReducedMotion,
  useMotionWindowVisible,
} from "../../../model/decorativeMotion";
import type { DesignDraft, DesignKind } from "../../../model/designs";
import { isActiveJob, useAppearanceJobs } from "../../../runtime/appearanceJobs";
import { Skeleton, SkeletonBar } from "../../../../../shared/ui/Skeleton";
import { StatusText } from "../../../../../shared/ui/StatusText";
import { generationRunningLabel } from "./ThemeGenerationActivity";
import { workingIndicatorColor } from "../../../model/workingIndicator";
import {
  loadCrewGrowthEnabled,
  loadCrewSceneEnabled,
  loadCrewTheme,
} from "../../../model/settings";
import { LiveBackgroundCanvas } from "../../LiveBackgroundCanvas";

/**
 * The real renderer previews a draft while active preferences remain untouched. Before the first
 * draft of a running generation arrives, the shared image shimmer holds its place.
 */
export function DesignPreview({ kind, draft }: { kind: DesignKind; draft: DesignDraft | null }) {
  const generating = useAppearanceJobs().find(
    (job) => job.kind === kind && !job.look && isActiveJob(job),
  );
  const reduced = usePrefersReducedMotion();
  const visible = useMotionWindowVisible();
  useBackgroundPlaybackEnabled(); // Re-renders when the choice below changes.
  // A preset without its own switch follows the owner's choice, as it does once applied.
  const plays = (draft?.look.motion?.motionChoice ?? loadMotionChoice()) && !reduced && visible;
  const working = draft?.kind === "motion" ? draft.look.working : undefined;
  const crew = draft?.look.motion;
  const showCrew =
    crew?.showCrew ??
    ((crew?.crewTheme !== undefined || crew?.crewGrowth !== undefined) && loadCrewSceneEnabled());
  return (
    <div
      {...surfaceAttributes({ frame: "pane", radius: "preview" }, "design-studio-preview")}
      data-creation-preview
    >
      {!draft && generating ? (
        <div className="design-studio-generating">
          <span className="design-studio-skeleton">
            <Skeleton
              delay={false}
              label={generationRunningLabel(generating)}
              className="absolute inset-0"
              placeholder={<SkeletonBar height="100%" className="absolute inset-0" />}
            />
          </span>
          <StatusText tone="running">{generationRunningLabel(generating)}</StatusText>
        </div>
      ) : !draft ? (
        <EmptyState
          context="panel"
          illustration="preview-waiting"
          title={t("Your preview appears here")}
          description={t("Describe what you want, or open a saved design.")}
        />
      ) : draft.kind === "motion" ? (
        <div className="design-studio-motion">
          {draft.look.live && draft.look.live.scene !== "none" ? (
            <LiveBackgroundCanvas
              effect={draft.look.live.scene}
              intensity={draft.look.live.intensity}
              // These scenes move with a reply, so the preview plays a sample one.
              demoSpeech
              draft
              still={!plays}
              className="absolute inset-0"
            />
          ) : null}
          {showCrew ? (
            <CrewScene
              workingCount={3}
              paused={!plays}
              preview={{
                theme: crew?.crewTheme ?? loadCrewTheme(),
                growth: crew?.crewGrowth ?? loadCrewGrowthEnabled(),
                motion: plays,
              }}
            />
          ) : null}
          {working ? (
            <div
              {...surfaceAttributes(
                { variant: "inset", radius: "row" },
                "design-studio-working-sample flex items-center gap-2 p-2",
              )}
              data-project-working
              data-working-preview={working.style}
              data-working-preview-motion={plays ? "on" : "off"}
              style={
                {
                  "--ui-working-row-color": workingIndicatorColor(working) ?? undefined,
                  "--ui-working-row-strength": working.strength / 100,
                } as CSSProperties
              }
            >
              <WorkingIndicator />
              <Text size="caption">{t("Working projects")}</Text>
            </div>
          ) : null}
          {!working && !showCrew && (!draft.look.live || draft.look.live.scene === "none") ? (
            <Text tone="muted">{t("No animated background or crew in this preset.")}</Text>
          ) : null}
        </div>
      ) : draft.path ? (
        chatBackgroundKind(draft.path) === "image" ? (
          <img
            className="design-studio-preview-image"
            src={convertFileSrc(draft.path)}
            alt={t("Design preview")}
            decoding="async"
          />
        ) : (
          <ChatBackgroundMedia path={draft.path} />
        )
      ) : null}
    </div>
  );
}
