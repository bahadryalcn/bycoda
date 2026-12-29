import { z } from "zod";
import type { ManagementApprovalDetails } from "./managementApprovalDetails";

const count = z.number().int().nonnegative();
const name = z.string().min(1);
const summarySchema = z.object({
  version: z.literal(1),
  action: name,
  title: name,
  facts: z
    .array(z.object({ label: name, value: z.string(), translate: z.boolean().optional() }))
    .min(1),
  people: z.array(
    z
      .object({ label: name, count, names: z.array(name).max(10) })
      .refine((group) => group.names.length === Math.min(group.count, 10)),
  ),
  timing: z.array(
    z.object({
      step: count,
      people: count,
      earliestAt: count.optional(),
      delayHours: z.number().nonnegative().optional(),
    }),
  ),
  messages: z.array(
    z.object({
      account: name,
      channel: z.enum(["dm", "comment", "mention", "email", "telegram", "whatsapp"]),
      level: z.enum(["suggest", "approve", "autonomous"]),
      delayHours: z.number().nonnegative(),
      personalize: z.boolean(),
      hours: z
        .object({ days: z.array(count.max(6)), timeZone: name, start: name, end: name })
        .optional(),
    }),
  ),
  access: z.array(z.object({ account: name, project: name, permissions: z.array(name).min(1) })),
});
export type SocialApprovalSummary = z.infer<typeof summarySchema>;
const message = z.object({
  template: name,
  variants: z.array(z.object({ text: name })).optional(),
});
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const supported = new Set([
  "lists.save",
  "lists.addMembers",
  "audience.collect",
  "captureRules.save",
  "captureRules.setEnabled",
  "captureRules.delete",
  "sequences.start",
  "sequences.resume",
  "sequences.save",
]);

// Match the Host's formatted review budget and the counts outside the display summary.
const enrollmentCounts = z.object({
  active: count,
  added: count,
  suppressed: count,
  scheduled: summarySchema.shape.timing,
  stopExistingEnrollments: z.boolean().optional(),
});

function consistentGroups(summary: SocialApprovalSummary, current: Record<string, unknown>) {
  const { action, people, timing, facts } = summary;
  const expected = new Map<string, number>();
  const matches = (label: string, value: unknown) =>
    count.safeParse(value).success &&
    facts.some((f) => f.label === label && f.value === String(value));
  if (new Set(facts.map((f) => f.label)).size !== facts.length) return false;
  if (action.startsWith("sequences.")) {
    const parsed = enrollmentCounts.safeParse(current.enrollments);
    if (!parsed.success) return false;
    const { active, added, suppressed, scheduled, stopExistingEnrollments } = parsed.data;
    if (suppressed > added) return false;
    expected.set(stopExistingEnrollments ? "Leaving" : "Continuing", active);
    expected.set("Joining", added - suppressed);
    if (action === "sequences.save") {
      if (timing.length || added || suppressed) return false;
    } else {
      if (
        !matches("Recipients", active + added - suppressed) ||
        ((suppressed || facts.some((f) => f.label === "Excluded")) &&
          !matches("Excluded", suppressed)) ||
        JSON.stringify(timing) !== JSON.stringify(scheduled)
      )
        return false;
      let existing = 0,
        joining = 0;
      for (const group of timing) {
        if (!group.people || group.step < 1 || group.step > summary.messages.length) return false;
        if (group.delayHours !== undefined) {
          if (group.step !== 1 || group.delayHours !== summary.messages[0].delayHours) return false;
          joining += group.people;
        } else existing += group.people;
      }
      if (existing !== active || joining !== added - suppressed) return false;
    }
  } else {
    if (timing.length) return false;
    if (
      action === "audience.collect" &&
      (!matches("People collected", current.people) ||
        ((current.comments || facts.some((f) => f.label === "Comments")) &&
          !matches("Comments", current.comments)))
    )
      return false;
    if (action.startsWith("lists.") || (action === "audience.collect" && current.list)) {
      const delta = z
        .object({
          peopleOnList: count,
          peopleAdded: count,
          peopleRemoved: count,
          peopleAfter: count,
        })
        .safeParse(current);
      if (!delta.success) return false;
      const { peopleOnList, peopleAdded, peopleRemoved, peopleAfter } = delta.data;
      if (
        peopleOnList + peopleAdded - peopleRemoved !== peopleAfter ||
        !matches("Before", peopleOnList) ||
        !matches("After", peopleAfter) ||
        !matches("Added", peopleAdded) ||
        !matches("Removed", peopleRemoved)
      )
        return false;
      expected.set("Joining", peopleAdded);
      expected.set("Leaving", peopleRemoved);
    } else if (action === "audience.collect") expected.set("Collected", Number(current.people));
  }
  for (const group of people) {
    if (!group.count || expected.get(group.label) !== group.count) return false;
    expected.delete(group.label);
  }
  return [...expected.values()].every((value) => value === 0);
}

/** An unknown or partial batch must keep the original, complete management preview. */
export function socialApproval(details: ManagementApprovalDetails) {
  const operations = details.input.operations;
  if (details.action !== "social.manage" || !Array.isArray(operations) || !operations.length)
    return;
  if (new TextEncoder().encode(JSON.stringify(details.input, null, 2)).byteLength > 32000) return;
  const result: { summary: SocialApprovalSummary; steps: z.infer<typeof message>[] }[] = [];
  for (const op of operations) {
    if (
      !record(op) ||
      !record(op.current) ||
      !record(op.input) ||
      typeof op.action !== "string" ||
      !supported.has(op.action)
    )
      return;
    const parsed = summarySchema.safeParse(op.current.summary);
    if (!parsed.success) return;
    const summary = parsed.data;
    if (
      summary.action !== op.action ||
      !consistentGroups(summary, op.current) ||
      summary.access.length !== (Array.isArray(op.input.access) ? op.input.access.length : 0)
    )
      return;
    const sequence = op.action === "sequences.save" ? op.input : op.current.sequence;
    const steps = z.array(message).safeParse(record(sequence) ? sequence.steps : []);
    if (
      !steps.success ||
      steps.data.length !== summary.messages.length ||
      (op.action.startsWith("sequences.") && !steps.data.length)
    )
      return;
    result.push({ summary, steps: steps.data });
  }
  return result;
}
