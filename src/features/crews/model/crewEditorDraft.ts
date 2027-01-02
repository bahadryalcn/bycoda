import { t } from "../../../shared/i18n/core";
import {
  defaultCrewPolicy,
  type CrewAgent,
  type CrewDefinition,
  type CrewPolicy,
  type CrewRole,
} from "./crew";
import type { ProjectCrews } from "./crewClient";
import { crewFingerprint } from "./crewBulk";
import { catalogCandidate, catalogModels, newCrewMember } from "./crewRoster";

// Like note drafts, these survive closing the dialog for the lifetime of this window.
// Host + project identity prevents a draft leaking into another connection.
type CopyOrigin = { crewId: string; scope: "project" | "global" };
const crewDrafts = new Map<string, Map<string, CrewDefinition>>();
const originKey = (copy?: CopyOrigin, crewId?: string) =>
  JSON.stringify(copy ? ["copy", copy.crewId, copy.scope] : ["edit", crewId]);

export function unsavedCrewDrafts(draftKey: string) {
  return Array.from(crewDrafts.get(draftKey)?.values() ?? []).filter((d) => !d.updatedAt);
}

export function forgetCrewDraft(draftKey: string, id: string) {
  const stored = crewDrafts.get(draftKey);
  if (!stored) return;
  for (const [key, draft] of stored) if (draft.id === id) stored.delete(key);
}

export function emptyCrew(data: ProjectCrews, scope: "project" | "global"): CrewDefinition {
  return {
    id: crypto.randomUUID(),
    name: "",
    projectId: scope === "project" ? data.project.id : undefined,
    agents: [],
    policy: { ...defaultCrewPolicy },
    updatedAt: 0,
  };
}

function firstCandidate(data: ProjectCrews) {
  const first = catalogModels(data.catalog)[0];
  return first ? catalogCandidate(data.catalog, `${first.harness}/${first.id}`) : undefined;
}

/** An optional starting roster; its model is shown on every row before saving. */
export function starterRoster(data: ProjectCrews): CrewAgent[] {
  const candidate = firstCandidate(data);
  return [
    newCrewMember("coordinator", t("Project lead"), candidate, data.modelPoolsSupported),
    newCrewMember("specialist", t("Developer"), candidate, data.modelPoolsSupported),
    newCrewMember("reviewer", t("Code reviewer"), candidate, data.modelPoolsSupported),
  ];
}

export function blankMember(data: ProjectCrews, role: CrewRole = "specialist"): CrewAgent {
  return newCrewMember(role, "", firstCandidate(data), data.modelPoolsSupported);
}

export function policyErrors(policy: CrewPolicy) {
  const outOfRange = (value: number, min: number, max: number, integer = true) =>
    !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value));
  return {
    maxParallel: outOfRange(policy.maxParallel, 1, 4) ? t("Use a whole number from 1 to 4.") : "",
    maxAssignments: outOfRange(policy.maxAssignments, 1, 20)
      ? t("Use a whole number from 1 to 20.")
      : "",
    maxRunMinutes: outOfRange(policy.maxRunMinutes, 1, 240, false)
      ? t("Use a value from 1 to 240.")
      : "",
  };
}

/** The draft an editor opens with: a copy, a new crew (resuming an unsaved one), or a stored crew. */
export function initialCrewDraft(
  data: ProjectCrews,
  draftKey: string,
  focus: {
    crewId?: string;
    createScope?: "project" | "global";
    copyOf?: { crewId: string; scope: "project" | "global" };
  },
): CrewDefinition | null {
  const { crewId, createScope, copyOf } = focus;
  const stored = crewDrafts.get(draftKey)?.get(originKey(copyOf, crewId));
  if (stored) return structuredClone(stored);
  if (copyOf) {
    const source = data.definitions.find((d) => d.id === copyOf.crewId);
    if (source)
      return {
        ...structuredClone(source),
        id: crypto.randomUUID(),
        name:
          (copyOf.scope === "project") === !!source.projectId
            ? t("{p0} copy", { p0: source.name })
            : source.name,
        projectId: copyOf.scope === "project" ? data.project.id : undefined,
        updatedAt: 0,
      };
  }
  if (createScope) return emptyCrew(data, createScope);
  const found = data.definitions.find((d) => d.id === crewId);
  return found ? structuredClone(found) : null;
}

/** Keeps the draft for this window: an unsaved crew as the new draft, a stored one only while it differs. */
export function rememberCrewDraft(
  draftKey: string,
  draft: CrewDefinition,
  definitions: readonly CrewDefinition[],
  copyOf?: CopyOrigin,
  crewId?: string,
) {
  const stored = crewDrafts.get(draftKey) ?? new Map<string, CrewDefinition>();
  crewDrafts.set(draftKey, stored);
  if (!draft.updatedAt) {
    const existing = Array.from(stored).find(([, value]) => value.id === draft.id);
    stored.set(existing?.[0] ?? originKey(copyOf, crewId), draft);
    return;
  }
  const saved = definitions.find((d) => d.id === draft.id);
  if (saved && JSON.stringify(saved) === JSON.stringify(draft)) forgetCrewDraft(draftKey, draft.id);
  else stored.set(originKey(undefined, draft.id), draft);
}

/** After a save: drops the kept draft when it holds nothing but what was just saved. */
export function forgetSentCrewDraft(draftKey: string, sent: CrewDefinition) {
  const kept = crewDrafts.get(draftKey)?.get(originKey(undefined, sent.id));
  if (kept && crewFingerprint(kept) === crewFingerprint(sent)) forgetCrewDraft(draftKey, sent.id);
}
