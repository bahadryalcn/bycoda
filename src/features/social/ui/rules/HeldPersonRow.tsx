import { useQuery } from "@tanstack/react-query";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InlineError } from "../../../../shared/ui/InlineError";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { Text } from "../../../../shared/ui/Text";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type { SequenceStep } from "../../model/outreach";
import type { SocialClient } from "../../model/socialClient";
import { socialQueryScope } from "../../model/socialQuery";
import { heldStep, recipientName, type HeldPerson } from "./seriesPeople";

/** What the owner decides about: this message to this person. */
export type HeldDecision = { person: HeldPerson; name: string; message?: string };

/** The Host's reasons in the words of this screen; one it adds later is shown as it comes. */
function holdReason({ reviewReason = "", deliveryUncertain }: HeldPerson): string {
  if (reviewReason.includes("could not be verified"))
    return t("This message may have been sent already.");
  if (reviewReason.includes("cancelled before sending"))
    return t("This message was stopped before it was sent.");
  if (reviewReason) return reviewReason;
  return deliveryUncertain
    ? t("This message may have been sent already.")
    : t("This message was not sent.");
}

/** One person on hold. Nothing can be decided while it is not clear who it is. */
export function HeldPersonRow({
  person,
  steps,
  client,
  pending,
  disabled,
  disabledReason,
  onContinue,
  onRemove,
}: {
  person: HeldPerson;
  steps: readonly SequenceStep[];
  client: SocialClient;
  /** The decision that is being saved for this person. */
  pending?: "continue" | "remove";
  disabled: boolean;
  disabledReason?: string;
  onContinue: (decision: HeldDecision) => void;
  onRemove: (decision: HeldDecision) => void;
}) {
  const recipient = useQuery({
    queryKey: [...socialQueryScope(client), "rules", "person", person.personId],
    queryFn: async () => (await client.people.get(person.personId)).person,
    retry: false,
  });
  const step = heldStep(person, steps);
  const name = recipient.data && recipientName(recipient.data, step);
  const missing = person.reviewState === "missing";
  const message =
    person.reviewMessage ?? (person.deliveryUncertain || missing ? undefined : step?.template);
  const decision = { person, name: name ?? "", message };
  return (
    <li className="flex min-w-0 flex-col gap-(--space-1)" data-held={person.id}>
      {recipient.isError ? (
        <InlineError
          details={presentRemoteError(recipient.error, { explicit: true })}
          retry={{ onRetry: () => void recipient.refetch(), pending: recipient.isFetching }}
        >
          {t("This person could not be read.")}
        </InlineError>
      ) : recipient.isPending ? (
        <LoadingText>{t("Loading…")}</LoadingText>
      ) : (
        <Text as="span" size="secondary" weight="medium">
          {name ?? t("This person has no address any more.")}
        </Text>
      )}
      {message ? (
        <Text as="span" size="secondary" className="whitespace-pre-wrap" wrap="anywhere">
          {t("“{p0}”", { p0: message })}
        </Text>
      ) : null}
      {person.deliveryUncertain && !message ? (
        <Text as="span" size="secondary">
          {t("The original message is unknown.")}
        </Text>
      ) : null}
      {person.reviewPersonalize && !person.deliveryUncertain ? (
        <Text as="span" size="caption">
          {t("AI may rewrite this for each person")}
        </Text>
      ) : null}
      <Text as="span" size="caption" tone="muted">
        {missing
          ? t("This step was removed. You can only remove this person from the series.")
          : holdReason(person)}
      </Text>
      {name && !recipient.isError ? (
        <div className="flex min-w-0 flex-wrap gap-(--space-2)">
          {!missing ? (
            <Button
              variant="secondary"
              size="sm"
              aria-label={t("Continue for {p0}", { p0: name })}
              loading={pending === "continue"}
              disabled={disabled}
              disabledReason={disabledReason}
              onClick={() => onContinue(decision)}
            >
              {t("Continue")}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            aria-label={t("Remove {p0} from the series", { p0: name })}
            loading={pending === "remove"}
            disabled={disabled}
            disabledReason={disabledReason}
            onClick={() => onRemove(decision)}
          >
            {t("Remove from series")}
          </Button>
        </div>
      ) : null}
    </li>
  );
}
