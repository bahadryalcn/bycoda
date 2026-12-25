import type { HarnessId } from "../../../shared/model/harnessIdentity";
import {
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENTS_KEY,
  CROSS_SUBAGENT_MAX_EFFORT_KEY,
} from "../../../shared/model/host-contracts/delegation";
import type { LockSnapshot } from "../../group-lock/public/lockState";
import { persistProviderPreference } from "../../providers/public/providerPreferenceOutcome";
import {
  inheritedProjectProviderKey,
  machineProjectProviderEntries,
  projectProviderSettingsPersisted,
  replaceMachineProjectProviderEntries,
} from "../../sessions/public/projectProviders";
import {
  isDefaultsTargetProtected,
  parseTargetValue,
  targetStoreKey,
  type DefaultsTarget,
} from "./providerDefaultsDraft";

const KEYS = [CROSS_SUBAGENTS_KEY, CROSS_ADVISOR_KEY, CROSS_SUBAGENT_MAX_EFFORT_KEY];

/** Helper values of projects, by project key and provider. */
export type MemberHelpers = Record<string, Partial<Record<HarnessId, Record<string, string>>>>;

function follows(project: string, target: string | undefined): boolean {
  let parent = inheritedProjectProviderKey(project);
  // Without a group, a project follows All projects directly.
  if (!target) return !parent;
  for (; parent; parent = inheritedProjectProviderKey(parent)) if (parent === target) return true;
  return false;
}

/**
 * The helper values that projects below a group (or All projects) keep for themselves, so a change
 * of the group's helpers never reaches them. Projects on another machine are left to it.
 */
export function memberHelpers(target: DefaultsTarget, lock: LockSnapshot): MemberHelpers {
  if (target.kind === "project") return {};
  const key = targetStoreKey(target);
  const found: MemberHelpers = {};
  for (const [project, { defaults }] of Object.entries(machineProjectProviderEntries())) {
    // Groups choose their own helpers on purpose.
    if (parseTargetValue(project).kind === "group" || !follows(project, key)) continue;
    if (isDefaultsTargetProtected({ kind: "project", path: project }, lock)) continue;
    for (const [harness, { extras = {} }] of Object.entries(defaults ?? {})) {
      const own = KEYS.flatMap((id) => (extras[id] === undefined ? [] : [[id, extras[id]]]));
      if (own.length) (found[project] ??= {})[harness as HarnessId] = Object.fromEntries(own);
    }
  }
  return found;
}

function rewrite(
  members: MemberHelpers,
  change: (extras: Record<string, string>, own: Record<string, string>) => Record<string, string>,
) {
  return persistProviderPreference(() => {
    const entries = machineProjectProviderEntries();
    for (const [project, providers] of Object.entries(members)) {
      const defaults = { ...entries[project]?.defaults };
      for (const [harness, own] of Object.entries(providers) as [
        HarnessId,
        Record<string, string>,
      ][])
        defaults[harness] = {
          ...defaults[harness],
          extras: change({ ...defaults[harness]?.extras }, own),
        };
      entries[project] = { ...entries[project], defaults };
    }
    replaceMachineProjectProviderEntries(entries);
  }, projectProviderSettingsPersisted);
}

/** The projects follow their group's helpers again; their other settings stay. */
export const clearMemberHelpers = (members: MemberHelpers) =>
  rewrite(members, (extras, own) =>
    Object.fromEntries(Object.entries(extras).filter(([id]) => !(id in own))),
  );

/** Undo of `clearMemberHelpers`; a value chosen since then wins. */
export const restoreMemberHelpers = (members: MemberHelpers) =>
  rewrite(members, (extras, own) => ({ ...own, ...extras }));
