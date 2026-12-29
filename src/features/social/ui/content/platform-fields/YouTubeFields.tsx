import { t } from "../../../../../shared/i18n";
import { FieldGroup } from "../../../../../shared/ui/FieldGroup";
import { Checkbox } from "../../../../../shared/ui/Checkbox";
import { RadioGroup } from "../../../../../shared/ui/RadioGroup";
import { Select } from "../../../../../shared/ui/Select";
import { Text } from "../../../../../shared/ui/Text";
import { TextField } from "../../../../../shared/ui/TextField";
import type { YouTubeVideoOptions } from "../../../model/social";
import { YOUTUBE_TITLE_MAX, youtubeTitle } from "../contentRules";
import { AnswerField, MoreOptions } from "./OptionParts";
import type { PlatformFieldProps } from "./PlatformFields";

/** YouTube video options. The post text is the description; the schedule is the post's time. */
export function YouTubeFields({ value, text, disabled, onChange }: PlatformFieldProps) {
  const options = value.youtube ?? {};
  const title = youtubeTitle(value.youtube, text);
  const change = (patch: Partial<YouTubeVideoOptions>) =>
    onChange({ ...value, youtube: { ...options, ...patch } });
  // The Host counts UTF-16 units, not code points.
  const titleLength = title.length;
  return (
    <FieldGroup legend={t("YouTube")} hideLegend disabled={disabled}>
      <AnswerField field="title">
        <TextField
          label={t("Title")}
          required
          value={title}
          description={t("{p0} of {p1} characters", { p0: titleLength, p1: YOUTUBE_TITLE_MAX })}
          onChange={(event) => change({ title: event.target.value })}
        />
      </AnswerField>
      <AnswerField field="privacy">
        <Select
          label={t("Privacy")}
          value={options.privacy ?? ""}
          options={[
            { value: "", label: t("Choose privacy"), disabled: true },
            { value: "private", label: t("Private") },
            { value: "unlisted", label: t("Unlisted") },
            { value: "public", label: t("Public") },
          ]}
          onValueChange={(privacy) =>
            change({ privacy: privacy as YouTubeVideoOptions["privacy"] })
          }
        />
      </AnswerField>
      {/* YouTube needs an explicit answer, so neither choice is set until the owner picks one. */}
      <AnswerField field="kids">
        <div className="content-inline-answer">
          <Text size="body" aria-hidden>
            {t("Made for kids")}
          </Text>
          <RadioGroup
            variant="inline"
            label={t("Made for kids")}
            required
            value={options.madeForKids === undefined ? "" : options.madeForKids ? "yes" : "no"}
            options={[
              { value: "yes", label: t("Yes") },
              { value: "no", label: t("No") },
            ]}
            onValueChange={(answer) => change({ madeForKids: answer === "yes" })}
          />
        </div>
      </AnswerField>
      <MoreOptions used={options.format === "short" || options.containsSyntheticMedia === true}>
        <Select
          label={t("Format")}
          value={options.format ?? "video"}
          options={[
            { value: "video", label: t("Video") },
            { value: "short", label: t("Short (YouTube)") },
          ]}
          onValueChange={(format) => change({ format: format === "short" ? "short" : "video" })}
        />
        <Checkbox
          checked={options.containsSyntheticMedia === true}
          onChange={(event) => change({ containsSyntheticMedia: event.target.checked })}
          label={t("Contains altered or synthetic content")}
          size="body"
          leading="inherit"
          className="content-check"
        />
      </MoreOptions>
    </FieldGroup>
  );
}
