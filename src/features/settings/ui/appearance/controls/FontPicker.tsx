import { useEffect, useState } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { isImeComposition } from "../../../../../shared/lib/keyboard";
import { Button } from "../../../../../shared/ui/Button";
import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import { SelectTrigger } from "../../../../../shared/ui/Select";
import { TextField } from "../../../../../shared/ui/TextField";
import { ChevronDown } from "../../../../../shared/ui/icons";
import { Text } from "../../../../../shared/ui/Text";
import {
  SearchableSelect,
  type SearchableSelectOption,
} from "../../../../../shared/ui/SearchableSelect";
import {
  BUNDLED_CODE_FONTS,
  BUNDLED_INTERFACE_FONTS,
  registerBundledFont,
} from "../../../model/bundledFonts";
import { SYSTEM_FONT, sanitizeCustomFontName } from "../../../model/fontPreference";
import { retryInstalledFonts, useInstalledFonts } from "../../../model/installedFonts";
import "./FontPicker.css";

const fontStack = (family: string | undefined, monospace: boolean) =>
  family ? { fontFamily: `"${family}", ${monospace ? "monospace" : "sans-serif"}` } : undefined;

/**
 * Searchable list of the fonts installed on this computer; `monospace` limits it to fixed-pitch
 * families. The trigger and every row paint the font's name in that font. The first choice is the
 * system default, or `leading` (the terminal's "Same as code font") in its place; a stored `value`
 * that is not installed stays selectable as its own row, and the footer takes a typed name.
 * @use Font previews through SearchableSelect and its shared SelectTrigger.
 * @avoid Ordinary labels without font previews: SearchableSelect directly.
 * @replaces The font picker's Button-based field trigger.
 */
export function FontPicker({
  id,
  label,
  value,
  monospace = false,
  leading,
  onChange,
}: {
  id?: string;
  label: string;
  value: string;
  monospace?: boolean;
  leading?: { value: string; label: string; family?: string };
  onChange: (id: string) => void;
}) {
  useLocale();
  const installed = useInstalledFonts();
  const bundled = monospace ? BUNDLED_CODE_FONTS : BUNDLED_INTERFACE_FONTS;
  const families = monospace ? installed.monospace : installed.all;
  const [customDraft, setCustomDraft] = useState("");
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep the document font set aware of built-in families previewed in this picker.
  useEffect(() => {
    for (const family of bundled) registerBundledFont(family);
  }, [bundled]);
  const options = (() => {
    const rows: SearchableSelectOption[] = [
      leading
        ? {
            value: leading.value,
            label: leading.label,
            labelStyle: fontStack(leading.family, monospace),
          }
        : { value: SYSTEM_FONT, label: t("System default") },
    ];
    const seen = new Set<string>();
    for (const family of bundled) {
      seen.add(family.toLowerCase());
      rows.push({
        value: family,
        label: family,
        group: t("Built-in"),
        labelStyle: fontStack(family, monospace),
      });
    }
    for (const family of families) {
      if (seen.has(family.toLowerCase())) continue;
      seen.add(family.toLowerCase());
      rows.push({
        value: family,
        label: family,
        group: t("Installed"),
        labelStyle: fontStack(family, monospace),
      });
    }
    if (value && value !== rows[0]!.value && !seen.has(value.toLowerCase()))
      rows.push({
        value,
        label: value,
        group: t("Custom"),
        labelStyle: fontStack(value, monospace),
      });
    return rows;
  })();
  const cleanCustom = sanitizeCustomFontName(customDraft);
  const applyCustom = (close: () => void) => {
    if (!cleanCustom) return;
    onChange(cleanCustom);
    setCustomDraft("");
    close();
  };
  const emptyLabel =
    installed.status === "loading"
      ? t("Loading…")
      : installed.status === "error"
        ? t("Could not load installed fonts.")
        : installed.status === "unavailable"
          ? t("Installed fonts are unavailable.")
          : t("No matching fonts");
  return (
    <SearchableSelect
      label={label}
      hideLabel
      menuMinWidth={280}
      menuMaxHeight={320}
      options={options}
      value={value}
      onChange={onChange}
      onClose={() => setCustomDraft("")}
      searchPlaceholder={t("Search fonts…")}
      emptyLabel={emptyLabel}
      footer={({ close }) => (
        <div className="grid w-full gap-1.5">
          {installed.status === "error" ? (
            <InlineError
              live="polite"
              retry={{
                onRetry: () => {
                  void retryInstalledFonts();
                },
              }}
            >
              {t("Could not load installed fonts.")}
            </InlineError>
          ) : installed.status === "unavailable" ? (
            <InlineMessage tone="neutral" live="off">
              {t("Installed fonts are unavailable.")}
            </InlineMessage>
          ) : null}
          <div className="font-picker-custom">
            <TextField
              label={t("Installed font name…")}
              hideLabel
              fieldSize="sm"
              placeholder={t("Installed font name…")}
              value={customDraft}
              onChange={(event) => setCustomDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || isImeComposition(event.nativeEvent) || !cleanCustom)
                  return;
                event.preventDefault();
                applyCustom(close);
              }}
            />
            <Button
              size="sm"
              variant="secondary"
              disabled={!cleanCustom}
              disabledReason={t("Enter a name.")}
              onClick={() => applyCustom(close)}
            >
              {t("Use")}
            </Button>
          </div>
        </div>
      )}
      renderTrigger={({ props, selected }) => {
        const current = selected[0];
        return (
          <SelectTrigger
            {...props}
            id={id ?? props.id}
            className="bycoda-arc-select font-picker-trigger"
            data-field-size="sm"
            data-disabled={props.disabled || undefined}
          >
            <Text as="span" size="inherit" tone="inherit" truncate style={current?.labelStyle}>
              {current?.label ?? label}
            </Text>
            <ChevronDown className="bycoda-arc-select-chevron icon-sm shrink-0" />
          </SelectTrigger>
        );
      }}
    />
  );
}
