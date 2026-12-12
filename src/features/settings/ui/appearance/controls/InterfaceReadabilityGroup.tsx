import { useSyncExternalStore } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { useColorScheme } from "../../../../../shared/hooks/useColorScheme";
import { DIFF_PALETTE_DEFAULT, type DiffPalette } from "../../../model/appearance";
import {
  applyGlassBlur,
  GLASS_BLUR_MAX,
  GLASS_BLUR_MIN,
  GLASS_BLUR_THEME_DEFAULT,
  loadGlassBlur,
  saveGlassBlur,
  subscribeGlassBlur,
} from "../../../model/glassBlur";
import {
  applyGlassOpacity,
  GLASS_OPACITY_MAX,
  GLASS_OPACITY_MIN,
  GLASS_OPACITY_THEME_DEFAULT,
  loadGlassOpacity,
  saveGlassOpacity,
  subscribeGlassOpacity,
} from "../../../model/glassOpacity";
import { DraftSlider } from "./DraftSlider";
import { AppearanceContrast } from "../../AppearanceContrast";
import { Text } from "../../../../../shared/ui/Text";
import { RadioTiles } from "../../RadioTiles";
import { Group, Row } from "../../../../../shared/ui/settings";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import "./InterfaceSections.css";

const DIFF_OPTIONS: readonly {
  value: DiffPalette;
  label: () => string;
  tag?: () => string;
}[] = [
  { value: "default", label: () => t("Red & green") },
  {
    value: "colorblind",
    label: () => t("Blue & orange"),
    tag: () => t("Colorblind-safe"),
  },
  { value: "high-contrast", label: () => t("Blue & orange · stronger") },
];

/**
 * Contrast, panel and menu blur and opacity, and diff colors. Diff colors are swatch cards, each painted with
 * its own palette.
 */
export function InterfaceReadabilityGroup({ appearance: a }: { appearance: AppearanceSettings }) {
  useLocale();
  const glassBlur = useSyncExternalStore(subscribeGlassBlur, loadGlassBlur, loadGlassBlur);
  const glassOpacity = useSyncExternalStore(
    subscribeGlassOpacity,
    loadGlassOpacity,
    loadGlassOpacity,
  );
  const scheme = useColorScheme() === "light" ? "light" : "dark";
  const themeBlur = GLASS_BLUR_THEME_DEFAULT[scheme];
  const themeOpacity = GLASS_OPACITY_THEME_DEFAULT[scheme];
  return (
    <Group title={t("Readability")}>
      <AppearanceContrast appearance={a} />
      <Row
        id="glass-blur"
        label={t("Panel and menu blur")}
        info={t(
          "Frosted blur behind menus, popovers, dialogs and floating panels. 0 shows them solid.",
        )}
        modified={glassBlur !== null}
        onReset={() => saveGlassBlur(null)}
      >
        <DraftSlider
          label={t("Panel and menu blur")}
          value={glassBlur ?? themeBlur}
          format={(next) => (next === 0 ? t("Off") : `${next}px`)}
          min={GLASS_BLUR_MIN}
          max={GLASS_BLUR_MAX}
          apply={applyGlassBlur}
          commit={saveGlassBlur}
        />
      </Row>
      <Row
        id="glass-opacity"
        label={t("Panel and menu opacity")}
        info={t(
          "How much the theme-tinted surface of menus, popovers, dialogs and floating panels covers what is behind them. 100% shows them solid without blur, which is lighter on performance; so is 0 px blur.",
        )}
        modified={glassOpacity !== null}
        onReset={() => saveGlassOpacity(null)}
      >
        <DraftSlider
          label={t("Panel and menu opacity")}
          value={glassOpacity ?? themeOpacity}
          format={(next) => (next === GLASS_OPACITY_MAX ? t("Solid") : `${next}%`)}
          min={GLASS_OPACITY_MIN}
          max={GLASS_OPACITY_MAX}
          apply={applyGlassOpacity}
          commit={saveGlassOpacity}
        />
      </Row>
      <Row
        id="diff-colors"
        stacked
        label={t("Diff colors")}
        info={t("Choose how added (+) and removed (−) lines are highlighted.")}
        modified={a.diffPalette !== DIFF_PALETTE_DEFAULT}
        onReset={() => a.onDiffPalette(DIFF_PALETTE_DEFAULT)}
      >
        <RadioTiles
          label={t("Diff colors")}
          className="diff-swatches"
          tileClassName="diff-swatch-card diff-swatch"
          value={a.diffPalette}
          onChange={a.onDiffPalette}
          options={DIFF_OPTIONS.map((option) => ({
            value: option.value,
            data: { "data-palette": option.value },
            children: (
              <>
                <span className="diff-swatch-bars" aria-hidden="true">
                  <span />
                  <span />
                </span>
                <Text as="span" size="caption" tone="inherit" leading="inherit">
                  {option.label()}
                </Text>
                {option.tag ? (
                  <Text
                    as="span"
                    size="caption"
                    tone="muted"
                    leading="inherit"
                    className="diff-swatch-tag"
                  >
                    {option.tag()}
                  </Text>
                ) : null}
              </>
            ),
          }))}
        />
      </Row>
    </Group>
  );
}
