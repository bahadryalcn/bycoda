import { InlineMessage } from "../../../../../shared/ui/InlineError";
import { t } from "../../../../../shared/i18n";
import { FieldGroup } from "../../../../../shared/ui/FieldGroup";
import { NumberField } from "../../../../../shared/ui/NumberField";
import { REEL_MIN_FPS, isValidFrameRate } from "../contentRules";
import { AnswerField } from "./OptionParts";
import type { PlatformFieldProps } from "./PlatformFields";

/**
 * Reel options. Duration and size come from the attached video; the frame rate cannot be read in
 * the browser, so the owner enters it.
 */
export function FacebookReelFields({ value, media, disabled, onChange }: PlatformFieldProps) {
  const video = media.find((item) => item.media.kind === "video");
  const probe = video?.probe;
  const frameRate = value.facebook?.frameRate;
  // An empty field is an answer to give, not a mistake to mark.
  const frameRateError =
    frameRate === undefined || isValidFrameRate(frameRate)
      ? undefined
      : t("Enter the frame rate, at least {p0} fps.", { p0: REEL_MIN_FPS });
  return (
    <FieldGroup legend={t("Reel")} hideLegend disabled={disabled}>
      <AnswerField field="frame-rate">
        <NumberField
          label={t("Video frame rate (fps)")}
          min={REEL_MIN_FPS}
          step="any"
          required
          value={value.facebook?.frameRate ?? ""}
          error={frameRateError}
          onChange={(event) =>
            onChange({
              ...value,
              facebook: {
                target: "reel",
                frameRate: event.target.value === "" ? undefined : Number(event.target.value),
              },
            })
          }
        />
      </AnswerField>
      <InlineMessage tone="info" live="off">
        {probe?.durationSeconds
          ? t("Video length {p0} seconds.", { p0: Math.round(probe.durationSeconds) })
          : t("Attach one 9:16 video to continue.")}
        {probe?.width && probe.height ? `, ${probe.width} × ${probe.height}` : ""}
      </InlineMessage>
    </FieldGroup>
  );
}
