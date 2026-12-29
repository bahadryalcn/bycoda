import { useQueryClient } from "@tanstack/react-query";
import type { SetStateAction } from "react";
import { formatDate, t } from "../../../../shared/i18n";
import { wallClockNow } from "../../../../shared/lib/time/wallClock";
import { Button } from "../../../../shared/ui/Button";
import { DateTimePicker } from "../../../../shared/ui/DateTimePicker";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { InlineError } from "../../../../shared/ui/InlineError";
import { RadioGroup } from "../../../../shared/ui/RadioGroup";
import { Text } from "../../../../shared/ui/Text";
import type { PublicFact, SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { localDateTimeInput } from "../../model/socialProgramForm";
import { dayKey } from "./calendarModel";
import { repeats, type ContentDraft } from "./contentDraft";
import { localScheduleHint } from "./contentSchedule";
import { RepeatField } from "./RepeatField";
import { kitErrorText, nextSlotsQuery, useNextSlots } from "./useContentKit";

type Mode = "now" | "later" | "repeat";

/** When the post goes out: now, at one time, or again and again. */
export function ContentWhen({
  client,
  projectId,
  accounts,
  facts,
  draft,
  onDraft,
  locked,
}: {
  client: SocialClient;
  projectId?: string;
  accounts: SocialAccount[];
  /** Verified facts of the project's brand, which a repeating post may use. */
  facts: PublicFact[];
  draft: ContentDraft;
  onDraft: (next: SetStateAction<ContentDraft>) => void;
  locked: boolean;
}) {
  const queryClient = useQueryClient();
  const mode: Mode = repeats(draft) ? "repeat" : draft.when;
  const accountIds = accounts.map((account) => account.id);
  const slots = useNextSlots(client, projectId, accountIds, mode === "later" && !locked);
  const choose = (next: Mode) => {
    onDraft((current) => ({
      ...current,
      when: next === "repeat" ? (current.scheduledAt ? current.when : "now") : next,
      repeat: {
        ...current.repeat,
        every: next !== "repeat" ? "off" : repeats(current) ? current.repeat.every : "week",
      },
    }));
    if (next !== "later" || draft.scheduledAt || !accountIds.length) return;
    // The first open slot is the likely answer; a time chosen in the meantime wins.
    void queryClient
      .fetchQuery(nextSlotsQuery(client, projectId, accountIds))
      .then(([first]) => {
        if (!first) return;
        onDraft((current) =>
          current.when === "later" && !current.scheduledAt && !repeats(current)
            ? { ...current, scheduledAt: localDateTimeInput(first.at) }
            : current,
        );
      })
      .catch(() => undefined); // The query below shows the failure.
  };
  return (
    <FieldGroup
      legend={t("When")}
      description={mode === "now" ? undefined : localScheduleHint(accounts)}
      gap="sm"
      className="content-when"
      disabled={locked}
    >
      {/* A saved repeating post stays one; a single post is written as a new post. */}
      {draft.program ? null : (
        <RadioGroup
          variant="inline"
          label={t("When")}
          value={mode}
          options={[
            { value: "now", label: t("Now") },
            { value: "later", label: t("Later") },
            { value: "repeat", label: t("Repeat") },
          ]}
          onValueChange={(value) => choose(value as Mode)}
        />
      )}
      {mode === "repeat" ? (
        <RepeatField draft={draft} onDraft={onDraft} facts={facts} disabled={locked} />
      ) : null}
      {mode === "later" ? (
        <div data-editor-field="time">
          <DateTimePicker
            label={t("Date and time")}
            min={dayKey(wallClockNow())}
            required
            value={draft.scheduledAt}
            onChange={(value) => onDraft((current) => ({ ...current, scheduledAt: value }))}
          />
        </div>
      ) : null}
      {mode === "later" && !locked && accounts.length ? (
        slots.error ? (
          <InlineError details={kitErrorText(slots.error)}>
            {t("Could not load the next open slots.")}
          </InlineError>
        ) : slots.data?.length ? (
          <div className="content-slots" role="group" aria-label={t("Next open slots")}>
            <Text size="caption" tone="secondary">
              {t("Next open slots")}
            </Text>
            {slots.data.slice(0, 3).map(({ at }) => {
              const value = localDateTimeInput(at);
              return (
                <Button
                  key={at}
                  variant="outline"
                  size="xs"
                  aria-pressed={draft.scheduledAt === value}
                  onClick={() => onDraft((current) => ({ ...current, scheduledAt: value }))}
                >
                  {formatDate(at, {
                    weekday: "short",
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </Button>
              );
            })}
            {accounts.length > 1 && slots.data.some((slot) => !slot.shared) ? (
              <Text as="p" size="caption" tone="muted">
                {t("The accounts share no posting time, so these are the times of {p0}.", {
                  p0: accounts[0]!.name,
                })}
              </Text>
            ) : null}
          </div>
        ) : slots.data ? (
          <Text as="p" size="caption" tone="muted">
            {t("No open slots found.")}
          </Text>
        ) : null
      ) : null}
    </FieldGroup>
  );
}
