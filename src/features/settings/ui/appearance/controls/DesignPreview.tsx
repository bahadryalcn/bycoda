import { convertFileSrc } from "@tauri-apps/api/core";
import { t } from "../../../../../shared/i18n";
import { Text } from "../../../../../shared/ui/Text";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { chatBackgroundKind } from "../../../../../shared/lib/chatBackgroundKind";
import { CrewScene } from "../../../../sessions/public/CrewScene";
import { ChatBackgroundMedia } from "../../ChatBackgroundMedia";
import {
  loadMotionChoice,
  useBackgroundPlaybackEnabled,
  usePrefersReducedMotion,
} from "../../../model/decorativeMotion";
import type { DesignDraft } from "../../../model/designs";
import { LiveBackgroundCanvas } from "../../LiveBackgroundCanvas";

/** The real renderer previews a draft while active preferences remain untouched. */
export function DesignPreview({ draft }: { draft: DesignDraft | null }) {
  const reduced = usePrefersReducedMotion();
  useBackgroundPlaybackEnabled(); // Re-renders when the choice below changes.
  // A preset without its own switch follows the owner's choice, as it does once applied.
  const plays = (draft?.look.motion?.motionChoice ?? loadMotionChoice()) && !reduced;
  return (
    <div
      {...surfaceAttributes({ frame: "pane", radius: "preview" }, "design-studio-preview")}
      data-creation-preview
    >
      {!draft ? (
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
          ) : draft.look.motion?.showCrew ? (
            <CrewScene
              workingCount={3}
              paused={!plays}
              preview={{
                theme: draft.look.motion.crewTheme,
                growth: draft.look.motion.crewGrowth,
                motion: plays,
              }}
            />
          ) : (
            <Text tone="muted">{t("Crew hidden")}</Text>
          )}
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
