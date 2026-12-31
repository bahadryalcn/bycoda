import { useContext, type CSSProperties } from "react";
import { formatNumber, t, useLocale } from "../../../../../shared/i18n";
import {
  FILE_REF_KINDS,
  FILE_REF_TONES,
  type FileRefTone,
} from "../../../../../shared/lib/fileReferenceKind";
import { FieldLabel } from "../../../../../shared/ui/Field";
import {
  Group,
  RevealedSetting,
  Row,
  Segmented,
  Select,
  SettingResetButton,
  settingDomId,
} from "../../../../../shared/ui/settings";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { FILE_KIND_LABELS } from "../../../model/appearanceSettingsIndex";
import {
  APPEARANCE_DEFAULTS,
  FILE_TONE_FIELDS,
  fileRefToneColor,
  type AppearancePreferences,
} from "../../../model/appearancePreferences";
import { APPEARANCE_RANGES } from "../../../model/themeRanges";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { DraftSlider } from "./DraftSlider";
import styles from "./TranscriptPreview.module.css";

export type SliderField =
  | "transcriptSurfaceOpacity"
  | "transcriptSurfaceBlur"
  | "userMessageOpacity"
  | "transcriptBodyInk"
  | "transcriptLetterSpacing"
  | "transcriptLineSpacing"
  | "transcriptChromeInk";

const SLIDER_RANGES: Record<SliderField, { min: number; max: number }> = APPEARANCE_RANGES;

const FILE_TONE_LABELS: Record<FileRefTone, () => string> = {
  info: () => t("Blue"),
  success: () => t("Green"),
  teal: () => t("Teal"),
  warning: () => t("Amber"),
  danger: () => t("Red"),
  feature: () => t("Purple"),
  orchestration: () => t("Pink"),
  accent: () => t("Accent"),
  neutral: () => t("Neutral"),
};

const READING_SURFACE_FIELDS = [
  "transcriptSurface",
  "transcriptSurfaceOpacity",
  "transcriptSurfaceBlur",
  "messageColor",
] as const;

const TEXT_AND_MESSAGE_FIELDS = [
  "userMessageOpacity",
  "transcriptBodyInk",
  "transcriptLetterSpacing",
  "transcriptLineSpacing",
  "transcriptChromeInk",
  "transcriptCards",
  "transcriptActions",
] as const;

const FILE_REFERENCE_FIELDS = [
  "transcriptFileRefs",
  ...FILE_REF_KINDS.map((kind) => FILE_TONE_FIELDS[kind]),
] as const;

const PRESET_FIELDS = [...READING_SURFACE_FIELDS, ...TEXT_AND_MESSAGE_FIELDS] as const;
type PresetFields = Pick<AppearancePreferences, (typeof PRESET_FIELDS)[number]>;

const PRESET_BASE = Object.fromEntries(
  PRESET_FIELDS.map((field) => [field, APPEARANCE_DEFAULTS[field]]),
) as PresetFields;

/** Reading looks share the fine-tuning controls below. */
const PRESETS: Record<"default" | "glass" | "plain" | "contrast", PresetFields> = {
  default: PRESET_BASE,
  glass: {
    ...PRESET_BASE,
    userMessageOpacity: 42,
    transcriptSurface: "column",
    transcriptSurfaceOpacity: 55,
    transcriptSurfaceBlur: 12,
  },
  plain: { ...PRESET_BASE, transcriptSurface: "off", transcriptCards: "outline" },
  contrast: {
    ...PRESET_BASE,
    userMessageOpacity: 42,
    transcriptSurface: "column",
    transcriptBodyInk: 100,
    transcriptChromeInk: 90,
    transcriptCards: "solid",
  },
};
const PRESET_LABELS: Record<keyof typeof PRESETS | "custom", () => string> = {
  default: () => t("Default"),
  glass: () => t("Glass"),
  plain: () => t("Plain"),
  contrast: () => t("High contrast"),
  custom: () => t("Custom"),
};

/**
 * Reading surface, text and message, and file reference groups for Appearance > Chat.
 * Sliders preview through `onDraft` while dragging and save on release.
 */
export function TranscriptViewGroup({
  appearance,
  onDraft,
}: {
  appearance: AppearanceSettings;
  /** Preview value while dragging; `undefined` clears it. */
  onDraft: (change: Partial<Record<SliderField, number | undefined>>) => void;
}) {
  useLocale();
  const revealed = useContext(RevealedSetting);
  const { preferences, onPreferences, preferencesUnavailable } = appearance;
  const surfaceOff = preferences.transcriptSurface === "off";
  const set = (change: Partial<AppearancePreferences>) =>
    onPreferences({ ...preferences, ...change });
  const reset = (field: keyof AppearancePreferences) => () =>
    set({ [field]: APPEARANCE_DEFAULTS[field] });
  const modified = (field: keyof AppearancePreferences) =>
    preferences[field] !== APPEARANCE_DEFAULTS[field];
  const groupReset = (fields: readonly (keyof AppearancePreferences)[]) => ({
    modified: !preferencesUnavailable && fields.some(modified),
    onReset: () =>
      set(Object.fromEntries(fields.map((field) => [field, APPEARANCE_DEFAULTS[field]]))),
  });
  const fileReferencesPlain = preferences.transcriptFileRefs === "plain";
  const fileTonesDisabled = preferencesUnavailable || fileReferencesPlain;
  const toneOptions = FILE_REF_TONES.map((tone) => ({
    value: tone,
    label: FILE_TONE_LABELS[tone](),
    icon: (
      <span
        aria-hidden="true"
        className="file-ref-swatch"
        style={{ "--file-ref-swatch": fileRefToneColor(tone) } as CSSProperties}
      />
    ),
  }));
  const slider = (field: SliderField, label: string, format: (value: number) => string) => (
    <DraftSlider
      label={label}
      value={preferences[field]}
      format={format}
      {...SLIDER_RANGES[field]}
      disabled={preferencesUnavailable}
      apply={(value) => onDraft({ [field]: value })}
      commit={(value) => {
        onDraft({ [field]: undefined });
        if (value !== preferences[field]) set({ [field]: value });
      }}
    />
  );
  const percent = (value: number) => formatNumber(value / 100, { style: "percent" });
  const pixels = (value: number) => `${value}px`;
  const offReason = t("Turn on a reading surface first");
  const activePreset =
    (Object.keys(PRESETS) as (keyof typeof PRESETS)[]).find((name) =>
      PRESET_FIELDS.every((field) => preferences[field] === PRESETS[name][field]),
    ) ?? "custom";
  const presetOptions = (Object.keys(PRESETS) as (keyof typeof PRESETS)[]).map((value) => ({
    value: value as keyof typeof PRESETS | "custom",
    label: PRESET_LABELS[value](),
  }));
  if (activePreset === "custom")
    presetOptions.push({ value: "custom", label: PRESET_LABELS.custom() });
  return (
    <>
      <Group title={t("Reading surface")} {...groupReset(READING_SURFACE_FIELDS)}>
        <Row id="transcript-preset" label={t("Reading look")}>
          <Select
            label={t("Reading look")}
            hideLabel
            value={activePreset}
            options={presetOptions}
            disabled={preferencesUnavailable}
            onChange={(name) => {
              const preset = PRESETS[name as keyof typeof PRESETS];
              if (preset) set(preset);
            }}
          />
        </Row>
        <Row
          id="transcript-surface"
          label={t("Style")}
          info={t("Reply paints one surface per answer, Column one for the whole conversation.")}
          modified={modified("transcriptSurface")}
          onReset={reset("transcriptSurface")}
        >
          <Segmented
            label={t("Reading surface")}
            value={preferences.transcriptSurface}
            options={[
              { value: "reply", label: t("Reply") },
              { value: "column", label: t("Column") },
              { value: "off", label: t("Off") },
            ]}
            disabled={preferencesUnavailable}
            onChange={(transcriptSurface) => set({ transcriptSurface })}
          />
        </Row>
        <Row
          id="transcript-surface-opacity"
          label={t("Surface opacity")}
          dependsOn={!surfaceOff}
          disabledReason={offReason}
          modified={modified("transcriptSurfaceOpacity")}
          onReset={reset("transcriptSurfaceOpacity")}
        >
          {slider("transcriptSurfaceOpacity", t("Surface opacity"), percent)}
        </Row>
        <Row
          id="transcript-surface-blur"
          label={t("Surface blur")}
          info={t("Blur applies only over a background image.")}
          dependsOn={!surfaceOff}
          disabledReason={offReason}
          modified={modified("transcriptSurfaceBlur")}
          onReset={reset("transcriptSurfaceBlur")}
        >
          {slider("transcriptSurfaceBlur", t("Surface blur"), pixels)}
        </Row>
        <Row
          id="chat-message-color"
          label={t("Surface color")}
          dependsOn={!surfaceOff}
          disabledReason={offReason}
          modified={modified("messageColor")}
          onReset={reset("messageColor")}
        >
          <Segmented
            label={t("Surface color")}
            value={preferences.messageColor}
            options={[
              { value: "theme", label: t("Theme") },
              { value: "neutral", label: t("Neutral") },
            ]}
            disabled={preferencesUnavailable || surfaceOff}
            onChange={(messageColor) => set({ messageColor })}
          />
        </Row>
      </Group>
      <Group title={t("Text and messages")} {...groupReset(TEXT_AND_MESSAGE_FIELDS)}>
        <Row
          id="user-message-opacity"
          label={t("Your message opacity")}
          modified={modified("userMessageOpacity")}
          onReset={reset("userMessageOpacity")}
        >
          {slider("userMessageOpacity", t("Your message opacity"), percent)}
        </Row>
        <Row
          id="transcript-body-ink"
          label={t("Reply text")}
          info={t("Scaled by Contrast in Interface.")}
          modified={modified("transcriptBodyInk")}
          onReset={reset("transcriptBodyInk")}
        >
          {slider("transcriptBodyInk", t("Reply text"), percent)}
        </Row>
        <Row
          id="transcript-letter-spacing"
          label={t("Letter spacing")}
          modified={modified("transcriptLetterSpacing")}
          onReset={reset("transcriptLetterSpacing")}
        >
          {slider("transcriptLetterSpacing", t("Letter spacing"), percent)}
        </Row>
        <Row
          id="transcript-line-spacing"
          label={t("Line spacing")}
          modified={modified("transcriptLineSpacing")}
          onReset={reset("transcriptLineSpacing")}
        >
          {slider("transcriptLineSpacing", t("Line spacing"), pixels)}
        </Row>
        <Row
          id="transcript-chrome-ink"
          label={t("Tool and action text")}
          info={t(
            "A share of the reply text, so it is never brighter. Scaled by Contrast in Interface.",
          )}
          modified={modified("transcriptChromeInk")}
          onReset={reset("transcriptChromeInk")}
        >
          {slider("transcriptChromeInk", t("Tool and action text"), percent)}
        </Row>
        <Row
          id="transcript-cards"
          label={t("Cards and code")}
          modified={modified("transcriptCards")}
          onReset={reset("transcriptCards")}
        >
          <Segmented
            label={t("Cards and code")}
            value={preferences.transcriptCards}
            options={[
              { value: "inset", label: t("Inset") },
              { value: "outline", label: t("Outline") },
              { value: "solid", label: t("Solid") },
            ]}
            disabled={preferencesUnavailable}
            onChange={(transcriptCards) => set({ transcriptCards })}
          />
        </Row>
        <Row
          id="transcript-actions"
          label={t("Message actions")}
          info={t("The last reply and keyboard focus always show them.")}
          modified={modified("transcriptActions")}
          onReset={reset("transcriptActions")}
        >
          <Segmented
            label={t("Message actions")}
            value={preferences.transcriptActions}
            options={[
              { value: "always", label: t("Always") },
              { value: "hover", label: t("On hover") },
            ]}
            disabled={preferencesUnavailable}
            onChange={(transcriptActions) => set({ transcriptActions })}
          />
        </Row>
      </Group>
      <Group title={t("File references")} {...groupReset(FILE_REFERENCE_FIELDS)}>
        <Row
          id="transcript-file-refs"
          label={t("Style")}
          info={t("File and folder names in replies get an icon. Colored tints them by kind.")}
          modified={modified("transcriptFileRefs")}
          onReset={reset("transcriptFileRefs")}
        >
          <Segmented
            label={t("File references")}
            value={preferences.transcriptFileRefs}
            options={[
              { value: "colored", label: t("Colored") },
              { value: "plain", label: t("Plain") },
            ]}
            disabled={preferencesUnavailable}
            onChange={(transcriptFileRefs) => set({ transcriptFileRefs })}
          />
        </Row>
        <Row label={t("Colors")} stacked>
          <div className={styles.fileToneGrid} data-disabled={fileTonesDisabled || undefined}>
            {FILE_REF_KINDS.map((kind) => {
              const field = FILE_TONE_FIELDS[kind];
              const id = `file-tone-${kind}`;
              const controlId = `${settingDomId(id)}-select`;
              const label = FILE_KIND_LABELS[kind]();
              return (
                <div
                  key={kind}
                  id={settingDomId(id)}
                  data-setting-id={id}
                  data-revealed={revealed === id || undefined}
                  tabIndex={-1}
                  {...surfaceAttributes({ radius: "none", reveal: "row" }, styles.fileToneCell)}
                >
                  <FieldLabel htmlFor={controlId} size="caption" tone="primary">
                    {label}
                  </FieldLabel>
                  <div className={styles.fileToneControl}>
                    <Select
                      id={controlId}
                      label={label}
                      hideLabel
                      fieldSize="sm"
                      controlWidth="fill"
                      value={preferences[field]}
                      disabled={fileTonesDisabled}
                      disabledReason={
                        fileReferencesPlain ? t("Turn on colored file references first") : undefined
                      }
                      options={toneOptions}
                      onChange={(tone) => set({ [field]: tone as FileRefTone })}
                    />
                  </div>
                  {modified(field) ? (
                    <SettingResetButton onReset={reset(field)} disabled={fileTonesDisabled} />
                  ) : null}
                </div>
              );
            })}
          </div>
        </Row>
      </Group>
    </>
  );
}
