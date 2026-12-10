import type { CSSProperties } from "react";
import { useFormat, useT } from "../../../../../shared/i18n";
import { hslToRgb } from "../../../../../shared/lib/colorUtils";
import { clamp } from "../../../../../shared/lib/numbers";
import { Badge } from "../../../../../shared/ui/Badge";
import { Surface } from "../../../../../shared/ui/Surface";
import { Text } from "../../../../../shared/ui/Text";
import { contrastRatio } from "../../../model/accentContrast";
import {
  THEME_DARK_LIGHTNESS_DEFAULT,
  THEME_HUE_DEFAULT,
  THEME_PREFERENCE_DEFAULT,
  THEME_SATURATION_DEFAULT,
  isLightScheme,
  resolveColorScheme,
  type ThemePreference,
} from "../../../model/appearance";
import {
  terminalFontFamily,
  type AppearancePreferences,
} from "../../../model/appearancePreferences";
import {
  deriveThemeTextSurfaces,
  resolveTextInk,
  type ResolvedTextInk,
} from "../../../model/textInk";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import "./TypographySamples.css";

export type AppearanceTextInkContext = Pick<
  AppearanceSettings,
  "themePreference" | "themeHue" | "themeSaturation" | "themeDarkLightness" | "preferences"
>;

export type AppearanceTextInkSummary = {
  scheme: "dark" | "light";
  resolved: ResolvedTextInk | null;
  contrastOnCanvas: number;
  contrastOnCard: number;
  minContrast: number;
  wcagGrade: "AAA" | "AA" | null;
};

/** Resolves the active light/dark scheme from the live preference, falling back to the DOM class for system mode. */
export function resolveActiveAppearanceScheme(themePreference: ThemePreference): "dark" | "light" {
  if (themePreference === "light" || themePreference === "dark") return themePreference;
  return isLightScheme() ? "light" : resolveColorScheme("system");
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b]
    .map((channel) =>
      Math.round(clamp(channel, 0, 255))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/**
 * Resolves the effective primary text ink and its measured WCAG contrast on both Canvas and Card
 * surfaces for the active appearance settings.
 */
export function resolveAppearanceTextInk(
  appearance: AppearanceTextInkContext,
): AppearanceTextInkSummary {
  const scheme = resolveActiveAppearanceScheme(appearance.themePreference);
  const p = appearance.preferences;
  const surfaces = deriveThemeTextSurfaces({
    hue: appearance.themeHue,
    saturation: appearance.themeSaturation,
    darkLightness: appearance.themeDarkLightness,
    canvasBackground: p.canvasBackground,
    surfaceContrast: p.surfaceContrast,
  });
  const surface = surfaces[scheme];
  const resolved = resolveTextInk({
    source: p.textColor,
    customColor: p.textColorCustom,
    scheme,
    canvasHex: surface.canvasHex,
    cardHex: surface.cardHex,
    contrast: p.contrast,
  });

  let contrastOnCanvas: number;
  let contrastOnCard: number;
  if (resolved) {
    contrastOnCanvas = resolved.contrastOnCanvas;
    contrastOnCard = resolved.contrastOnCard;
  } else {
    const safeHue = ((appearance.themeHue % 360) + 360) % 360;
    const safeSat = clamp(appearance.themeSaturation, 0, 100);
    const rgb =
      scheme === "dark" ? hslToRgb(safeHue, safeSat, 92) : hslToRgb(safeHue, safeSat * 0.35, 13);
    const themeHex = rgbToHex(rgb.r, rgb.g, rgb.b);
    contrastOnCanvas = contrastRatio(themeHex, surface.canvasHex);
    contrastOnCard = contrastRatio(themeHex, surface.cardHex);
  }

  const minContrast = Math.min(contrastOnCanvas, contrastOnCard);
  const wcagGrade = minContrast >= 7 ? "AAA" : minContrast >= 4.5 ? "AA" : null;
  return { scheme, resolved, contrastOnCanvas, contrastOnCard, minContrast, wcagGrade };
}

function InterfaceSurfaceSample({
  surface,
  label,
  sampleBody,
}: {
  surface: "canvas" | "card";
  label: string;
  sampleBody: string;
}) {
  const t = useT();
  return (
    <div className="typography-surface-sample" data-surface={surface}>
      <Text as="span" size="caption" tone="muted" weight="medium">
        {label}
      </Text>
      <Text as="p" size="title" tone="primary" weight="medium" leading="tight" wrap="anywhere">
        {t("Agents are working, you think.")}
      </Text>
      <Text as="p" size="body" tone="primary" wrap="anywhere">
        {sampleBody}
      </Text>
      <div className="typography-specimen-tones">
        <Text as="span" size="secondary" tone="secondary" wrap="anywhere">
          {t("Secondary text")}
        </Text>
        <Text as="span" size="caption" tone="muted" wrap="anywhere">
          {t("Muted text")}
        </Text>
        <Text as="span" size="secondary" tone="accent" hoverUnderline>
          {t("Link")}
        </Text>
      </div>
    </div>
  );
}

/** Live settings specimen, using the same applied font roles as the workspace. */
export function TypographyPreview({
  kind,
  preferences: p,
  appearance,
}: {
  kind: "interface" | "code" | "terminal";
  preferences: AppearancePreferences;
  appearance?: AppearanceTextInkContext;
}) {
  const t = useT();
  const format = useFormat();
  const family = kind === "terminal" ? terminalFontFamily(p) : "";
  const fontId = kind === "interface" ? p.interfaceFont : family ? p.terminalFont : p.codeFont;
  const fontLabel = fontId === "System" ? t("System default") : fontId;
  const kindLabel =
    kind === "interface" ? t("Interface") : kind === "code" ? t("Code") : t("Terminal");
  const sizeValue =
    kind === "interface" ? p.interfaceTextSize : kind === "code" ? p.codeSize : p.terminalSize;
  const metaLabel =
    kind === "terminal"
      ? `${fontLabel} · ${format.formatNumber(sizeValue)}px · ${format.formatNumber(p.terminalWeight)} · ${format.formatNumber(p.terminalLineHeight)}×`
      : `${fontLabel} · ${format.formatNumber(sizeValue)}px`;

  const inkSummary =
    kind === "interface"
      ? resolveAppearanceTextInk(
          appearance ?? {
            themePreference: THEME_PREFERENCE_DEFAULT,
            themeHue: THEME_HUE_DEFAULT,
            themeSaturation: THEME_SATURATION_DEFAULT,
            themeDarkLightness: THEME_DARK_LIGHTNESS_DEFAULT,
            preferences: p,
          },
        )
      : null;

  const contrastRatioText = inkSummary
    ? `${format.formatNumber(inkSummary.minContrast, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      })}:1${inkSummary.wcagGrade ? ` · ${inkSummary.wcagGrade}` : ""}`
    : null;

  return (
    <Surface variant="inset" as="figure" className="typography-specimen">
      <figcaption className="typography-specimen-header">
        <div className="typography-specimen-title">
          <Text as="span" size="caption" tone="primary" weight="medium">
            {kindLabel}
          </Text>
          <Text as="span" size="caption" tone="muted" wrap="anywhere">
            {metaLabel}
          </Text>
        </div>
        {inkSummary && contrastRatioText ? (
          <Badge
            size="xs"
            tone={inkSummary.minContrast >= 4.5 ? "success" : "warning"}
            data-typography-contrast=""
          >
            {contrastRatioText}
          </Badge>
        ) : null}
      </figcaption>
      {kind === "interface" && (
        <div className="font-specimen">
          <InterfaceSurfaceSample
            surface="canvas"
            label={t("Canvas")}
            sampleBody="Aa Bb Cc · Ğğ Üü Şş Iı İi Öö Çç · Il1 O0"
          />
          <InterfaceSurfaceSample
            surface="card"
            label={t("Card")}
            sampleBody="Aa Bb Cc · 0123456789 · Il1 O0"
          />
        </div>
      )}
      {kind === "code" && (
        <pre className="code-sample" aria-label={t("Code font preview")}>
          <code>
            <span className="code-sample-line">
              <span className="code-sample-keyword">const</span>
              {" message = "}
              <span className="code-sample-string">{'"Hello, bycoda"'}</span>
              {";"}
            </span>
            <span className="code-sample-line">
              <span className="code-sample-keyword">if</span>
              {" (a !== b && x >= 0) "}
              <span className="code-sample-callable">run</span>
              {"(() => ok);"}
            </span>
            <span className="code-sample-line" data-diff="del">
              {"- return message;"}
            </span>
            <span className="code-sample-line" data-diff="add">
              {"+ return `${message}!`;"}
            </span>
          </code>
        </pre>
      )}
      {kind === "terminal" && (
        <pre
          className="terminal-sample"
          aria-label={t("Terminal font preview")}
          style={
            {
              "--terminal-specimen-font": family
                ? `${JSON.stringify(family)}, monospace`
                : undefined,
              "--terminal-specimen-size": `${p.terminalSize}px`,
              "--terminal-specimen-weight": p.terminalWeight,
              "--terminal-specimen-leading": p.terminalLineHeight,
            } as CSSProperties
          }
        >
          <code>
            {'bycoda $ echo "Hello, bycoda"\nHello, bycoda · 0123456789\nAa Bb Cc → [] {} () => !='}
          </code>
        </pre>
      )}
    </Surface>
  );
}

/** Unified sticky specimen dock stacking Interface, Code and Terminal live previews together. */
export function TypographySpecimenDock({ appearance }: { appearance: AppearanceSettings }) {
  return (
    <div className="typography-specimen-dock" data-typography-specimen-dock="">
      <TypographyPreview
        kind="interface"
        preferences={appearance.preferences}
        appearance={appearance}
      />
      <TypographyPreview kind="code" preferences={appearance.preferences} />
      <TypographyPreview kind="terminal" preferences={appearance.preferences} />
    </div>
  );
}
