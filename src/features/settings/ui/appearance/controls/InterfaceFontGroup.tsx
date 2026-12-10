import { useT } from "../../../../../shared/i18n";
import { NumberField } from "../../../../../shared/ui/NumberField";
import { Group, Row } from "../../../../../shared/ui/settings";
import {
  APPEARANCE_DEFAULTS,
  TEXT_COLOR_CUSTOM_DEFAULT,
  TEXT_COLOR_DEFAULT,
  type TextColorSource,
} from "../../../model/appearancePreferences";
import { APPEARANCE_RANGES } from "../../../model/themeRanges";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { ColorSourceControl } from "./ColorSourceControl";
import { FontPicker } from "./FontPicker";
import { resolveAppearanceTextInk } from "./TypographyPreview";
import { useNumberDraft } from "./useNumberDraft";

/** Interface font, text size and contrast-safe text color; the specimen lives in the sticky dock. */
export function InterfaceFontGroup({ appearance: a }: { appearance: AppearanceSettings }) {
  const t = useT();
  const p = a.preferences;
  const d = APPEARANCE_DEFAULTS;
  const interfaceTextSize = useNumberDraft(p.interfaceTextSize, (size) =>
    a.onPreferences({ ...p, interfaceTextSize: size }),
  );
  const { resolved } = resolveAppearanceTextInk(a);
  const modified =
    p.interfaceFont !== d.interfaceFont ||
    p.interfaceTextSize !== d.interfaceTextSize ||
    p.textColor !== TEXT_COLOR_DEFAULT;

  return (
    <Group
      title={t("Interface font")}
      modified={modified}
      onReset={() =>
        a.onPreferences({
          ...p,
          interfaceFont: d.interfaceFont,
          interfaceTextSize: d.interfaceTextSize,
          textColor: TEXT_COLOR_DEFAULT,
          textColorCustom: TEXT_COLOR_CUSTOM_DEFAULT,
        })
      }
      resetLabel={t("Reset interface font")}
    >
      <Row
        id="interface-font"
        label={t("Font")}
        modified={p.interfaceFont !== d.interfaceFont}
        onReset={() => a.onPreferences({ ...p, interfaceFont: d.interfaceFont })}
      >
        <FontPicker
          label={t("Interface font")}
          value={p.interfaceFont}
          onChange={(interfaceFont) => a.onPreferences({ ...p, interfaceFont })}
        />
      </Row>
      <Row
        id="interface-text-size"
        label={t("Text size")}
        description={t("Changes text size only. Use Interface scale to zoom the entire interface.")}
        modified={p.interfaceTextSize !== d.interfaceTextSize}
        onReset={() => a.onPreferences({ ...p, interfaceTextSize: d.interfaceTextSize })}
      >
        <NumberField
          label={t("Text size")}
          hideLabel
          min={APPEARANCE_RANGES.interfaceTextSize.min}
          max={APPEARANCE_RANGES.interfaceTextSize.max}
          step={1}
          {...interfaceTextSize}
        />
      </Row>
      <Row
        id="interface-text-color"
        controlWidth="fill"
        label={t("Text color")}
        description={t(
          "Applies your chosen hue while preserving readable contrast on every surface.",
        )}
        modified={p.textColor !== TEXT_COLOR_DEFAULT}
        onReset={() => a.onPreferences({ ...p, textColor: TEXT_COLOR_DEFAULT })}
      >
        <ColorSourceControl<TextColorSource>
          label={t("Text color")}
          value={p.textColor}
          options={[
            { value: "theme", label: t("Theme") },
            { value: "neutral", label: t("Neutral") },
            { value: "custom", label: t("Custom") },
          ]}
          customColor={p.textColorCustom}
          displayColor={resolved?.hex ?? p.textColorCustom}
          customLabel={t("Custom color")}
          onChange={(textColor) => a.onPreferences({ ...p, textColor })}
          onCustomColorChange={(textColorCustom) =>
            a.onPreferences({ ...p, textColor: "custom", textColorCustom })
          }
        />
      </Row>
    </Group>
  );
}
