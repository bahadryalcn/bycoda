import { formatDate, t } from "../../../../shared/i18n";
import { wallClockNow } from "../../../../shared/lib/time/wallClock";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { NumberField } from "../../../../shared/ui/NumberField";
import { Select } from "../../../../shared/ui/Select";
import { Text } from "../../../../shared/ui/Text";
import { repeats, scheduledMs, type ContentDraft, type RepeatDraft } from "./contentDraft";
import { nextRepeatDates, REPEAT_MAX_MINUTES } from "./contentRepeat";

const numberOf = (value: string) => (value === "" ? 0 : Number(value));

/** How often the post repeats, and the dates that choice leads to. */
export function RepeatField({
  draft,
  onDraft,
  disabled,
}: {
  draft: ContentDraft;
  onDraft: (next: ContentDraft) => void;
  disabled: boolean;
}) {
  const { repeat } = draft;
  const setRepeat = (patch: Partial<RepeatDraft>) =>
    onDraft({ ...draft, repeat: { ...repeat, ...patch } });
  const now = wallClockNow();
  const dates = nextRepeatDates(repeat, scheduledMs(draft) ?? now, now);
  return (
    <FieldGroup
      legend={t("Repeat")}
      gap="sm"
      className="content-advanced-group"
      disabled={disabled}
    >
      <Select
        label={t("Repeat")}
        hideLabel
        value={repeat.every}
        disabled={disabled}
        options={[
          { value: "off", label: t("Off") },
          { value: "day", label: t("Every day") },
          { value: "week", label: t("Every week") },
          { value: "month", label: t("Every month") },
          { value: "custom", label: t("Custom") },
        ]}
        onValueChange={(value) => setRepeat({ every: value as RepeatDraft["every"] })}
      />
      {repeat.every === "custom" ? (
        <>
          <NumberField
            label={t("Shortest gap (minutes)")}
            min={1}
            max={REPEAT_MAX_MINUTES}
            value={repeat.minMinutes}
            onChange={(event) => setRepeat({ minMinutes: numberOf(event.target.value) })}
          />
          <NumberField
            label={t("Longest gap (minutes)")}
            min={1}
            max={REPEAT_MAX_MINUTES}
            value={repeat.maxMinutes}
            onChange={(event) => setRepeat({ maxMinutes: numberOf(event.target.value) })}
          />
        </>
      ) : null}
      {repeats(draft) ? (
        <NumberField
          label={t("Number of posts")}
          min={1}
          value={repeat.totalPosts}
          onChange={(event) => setRepeat({ totalPosts: numberOf(event.target.value) })}
        />
      ) : null}
      {dates.length ? (
        <Text as="p" size="secondary" tone="secondary">
          {t("Next posts: {p0}", {
            p0: dates
              .map((at) =>
                formatDate(at, {
                  weekday: "short",
                  day: "numeric",
                  month: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                }),
              )
              .join(" · "),
          })}
        </Text>
      ) : null}
    </FieldGroup>
  );
}
