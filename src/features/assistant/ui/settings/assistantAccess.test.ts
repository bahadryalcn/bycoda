import { expect, it } from "vitest";
import type { AssistantProfilePatch } from "../../../../shared/model/host-contracts/assistant";
import {
  accessExceptionChange,
  accessExceptions,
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
  expect(assistantAccessMode(profile, full, undefined, true, granted)).toBe("loading");
  expect(assistantAccessMode(profile, { ...full, enabled: false }, true, true, granted)).toBe(
    "custom",
  );
  // Computer use asking while the grant has no Computer use exception is a mixed draft.
  expect(assistantAccessMode(profile, asking, true, true, granted)).toBe("custom");
  expect(assistantAccessMode({ ...profile, confirmJobs: true }, full, true, true, granted)).toBe(
    "custom",
  );
  expect(assistantAccessMode({ ...profile, execution: undefined }, full, true, true, granted)).toBe(
    "custom",
  );
  expect(assistantAccessMode(profile, full, true, true, granted)).toBe("full");
});

it("keeps Full access while the owner re-checks physical input, commands or file changes", () => {
  const profile = assistantAccessPatch({ execution }, "full");
  const granted = consentFor(everything);
  const noInput = { ...full, allowPhysicalInput: false };
  expect(assistantAccessMode(profile, noInput, true, true, granted)).toBe("full");
  expect(assistantAccessMode(profile, full, false, true, granted)).toBe("full");
  expect(assistantAccessMode(profile, full, true, false, granted)).toBe("full");
});

it("full access needs an active native grant of everything", () => {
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
  // A scoped grant stays custom and editable; it is never read as full.
  expect(label({ ...everything, permissionLevel: "projects" })).toBe("custom");
  expect(label(everything)).toBe("full");
  // An exception is listed under Full access, not hidden as "custom".
  expect(label({ ...everything, criticalExclusions: ["spend"] })).toBe("full");
  // An unsaved owner choice shows what Save will grant.
  expect(label({ state: "missing" }, profile, true)).toBe("full");
  expect(label({ state: "missing" }, { ...profile, permissionLevel: "ask" }, true)).toBe("custom");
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

it("reads a legacy Full autonomy grant as Full access with its exceptions, never upgrading it", () => {
  const legacy = {
    execution: { ...execution, runtimeMode: "full-access" },
    autonomy: "chief",
    planApproval: "never",
    confirmJobs: false,
    allowRoutineQuestions: true,
    permissionLevel: "everything",
    criticalExclusions: [
      "pushMain",
      "deleteProject",
      "deleteSession",
      "sendMessages",
      "computerUse",
    ],
  } satisfies AssistantProfilePatch;
  const native: NativeConsent = { ...everything, criticalExclusions: legacy.criticalExclusions };
  expect(assistantAccessMode(legacy, asking, false, false, consentFor(native))).toBe("full");
  expect(
    accessExceptions({
      computer: asking,
      commands: false,
      changes: false,
      exclusions: legacy.criticalExclusions,
    }),
  ).toEqual([...legacy.criticalExclusions, "commands", "fileChanges"]);
});

it("changes only the named exception and keeps the grant everything", () => {
  const state = { computer: full, commands: true, changes: true, exclusions: [] };
  expect(accessExceptions(state)).toEqual([]);
  const computerAsks = accessExceptionChange(state, "computerUse", true);
  expect(computerAsks).toEqual({
    profile: {
      permissionLevel: "everything",
      permissionProjectIds: [],
      criticalExclusions: ["computerUse"],
    },
    computer: { permissionMode: "ask", allowPhysicalInput: true },
    commands: true,
    changes: true,
  });
  const inputAsks = accessExceptionChange(
    { ...state, exclusions: ["computerUse"] },
    "physicalInput",
    true,
  );
  expect(inputAsks.computer).toEqual({ permissionMode: "ask", allowPhysicalInput: false });
  expect(inputAsks.profile.criticalExclusions).toEqual(["computerUse"]);
  // Clearing Computer use again never turns physical input back on.
  expect(
    accessExceptionChange(
      { ...state, computer: { ...asking, allowPhysicalInput: false }, exclusions: ["computerUse"] },
      "computerUse",
      false,
    ).computer,
  ).toEqual({ permissionMode: "full", allowPhysicalInput: false });
  expect(accessExceptionChange(state, "commands", true)).toMatchObject({
    commands: false,
    changes: true,
  });
  expect(accessExceptionChange(state, "fileChanges", true)).toMatchObject({
    commands: true,
    changes: false,
  });
  expect(accessExceptionChange(state, "spend", true).profile.criticalExclusions).toEqual(["spend"]);
  expect(
    accessExceptionChange({ ...state, exclusions: ["spend"] }, "spend", false).profile
      .criticalExclusions,
  ).toEqual([]);
});
