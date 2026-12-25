import { str } from "../core/social-helpers";
import type { SocialServiceApi } from "../core/social-service-api";
import type { SocialPrincipal } from "../social";
import type {
  AudienceRecordKind,
  AudienceRecordValue,
  SocialAudienceStore,
} from "../store/social-audience-store";

/** A publishing kit post goes to at most this many accounts, like a campaign. */
export const KIT_ACCOUNT_LIMIT = 30;

export type KitScope = {
  owner: boolean;
  /** Its own project's records and the unscoped ones; the owner without a filter sees all. */
  includes: (record: { projectId?: string }) => boolean;
  readable: (accountId: string) => boolean;
};

type ScopeContext = { service: SocialServiceApi; principal: SocialPrincipal };

export async function kitScope(ctx: ScopeContext, projectFilter: unknown): Promise<KitScope> {
  const { service, principal } = ctx;
  const requested = projectFilter === undefined ? undefined : str(projectFilter, "project", 300);
  if (requested) await service.project(principal, requested);
  if (principal.kind === "owner")
    return {
      owner: true,
      includes: (record) =>
        requested === undefined || record.projectId === undefined || record.projectId === requested,
      readable: () => true,
    };
  const own = principal.projectId;
  if (!own) throw new Error("Verified project identity required.");
  const accounts = new Set((await service.accounts(principal)).map((account) => account.id));
  return {
    owner: false,
    includes: (record) => record.projectId === undefined || record.projectId === own,
    readable: (accountId) => accounts.has(accountId),
  };
}

/** An optional project of an owner's record; it must be registered on this Host. */
export async function kitProject(ctx: ScopeContext, value: unknown): Promise<string | undefined> {
  if (value === undefined) return undefined;
  const id = str(value, "project", 300);
  await ctx.service.project(ctx.principal, id);
  return id;
}

/** Every record of a kind, up to `maximum`. The kit's own write limits keep each kind below it. */
export async function allRecords<K extends AudienceRecordKind>(
  store: SocialAudienceStore,
  kind: K,
  maximum: number,
): Promise<AudienceRecordValue[K][]> {
  const records: AudienceRecordValue[K][] = [];
  let cursor: string | undefined;
  do {
    const page = await store.listRecords(kind, { cursor, limit: 200 });
    records.push(...page.items);
    cursor = page.next;
  } while (cursor !== undefined && records.length < maximum);
  return records.slice(0, maximum);
}

/** Refuses a second record with the same name in one scope; case does not make a new name. */
export function assertFreeName(
  records: { id: string; name: string; projectId?: string }[],
  candidate: { id: string; name: string; projectId?: string },
  what: string,
): void {
  const name = candidate.name.toLocaleLowerCase();
  if (
    records.some(
      (record) =>
        record.id !== candidate.id &&
        record.projectId === candidate.projectId &&
        record.name.toLocaleLowerCase() === name,
    )
  )
    throw new Error(`Another ${what} already uses this name.`);
}

export function optionalFlag(value: unknown, field: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new Error(`Invalid ${field}. Expected true or false.`);
  return value;
}
