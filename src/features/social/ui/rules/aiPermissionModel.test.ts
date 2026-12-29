import { describe, expect, it } from "vitest";
import type { SocialRequest } from "../../model/aiPermissions";
import { changePermissions } from "../../model/aiPermissions";
import type { AutonomyLevel, AutonomyPolicy } from "../../model/autonomy";
import type { SocialAccount } from "../../model/social";
import {
  aiSubjects,
  allowAccess,
  changeLevel,
  hoursText,
  levelChoices,
  limitsText,
  offersForAccess,
  offersForLevel,
  powerlessSubjects,
  saveFailureText,
  sharedValue,
  shownLevel,
  subjectsFor,
} from "./aiPermissionModel";
import { account, email, policy } from "./rulesTestKit";

const studio = account();
const shop = account({ id: "a2", name: "Shop", grants: { p1: ["read"] } });
const subjects = aiSubjects([studio, shop], [email()]);
const names = (items: readonly { name: string }[]) => items.map((item) => item.name);

/**
 * A Host that stores levels and access, and refuses one action for one account. `current`: it
 * changes level and access in one step; an older one does not know that call.
 */
function host(
  refuse?: { action: string; accountId: string; projectId?: string; error?: string },
  { accounts = [studio, shop], level = "suggest" as AutonomyLevel, current = false } = {},
) {
  const calls: { action: string; input: Record<string, unknown> }[] = [];
  const stored = structuredClone(accounts) as SocialAccount[];
  const request = (async (action: string, input: Record<string, unknown> = {}) => {
    if (action === "accounts.list") return structuredClone(stored);
    if (action === "autonomy.get") return policy(String(input.accountId), level);
    if (action === "accounts.changeAccess" && !current)
      throw new Error("Unsupported social operation.");
    calls.push({ action, input });
    if (
      refuse?.action === action &&
      refuse.accountId === input.accountId &&
      (!refuse.projectId || refuse.projectId === input.projectId)
    )
      throw new Error(refuse.error ?? "Refused.");
    if (action === "accounts.grants") {
      const account = stored.find((item) => item.id === input.accountId)!;
      account.grants[String(input.projectId)] =
        input.permissions as SocialAccount["grants"][string];
      return account;
    }
    const { levels } = (input.policy ?? {}) as Partial<AutonomyPolicy>;
    const base = policy(String(input.accountId), "suggest");
    const saved = { ...base, levels: { ...base.levels, ...levels } };
    return action === "accounts.changeAccess" ? { policy: saved, changed: true } : saved;
  }) as SocialRequest;
  return { calls, request, stored };
}

it("offers no review where the Host has no review queue", () => {
  expect(levelChoices("publish")).toEqual(["suggest", "approve", "autonomous"]);
  for (const action of ["email", "outreach", "audience", "contacts"] as const)
    expect(levelChoices(action), action).toEqual(["suggest", "autonomous"]);
  // A stored "Asks me" there only prepares, and is shown as what it does.
  expect(shownLevel(policy("a1", "approve"), "email")).toBe("suggest");
  expect(shownLevel(policy("a1", "approve"), "reply")).toBe("approve");
});

it("asks email accounts about email only", () => {
  expect(names(subjectsFor("email", subjects))).toEqual(["Newsletter"]);
  expect(names(subjectsFor("publish", subjects))).toEqual(["Studio", "Shop"]);
});

it("shows one value, says mixed, and claims nothing while a level is unread", () => {
  const read = (item: AutonomyPolicy) => item.levels.publish;
  const both = subjectsFor("publish", subjects);
  const levels = { a1: policy("a1", "approve"), a2: policy("a2", "approve") };
  expect(sharedValue(both, levels, read)).toBe("approve");
  expect(sharedValue(both, { ...levels, a2: policy("a2", "suggest") }, read)).toBe("mixed");
  expect(sharedValue(both, { a1: levels.a1 }, read)).toBeUndefined();
});

describe("access that a higher level needs", () => {
  const grant = (item: typeof studio, projectId?: string, projectIds = ["p1", "p2"]) =>
    offersForLevel(aiSubjects([item], []), {}, "publish", "autonomous", {
      projectId,
      projectIds,
    }).flatMap(({ options }) => options.map((option) => option.projectId));

  it("goes to the project on screen", () => {
    expect(grant(shop, "p1")).toEqual(["p1"]);
    expect(grant(studio, "p1")).toEqual([]);
  });

  it("goes to the account's own projects only while none of them can do it", () => {
    expect(grant(shop)).toEqual(["p1"]);
    const shared = account({ grants: { p1: ["read", "draft", "publish"], p2: ["read"] } });
    expect(grant(shared)).toEqual([]);
  });

  it("offers each of several projects, with exactly what it would add", () => {
    const shared = aiSubjects([account({ grants: { p1: ["read"], p2: ["read", "draft"] } })], []);
    const levels = { a1: policy("a1", "approve") };
    const scope = { projectIds: ["p1", "p2"] };
    const options = [
      { accountId: "a1", projectId: "p1", add: ["draft", "publish"] },
      { accountId: "a1", projectId: "p2", add: ["publish"] },
    ];
    const offers = [{ id: "a1", name: "Studio", options }];
    expect(offersForLevel(shared, levels, "publish", "autonomous", scope)).toEqual(offers);
    expect(offersForAccess(shared, levels, "publish", scope)).toEqual(offers);
  });

  it("does not offer a project that no longer exists", () => {
    expect(grant(account({ grants: { gone: ["read"], p1: ["read"] } }))).toEqual(["p1"]);
  });

  it("goes to the only project when the account is new, and to nobody when there is a choice", () => {
    const fresh = account({ grants: {} });
    expect(grant(fresh, undefined, ["p1"])).toEqual(["p1"]);
    expect(grant(fresh)).toEqual([]);
  });

  it("is never added for a lower level", () => {
    const both = aiSubjects([shop], []);
    const levels = { a2: policy("a2", "autonomous") };
    for (const level of ["suggest", "approve"] as const)
      expect(offersForLevel(both, levels, "publish", level, { projectIds: ["p1"] })).toEqual([]);
  });
});

it("names accounts whose level allows what no project may do", () => {
  const levels = { a1: policy("a1", "autonomous"), a2: policy("a2", "autonomous") };
  expect(names(powerlessSubjects("publish", subjects, levels, undefined))).toEqual(["Shop"]);
  expect(
    powerlessSubjects("publish", subjects, { ...levels, a2: policy("a2", "suggest") }, undefined),
  ).toEqual([]);
});

describe("one level for several accounts", () => {
  const access = {
    accountId: "a2",
    projectId: "p1",
    add: ["draft" as const, "publish" as const],
  };

  it("gives By itself for posts the publish permission", async () => {
    const { calls, request } = host();
    const outcome = await changeLevel(request, subjects, "publish", "autonomous", [access]);
    expect(calls[1]).toEqual({
      action: "accounts.grants",
      input: { accountId: "a2", projectId: "p1", permissions: ["read", "draft", "publish"] },
    });
    expect(outcome).toMatchObject({ failed: [], granted: ["Shop"], unused: [] });
    expect(outcome.policies.map((item) => item.levels.publish)).toEqual([
      "autonomous",
      "autonomous",
    ]);
  });

  it("goes on after a refusal and names the account", async () => {
    const { request } = host({ action: "autonomy.set", accountId: "a1" });
    const outcome = await changeLevel(request, subjects, "publish", "approve", []);
    expect(outcome.policies.map((item) => item.accountId)).toEqual(["a2"]);
    expect(saveFailureText(outcome)).toBe("Not saved for Studio. The other accounts are saved.");
  });

  it("says that the access was saved when only the level failed", async () => {
    const { request } = host({ action: "autonomy.set", accountId: "a2" });
    const outcome = await changeLevel(request, [subjects[1]], "publish", "autonomous", [access]);
    expect(saveFailureText(outcome)).toBe(
      "Shop: the project now has access, but the level was not saved. Try again.",
    );
  });

  it("never writes a higher level when its access was refused", async () => {
    const { calls, request } = host({ action: "accounts.grants", accountId: "a2" });
    const outcome = await changeLevel(request, [subjects[1]], "publish", "autonomous", [access]);
    expect(calls.map(({ action }) => action)).toEqual(["accounts.grants"]);
    expect(saveFailureText(outcome)).toBe("Not saved for Shop. Try again.");
  });

  it("gives no access when the Host has a higher level than the screen showed", async () => {
    const { calls, request } = host(undefined, { level: "autonomous" });
    await changeLevel(request, [subjects[1]], "publish", "approve", [access]);
    expect(calls.map(({ action }) => action)).toEqual(["autonomy.set"]);
  });

  it("names an account that no project uses", async () => {
    const { request } = host();
    const fresh = aiSubjects([account({ grants: {} })], []);
    const outcome = await changeLevel(request, fresh, "reply", "autonomous", []);
    expect(outcome.unused).toEqual(["Studio"]);
  });

  it("adds only the named permission to what the Host holds now", async () => {
    const now = account({ id: "a2", name: "Shop", grants: { p1: ["draft"], p2: ["read"] } });
    const { calls, request, stored } = host(undefined, { accounts: [now] });
    const outcome = await allowAccess(
      request,
      [{ id: "a2", name: "Shop", options: [] }],
      [{ ...access, add: ["publish"] }],
    );
    expect(outcome.granted).toEqual(["Shop"]);
    // "read" was on screen but is gone on the Host, so it does not come back.
    expect(stored[0].grants).toEqual({ p1: ["draft", "publish"], p2: ["read"] });
    expect(calls.map(({ action }) => action)).toEqual(["accounts.grants"]);
  });
});

describe("a Host that changes level and access in one step", () => {
  const both = (projectId: string) => ({
    accountId: "a2",
    projectId,
    add: ["draft" as const, "publish" as const],
  });
  const raise = (request: SocialRequest, projects: string[]) =>
    changeLevel(request, [subjects[1]], "publish", "autonomous", projects.map(both));

  it("gets one call for both, so nothing can fail between them", async () => {
    const { calls, request } = host(undefined, { current: true });
    const outcome = await raise(request, ["p1"]);
    expect(calls).toEqual([
      {
        action: "accounts.changeAccess",
        input: {
          accountId: "a2",
          projectId: "p1",
          add: ["draft", "publish"],
          policy: { levels: { publish: "autonomous" } },
          confirm: "ENABLE_AUTONOMY",
        },
      },
    ]);
    expect(outcome).toMatchObject({ failed: [], granted: ["Shop"] });
    expect(outcome.policies[0].levels.publish).toBe("autonomous");
  });

  it("says that a chosen project is missing when only its call was refused", async () => {
    const { calls, request } = host(
      { action: "accounts.changeAccess", accountId: "a2", projectId: "p2" },
      { current: true },
    );
    const outcome = await raise(request, ["p1", "p2"]);
    // Each call carries the level, so the Host judges every one against the level it has now.
    expect(calls.map(({ input }) => [input.projectId, input.policy])).toEqual([
      ["p1", { levels: { publish: "autonomous" } }],
      ["p2", { levels: { publish: "autonomous" } }],
    ]);
    expect(outcome.policies[0].levels.publish).toBe("autonomous");
    expect(saveFailureText(outcome)).toBe(
      "Shop: the level was saved, but not every project you chose got access. Check “Who can use this account”.",
    );
  });

  it.each(["The connection was lost.", "Permission denied."])(
    "is not asked a second way after: %s",
    async (error) => {
      const { calls, request } = host(
        { action: "accounts.changeAccess", accountId: "a2", error },
        { current: true },
      );
      const outcome = await raise(request, ["p1"]);
      expect(calls.map(({ action }) => action)).toEqual(["accounts.changeAccess"]);
      expect(saveFailureText(outcome)).toBe("Not saved for Shop. Try again.");
      await expect(changePermissions(request, "a2", "p1", { remove: ["read"] })).rejects.toThrow(
        error,
      );
      expect(calls.map(({ action }) => action)).not.toContain("accounts.grants");
    },
  );

  it("is told which permission to take away, not the list that is left", async () => {
    const { calls, request } = host(undefined, { current: true });
    await changePermissions(request, "a2", "p1", { remove: ["read"] });
    expect(calls).toEqual([
      {
        action: "accounts.changeAccess",
        input: { accountId: "a2", projectId: "p1", remove: ["read"] },
      },
    ]);
  });
});

it("names each account's own limit and hours", () => {
  const both = subjectsFor("publish", subjects);
  const hours = { timeZone: "UTC", days: [1, 2], start: "09:00", end: "17:00" };
  const levels = {
    a1: policy("a1", "autonomous", { limits: { publish: 8 } }),
    a2: policy("a2", "autonomous", { limits: { publish: 1200 }, workingHours: hours }),
  };
  expect(limitsText(both, levels, "publish")).toBe("Studio: 8 a day · Shop: 1,200 a day");
  expect(hoursText(both, levels)).toMatch(/^Studio: at any time · Shop: .+–.+, Mon, Tue \(UTC\)$/);
});
