import { useEffect, type CSSProperties } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { RadioGroup } from "../../../../../shared/ui/RadioGroup";
import { Text } from "../../../../../shared/ui/Text";
import { Dices } from "../../../../../shared/ui/icons";
import { registerBundledFont } from "../../../model/fontFaceLoader";
import {
  CODE_FONT_CATALOG,
  FONT_PAIRINGS,
  INTERFACE_FONT_CATALOG,
  fontFamilyValue,
  randomFontPairing,
  type FontEntry,
} from "../../../model/fontCatalog";
import { Group } from "../../../../../shared/ui/settings";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import "./TypographySamples.css";

const pairKey = (pair: { interfaceFont: string; codeFont: string }) =>
  `${pair.interfaceFont}|${pair.codeFont}`;

/** One-click interface + code pairs, and a random pair. Both fonts change together. */
export function TypographyPairings({ appearance: a }: { appearance: AppearanceSettings }) {
  useLocale();
  const p = a.preferences;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Register this section's specimen families in the document font set.
  useEffect(() => {
    for (const pair of FONT_PAIRINGS) {
      registerBundledFont(fontFamilyValue(INTERFACE_FONT_CATALOG, pair.interfaceFont));
      registerBundledFont(fontFamilyValue(CODE_FONT_CATALOG, pair.codeFont));
    }
  }, []);
  const apply = (interfaceFont: string, codeFont: string) =>
    a.onPreferences({ ...p, interfaceFont, codeFont });
  return (
    <Group
      title={t("Pairings")}
      action={
        <Button
          size="sm"
          startIcon={<Dices />}
          onClick={() => {
            const pair = randomFontPairing();
            apply(pair.interfaceFont, pair.codeFont);
          }}
        >
          {t("Random")}
        </Button>
      }
    >
      <RadioGroup
        label={t("Pairings")}
        variant="tiles"
        tileLayout="preview"
        tile={{ frame: "preview", layout: "media", motion: "none" }}
        className="font-pairings"
        value={pairKey(p)}
        onValueChange={(key) => {
          const pair = FONT_PAIRINGS.find((item) => pairKey(item) === key);
          if (pair) apply(pair.interfaceFont, pair.codeFont);
        }}
        options={FONT_PAIRINGS.map((pair) => ({
          value: pairKey(pair),
          content: (
            <span className="font-pairing">
              <Text
                tone="primary"
                size="body"
                weight="medium"
                wrap="anywhere"
                className="font-pairing-family"
                style={specimenStyle(INTERFACE_FONT_CATALOG, pair.interfaceFont, "sans-serif")}
              >
                {pair.interfaceFont}
              </Text>
              <Text
                tone="secondary"
                size="caption"
                wrap="anywhere"
                className="font-pairing-family"
                style={specimenStyle(CODE_FONT_CATALOG, pair.codeFont, "monospace")}
              >
                {pair.codeFont}
              </Text>
            </span>
          ),
        }))}
      />
    </Group>
  );
}

function specimenStyle(
  catalog: readonly FontEntry[],
  id: string,
  fallback: "sans-serif" | "monospace",
): CSSProperties {
  const family = fontFamilyValue(catalog, id);
  return {
    "--font-pairing-family": family ? `"${family}", ${fallback}` : fallback,
  } as CSSProperties;
}
