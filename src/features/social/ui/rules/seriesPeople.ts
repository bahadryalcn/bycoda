import { useQuery } from "@tanstack/react-query";
import { t } from "../../../../shared/i18n";
import type { SocialPerson } from "../../model/audience";
import type { SequenceEnrollment, SequenceStep } from "../../model/outreach";
import type { ListPage } from "../../model/socialActions";
import type { SocialClient } from "../../model/socialClient";
import { socialQueryScope } from "../../model/socialQuery";

/** Everyone in a series, over every page the Host has. */
export function useSeriesPeople(client: SocialClient, seriesId: string | undefined) {
  return useQuery({
    queryKey: [...socialQueryScope(client), "rules", "enrollments", seriesId],
    queryFn: async () => {
      const people: SequenceEnrollment[] = [];
      let cursor: string | undefined;
      do {
        const page: ListPage<SequenceEnrollment> = await client.request("enrollments.list", {
          sequenceId: seriesId!,
          limit: 200,
          ...(cursor ? { cursor } : {}),
        });
        people.push(...page.items);
        cursor = page.next;
      } while (cursor);
      return people;
    },
    enabled: seriesId !== undefined,
    retry: false,
  });
}

/** A person the Host stopped at a message until the owner decides about exactly that message. */
export type HeldPerson = SequenceEnrollment & {
  reviewId: string;
  reviewStepId?: string;
  reviewMessage?: string;
};

/** A failure without a review ends the series for that person; there is nothing to decide. */
export const isHeld = (person: SequenceEnrollment): person is HeldPerson =>
  person.status === "failed" && !!person.reviewId;

/** The step a person was stopped at. One that may have been sent already is behind them. */
export const heldStep = (
  { reviewStepId, stepIndex, deliveryUncertain, reviewState }: HeldPerson,
  steps: readonly SequenceStep[],
): SequenceStep | undefined =>
  reviewState === "missing"
    ? undefined
    : (steps.find((step) => step.id === reviewStepId) ??
      steps[deliveryUncertain ? stepIndex - 1 : stepIndex]);

/**
 * The name with the handle or address the series writes to, as two people can have the same name.
 * Undefined when nothing tells this person from another.
 */
export function recipientName(
  person: Pick<SocialPerson, "name" | "handles" | "emails">,
  step: Pick<SequenceStep, "channel" | "accountId"> | undefined,
): string | undefined {
  const handle =
    person.handles.find((item) => item.accountId === step?.accountId) ?? person.handles[0];
  const username = handle?.username?.replace(/^@/, "");
  const written = handle && (username ? `@${username}` : handle.platformId);
  // The Host writes to the same one.
  const email = (person.emails.find((item) => item.verified) ?? person.emails[0])?.address;
  const address = step?.channel === "email" ? (email ?? written) : (written ?? email);
  if (!address) return undefined;
  return person.name && person.name !== address
    ? t("{p0} ({p1})", { p0: person.name, p1: address })
    : address;
}
