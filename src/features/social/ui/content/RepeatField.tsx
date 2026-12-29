import type { SetStateAction } from "react";
import { formatDate, t } from "../../../../shared/i18n";
import { wallClockNow } from "../../../../shared/lib/time/wallClock";
import { DateTimePicker } from "../../../../shared/ui/DateTimePicker";
import { NumberField } from "../../../../shared/ui/NumberField";
import { Select } from "../../../../shared/ui/Select";
import { Text } from "../../../../shared/ui/Text";
import { TextField } from "../../../../shared/ui/TextField";
import type { PublicFact } from "../../model/social";
import { BrandFacts } from "./BrandFacts";
import { dayKey } from "./calendarModel";
import { draftName, type ContentDraft, type RepeatDraft } from "./contentDraft";
import { nextRepeatDates, REPEAT_MAX_MINUTES, repeatStart } from "./contentRepeat";

const numberOf = (value: string) => (value === "" ? 0 : Number(value));

/** How often the post repeats, when it starts, and the dates that choice leads to. */
export function RepeatField({
  draft,
  onDraft,
  facts,
  disabled,
}: {
  draft: ContentDraft;
  onDraft: (next: SetStateAction<ContentDraft>) => void;
  facts: PublicFact[];
  disabled: boolean;
}) {
  const { repeat } = draft;
  const setRepeat = (patch: Partial<RepeatDraft>) =>
    onDraft((current) => ({ ...current, repeat: { ...current.repeat, ...patch } }));
  const now = wallClockNow();
  const dates = nextRepeatDates(repeat, repeatStart(draft, now), now);
  return (
    <div className="content-repeat" data-editor-field="repeat">
      <Text as="p" size="secondary" tone="secondary">
        {t("Every account gets the same text each time, without a first comment.")}
      </Text>
      <div className="content-repeat-row">
        <Select
          label={t("How often")}
          value={repeat.every}
          disabled={disabled}
          options={[
            { value: "day", label: t("Every day") },
            { value: "week", label: t("Every week") },
            { value: "month", label: t("Every month") },
            { value: "custom", label: t("Custom") },
          ]}
          onValueChange={(value) => setRepeat({ every: value as RepeatDraft["every"] })}
        />
        <div data-editor-field="posts">
          <NumberField
            label={t("Number of posts")}
            min={1}
            value={repeat.totalPosts}
            onChange={(event) => setRepeat({ totalPosts: numberOf(event.target.value) })}
          />
        </div>
        {/* An empty start means now, as for a one-time post. */}
        <div data-editor-field="time">
          <DateTimePicker
            label={t("First post")}
            min={dayKey(now)}
            placeholder={t("Now")}
            clearable
            value={draft.when === "later" ? draft.scheduledAt : ""}
            onChange={(scheduledAt) =>
              onDraft((current) => ({
                ...current,
                when: scheduledAt ? "later" : "now",
                scheduledAt,
              }))
            }
          />
        </div>
      </div>
      {repeat.every === "custom" ? (
        <div className="content-repeat-row">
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
        </div>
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
              .join(", "),
          })}
        </Text>
      ) : null}
      <TextField
        label={t("Name")}
        placeholder={draftName({ ...draft, name: "" })}
        value={draft.name}
        onChange={(event) => onDraft((current) => ({ ...current, name: event.target.value }))}
      />
      <BrandFacts facts={facts} draft={draft} onDraft={onDraft} disabled={disabled} />
    </div>
  );
}
