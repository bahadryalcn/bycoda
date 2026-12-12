import { t } from "../../../shared/i18n";
import { themePalette } from "../../../shared/theme/palette";
import {
  THEME_DARK_LIGHTNESS_DEFAULT,
  THEME_HUE_DEFAULT,
  THEME_SATURATION_DEFAULT,
} from "./appearance";

/** A theme palette: the surface tint (hue, saturation, dark lightness) and its accent. */
export type ThemePalettePreset = {
  name: string;
  /** The one-line description, translated when read. */
  note: () => string;
  hue: number;
  saturation: number;
  lightness: number;
  accent: string;
};

export const THEME_PALETTE_PRESETS: readonly ThemePalettePreset[] = [
  {
    name: "bycoda",
    note: () => t("Cool silver, quiet surfaces"),
    hue: THEME_HUE_DEFAULT,
    saturation: THEME_SATURATION_DEFAULT,
    lightness: THEME_DARK_LIGHTNESS_DEFAULT,
    accent: themePalette.hexA3ACB8,
  },
  {
    name: "Olive",
    note: () => t("A softer green workspace"),
    hue: 150,
    saturation: 22,
    lightness: 7,
    accent: themePalette.hex69b68e,
  },
  {
    name: "Tide",
    note: () => t("Clear blue, a little air"),
    hue: 205,
    saturation: 30,
    lightness: 7,
    accent: themePalette.hex65b4db,
  },
  {
    name: "Kiln",
    note: () => t("Warm clay, mellow light"),
    hue: 25,
    saturation: 24,
    lightness: 7,
    accent: themePalette.hexdba276,
  },
  {
    name: "Dusk",
    note: () => t("Muted violet, evening calm"),
    hue: 275,
    saturation: 24,
    lightness: 7,
    accent: themePalette.hexb297d4,
  },
  {
    name: "Ink",
    note: () => t("A study in neutral tones"),
    hue: 216,
    saturation: 0,
    lightness: 5,
    accent: themePalette.hexb8b8b8,
  },
];

/**
 * The palette whose surface tint matches. Only surface values count: an accent override never
 * unselects a palette, and hue is meaningless at zero saturation (Ink is the neutral palette).
 * No match means the user's own custom surface colors are active.
 */
export function matchThemePalette(a: {
  themeHue: number;
  themeSaturation: number;
  themeDarkLightness: number;
}) {
  return THEME_PALETTE_PRESETS.find(
    (p) =>
      p.saturation === a.themeSaturation &&
      p.lightness === a.themeDarkLightness &&
      (p.saturation === 0 || p.hue === a.themeHue),
  );
}
