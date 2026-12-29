import { emailAddressFor } from "../email/email-message";
import { isSuppressed } from "../autonomy/suppression";
import { createHash, randomUUID } from "node:crypto";
import type { SocialList, SocialPerson } from "../../../src/features/social/model/audience";
import type {
  OutreachChannel,
  Sequence,
  SequenceStep,
} from "../../../src/features/social/model/outreach";
import type { SocialServiceApi } from "../core/social-service-api";
import { exact, finite, str } from "../core/social-helpers";
import type { SocialPrincipal } from "../social";
import type { SocialAudienceStore } from "../store/social-audience-store";
import { channelInput, HOUR_MS, splitEmailTemplate } from "./outreach-input";
import { startedSettingKey } from "./outreach-pacing";

export const MAX_STEPS = 10;
/** shortcut: one start call enrolls at most this many members; start again to continue. Upgrade: background paging. */
export const MAX_ENROLL_SCAN = 5000;

/** Deterministic id: a person joins a sequence at most once, even when start runs again. */
export function enrollmentId(sequenceId: string, personId: string): string {
  return `enr-${createHash("sha256").update(`${sequenceId}\n${personId}`).digest("hex").slice(0, 40)}`;
}

/** Personal WhatsApp runs through the browser and is not allowed for bulk outreach (bug B11). */
export function isPersonalWhatsApp(account: { platform: string; connection?: string }): boolean {
  return account.platform === "whatsapp" && account.connection === "browser";
}

/** Validates a sequence save. Editing is refused while the sequence runs. */
export async function parseSequence(
  input: Record<string, unknown>,
  deps: {
    store: SocialAudienceStore;
    service: SocialServiceApi;
    principal: SocialPrincipal;
    now: number;
    existing?: Sequence;
  },
): Promise<Sequence> {
  const { store, service, principal, existing } = deps;
  if (existing?.status === "active") throw new Error("Pause the message series before editing it.");
  const name = str(input.name, "name", 120);
  const listId = str(input.listId, "list", 200);
  if (!(await store.getList(listId))) throw new Error("List not found.");
  if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > MAX_STEPS)
    throw new Error(`Add 1-${MAX_STEPS} steps.`);
  const steps: SequenceStep[] = [];
  for (const raw of input.steps as unknown[])
    steps.push(await parseStep(raw, { store, service, principal }));
  if (new Set(steps.map((step) => step.id)).size !== steps.length)
    throw new Error("Each message needs a unique step ID.");
  const pacing = input.pacing;
  if (!pacing || typeof pacing !== "object" || Array.isArray(pacing))
    throw new Error("Invalid pacing.");
  const record = pacing as Record<string, unknown>;
  exact(record, ["perHour", "perDay", "warmupDays"]);
  const parsedPacing = {
    perHour: integer(record.perHour, "hourly limit", 1, 500),
    perDay: integer(record.perDay, "daily limit", 1, 5000),
    warmupDays: integer(record.warmupDays, "warm-up days", 0, 90),
  };
  // Only start (not save) moves a sequence to "active"; save may choose draft or paused.
  const requested = input.status as string | undefined;
  if (requested !== undefined && requested !== "draft" && requested !== "paused")
    throw new Error("Save the message series as a draft or pause it. Start it separately.");
  const status: Sequence["status"] =
    requested === "paused" || requested === "draft" ? requested : (existing?.status ?? "draft");
  return {
    version: (existing?.version ?? 0) + 1,
    id: existing?.id ?? randomUUID(),
    name,
    listId,
    steps,
    status,
    stopOnReply: true,
    pacing: parsedPacing,
    createdAt: existing?.createdAt ?? deps.now,
  };
}

function integer(value: unknown, field: string, minimum: number, maximum: number): number {
  const parsed = finite(value, field, minimum, maximum);
  if (!Number.isInteger(parsed)) throw new Error(`Invalid ${field}.`);
  return parsed;
}

/** An email step needs a saved account with an unsubscribe link: every outbound email carries one. */
export async function requireEmailStepAccount(
  store: SocialAudienceStore,
  accountId: string | undefined,
): Promise<void> {
  const account = accountId ? await store.getRecord("email-account", accountId) : undefined;
  if (!account) throw new Error("Email account not found.");
  if (!account.unsubscribeUrl)
    throw new Error("Add an unsubscribe link to this email account before sending.");
}

async function parseStep(
  raw: unknown,
  deps: { store: SocialAudienceStore; service: SocialServiceApi; principal: SocialPrincipal },
): Promise<SequenceStep> {
  const { store, service, principal } = deps;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid step.");
  const step = raw as Record<string, unknown>;
  exact(step, ["id", "accountId", "channel", "delayHours", "template", "variants", "personalize"]);
  const channel: OutreachChannel = channelInput(step.channel);
  const template = str(step.template, "message template", 4000);
  if (channel === "email") splitEmailTemplate(template);
  const accountId = str(step.accountId, "account", 200);
  if (channel === "email") {
    await requireEmailStepAccount(store, accountId);
  } else {
    // A non-owner may only plan sends from accounts the caller can read.
    if (principal.kind !== "owner") await service.access(principal, accountId, "read");
    const account = await service.account(accountId);
    if (channel === "whatsapp" || channel === "telegram") {
      if (account.platform !== channel) throw new Error("This channel needs a matching account.");
    }
    if (isPersonalWhatsApp(account))
      throw new Error("Personal WhatsApp accounts cannot run outreach.");
  }
  if (step.personalize !== undefined && typeof step.personalize !== "boolean")
    throw new Error("Invalid personalize flag.");
  const delayHours = step.delayHours === undefined ? 0 : finite(step.delayHours, "delay", 0, 720);
  return {
    id: typeof step.id === "string" && step.id ? str(step.id, "step id", 80) : randomUUID(),
    channel,
    accountId,
    delayHours,
    template,
    ...(Array.isArray(step.variants) ? { variants: parseVariants(step.variants) } : {}),
    personalize: step.personalize === true,
  };
}

function parseVariants(raw: unknown[]): { id: string; text: string }[] {
  if (raw.length > 5) throw new Error("Use at most 5 variants per step.");
  const ids = new Set<string>();
  return raw.map((item) => {
    const variant = (item ?? {}) as Record<string, unknown>;
    exact(variant, ["id", "text"]);
    const id = str(variant.id, "variant id", 60);
    if (ids.has(id)) throw new Error("Variant ids must be unique.");
    ids.add(id);
    return { id, text: str(variant.text, "variant text", 4000) };
  });
}

/** Members of a static list (membership table) or a dynamic list (its filter), one page at a time. */
export async function memberPage(
  store: SocialAudienceStore,
  list: SocialList,
  cursor?: string,
): Promise<{ ids: string[]; next?: string }> {
  if (list.kind === "static") {
    const page = await store.listMembers(list.id, { cursor, limit: 200 });
    return { ids: page.personIds, ...(page.next ? { next: page.next } : {}) };
  }
  const page = await store.listPeople({ filter: list.filter ?? {}, cursor, limit: 200 });
  return {
    ids: page.items.map((person: SocialPerson) => person.id),
    ...(page.next ? { next: page.next } : {}),
  };
}

/**
 * Enrolls the list's members. A person already enrolled (any status) is skipped. A person with a
 * suppression on all channels is enrolled as "suppressed" and never receives a step.
 */
export async function enrollMembers(
  deps: { store: SocialAudienceStore; now: number },
  sequence: Sequence,
  list: SocialList,
): Promise<number> {
  let cursor: string | undefined;
  let enrolled = 0;
  let scanned = 0;
  do {
    const page = await memberPage(deps.store, list, cursor);
    for (const personId of page.ids) {
      if (++scanned > MAX_ENROLL_SCAN) return enrolled;
      if (await enrollPerson(deps, sequence, personId)) enrolled++;
    }
    cursor = page.next;
  } while (cursor);
  return enrolled;
}

/** The same first-step suppression decision is used for the preview and actual enrollment. */
export async function enrollmentBlocked(
  store: SocialAudienceStore,
  person: SocialPerson,
  first: SequenceStep,
) {
  const handle = person.handles.find((row) => row.accountId === first.accountId);
  return (
    person.stage === "opted_out" ||
    person.commercialConsent?.iys === "rejected" ||
    (await isSuppressed(
      { audience: store },
      {
        personId: person.id,
        ...(first.channel === "email" ? { email: emailAddressFor(person) } : {}),
        ...(handle ? { platform: handle.platform, platformId: handle.platformId } : {}),
      },
      first.channel,
    ))
  );
}
/** Both capture and explicit start enter here inside the caller's transaction. */
export async function enrollPerson(
  { store, now }: { store: SocialAudienceStore; now: number },
  sequence: Sequence,
  personId: string,
) {
  if (await store.findEnrollment(sequence.id, personId)) return false;
  const first = sequence.steps[0];
  if (!first) return false;
  const person = await store.getPerson(personId);
  if (!person) return false;
  const blocked = await enrollmentBlocked(store, person, first);
  await store.putEnrollment({
    id: enrollmentId(sequence.id, personId),
    sequenceId: sequence.id,
    personId,
    stepIndex: 0,
    joinedAt: now,
    status: blocked ? "suppressed" : "active",
    ...(blocked ? {} : { nextAt: now + first.delayHours * HOUR_MS }),
    updatedAt: now,
  });
  return true;
}
/** Records the first start time (warm-up anchor). Pause and resume keep the original anchor. */
export async function recordStart(
  store: SocialAudienceStore,
  sequenceId: string,
  now: number,
): Promise<void> {
  if ((await store.getSetting(startedSettingKey(sequenceId))) === undefined)
    await store.putSetting(startedSettingKey(sequenceId), String(now));
}
