/** Turns an AI level into the exact Host writes it needs. React-free, so Host tests run it too. */
import { t } from "../../../shared/i18n";
import type { AutonomyAction, AutonomyLevel, AutonomyPolicy } from "./autonomy";
import type { OutreachChannel, SequenceStep } from "./outreach";
import type { SocialAccount, SocialPermission } from "./social";

/** One Host call, as `SocialClient.request` makes it. */
export type SocialRequest = <T = unknown>(
  action: string,
  input?: Record<string, unknown>,
) => Promise<T>;

type Grants = Pick<SocialAccount, "id" | "grants">;

const SEND_PERMISSION: Partial<Record<AutonomyAction, SocialPermission>> = {
  publish: "publish",
  reply: "reply",
  comment: "comment",
  message: "message",
};

/** The autonomy action that governs a series step. The Host has the same table. */
export const STEP_ACTION: Record<OutreachChannel, "message" | "comment" | "email"> = {
  dm: "message",
  whatsapp: "message",
  telegram: "message",
  comment: "comment",
  mention: "comment",
  email: "email",
};

/** Actions where the Host has no review queue: anything below "autonomous" only prepares. */
export const NO_REVIEW_ACTIONS: readonly AutonomyAction[] = [
  "email",
  "outreach",
  "audience",
  "contacts",
];

/** What a project must hold on an account before AI can work at this level there. */
export function permissionsFor(action: AutonomyAction, level: AutonomyLevel): SocialPermission[] {
  if (level === "suggest") return [];
  const send = SEND_PERMISSION[action];
  return send ? ["read", "draft", send] : ["read"];
}

export function missingPermissions(
  account: Grants,
  projectId: string,
  needed: readonly SocialPermission[],
): SocialPermission[] {
  const held = account.grants[projectId] ?? [];
  return needed.filter((permission) => !held.includes(permission));
}

/** Projects that already use the account in some way. */
export function linkedProjects(account: Grants): string[] {
  return Object.keys(account.grants).filter((id) => account.grants[id].length > 0);
}

/** Permissions to add and take away; everything not named stays as the Host has it. */
export type PermissionChange = {
  add?: readonly SocialPermission[];
  remove?: readonly SocialPermission[];
};

/**
 * Changes one project's permissions, optionally with one level, in one Host transaction. The Host
 * leaves the permissions alone when the level is lower than the one it has. Undefined from a Host
 * that does not know the call: it says so before it writes anything, so only then may the caller
 * go the older way. Any other failure is thrown, because the change may have been stored.
 */
async function changeAccess(
  request: SocialRequest,
  input: PermissionChange & {
    accountId: string;
    projectId: string;
    policy?: { levels: Partial<AutonomyPolicy["levels"]> };
    confirm?: "ENABLE_AUTONOMY";
  },
): Promise<{ policy: AutonomyPolicy; changed: boolean } | undefined> {
  try {
    return await request("accounts.changeAccess", input);
  } catch (error) {
    if (String(error).includes("Unsupported social operation.")) return undefined;
    throw error;
  }
}

/**
 * Adds and removes exactly the named permissions, so a change made elsewhere stays. False when
 * there was nothing to change.
 */
export async function changePermissions(
  request: SocialRequest,
  accountId: string,
  projectId: string,
  change: PermissionChange,
): Promise<boolean> {
  const result = await changeAccess(request, { accountId, projectId, ...change });
  return result ? result.changed : await replacePermissions(request, accountId, projectId, change);
}

/** For a Host that only stores full lists: read, then write what changes in it. */
async function replacePermissions(
  request: SocialRequest,
  accountId: string,
  projectId: string,
  { add = [], remove = [] }: PermissionChange,
): Promise<boolean> {
  const accounts = await request<SocialAccount[]>("accounts.list");
  const account = accounts.find((item) => item.id === accountId);
  if (!account) throw new Error(t("This account no longer exists."));
  const held = account.grants[projectId] ?? [];
  const missing = missingPermissions(account, projectId, add);
  const kept = held.filter((permission) => !remove.includes(permission));
  if (!missing.length && kept.length === held.length) return false;
  await request("accounts.grants", { accountId, projectId, permissions: [...kept, ...missing] });
  return true;
}

export async function addPermissions(
  request: SocialRequest,
  accountId: string,
  projectId: string,
  add: readonly SocialPermission[],
): Promise<boolean> {
  return await changePermissions(request, accountId, projectId, { add });
}

type LevelWrite = {
  accountId: string;
  action: AutonomyAction;
  level: AutonomyLevel;
};

export type LevelChange = LevelWrite & {
  /** Absent for an email account, which has no project permissions. */
  account?: Grants;
  /** Projects that should be able to act at this level. */
  projectIds: readonly string[];
};

/** What was stored. After an `error`, `granted` and `policy` tell which part was saved before it. */
export type LevelResult = { granted: boolean; policy?: AutonomyPolicy; error?: unknown };

/**
 * Writes one level together with the access it needs, never opening more than was asked for. Every
 * project's call carries the level, so the Host judges each against the level it has then. On an
 * older Host a higher level gives the access first, so a failure leaves the lower level, and a
 * lower level gives none: while the old level still applies, new access could send without asking.
 */
export async function writeLevel(
  request: SocialRequest,
  { accountId, action, level }: LevelWrite,
  grants: readonly { projectId: string; add: readonly SocialPermission[] }[],
): Promise<LevelResult> {
  let granted = false;
  let policy: AutonomyPolicy | undefined;
  const fields = {
    accountId,
    policy: { levels: { [action]: level } },
    confirm: "ENABLE_AUTONOMY" as const,
  };
  try {
    if (grants.length && level !== "suggest") {
      for (const { projectId, add } of grants) {
        const result = await changeAccess(request, { ...fields, projectId, add });
        if (!result) break;
        if (result.changed) granted = true;
        policy = result.policy;
      }
      if (policy) return { granted, policy };
      if (!(await lowersLevel(request, { accountId, action, level })))
        for (const { projectId, add } of grants)
          if (await replacePermissions(request, accountId, projectId, { add })) granted = true;
    }
    return { granted, policy: await request<AutonomyPolicy>("autonomy.set", fields) };
  } catch (error) {
    return { granted, policy, error };
  }
}

/** Compared with the level the Host has now: the one on screen may be older. */
async function lowersLevel(request: SocialRequest, { accountId, action, level }: LevelWrite) {
  if (level !== "approve") return false;
  const stored = await request<AutonomyPolicy>("autonomy.get", { accountId });
  return stored.levels[action] === "autonomous";
}

/**
 * Sets one level and gives the projects the permission it needs: without it the Host refuses
 * every send, whatever the level says. Lowering a level takes no permission away.
 */
export async function setAiLevel(
  request: SocialRequest,
  change: LevelChange,
): Promise<LevelResult> {
  const { account, projectIds } = change;
  const needed = permissionsFor(change.action, change.level);
  return await writeLevel(
    request,
    change,
    account
      ? projectIds
          .map((projectId) => ({
            projectId,
            add: missingPermissions(account, projectId, needed),
          }))
          .filter(({ add }) => add.length > 0)
      : [],
  );
}

/** An account and action whose level holds a series step back. */
export type StepWait = { accountId: string; action: "message" | "comment" | "email" };

/** Steps that wait because their account "only prepares" that kind of message. */
export function waitingSteps(
  steps: readonly Pick<SequenceStep, "channel" | "accountId">[],
  policies: Readonly<Record<string, Pick<AutonomyPolicy, "levels"> | undefined>>,
): StepWait[] {
  const waits: StepWait[] = [];
  for (const { accountId, channel } of steps) {
    const levels = accountId ? policies[accountId]?.levels : undefined;
    if (!accountId || !levels) continue;
    const action = STEP_ACTION[channel];
    const held = action === "email" ? levels.email !== "autonomous" : levels[action] === "suggest";
    if (held && !waits.some((item) => item.accountId === accountId && item.action === action))
      waits.push({ accountId, action });
  }
  return waits;
}
