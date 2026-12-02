import { expect, it } from "vitest";
import type { AssistantProfilePatch } from "../../../../shared/model/host-contracts/assistant";
import {
  assistantAccessMode,
  assistantAccessPatch,
  computerPermissionMode,
  DEFAULT_CRITICAL_EXCLUSIONS,
  effectiveConsent,
  nativeConsentDiffers,
  nativeConsentFromGrant,
  type NativeConsent,
} from "./assistantAccess";

const execution = {
  harness: "codex",
  model: "gpt-6",
  runtimeMode: "supervised",
  modelSettings: {},
  maxRunMinutes: 60,
} as const;
const everything: NativeConsent = {
  state: "active",
  permissionLevel: "everything",
  criticalExclusions: [],
};
const full = { enabled: true, permissionMode: "full", allowPhysicalInput: true } as const;
const asking = { enabled: true, permissionMode: "ask", allowPhysicalInput: true } as const;
const consentFor = (native: NativeConsent, draft = {}, changed = false) =>
  effectiveConsent(native, draft, changed);

it("reports only device grants that differ from the profile's effective permission", () => {
  const projects = {
    state: "active",
    permissionLevel: "projects",
    projectIds: ["first", "second"],
    criticalExclusions: ["pushMain"],
  } satisfies NativeConsent;
  const draft = {
    permissionLevel: "projects",
    permissionProjectIds: ["second", "first"],
    criticalExclusions: ["pushMain"],
  } satisfies AssistantProfilePatch;
  expect(nativeConsentDiffers(projects, draft)).toBe(false);
  expect(nativeConsentDiffers(projects, { ...draft, permissionProjectIds: ["first"] })).toBe(true);
  expect(nativeConsentDiffers(everything, { permissionLevel: "everything" })).toBe(true);
  expect(
    nativeConsentDiffers(
      { state: "active", permissionLevel: "ask", criticalExclusions: [] },
      { permissionLevel: "ask" },
    ),
  ).toBe(false);
});

it("does not call mixed or unloaded grants full access", () => {
  const profile = assistantAccessPatch({ execution }, "full");
  const granted = consentFor(everything);
  expect(assistantAccessMode(profile, undefined, true, true, granted)).toBe("loading");
  expect(
    assistantAccessMode(
      profile,
      { enabled: true, permissionMode: "full", allowPhysicalInput: false },
      true,
      true,
      granted,
    ),
  ).toBe("custom");
  expect(assistantAccessMode(profile, full, false, true, granted)).toBe("custom");
  expect(assistantAccessMode(profile, full, true, false, granted)).toBe("custom");
  expect(assistantAccessMode(profile, full, true, true, granted)).toBe("full");
});

it("full access needs an active native grant of everything with no exclusions", () => {
  const profile = assistantAccessPatch({ execution }, "full");
  const label = (native: NativeConsent, draft = {}, changed = false) =>
    assistantAccessMode(profile, full, true, true, consentFor(native, draft, changed));
  // A Host mirror that says "everything" never makes the label say full.
  expect(label({ state: "missing" }, profile)).toBe("custom");
  expect(label({ state: "other-credentials", permissionLevel: "everything" }, profile)).toBe(
    "custom",
  );
  expect(label({ state: "loading" })).toBe("loading");
  expect(label({ state: "failed" })).toBe("loading");
  expect(label({ ...everything, permissionLevel: "projects" })).toBe("custom");
  expect(label({ ...everything, criticalExclusions: ["spend"] })).toBe("custom");
  expect(label(everything)).toBe("full");
  // An unsaved owner choice shows what Save will grant.
  expect(label({ state: "missing" }, profile, true)).toBe("full");
  expect(label({ state: "missing" }, { ...profile, criticalExclusions: ["spend"] }, true)).toBe(
    "custom",
  );
});

it("full access removes job confirmations without changing the model", () => {
  expect(assistantAccessPatch({ execution }, "full")).toMatchObject({
    execution: { ...execution, runtimeMode: "full-access" },
    confirmJobs: false,
    planApproval: "never",
  });
  expect(assistantAccessPatch({}, "full")).not.toHaveProperty("execution");
});

it("the full preset grants everything with no critical exclusions", () => {
  expect(assistantAccessPatch({ execution }, "full")).toMatchObject({
    permissionLevel: "everything",
    permissionProjectIds: [],
    criticalExclusions: [],
  });
});

it("supervised access restores confirmation and drops any broad grant", () => {
  const profile = assistantAccessPatch({ execution }, "ask");
  expect(profile).toMatchObject({
    confirmJobs: true,
    execution: { runtimeMode: "supervised" },
    permissionLevel: "ask",
    permissionProjectIds: [],
    criticalExclusions: DEFAULT_CRITICAL_EXCLUSIONS,
  });
  expect(assistantAccessMode(profile, asking, false, false, consentFor({ state: "missing" }))).toBe(
    "ask",
  );
  expect(
    assistantAccessMode(
      profile,
      asking,
      false,
      false,
      consentFor({ state: "other-credentials", permissionLevel: "everything" }),
    ),
  ).toBe("ask");
  // A native everything grant still in force keeps Work and ask from claiming "ask".
  expect(assistantAccessMode(profile, asking, false, false, consentFor(everything))).toBe("custom");
  expect(
    assistantAccessMode(profile, asking, false, false, consentFor(everything, profile, true)),
  ).toBe("ask");
});

it("reads the native grant, treating another credential as inactive", () => {
  expect(nativeConsentFromGrant(null)).toEqual({ state: "missing" });
  expect(
    nativeConsentFromGrant({
      revision: 2,
      active: false,
      permissionLevel: "everything",
      criticalExclusions: [],
    }),
  ).toEqual({ state: "other-credentials", permissionLevel: "everything" });
  expect(
    nativeConsentFromGrant({ revision: 3, permissionLevel: "ask", criticalExclusions: ["spend"] }),
  ).toEqual({ state: "active", permissionLevel: "ask", criticalExclusions: ["spend"] });
});

it("derives the computer use mode from the standing permission and its Computer use exception", () => {
  expect(computerPermissionMode(assistantAccessPatch({ execution }, "full"))).toBe("full");
  expect(computerPermissionMode(assistantAccessPatch({ execution }, "ask"))).toBe("ask");
  expect(
    computerPermissionMode({ permissionLevel: "everything", criticalExclusions: ["pushMain"] }),
  ).toBe("full");
  expect(
    computerPermissionMode({ permissionLevel: "everything", criticalExclusions: ["computerUse"] }),
  ).toBe("ask");
  // A grant that never saved its exceptions has all of them, Computer use included.
  expect(computerPermissionMode({ permissionLevel: "everything" })).toBe("ask");
  expect(computerPermissionMode({ permissionLevel: "projects", criticalExclusions: [] })).toBe(
    "ask",
  );
  expect(computerPermissionMode({})).toBe("ask");
});

it("Full autonomy is its own access label and patch", () => {
  const profile = { execution, ...assistantAccessPatch({ execution }, "autonomy") };
  expect(profile.permissionLevel).toBe("everything");
  expect(profile.criticalExclusions).not.toContain("spend");
  expect(profile.criticalExclusions).toHaveLength(5);
  const granted = consentFor({
    ...everything,
    criticalExclusions: profile.criticalExclusions ?? [],
  });
  expect(assistantAccessMode(profile, asking, false, false, granted)).toBe("autonomy");
  // Full access (no exclusions) and Work and ask never read as autonomy.
  expect(
    assistantAccessMode(
      assistantAccessPatch({ execution }, "full"),
      full,
      true,
      true,
      consentFor(everything),
    ),
  ).toBe("full");
  // Leaving restores spend through the other choices.
  expect(assistantAccessPatch(profile, "ask").criticalExclusions).toContain("spend");
});
