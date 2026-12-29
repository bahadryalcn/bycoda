import { afterEach, expect, it } from "vitest";
import type { AutonomyPolicy } from "../../../src/features/social/model/autonomy";
import type { SocialAccount } from "../../../src/features/social/model/social";
import { fixture, owner, runCleanups } from "../social-test-support";

afterEach(runCleanups);

async function setup() {
  const s = await fixture();
  const { id: accountId } = await s.account("x", []);
  const projectId = s.a.id;
  const change = (input: Record<string, unknown>, requestId?: string) =>
    s.call<{ account: SocialAccount; policy: AutonomyPolicy; changed: boolean }>(
      "accounts.changeAccess",
      { accountId, ...input },
      owner,
      requestId,
    );
  const current = () => s.social.account(accountId);
  return { s, accountId, projectId, change, current };
}

it("applies only named changes to current access without resurrecting unrelated revocations", async () => {
  const { s, accountId, projectId, change, current } = await setup();
  await s.call("accounts.grants", { accountId, projectId, permissions: ["read", "reply"] });
  await s.call("accounts.grants", { accountId, projectId, permissions: ["read"] });
  await Promise.all([
    change({ projectId, add: ["draft"] }),
    change({ projectId, add: ["comment"] }),
  ]);
  expect((await current()).grants[projectId].sort()).toEqual(["comment", "draft", "read"]);
  const result = await change({ projectId, remove: ["draft"], add: ["message"] }, "access");
  expect(result.changed).toBe(true);
  expect(result.account.grants[projectId].sort()).toEqual(["comment", "message", "read"]);
  await change({ projectId, remove: ["message"] });
  await change({ projectId, remove: ["draft"], add: ["message"] }, "access");
  expect((await current()).grants[projectId].sort()).toEqual(["comment", "read"]);
  expect((await change({ projectId, add: ["read"] })).changed).toBe(false);
  expect(
    await s.store.db
      .prepare(
        "SELECT 1 FROM social_audit WHERE json_extract(value,'$.action')='accounts.changeAccess'",
      )
      .get(),
  ).toBeTruthy();
});

it("changes a level and limits with grants atomically, granting nothing on a downgrade", async () => {
  const { s, accountId, projectId, change, current } = await setup();
  const raise = {
    projectId,
    add: ["read", "draft", "reply"],
    policy: { levels: { reply: "autonomous" }, limits: { reply: 5 } },
  };
  await expect(change(raise)).rejects.toThrow("ENABLE_AUTONOMY");
  expect((await current()).grants).toEqual({});
  const result = await change({ ...raise, confirm: "ENABLE_AUTONOMY" });
  expect(result.account.grants[projectId]).toEqual(raise.add);
  expect(result.policy).toMatchObject({ ...raise.policy, updatedBy: owner.actorId });
  const lower = await change({
    projectId,
    add: ["publish"],
    policy: { levels: { reply: "approve" } },
  });
  expect(lower.changed).toBe(false);
  expect(lower.account.grants[projectId]).toEqual(raise.add);
  expect(lower.policy.levels.reply).toBe("approve");
  const limits = await change({ policy: { limits: { reply: 7 } } });
  expect(limits.policy.limits.reply).toBe(7);
  await s.store.db.exec(
    "CREATE TRIGGER reject_policy BEFORE INSERT ON social_records WHEN NEW.kind='autonomy' BEGIN SELECT RAISE(ABORT,'write failed'); END;",
  );
  await expect(
    change({ projectId, add: ["comment"], policy: { levels: { comment: "approve" } } }),
  ).rejects.toThrow();
  expect((await current()).grants[projectId]).toEqual(raise.add);
  expect(await s.call("autonomy.get", { accountId })).toEqual(limits.policy);
});

it("requires an owner, a valid project and valid unambiguous changes", async () => {
  const { s, accountId, projectId, change, current } = await setup();
  await expect(
    s.call(
      "accounts.changeAccess",
      { accountId, projectId, add: ["read"] },
      (await s.session()).principal,
    ),
  ).rejects.toThrow();
  for (const bad of [
    { projectId: "missing", add: ["read"] },
    { add: ["read"] },
    { projectId, add: ["unknown"] },
    { projectId, add: ["reply"], remove: ["reply"] },
    { projectId, add: ["reply"], policy: { limits: { reply: -1 } } },
    { policy: { levels: { reply: "approve", comment: "suggest" } } },
  ]) {
    await expect(change(bad)).rejects.toThrow();
  }
  expect((await current()).grants).toEqual({});
});
