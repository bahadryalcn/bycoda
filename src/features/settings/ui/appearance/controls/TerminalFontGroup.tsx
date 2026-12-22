import { useFormat, useT } from "../../../../../shared/i18n";
import { NumberField } from "../../../../../shared/ui/NumberField";
import { SYSTEM_FONT, resolveFontFamily } from "../../../model/fontPreference";
import { APPEARANCE_DEFAULTS } from "../../../model/appearancePreferences";
import { APPEARANCE_RANGES } from "../../../model/themeRanges";
import { Group, Row, Segmented } from "../../../../../shared/ui/settings";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { FontPicker } from "./FontPicker";
import { useNumberDraft } from "./useNumberDraft";

const SAME_AS_CODE = "__same-as-code";

/** Terminal weights offered as Light / Regular / Bold; saved values snap to the nearest one. */
function terminalWeightChoice(weight: number): "300" | "400" | "700" {
  if (weight <= 350) return "300";
  if (weight <= 550) return "400";
  return "700";
}

/** Terminal font picker (first choice: same as the code font), size, weight and line spacing; the sample lives in the sticky specimen dock. */
export function TerminalFontGroup({ appearance: a }: { appearance: AppearanceSettings }) {
  const t = useT();
  const format = useFormat();
  const p = a.preferences;
  const d = APPEARANCE_DEFAULTS;
  const terminalSize = useNumberDraft(p.terminalSize, (size) =>
    a.onPreferences({ ...p, terminalSize: size }),
  );
  const same =
    p.terminalFontSource !== "custom" || !p.terminalFont.trim() || p.terminalFont === SYSTEM_FONT;
  const modified =
    p.terminalFontSource !== d.terminalFontSource ||
    p.terminalFont !== d.terminalFont ||
    p.terminalSize !== d.terminalSize ||
    p.terminalWeight !== d.terminalWeight ||
    p.terminalLineHeight !== d.terminalLineHeight;
  return (
    <Group
      title={t("Terminal")}
      modified={modified}
      onReset={() =>
        a.onPreferences({
          ...p,
          terminalFontSource: d.terminalFontSource,
          terminalFont: d.terminalFont,
          terminalSize: d.terminalSize,
          terminalWeight: d.terminalWeight,
          terminalLineHeight: d.terminalLineHeight,
        })
      }
      resetLabel={t("Reset terminal")}
    >
      <Row
        id="terminal-font"
        label={t("Font")}
        modified={
          p.terminalFontSource !== d.terminalFontSource || p.terminalFont !== d.terminalFont
        }
        onReset={() =>
          a.onPreferences({
            ...p,
            terminalFontSource: d.terminalFontSource,
            terminalFont: d.terminalFont,
          })
        }
      >
        <FontPicker
          label={t("Terminal font")}
          value={same ? SAME_AS_CODE : p.terminalFont}
          monospace
          leading={{
            value: SAME_AS_CODE,
            label: t("Same as code font"),
            family: resolveFontFamily(p.codeFont),
          }}
          onChange={(choice) =>
            a.onPreferences(
              choice === SAME_AS_CODE
                ? { ...p, terminalFontSource: "code" }
                : { ...p, terminalFontSource: "custom", terminalFont: choice },
            )
          }
        />
      </Row>
      <Row
        id="terminal-font-size"
        label={t("Size")}
        modified={p.terminalSize !== d.terminalSize}
        onReset={() => a.onPreferences({ ...p, terminalSize: d.terminalSize })}
      >
        <NumberField
          label={t("Terminal font size")}
          hideLabel
          min={APPEARANCE_RANGES.terminalSize.min}
          max={APPEARANCE_RANGES.terminalSize.max}
          step={1}
          {...terminalSize}
        />
      </Row>
      <Row
        id="terminal-font-weight"
        label={t("Terminal font weight")}
        modified={p.terminalWeight !== d.terminalWeight}
        onReset={() => a.onPreferences({ ...p, terminalWeight: d.terminalWeight })}
      >
        <Segmented
          label={t("Terminal font weight")}
          value={terminalWeightChoice(p.terminalWeight)}
          options={[
            { value: "300", label: t("Light weight") },
            { value: "400", label: t("Regular") },
            { value: "700", label: t("Bold") },
          ]}
          onChange={(value) => a.onPreferences({ ...p, terminalWeight: Number(value) })}
        />
      </Row>
      <Row
        id="terminal-line-height"
        label={t("Terminal line spacing")}
        modified={p.terminalLineHeight !== d.terminalLineHeight}
        onReset={() => a.onPreferences({ ...p, terminalLineHeight: d.terminalLineHeight })}
      >
        <Segmented
          label={t("Terminal line spacing")}
          value={String(p.terminalLineHeight)}
          options={[
            { value: "1", label: `${format.formatNumber(1)}×` },
            { value: "1.15", label: `${format.formatNumber(1.15)}×` },
            { value: "1.35", label: `${format.formatNumber(1.35)}×` },
            { value: "1.5", label: `${format.formatNumber(1.5)}×` },
          ]}
          onChange={(value) => a.onPreferences({ ...p, terminalLineHeight: Number(value) })}
        />
      </Row>
    </Group>
  );
}
