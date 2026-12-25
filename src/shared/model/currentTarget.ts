import { subagentTier } from "./automaticSubagents";
import type { HarnessId } from "./harnessIdentity";
import { implicitHelperAccountId } from "./helperSettings";

/**
 * What a saved model or account means today. Saved settings and conversations outlive the model
 * versions and sign-ins they name; every run start asks here instead of failing on the old one.
 */

const LEVELS = /^(?:minimal|low|medium|high|xhigh|max)$/;

type ParsedModel = { family: string; vendor: string; version: number[]; free: boolean };

/** `codex:gpt-6.1-sol` is family `gpt sol`, version 6.1. A moving alias has no version. */
function parse(harness: HarnessId, id: string): ParsedModel {
  const native = id
    .slice(id.indexOf(":") + 1)
    .replace(/^.*\//, "")
    .toLowerCase()
    .replace(/^claude-/, "")
    .replace(/\[[^\]]*\]/g, "")
    // Claude's release date is not part of the version.
    .replace(/-\d{8}$/, "");
  const words = native
    .split(/[-_.\s]+/)
    // Antigravity lists each thinking level as its own model.
    .filter((word) => harness !== "antigravity" || !LEVELS.test(word))
    .map((word) => word.replace(/\d+/g, ""))
    .filter(Boolean);
  return {
    family: words.join(" "),
    vendor: words[0] ?? "",
    version: (native.match(/\d+/g) ?? []).map(Number),
    free: words.includes("free"),
  };
}

/** Newest first; an alias without a version always means the newest release. */
function newerFirst(a: number[], b: number[]): number {
  if (!a.length || !b.length) return a.length - b.length;
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (b[index] ?? 0) - (a[index] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

/**
 * The offered model a saved one stands for: itself, else the newest of its family (Sol for Sol),
 * else the newest of the same strength on the same provider, its own vendor first. A free model is
 * never replaced by a paid one. Undefined when nothing fits, and while the list is not known.
 */
export function currentModel<T extends { id: string }>(
  harness: HarnessId,
  saved: string,
  offered: readonly T[],
): T | undefined {
  const exact = offered.find((model) => model.id === saved);
  if (exact) return exact;
  const old = parse(harness, saved);
  const candidates = offered
    .map((model) => ({ model, ...parse(harness, model.id) }))
    .filter((candidate) => candidate.free || !old.free);
  const level = saved.slice(saved.lastIndexOf("-"));
  const family = candidates
    .filter((candidate) => candidate.family === old.family)
    .sort(
      (a, b) =>
        newerFirst(a.version, b.version) ||
        Number(b.model.id.endsWith(level)) - Number(a.model.id.endsWith(level)),
    )[0];
  if (family) return family.model;
  const tier = subagentTier(saved);
  if (tier === "unranked") return undefined;
  return candidates
    .filter((candidate) => subagentTier(candidate.model.id) === tier)
    .sort(
      (a, b) =>
        Number(b.vendor === old.vendor) - Number(a.vendor === old.vendor) ||
        newerFirst(a.version, b.version),
    )[0]?.model;
}

type Scope = "personal" | "work";
export type KeptAccount = { id: string; isDefault?: boolean; kind?: Scope | "shared" };

/**
 * The account a saved one stands for: itself while the owner keeps it, else the conversation's
 * own, else the project's, else the default or only account of the project's scope. Removing an
 * account never moves its work to an account of the other scope. Undefined means the owner must
 * choose.
 */
export function currentAccountId(input: {
  accountId?: string;
  /** The accounts of this provider the owner keeps on this computer. */
  kept: readonly KeptAccount[];
  /** The conversation's account, when it runs on this provider. */
  chatAccountId?: string;
  projectAccountId?: string;
  scope?: Scope;
}): string | undefined {
  const { accountId, kept, scope } = input;
  const has = (id: string | undefined): id is string =>
    !!id && kept.some((account) => account.id === id);
  if (has(accountId)) return accountId;
  // An entry saved without an account can only mean this one.
  const implicit = accountId ? undefined : implicitHelperAccountId(kept);
  if (implicit) return implicit;
  if (has(input.chatAccountId)) return input.chatAccountId;
  if (has(input.projectAccountId)) return input.projectAccountId;
  // Accounts without a saved kind are Personal, as in the model order.
  const open = kept.filter(
    ({ kind = "personal" }) => !scope || kind === "shared" || kind === scope,
  );
  const marked = open.filter((account) => account.isDefault);
  if (marked.length === 1) return marked[0]!.id;
  return open.length === 1 ? open[0]!.id : undefined;
}
