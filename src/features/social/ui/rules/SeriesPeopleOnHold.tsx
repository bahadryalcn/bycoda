import { useState } from "react";
import { formatNumber, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { useConfirm } from "../../../../shared/ui/ConfirmDialog";
import { InlineError } from "../../../../shared/ui/InlineError";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import { useSocialPending } from "../../hooks/useSocialPending";
import type { SequenceStep } from "../../model/outreach";
import { isChanged } from "../../model/ruleForms";
import type { SocialClient } from "../../model/socialClient";
import { HeldPersonRow, type HeldDecision } from "./HeldPersonRow";
import type { HeldPerson } from "./seriesPeople";

const PEOPLE_STEP = 10;

/** People who get no more messages until the owner lets them go on or takes them out. */
export function SeriesPeopleOnHold({
  people,
  steps,
  client,
  disabledReason,
  onChanged,
}: {
  people: readonly HeldPerson[];
  steps: readonly SequenceStep[];
  client: SocialClient;
  disabledReason?: string;
  /** Reads the series again. Settles once the people on screen are current. */
  onChanged: () => Promise<void>;
}) {
  const [limit, setLimit] = useState(PEOPLE_STEP);
  const [failure, setFailure] = useState<{ title: string; details?: string }>();
  const pending = useSocialPending();
  const { confirm, dialog } = useConfirm();
  const decide = (key: string, write: () => Promise<unknown>) =>
    void pending
      .run(key, async () => {
        setFailure(undefined);
        await write().catch((error: unknown) =>
          setFailure(
            isChanged(error)
              ? { title: t("The series changed. Check the message and the person again.") }
              : {
                  title: t("This person was not changed."),
                  details: presentRemoteError(error, { explicit: true }),
                },
          ),
        );
        // Also after a failure: the message or the decision may be another one by now.
        await onChanged();
      })
      .catch(() => undefined);
  const goOn = async ({ person, name, message }: HeldDecision) => {
    if (person.reviewState === "missing") return;
    const { id, reviewId, deliveryUncertain } = person;
    if (
      deliveryUncertain &&
      !(await confirm({
        title: t("Continue without this message?"),
        message: t(
          "It may have been sent already, so it is not sent again. The series goes on for {p0} after it.",
          { p0: name },
        ),
        details: message ? t("“{p0}”", { p0: message }) : t("The original message is unknown."),
        confirmLabel: t("Continue"),
        tone: "neutral",
      }))
    )
      return;
    decide(`continue:${id}`, () =>
      client.enrollments.continue({
        id,
        reviewId,
        ...(deliveryUncertain ? { confirm: true as const } : {}),
      }),
    );
  };
  if (!people.length && !failure) return null;
  return (
    <section className="flex min-w-0 flex-col gap-(--space-2)">
      <SectionLabel>{t("On hold: {p0}", { p0: formatNumber(people.length) })}</SectionLabel>
      {failure ? <InlineError details={failure.details}>{failure.title}</InlineError> : null}
      <ul className="flex min-w-0 flex-col gap-(--space-3)">
        {people.slice(0, limit).map((person) => (
          <HeldPersonRow
            key={person.id}
            person={person}
            steps={steps}
            client={client}
            pending={
              pending.is(`continue:${person.id}`)
                ? "continue"
                : pending.is(`remove:${person.id}`)
                  ? "remove"
                  : undefined
            }
            disabled={!!disabledReason || pending.any}
            disabledReason={disabledReason}
            onContinue={(decision) => void goOn(decision).catch(() => undefined)}
            onRemove={() =>
              decide(`remove:${person.id}`, () =>
                client.enrollments.remove({ id: person.id, reviewId: person.reviewId }),
              )
            }
          />
        ))}
      </ul>
      {people.length > limit ? (
        <div>
          <Button variant="ghost" size="sm" onClick={() => setLimit(limit + PEOPLE_STEP)}>
            {t("Show more")}
          </Button>
        </div>
      ) : null}
      {dialog}
    </section>
  );
}
