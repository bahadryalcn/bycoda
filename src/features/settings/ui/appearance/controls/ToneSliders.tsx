import type { CSSProperties } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { useColorScheme } from "../../../../../shared/hooks/useColorScheme";
import {
  THEME_DARK_LIGHTNESS_DEFAULT,
  THEME_DARK_LIGHTNESS_MAX,
  THEME_DARK_LIGHTNESS_MIN,
  THEME_HUE_DEFAULT,
  THEME_HUE_MAX,
  THEME_HUE_MIN,
  THEME_SATURATION_DEFAULT,
  THEME_SATURATION_MAX,
  THEME_SATURATION_MIN,
  applyThemeDarkLightness,
  applyThemeTint,
} from "../../../model/appearance";
import {
  APPEARANCE_DEFAULTS,
  applyAppearancePreferences,
} from "../../../model/appearancePreferences";
import { APPEARANCE_RANGES } from "../../../model/themeRanges";
import { Group, Row } from "../../../../../shared/ui/settings";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { DraftSlider } from "./DraftSlider";
import "./ThemeControls.css";
import { generatorSession } from "./themeGeneratorSession";

/** The hue slider's rainbow: seven stops at one lightness, built from the wheel itself. */
const HUE_TRACK = `linear-gradient(to right, ${[0, 60, 120, 180, 240, 300, 360]
  .map((stop) => `hsl(${stop} 80% 55%)`)
  .join(", ")})`;
const HUE_TRACK_STYLE = { "--ui-hue-track": HUE_TRACK } as CSSProperties;

/** The Tone group: hue, saturation, depth (dark only) and surface contrast, with one reset. */
export function ToneSliders({ appearance }: { appearance: AppearanceSettings }) {
  useLocale();
  const light = useColorScheme() === "light";
  const { themeHue: hue, themeSaturation: saturation, themeDarkLightness: depth } = appearance;
  const { surfaceContrast } = appearance.preferences;
  const modified =
    hue !== THEME_HUE_DEFAULT ||
    saturation !== THEME_SATURATION_DEFAULT ||
    depth !== THEME_DARK_LIGHTNESS_DEFAULT ||
    surfaceContrast !== APPEARANCE_DEFAULTS.surfaceContrast;
  const reset = () => {
    generatorSession.invalidateImageIntent();
    appearance.onTint(THEME_HUE_DEFAULT, THEME_SATURATION_DEFAULT);
    appearance.onDarkLightness(THEME_DARK_LIGHTNESS_DEFAULT);
    appearance.onPreferences({
      ...appearance.preferences,
      surfaceContrast: APPEARANCE_DEFAULTS.surfaceContrast,
    });
  };
  return (
    <Group title={t("Color tone")} modified={modified} resetLabel={t("Reset tone")} onReset={reset}>
      <Row id="hue" label={t("Hue")}>
        <div className="theme-hue-field" style={HUE_TRACK_STYLE}>
          <DraftSlider
            label={t("Hue")}
            className="theme-hue-slider"
            value={hue}
            format={(next) => `${next}°`}
            min={THEME_HUE_MIN}
            max={THEME_HUE_MAX}
            apply={(next) => applyThemeTint(next, saturation)}
            commit={(next) => appearance.onTint(next, saturation)}
          />
        </div>
      </Row>
      <Row id="saturation" label={t("Saturation")}>
        <DraftSlider
          label={t("Saturation")}
          value={saturation}
          format={(next) => `${next}%`}
          min={THEME_SATURATION_MIN}
          max={THEME_SATURATION_MAX}
          apply={(next) => applyThemeTint(hue, next)}
          commit={(next) => appearance.onTint(hue, next)}
        />
      </Row>
      {light ? null : (
        <Row
          id="dark-lightness"
          label={t("Depth")}
          info={t("How light the dark theme's surfaces are. Higher is lighter.")}
        >
          <DraftSlider
            label={t("Depth")}
            value={depth}
            format={String}
            min={THEME_DARK_LIGHTNESS_MIN}
            max={THEME_DARK_LIGHTNESS_MAX}
            apply={applyThemeDarkLightness}
            commit={appearance.onDarkLightness}
          />
        </Row>
      )}
      <Row
        id="surface-contrast"
        label={t("Surface contrast")}
        description={t("How strongly cards, fields and dialogs lift off the canvas.")}
      >
        <DraftSlider
          label={t("Surface contrast")}
          value={surfaceContrast}
          format={(next) => `${next}%`}
          min={APPEARANCE_RANGES.surfaceContrast.min}
          max={APPEARANCE_RANGES.surfaceContrast.max}
          step={5}
          apply={(next) =>
            applyAppearancePreferences({ ...appearance.preferences, surfaceContrast: next })
          }
          commit={(next) =>
            appearance.onPreferences({ ...appearance.preferences, surfaceContrast: next })
          }
        />
      </Row>
    </Group>
  );
}
