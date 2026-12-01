import {
  decodeAdvisor,
  decodeSubagents,
  encodeAdvisor,
  encodeSubagents,
  type DelegateModelRef,
} from "../../../shared/model/host-contracts/delegation";
import { isSubagentSetting, type DelegationOption } from "./crossDelegation";
import type { ModelSetting } from "./models";
import type { HarnessId } from "./session";

/** The saved entries of one provider whose account is missing or unclear. */
export type HelperAccountProblem = {
  harness: HarnessId;
  /** Names of the models that wait for an account. */
  models: string[];
  accounts: NonNullable<DelegationOption["accountFix"]>;
};

function savedRefs(setting: ModelSetting, values: Record<string, string>): DelegateModelRef[] {
  const wire = values[setting.id] ?? setting.value;
  if (isSubagentSetting(setting)) return decodeSubagents(wire);
  const advisor = decodeAdvisor(wire);
  return advisor ? [advisor] : [];
}

function rowOf(setting: ModelSetting, ref: DelegateModelRef): DelegationOption | undefined {
  const value = encodeAdvisor(ref);
  return setting.options.find((option) => option.value === value);
}

/** One entry per provider, so all its entries are fixed or removed in one step. */
export function helperAccountProblems(
  setting: ModelSetting,
  values: Record<string, string>,
): HelperAccountProblem[] {
  const problems = new Map<HarnessId, HelperAccountProblem>();
  for (const ref of savedRefs(setting, values)) {
    const row = rowOf(setting, ref);
    if (!row?.accountFix) continue;
    const problem = problems.get(ref.harness) ?? {
      harness: ref.harness,
      models: [],
      accounts: row.accountFix,
    };
    const name = row.modelLabel ?? row.label;
    if (!problem.models.includes(name)) problem.models.push(name);
    problems.set(ref.harness, problem);
  }
  return [...problems.values()];
}

function rewrite(
  setting: ModelSetting,
  values: Record<string, string>,
  harness: HarnessId,
  next: (ref: DelegateModelRef) => DelegateModelRef[],
): string {
  const refs = savedRefs(setting, values).flatMap((ref) =>
    ref.harness === harness && rowOf(setting, ref)?.accountFix ? next(ref) : [ref],
  );
  return isSubagentSetting(setting)
    ? (encodeSubagents(refs) ?? "[]")
    : (encodeAdvisor(refs[0]) ?? "");
}

/**
 * The value with every unclear entry of `harness` on the account the owner picked. An advisor
 * keeps `accountChosen` as it was, so one that follows its Claude chat still does.
 */
export function withHelperAccount(
  setting: ModelSetting,
  values: Record<string, string>,
  harness: HarnessId,
  providerAccountId: string,
): string {
  return rewrite(setting, values, harness, (ref) => [{ ...ref, providerAccountId }]);
}

/** The value without the unclear entries of `harness`; an empty list or advisor is Off. */
export function withoutHelperAccounts(
  setting: ModelSetting,
  values: Record<string, string>,
  harness: HarnessId,
): string {
  return rewrite(setting, values, harness, () => []);
}
