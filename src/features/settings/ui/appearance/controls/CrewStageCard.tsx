/** Different job: Crew-stage preview renders a scene; its controls retain shared presentation. */
import { useSyncExternalStore } from "react";
import { CrewScene } from "../../../../sessions/public/CrewScene";
import { useStoredPreferenceState } from "../../../../../shared/hooks/useStoredPreferenceState";
import { t, useLocale } from "../../../../../shared/i18n";
import { Select } from "../../../../../shared/ui/Select";
import {
  CREW_GROWTH_ENABLED_DEFAULT,
  CREW_SCENE_ENABLED_DEFAULT,
  TAB_ANIMATIONS_ENABLED_DEFAULT,
  loadCrewGrowthEnabled,
  loadCrewSceneEnabled,
  loadCrewTheme,
  loadTabAnimationsEnabled,
  saveCrewGrowthEnabled,
  saveCrewSceneEnabled,
  saveCrewTheme,
  saveTabAnimationsEnabled,
  subscribeCrewGrowthEnabled,
  subscribeCrewSceneEnabled,
  subscribeCrewTheme,
  subscribeTabAnimationsEnabled,
  type CrewTheme,
} from "../../../model/settings";
import {
  FOLLOW_SYSTEM_MOTION_DEFAULT,
  PAUSE_BACKGROUNDS_UNFOCUSED_DEFAULT,
  saveDecorativeMotionEnabled,
  saveFollowSystemMotionEnabled,
  savePauseBackgroundsUnfocused,
  useDecorativeMotionPreference,
  useFollowSystemMotionEnabled,
  usePauseBackgroundsUnfocused,
  usePrefersReducedMotion,
  useSavedMotionChoice,
} from "../../../model/decorativeMotion";
import { Group, Row, Toggle } from "../../../../../shared/ui/settings";
import { resetCrew, resetMotion } from "../appearanceResets";
import { DesignStudioButton } from "./DesignStudioButton";
import "./CrewStageCard.css";

/** Real ambient scene with its preference controls and independent reset scopes. */
export function CrewStageCard() {
  useLocale();
  const theme = useSyncExternalStore(subscribeCrewTheme, loadCrewTheme, loadCrewTheme);
  const decorative = useDecorativeMotionPreference();
  const decorativeChoice = useSavedMotionChoice();
  const followSystem = useFollowSystemMotionEnabled();
  const reducedMotion = usePrefersReducedMotion();
  const pauseUnfocused = usePauseBackgroundsUnfocused();
  const [visible, setVisible] = useStoredPreferenceState(
    loadCrewSceneEnabled,
    subscribeCrewSceneEnabled,
  );
  const [growth, setGrowth] = useStoredPreferenceState(
    loadCrewGrowthEnabled,
    subscribeCrewGrowthEnabled,
  );
  const [tabs, setTabs] = useStoredPreferenceState(
    loadTabAnimationsEnabled,
    subscribeTabAnimationsEnabled,
  );
  const growthLabel = theme === "classic" ? t("Grow with context") : t("Color with context");
  return (
    <>
      <Group
        title={t("Agent crew")}
        action={<DesignStudioButton kind="motion" label={t("Create motion preset")} />}
        modified={
          visible !== CREW_SCENE_ENABLED_DEFAULT ||
          growth !== CREW_GROWTH_ENABLED_DEFAULT ||
          theme !== "classic"
        }
        resetLabel={t("Reset crew")}
        onReset={resetCrew}
      >
        <Row id="crew-scene" label={t("Show agent crew")}>
          <Toggle
            label={t("Agent crew")}
            on={visible}
            onChange={(next) => {
              saveCrewSceneEnabled(next);
              setVisible(next);
            }}
          />
        </Row>
        {/* The stage renders in the theme row's feedback slot while the crew is on; the Row (feedbackPosition="start")
            places it above the picker so the group opens with the hero. Off, it is not rendered. */}
        <Row
          id="crew-theme"
          controlWidth="fill"
          feedbackPosition="start"
          label={t("Crew theme")}
          dependsOn={visible}
          feedback={
            visible ? (
              <div className="crew-stage-card">
                <CrewScene
                  workingCount={3}
                  crew={
                    theme === "classic" && !growth
                      ? Array.from({ length: 6 }, (_, id) => ({
                          role: id === 2 ? "lead" : id === 3 ? "advisor" : "subagent",
                          working: id === 0 || id === 2 || id === 3,
                          context: [0.15, 0.35, 0.5, 0.7, 0.9, 1][id],
                        }))
                      : undefined
                  }
                />
              </div>
            ) : undefined
          }
        >
          <Select
            hideLabel
            label={t("Crew theme")}
            value={theme}
            disabled={!visible}
            options={[
              { value: "classic", label: t("Classic crew") },
              { value: "star-wars", label: t("Star Wars") },
              { value: "lotr", label: t("The Lord of the Rings") },
              { value: "matrix", label: t("The Matrix") },
            ]}
            onValueChange={(value) => saveCrewTheme(value as CrewTheme)}
          />
        </Row>
        <Row id="crew-growth" label={growthLabel} dependsOn={visible}>
          <Toggle
            label={growthLabel}
            on={growth}
            onChange={(next) => {
              saveCrewGrowthEnabled(next);
              setGrowth(next);
            }}
          />
        </Row>
      </Group>
      <Group
        title={t("Motion")}
        modified={
          tabs !== TAB_ANIMATIONS_ENABLED_DEFAULT ||
          // Any stored choice counts, even one equal to the automatic value: an explicit Off also
          // stops chosen backgrounds and audio feedback, which the automatic default keeps.
          decorativeChoice !== undefined ||
          followSystem !== FOLLOW_SYSTEM_MOTION_DEFAULT ||
          pauseUnfocused !== PAUSE_BACKGROUNDS_UNFOCUSED_DEFAULT
        }
        resetLabel={t("Reset motion")}
        onReset={resetMotion}
      >
        <Row
          id="follow-system-motion"
          label={t("Follow system setting")}
          info={t("Reduced motion in your system turns decorative and tab animations off.")}
        >
          <Toggle
            label={t("Follow system setting")}
            on={followSystem}
            onChange={saveFollowSystemMotionEnabled}
          />
        </Row>
        <Row
          id="decorative-motion"
          label={t("Decorative animations")}
          dependsOn={!reducedMotion}
          description={
            reducedMotion
              ? t("Your system requests reduced motion, so decorative animations stay still.")
              : undefined
          }
          info={t("Background effects, project icons and the agent crew scene.")}
        >
          <Toggle
            label={t("Decorative animations")}
            on={decorative}
            disabled={reducedMotion}
            onChange={saveDecorativeMotionEnabled}
          />
        </Row>
        <Row
          id="pause-backgrounds-unfocused"
          label={t("Pause backgrounds when unfocused")}
          info={t("Animated chat and live backgrounds hold still while another app is in front.")}
          dependsOn={decorative && !reducedMotion}
          disabledReason={reducedMotion ? undefined : t("Decorative animations are off.")}
        >
          <Toggle
            label={t("Pause backgrounds when unfocused")}
            on={pauseUnfocused}
            onChange={savePauseBackgroundsUnfocused}
            disabled={!decorative || reducedMotion}
          />
        </Row>
        <Row
          id="tab-animations"
          label={t("Tab animations")}
          info={t("Slide tabs as they open and close. Off makes tab changes instant.")}
          dependsOn={!reducedMotion}
          disabledReason={t("Your system requests reduced motion.")}
        >
          <Toggle
            label={t("Tab animations")}
            on={tabs}
            disabled={reducedMotion}
            onChange={(next) => {
              saveTabAnimationsEnabled(next);
              setTabs(loadTabAnimationsEnabled());
            }}
          />
        </Row>
      </Group>
    </>
  );
}
