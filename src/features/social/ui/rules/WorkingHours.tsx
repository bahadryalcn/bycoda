import { useState } from "react";
import { getLocale, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { InlineError } from "../../../../shared/ui/InlineError";
import { SearchableSelect } from "../../../../shared/ui/SearchableSelect";
import { Row } from "../../../../shared/ui/settings";
import { Switch } from "../../../../shared/ui/Switch";
import { TimePicker } from "../../../../shared/ui/TimePicker";
import type { AutonomyPolicy } from "../../model/autonomy";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type { SocialClient } from "../../model/socialClient";
import { defaultTimeZone, weekdayLabels, workingHoursError } from "../accounts/accountsModel";
import { timeZoneChoices } from "../accounts/publishing/postingTimesModel";
import { useAccountWrite } from "../accounts/useAccountWrite";
import {
  hoursText,
  saveFailureText,
  savePolicies,
  sharedValue,
  type AiSubject,
  type Levels,
} from "./aiPermissionModel";

type Hours = NonNullable<AutonomyPolicy["workingHours"]>;
/** Hours some accounts refused, and those accounts, so a retry leaves the saved ones alone. */
type Failure = { text: string; details?: string; next: Hours | null; subjects: AiSubject[] };

const newHours = (): Hours => ({
  timeZone: defaultTimeZone(),
  days: [1, 2, 3, 4, 5],
  start: "09:00",
  end: "17:00",
});

/** When AI may act by itself. Shown only while some level is "By itself"; the fields save together. */
export function WorkingHours({
  client,
  subjects,
  levels,
  disabledReason,
  onSaved,
}: {
  client: SocialClient;
  subjects: readonly AiSubject[];
  levels: Levels;
  disabledReason?: string;
  onSaved: (policies: readonly AutonomyPolicy[]) => void;
}) {
  const stored = sharedValue(subjects, levels, (policy) => policy.workingHours ?? null);
  const [edit, setEdit] = useState<Hours>();
  const [failure, setFailure] = useState<Failure>();
  const { failureTitle, details, is, write } = useAccountWrite(
    t("The working hours could not be saved. Try again."),
  );
  const saving = is("hours");
  const hours = edit ?? (stored && stored !== "mixed" ? stored : undefined);
  const locked = !!disabledReason || saving || stored === undefined;
  const problem = edit && workingHoursError(edit);
  const save = (next: Hours | null, targets = subjects) => {
    setFailure(undefined);
    void write("hours", () => savePolicies(client.request, targets, { workingHours: next }))
      .then((outcome) => {
        if (!outcome) return;
        onSaved(outcome.policies);
        const [first] = outcome.failed;
        if (!first) {
          setEdit(undefined);
          return;
        }
        setFailure({
          // The message brings its own "Try again".
          text: outcome.policies.length
            ? saveFailureText(outcome)
            : t("Not saved for {p0}.", {
                p0: outcome.failed.map(({ name }) => name).join(", "),
              }),
          details: presentRemoteError(first.error, { explicit: true }),
          next,
          subjects: targets.filter(({ id }) => outcome.failed.some((item) => item.id === id)),
        });
      })
      .catch(() => undefined);
  };
  return (
    <Row
      label={t("Only during working hours")}
      description={stored === "mixed" ? hoursText(subjects, levels) : undefined}
      feedback={
        hours || failureTitle || failure ? (
          <>
            {hours ? (
              <div className="flex min-w-0 flex-wrap items-end gap-(--space-3)">
                <TimePicker
                  label={t("From")}
                  value={hours.start}
                  disabled={locked}
                  onChange={(start) => setEdit({ ...hours, start })}
                />
                <TimePicker
                  label={t("Until")}
                  value={hours.end}
                  disabled={locked}
                  onChange={(end) => setEdit({ ...hours, end })}
                />
                <div className="min-w-48">
                  <SearchableSelect
                    label={t("Time zone")}
                    value={hours.timeZone}
                    disabled={locked}
                    options={timeZoneChoices(hours.timeZone).map((zone) => ({
                      value: zone,
                      label: zone,
                    }))}
                    onChange={(timeZone) => setEdit({ ...hours, timeZone })}
                    searchLocale={getLocale()}
                  />
                </div>
                <FieldGroup legend={t("Days")} layout="row" disabled={locked}>
                  {weekdayLabels(getLocale()).map(({ day, label }) => (
                    <Checkbox
                      key={day}
                      label={label}
                      size="secondary"
                      checked={hours.days.includes(day)}
                      disabled={locked}
                      disabledReason={disabledReason}
                      onChange={(event) =>
                        setEdit({
                          ...hours,
                          days: event.target.checked
                            ? [...hours.days, day].sort((a, b) => a - b)
                            : hours.days.filter((item) => item !== day),
                        })
                      }
                    />
                  ))}
                </FieldGroup>
                {edit ? (
                  <span className="inline-flex items-center gap-(--space-2)">
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={saving}
                      disabled={!!problem || !!disabledReason}
                      disabledReason={problem ?? disabledReason}
                      onClick={() => save(edit)}
                    >
                      {t("Save hours")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={saving}
                      onClick={() => {
                        setEdit(undefined);
                        setFailure(undefined);
                      }}
                    >
                      {t("Cancel")}
                    </Button>
                  </span>
                ) : null}
              </div>
            ) : null}
            {problem ? <InlineError live="off">{problem}</InlineError> : null}
            {failureTitle ? <InlineError details={details}>{failureTitle}</InlineError> : null}
            {failure ? (
              <InlineError
                details={failure.details}
                retry={{
                  onRetry: () => save(failure.next, failure.subjects),
                  label: t("Try again"),
                  disabled: locked,
                }}
              >
                {failure.text}
              </InlineError>
            ) : null}
          </>
        ) : null
      }
    >
      {stored === "mixed" ? (
        edit ? null : (
          <Button
            variant="ghost"
            size="sm"
            disabled={locked}
            disabledReason={disabledReason}
            onClick={() => setEdit(newHours())}
          >
            {t("Set the same hours")}
          </Button>
        )
      ) : (
        <Switch
          compact
          aria-label={t("Only during working hours")}
          checked={!!hours}
          disabled={locked}
          onCheckedChange={(on) => save(on ? newHours() : null)}
        />
      )}
    </Row>
  );
}
