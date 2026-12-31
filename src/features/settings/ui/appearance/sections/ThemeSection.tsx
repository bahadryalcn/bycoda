import { t, useLocale } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { Download } from "../../../../../shared/ui/icons";
import { Group, Row, Segmented } from "../../../../../shared/ui/settings";
import { AppearanceSaveFeedback, type AppearanceSettings } from "../../useAppearanceSettings";
import { isDefaultAccent } from "../../AppearancePreviews";
import {
  ACCENT_COLOR_DEFAULT,
  THEME_DARK_LIGHTNESS_DEFAULT,
  THEME_HUE_DEFAULT,
  THEME_PREFERENCE_DEFAULT,
  THEME_SATURATION_DEFAULT,
  type ThemePreference,
} from "../../../model/appearance";
import {
  APPEARANCE_DEFAULTS,
  CANVAS_BACKGROUND_DEFAULT,
} from "../../../model/appearancePreferences";
import { openImportAppearance } from "../community/shareBridge";
import { AccentRing } from "../controls/AccentRing";
import { CanvasBackgroundRow } from "../controls/CanvasBackgroundRow";
import { PaletteCards } from "../controls/PaletteCards";
import { ThemePreview } from "../controls/ThemePreview";
import { SavedThemes } from "../controls/SavedThemes";
import { SaveLookButton } from "../controls/SaveLookButton";
import { StateLadder } from "../controls/StateLadder";
import { ToneSliders } from "../controls/ToneSliders";
import { AppearancePreviewLayout } from "./AppearancePreviewLayout";
import { AppearanceSection } from "./AppearanceSection";
import { generatorSession } from "../controls/themeGeneratorSession";
import "./ThemeSection.css";

/**
 * Theme tab: a live preview docked beside four groups. Theme holds the scheme, palettes, accent
 * and background tone; Saved themes keeps every saved look visible with save and import in its
 * header; Tone and Interaction states hold the fine tuning with their own resets. Generation sits
 * under the tabs because it changes every Appearance topic. Every control writes through the
 * existing setters.
 */
export function ThemeSection({ appearance }: { appearance: AppearanceSettings }) {
  useLocale();
  // The palettes set tint and depth, so the Theme reset restores them along with the accent.
  const colorsModified =
    appearance.themeHue !== THEME_HUE_DEFAULT ||
    appearance.themeSaturation !== THEME_SATURATION_DEFAULT ||
    appearance.themeDarkLightness !== THEME_DARK_LIGHTNESS_DEFAULT ||
    !isDefaultAccent(appearance.accentColor) ||
    appearance.preferences.accentReadability !== APPEARANCE_DEFAULTS.accentReadability ||
    appearance.preferences.surfaceContrast !== APPEARANCE_DEFAULTS.surfaceContrast ||
    appearance.preferences.canvasBackground !== CANVAS_BACKGROUND_DEFAULT;
  const resetColors = () => {
    generatorSession.invalidateImageIntent();
    appearance.onTint(THEME_HUE_DEFAULT, THEME_SATURATION_DEFAULT);
    appearance.onDarkLightness(THEME_DARK_LIGHTNESS_DEFAULT);
    appearance.onAccentColor(ACCENT_COLOR_DEFAULT);
    // Accent readability and the background tone are color preferences, so they reset here too.
    appearance.onPreferences({
      ...appearance.preferences,
      accentReadability: APPEARANCE_DEFAULTS.accentReadability,
      surfaceContrast: APPEARANCE_DEFAULTS.surfaceContrast,
      canvasBackground: CANVAS_BACKGROUND_DEFAULT,
    });
  };
  return (
    <AppearanceSection id="colors" title={t("Theme and colors")}>
      <AppearancePreviewLayout
        previewWidth="balanced"
        preview={<ThemePreview appearance={appearance} />}
      >
        {/* One topic column: it spaces the groups, so each keeps no gap of its own. */}
        <div className="settings-topics">
          <Group
            title={t("Theme")}
            modified={colorsModified || appearance.themePreference !== THEME_PREFERENCE_DEFAULT}
            resetLabel={t("Reset colors")}
            onReset={() => {
              resetColors();
              appearance.onThemePreference(THEME_PREFERENCE_DEFAULT);
            }}
          >
            <Row id="theme" label={t("Color scheme")}>
              <Segmented<ThemePreference>
                label={t("Color scheme")}
                value={appearance.themePreference}
                options={[
                  { value: "system", label: t("System") },
                  { value: "light", label: t("Light") },
                  { value: "dark", label: t("Dark") },
                ]}
                onChange={appearance.onThemePreference}
              />
            </Row>
            <Row id="theme-palettes" stacked label={t("Theme palettes")}>
              <PaletteCards appearance={appearance} />
            </Row>
            <Row
              id="accent-color"
              controlWidth="fill"
              label={t("Accent color")}
              modified={!isDefaultAccent(appearance.accentColor)}
              onReset={() => {
                generatorSession.invalidateImageIntent();
                appearance.onAccentColor(ACCENT_COLOR_DEFAULT);
              }}
            >
              <AccentRing appearance={appearance} />
            </Row>
            <Row
              id="accent-readability"
              label={t("Accent readability")}
              info={t("Strong keeps text on the accent at 7:1 contrast or higher.")}
            >
              <Segmented<"auto" | "strong">
                label={t("Accent readability")}
                value={appearance.preferences.accentReadability}
                options={[
                  { value: "auto", label: t("Auto") },
                  { value: "strong", label: t("Strong") },
                ]}
                onChange={(accentReadability) =>
                  appearance.onPreferences({ ...appearance.preferences, accentReadability })
                }
              />
            </Row>
            <CanvasBackgroundRow appearance={appearance} />
          </Group>
          <Group
            id="saved-themes"
            title={t("Saved themes")}
            action={
              <div className="theme-saved-header-actions">
                <SaveLookButton appearance={appearance} />
                <Button
                  variant="secondary"
                  size="sm"
                  startIcon={<Download />}
                  onClick={() => openImportAppearance()}
                >
                  {t("Import")}
                </Button>
              </div>
            }
          >
            <SavedThemes appearance={appearance} showSave={false} />
          </Group>
          <ToneSliders appearance={appearance} />
          <StateLadder />
          <AppearanceSaveFeedback
            settingIds={[
              "theme",
              "accent-color",
              "hue",
              "saturation",
              "dark-lightness",
              "surface-contrast",
              "interaction-tint",
              "interaction-strength",
            ]}
          />
        </div>
      </AppearancePreviewLayout>
    </AppearanceSection>
  );
}
