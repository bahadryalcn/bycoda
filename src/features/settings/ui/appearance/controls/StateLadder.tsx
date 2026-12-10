import { useSyncExternalStore } from "react";
import { themePalette } from "../../../../../shared/theme/palette";
import { t, useLocale } from "../../../../../shared/i18n";
import {
  INTERACTION_TINT_DEFAULT,
  applyInteractionTint,
  loadInteractionTint,
  saveInteractionTint,
  subscribeInteractionTint,
  type InteractionTintSource,
} from "../../../model/interactionTint";
import { Group, Row } from "../../../../../shared/ui/settings";
import { ColorSourceControl } from "./ColorSourceControl";
import { DraftSlider } from "./DraftSlider";
import "./ThemeControls.css";

const snapshot = () => JSON.stringify(loadInteractionTint());
const STRENGTH_MIN = 50;
const STRENGTH_MAX = 200;

/**
 * The Interaction states group: which color hover, selected and pressed mix in, and how strongly.
 * The theme preview already shows Rest, Hover, Selected and Pressed, so there is no second preview
 * here. Strength previews while dragging and is stored on release. The group's reset restores the
 * whole record.
 */
export function StateLadder() {
  useLocale();
  const stored = useSyncExternalStore(subscribeInteractionTint, snapshot, snapshot);
  const value = JSON.parse(stored) as ReturnType<typeof loadInteractionTint>;
  const update = (change: Partial<typeof value>) => saveInteractionTint({ ...value, ...change });
  return (
    <Group
      title={t("Interaction states")}
      modified={stored !== JSON.stringify(INTERACTION_TINT_DEFAULT)}
      resetLabel={t("Reset interaction states")}
      onReset={() => saveInteractionTint(INTERACTION_TINT_DEFAULT)}
    >
      <Row
        id="interaction-tint"
        controlWidth="fill"
        label={t("Interaction color")}
        description={t("The color that hover, selected and pressed surfaces mix in.")}
      >
        <ColorSourceControl<InteractionTintSource>
          label={t("Interaction color")}
          value={value.source}
          options={[
            { value: "neutral", label: t("Neutral") },
            { value: "theme", label: t("Theme") },
            { value: "accent", label: t("Accent") },
            { value: "custom", label: t("Custom") },
          ]}
          onChange={(source) => update({ source })}
          customColor={value.customColor ?? themePalette.hexA3ACB8}
          customLabel={t("Custom color")}
          onCustomColorChange={(customColor) => update({ source: "custom", customColor })}
        />
      </Row>
      <Row
        id="interaction-strength"
        label={t("Strength")}
        description={t("How far each state moves away from rest.")}
      >
        <DraftSlider
          label={t("Interaction strength")}
          value={value.strength}
          format={(next) => `${next}%`}
          min={STRENGTH_MIN}
          max={STRENGTH_MAX}
          apply={(strength) => applyInteractionTint({ ...value, strength })}
          commit={(strength) => update({ strength })}
        />
      </Row>
    </Group>
  );
}
