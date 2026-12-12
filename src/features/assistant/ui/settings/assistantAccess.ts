import type { AssistantProfilePatch } from "../../../../shared/model/host-contracts/assistant";
import type { DesktopControlConfiguration } from "../../../../shared/model/host-contracts/desktop-control";
import { applyAssistantWorkPreset, assistantWorkPreset } from "../../model/assistantWorkPresets";

/** The one access choice: everything asks, or Full access with the owner's own exceptions. */
export type AssistantAccessChoice = "ask" | "full";
export type ComputerAccess = Pick<
  DesktopControlConfiguration,
  "enabled" | "permissionMode" | "allowPhysicalInput"
>;
type PermissionLevel = NonNullable<AssistantProfilePatch["permissionLevel"]>;
type CriticalExclusions = NonNullable<AssistantProfilePatch["criticalExclusions"]>;

/** Restored by "Work and ask": every critical operation keeps its own approval. */
export const DEFAULT_CRITICAL_EXCLUSIONS: CriticalExclusions = [
  "pushMain",
  "deleteProject",
  "deleteSession",
  "sendMessages",
  "computerUse",
  "spend",
];

/** What `assistant_consent_get` returns; `active` is false for another Host credential. */
export type NativeConsentGrant = {
  revision: number;
  active?: boolean;
  permissionLevel: PermissionLevel;
  projectIds?: string[];
  criticalExclusions: CriticalExclusions;
};

/**
 * The permission the native app enforces for the selected Host. Host profiles only mirror it.
 * `missing` and `other-credentials` both prompt for every operation until the owner renews.
 */
export type NativeConsent =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "missing" }
  | { state: "other-credentials"; permissionLevel: PermissionLevel }
  | {
      state: "active";
      permissionLevel: PermissionLevel;
      projectIds?: string[];
      criticalExclusions: CriticalExclusions;
    };

export function nativeConsentFromGrant(grant: NativeConsentGrant | null): NativeConsent {
  if (!grant) return { state: "missing" };
  if (grant.active === false)
    return { state: "other-credentials", permissionLevel: grant.permissionLevel };
  return {
    state: "active",
    permissionLevel: grant.permissionLevel,
    ...(grant.projectIds ? { projectIds: grant.projectIds } : {}),
    criticalExclusions: grant.criticalExclusions,
  };
}

export function nativeConsentDiffers(
  native: Extract<NativeConsent, { state: "active" }>,
  profile: AssistantProfilePatch,
): boolean {
  function differs(saved: readonly string[], draft: readonly string[]) {
    return saved.length !== draft.length || saved.some((key) => !draft.includes(key));
  }
  if (native.permissionLevel !== profile.permissionLevel) return true;
  if (native.permissionLevel === "ask" || native.permissionLevel === "watch") return false;
  return (
    differs(native.criticalExclusions, profile.criticalExclusions ?? DEFAULT_CRITICAL_EXCLUSIONS) ||
    (native.permissionLevel === "projects" &&
      differs(native.projectIds ?? [], profile.permissionProjectIds ?? []))
  );
}

/**
 * The level and exclusions in force. An unsaved owner choice shows what Save will grant;
 * otherwise only the native grant counts, so a Host mirror never makes a label say "full".
 */
export function effectiveConsent(
  native: NativeConsent,
  draft: Pick<AssistantProfilePatch, "permissionLevel" | "criticalExclusions">,
  changed: boolean,
): { level: PermissionLevel | undefined; exclusions: CriticalExclusions } | "loading" {
  if (native.state === "loading" || native.state === "failed") return "loading";
  if (changed)
    return {
      level: draft.permissionLevel,
      exclusions: draft.criticalExclusions ?? DEFAULT_CRITICAL_EXCLUSIONS,
    };
  if (native.state === "active")
    return { level: native.permissionLevel, exclusions: native.criticalExclusions };
  return { level: "ask", exclusions: DEFAULT_CRITICAL_EXCLUSIONS };
}

/**
 * Computer use has no permission setting of its own: it asks nothing exactly when the standing
 * permission covers everything and Computer use is not one of its exceptions.
 */
export function computerPermissionMode(
  profile: Pick<AssistantProfilePatch, "permissionLevel" | "criticalExclusions">,
): ComputerAccess["permissionMode"] {
  return profile.permissionLevel === "everything" &&
    !(profile.criticalExclusions ?? DEFAULT_CRITICAL_EXCLUSIONS).includes("computerUse")
    ? "full"
    : "ask";
}

/**
 * A power Full access can keep asking for. The critical keys live in the native grant; physical
 * input in the computer draft; commands and file changes in the folder draft.
 */
export type AccessException =
  | CriticalExclusions[number]
  | "physicalInput"
  | "commands"
  | "fileChanges";

export const ACCESS_EXCEPTIONS: readonly AccessException[] = [
  ...DEFAULT_CRITICAL_EXCLUSIONS,
  "physicalInput",
  "commands",
  "fileChanges",
];

/** The drafts that together make up the access in force. */
export type AccessState = {
  computer: ComputerAccess;
  commands: boolean;
  changes: boolean;
  exclusions: CriticalExclusions;
};

/** Every power that still asks, in the order the panel lists them. */
export function accessExceptions(state: AccessState): AccessException[] {
  return ACCESS_EXCEPTIONS.filter((key) => {
    if (key === "physicalInput") return !state.computer.allowPhysicalInput;
    if (key === "commands") return !state.commands;
    if (key === "fileChanges") return !state.changes;
    return state.exclusions.includes(key);
  });
}

export function changeCriticalExclusions(
  current: CriticalExclusions,
  key: CriticalExclusions[number] | "all",
  ask: boolean,
): CriticalExclusions {
  if (key === "all") return ask ? [...DEFAULT_CRITICAL_EXCLUSIONS] : [];
  const others = current.filter((item) => item !== key);
  return ask ? [...others, key] : others;
}

/** Change the listed powers without replacing the owner's worker or job settings. */
export function accessExceptionChange(
  state: AccessState,
  key: AccessException | "all",
  ask: boolean,
): {
  profile: Pick<
    AssistantProfilePatch,
    "permissionLevel" | "permissionProjectIds" | "criticalExclusions"
  >;
  computer: { permissionMode: ComputerAccess["permissionMode"]; allowPhysicalInput: boolean };
  commands: boolean;
  changes: boolean;
} {
  const critical = key !== "physicalInput" && key !== "commands" && key !== "fileChanges";
  const exclusions = critical
    ? changeCriticalExclusions(state.exclusions, key, ask)
    : [...state.exclusions];
  const profile = {
    permissionLevel: "everything" as const,
    permissionProjectIds: [],
    criticalExclusions: exclusions,
  };
  return {
    profile,
    computer: {
      permissionMode: computerPermissionMode(profile),
      allowPhysicalInput:
        key === "all" || key === "physicalInput" ? !ask : state.computer.allowPhysicalInput,
    },
    commands: key === "all" || key === "commands" ? !ask : state.commands,
    changes: key === "all" || key === "fileChanges" ? !ask : state.changes,
  };
}

/**
 * A label describes every current draft and the native grant, never just the job permission.
 * Full access is the full job controls plus an "everything" grant; whatever still asks is listed
 * as an exception instead of turning the choice into "custom".
 */
export function assistantAccessMode(
  profile: AssistantProfilePatch,
  computer: ComputerAccess | undefined,
  commands: boolean | undefined,
  changes = false,
  consent: ReturnType<typeof effectiveConsent> = "loading",
): AssistantAccessChoice | "custom" | "loading" {
  if (!computer || commands === undefined || consent === "loading") return "loading";
  if (!profile.execution || !computer.enabled) return "custom";
  const work = assistantWorkPreset(profile);
  if (
    // Both presets carry the same job controls; "full-autonomy" only also pins exclusions.
    (work === "free" || work === "full-autonomy") &&
    consent.level === "everything" &&
    computer.permissionMode ===
      computerPermissionMode({
        permissionLevel: "everything",
        criticalExclusions: consent.exclusions,
      })
  )
    return "full";
  if (
    work === "ask" &&
    computer.permissionMode === "ask" &&
    computer.allowPhysicalInput &&
    !commands &&
    !changes &&
    consent.level === "ask"
  )
    return "ask";
  return "custom";
}

/**
 * Called only by an explicit owner choice; mounting settings never expands grants.
 * Full access runs Chief and workers with full access, no job confirmation, no plan approval
 * and a native "everything" grant with no exceptions (the owner may re-check some).
 * Work and ask drops any broad grant and restores every exclusion.
 */
export function assistantAccessPatch(
  profile: AssistantProfilePatch,
  choice: AssistantAccessChoice,
): AssistantProfilePatch {
  return {
    ...applyAssistantWorkPreset(profile, choice === "full" ? "free" : "ask"),
    permissionLevel: choice === "full" ? "everything" : "ask",
    permissionProjectIds: [],
    criticalExclusions: choice === "full" ? [] : [...DEFAULT_CRITICAL_EXCLUSIONS],
  };
}
