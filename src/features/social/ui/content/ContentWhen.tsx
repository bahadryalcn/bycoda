import { formatDate, t } from "../../../../shared/i18n";
import { wallClockNow } from "../../../../shared/lib/time/wallClock";
import { Button } from "../../../../shared/ui/Button";
import { DateTimePicker } from "../../../../shared/ui/DateTimePicker";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { InlineError } from "../../../../shared/ui/InlineError";
import { RadioGroup } from "../../../../shared/ui/RadioGroup";
import { Text } from "../../../../shared/ui/Text";
import type { SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { localDateTimeInput } from "../../model/socialProgramForm";
import { dayKey } from "./calendarModel";
import type { ContentDraft } from "./contentDraft";
import { localScheduleHint } from "./contentSchedule";
import { kitErrorText, useNextSlots } from "./useContentKit";

/** When the post goes out: now, or a time the owner picks or takes from the next open slots. */
export function ContentWhen({
  client,
  projectId,
  accounts,
  draft,
  onDraft,
  locked,
}: {
  client: SocialClient;
  projectId?: string;
  accounts: SocialAccount[];
  draft: ContentDraft;
  onDraft: (next: ContentDraft) => void;
  locked: boolean;
}) {
  const later = draft.when === "later";
  const slots = useNextSlots(
    client,
    projectId,
    accounts.map((account) => account.id),
    later && !locked,
  );
  return (
    <FieldGroup
      legend={t("When")}
      description={later ? localScheduleHint(accounts) : undefined}
      gap="sm"
      className="content-when"
      disabled={locked}
    >
      <RadioGroup
        variant="inline"
        label={t("When")}
        value={draft.when}
        options={[
          { value: "now", label: t("Now") },
          { value: "later", label: t("Later") },
        ]}
        onValueChange={(value) => onDraft({ ...draft, when: value === "later" ? "later" : "now" })}
      />
      {later ? (
        <DateTimePicker
          label={t("Date and time")}
          min={dayKey(wallClockNow())}
          required
          value={draft.scheduledAt}
          onChange={(value) => onDraft({ ...draft, scheduledAt: value })}
        />
      ) : null}
      {later && !locked && accounts.length ? (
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
                  onClick={() => onDraft({ ...draft, scheduledAt: value })}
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
