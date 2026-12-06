/** Bulk actions on selected people. Each person is one Host call; failures are collected, not thrown. */
import { formatNumber, t } from "../../../../shared/i18n";
import type { SocialPerson } from "../../model/audience";
import type { SocialClient } from "../../model/socialClient";
import { LIST_MEMBER_BATCH_LIMIT } from "../../model/socialActions";
import type { Sequence } from "../../model/outreach";
import { errorMessage, uniqueTags } from "./audienceModel";

export type BulkResult = { done: number; failed: { personId: string; reason: string }[] };

export function listMemberLimitReason(count: number): string | undefined {
  return count > LIST_MEMBER_BATCH_LIMIT
    ? t("Select up to {p0} people for this action.", { p0: formatNumber(LIST_MEMBER_BATCH_LIMIT) })
    : undefined;
}

/** Runs one call per person, one after another, so the Host sees a steady rate. */
export async function runPerPerson(
  personIds: readonly string[],
  run: (personId: string) => Promise<unknown>,
): Promise<BulkResult> {
  const result: BulkResult = { done: 0, failed: [] };
  for (const personId of personIds) {
    try {
      await run(personId);
      result.done += 1;
    } catch (error) {
      result.failed.push({ personId, reason: errorMessage(error) });
    }
  }
  return result;
}

export function addToList(client: SocialClient, listId: string, personIds: readonly string[]) {
  return client.lists.addMembers({ listId, personIds: [...personIds] });
}

export async function removeFromList(
  client: SocialClient,
  listId: string,
  personIds: readonly string[],
): Promise<number> {
  const { removed } = await client.lists.removeMembers({ listId, personIds: [...personIds] });
  return removed;
}

/**
 * Adds the tag to each person. The Host replaces the whole tag list, so the current tags are read
 * again per person: the loaded rows can miss tags that rules or the assistant added since.
 */
export function addTag(
  client: SocialClient,
  people: readonly Pick<SocialPerson, "id">[],
  tag: string,
): Promise<BulkResult> {
  const ids = [...new Set(people.map((person) => person.id))];
  return runPerPerson(ids, async (personId) => {
    const { person } = await client.people.get(personId);
    return client.people.update({
      personId,
      patch: { tags: uniqueTags([...person.tags, tag]) },
    });
  });
}

/** A sequence runs over its list, so putting people into the sequence means adding them to that list. */
export function addToSequence(
  client: SocialClient,
  sequence: Pick<Sequence, "listId">,
  personIds: readonly string[],
) {
  return addToList(client, sequence.listId, personIds);
}

/** Manual opt-out on every channel. The Host checks suppression before every outbound send. */
export function suppressPeople(
  client: SocialClient,
  personIds: readonly string[],
): Promise<BulkResult> {
  return runPerPerson(personIds, (personId) =>
    client.suppressions.add({ personId, channel: "all", reason: "manual" }),
  );
}
