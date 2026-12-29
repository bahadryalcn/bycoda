import type { SocialPermission } from "../../../src/features/social/model/social";
import type { SocialServiceInternals } from "../core/social-internals";
import type { SocialPrincipal } from "../social";
import { array, exact, str } from "../core/social-helpers";
import {
  confirmedAutonomyPatch,
  lowersAutonomy,
  readAutonomyPolicy,
  saveAutonomyPolicy,
} from "./autonomy-policy";

const permissions: SocialPermission[] = ["read", "draft", "publish", "reply", "message", "comment"];

export function parsePermissions(value: unknown): SocialPermission[] {
  const allowed = array(value, "permissions", permissions.length);
  if (allowed.some((item) => !permissions.includes(item as SocialPermission)))
    throw new Error("Invalid social permission.");
  return allowed as SocialPermission[];
}

/** Merge against the current row while holding the same transaction as the policy update. */
export async function changeAccountAccess(
  service: SocialServiceInternals,
  p: SocialPrincipal,
  input: Record<string, unknown>,
) {
  service.owner(p);
  exact(input, ["accountId", "projectId", "add", "remove", "policy", "confirm"]);
  const accountId = str(input.accountId, "account");
  const projectId = input.projectId === undefined ? undefined : str(input.projectId, "project");
  const add = input.add === undefined ? [] : parsePermissions(input.add);
  const remove = input.remove === undefined ? [] : parsePermissions(input.remove);
  if ((add.length || remove.length) && !projectId)
    throw new Error("Choose a project to change its permissions.");
  if (add.some((item) => remove.includes(item)))
    throw new Error("Cannot add and remove the same permission.");
  if (!add.length && !remove.length && input.policy === undefined)
    throw new Error("Choose a permission or policy change.");
  return service.transaction(async () => {
    const account = await service.access(p, accountId, "read");
    if (projectId) await service.store.project(projectId);
    const current = await readAutonomyPolicy(service.audience, accountId);
    const patch =
      input.policy === undefined
        ? undefined
        : confirmedAutonomyPatch(input.policy, current, input.confirm);
    if (patch) {
      const policy = input.policy as Record<string, unknown>;
      exact(policy, ["levels", "limits"]);
      if (Object.keys(policy.levels ?? {}).length > 1)
        throw new Error("Change one autonomy level at a time.");
    }
    let changed = false;
    if (projectId && (!patch || !lowersAutonomy(current, patch.levels))) {
      const existing = account.grants[projectId] ?? [];
      const next = [...new Set([...existing.filter((item) => !remove.includes(item)), ...add])];
      if (next.length !== existing.length || next.some((item) => !existing.includes(item))) {
        account.grants[projectId] = next;
        await service.put("account", account.id, account);
        changed = true;
      }
    }
    const policy = patch
      ? await saveAutonomyPolicy(service.audience, accountId, patch, p.actorId, service.now())
      : current;
    return { account, policy, changed };
  });
}
