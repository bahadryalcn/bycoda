import { afterEach, expect, it, vi } from "vitest";
import type { SocialAccount, SocialRule } from "../../../src/features/social/model/social";
import { fixture, owner, runCleanups } from "../social-test-support";
import {
  OWNER_CHAT_OPERATIONS,
  OWNER_CHAT_READS,
  type OwnerChatApproval,
} from "./owner-chat-operations";

afterEach(runCleanups);

type Outcome = {
  completed: boolean;
  results: { action: string; ok: boolean; id?: string; error?: string }[];
};

async function chat(answer = true) {
  const s = await fixture(async () => JSON.stringify({ text: "ok" }));
  const session = await s.session();
  const ask = vi.fn<OwnerChatApproval>(async () => answer);
  s.social.ownerChatApproval = ask;
  let next = 0;
  const run = async (operations: unknown[], requestId = `request-${next++}`) =>
    await s.call<Outcome>("owner.run", { operations }, session.principal, requestId);
  const stored = async (id: string) =>
    (await s.call<SocialAccount[]>("accounts.list")).find((account) => account.id === id)!;
  const rules = async () => await s.social.replyRules();
  const useAgent = async () =>
    await s.call("policy.save", {
      policies: { global: { agent: { provider: "codex" } }, platforms: {} },
    });
  const botInput = (accountId: string) => ({
    accountId,
    projectId: s.a.id,
    name: "Bot",
    mode: "automatic",
    trigger: "message",
    replyTo: "all",
    dailyLimit: 100,
  });
  return { s, session, ask, run, stored, rules, useAgent, botInput };
}

it("links an account of another project after one owner answer that names both", async () => {
  const { s, session, ask, run, stored } = await chat();
  const account = await s.account("x", [s.b.id], "Shop on X");
  const directory = await s.call<{ items: SocialAccount[]; projects: { name: string }[] }>(
    "accounts.directory",
    {},
    session.principal,
  );
  expect(directory.items.map((item) => item.name)).toEqual(["Shop on X"]);
  expect(directory.projects.map((item) => item.name).sort()).toEqual(["A", "B"]);
  const outcome = await run([
    {
      action: "accounts.grants",
      input: { accountId: account.id, projectId: s.a.id, permissions: ["read", "reply"] },
    },
  ]);
  expect(outcome.completed).toBe(true);
  expect((await stored(account.id)).grants[s.a.id]).toEqual(["read", "reply"]);
  expect(ask).toHaveBeenCalledOnce();
  expect(ask.mock.calls[0][1]).toMatchObject({
    fields: {
      accounts: [{ id: account.id, name: "Shop on X" }],
      projects: [{ id: s.a.id, name: "A" }],
    },
  });
});

it("changes nothing without the owner's yes, and never runs a direct owner operation", async () => {
  const { s, session, run, stored } = await chat(false);
  const account = await s.account("x", [s.b.id]);
  const input = { accountId: account.id, projectId: s.a.id, permissions: ["read"] };
  await expect(run([{ action: "accounts.grants", input }])).rejects.toThrow("did not approve");
  await expect(s.call("accounts.grants", input, session.principal)).rejects.toThrow();
  s.social.ownerChatApproval = undefined;
  await expect(run([{ action: "accounts.grants", input }])).rejects.toThrow("unavailable");
  expect((await stored(account.id)).grants[s.a.id]).toBeUndefined();
});

it("creates and turns on a bot in one request, and a repeat applies nothing twice", async () => {
  const { s, ask, run, rules, useAgent, botInput } = await chat();
  const account = await s.account();
  await useAgent();
  const operations = [
    { action: "automations.create", input: botInput(account.id) },
    { action: "automations.activate", input: { id: "$1.id" } },
    { action: "execution.enable" },
  ];
  const first = await run(operations, "bot");
  expect(first.results.map((item) => item.error)).toEqual([undefined, undefined, undefined]);
  expect((await run(operations, "bot")).completed).toBe(true);
  expect(ask).toHaveBeenCalledOnce();
  expect(await rules()).toMatchObject([{ enabled: true, replyTo: "all" }]);
});

it("refuses when the reviewed rule changed while the owner was reading", async () => {
  const { s, ask, run, rules, useAgent, botInput } = await chat();
  const account = await s.account();
  await useAgent();
  const rule = await s.call<SocialRule>("automations.create", botInput(account.id));
  ask.mockImplementationOnce(async () => {
    await s.social.put("rule", rule.id, { ...rule, instructions: "Something else" });
    return true;
  });
  await expect(run([{ action: "automations.activate", input: { id: rule.id } }])).rejects.toThrow(
    "changed during approval",
  );
  expect((await rules())[0].enabled).toBe(false);
});

it("shows the exact list and steps and refuses a changed series deletion", async () => {
  const { s, ask, run } = await chat();
  const account = await s.account();
  const list = await s.call<{ id: string }>("lists.save", {
    name: "Reviewed list",
    kind: "static",
    projectIds: [s.a.id],
  });
  const fields = {
    name: "Hello",
    listId: list.id,
    steps: [
      {
        id: "one",
        channel: "dm",
        accountId: account.id,
        delayHours: 1,
        template: "Reviewed step",
        personalize: false,
      },
    ],
    pacing: { perHour: 1, perDay: 2, warmupDays: 0 },
  };
  const saved = await s.call<{ id: string }>("sequences.save", fields);
  ask.mockImplementationOnce(async () => {
    await s.call("sequences.save", { ...fields, id: saved.id, name: "Other" });
    return true;
  });
  await expect(
    run([{ action: "sequences.delete", input: { sequenceId: saved.id } }]),
  ).rejects.toThrow("changed during approval");
  const preview = JSON.stringify(ask.mock.calls[0][1].fields);
  expect(preview).toContain("Reviewed list");
  expect(preview).toContain("Reviewed step");
  expect(await s.social.audience.getRecord("sequence", saved.id)).toMatchObject({ name: "Other" });
});
it("stops at the first failure and says which operation failed", async () => {
  const { s, run } = await chat();
  const account = await s.account();
  const outcome = await run([
    { action: "accounts.pause", input: { accountId: account.id, paused: true } },
    { action: "signatures.delete", input: { id: "missing", extra: true } },
    { action: "accounts.pause", input: { accountId: account.id, paused: false } },
  ]);
  expect(outcome.completed).toBe(false);
  expect(outcome.results.map((item) => item.ok)).toEqual([true, false]);
});

it("offers no credential operation and only registered ones", async () => {
  const { s, session, ask, run } = await chat();
  for (const action of ["people.export", "email.accounts.save", "policy.save", "toString"])
    await expect(run([{ action, input: {} }])).rejects.toThrow("cannot be requested");
  expect(ask).not.toHaveBeenCalled();
  // A misspelled entry would only fail after the owner had already answered.
  for (const action of [...Object.keys(OWNER_CHAT_OPERATIONS), ...OWNER_CHAT_READS])
    await s.social.call(owner, action, { unknownField: 1 }).catch((error: Error) => {
      if (action !== "automations.list")
        expect(`${action}: ${error.message}`).not.toContain("Unsupported social operation");
    });
  const other = await s.account("x", [s.b.id]);
  await expect(
    s.call(
      "owner.read",
      { action: "automations.list", input: { accountId: other.id } },
      session.principal,
    ),
  ).rejects.toThrow();
});

it("serves the global Room only for its own projectless thread", async () => {
  const { s, ask, stored } = await chat();
  const account = await s.account("x", []);
  s.social.setAssistantThreadResolver(async (id) =>
    id === "room" ? { id } : id === "scoped" ? { id, projectId: s.a.id } : null,
  );
  const link = async (thread: string) =>
    await s.social.callRoomOwnerTool(
      thread,
      "owner.run",
      {
        operations: [
          {
            action: "accounts.grants",
            input: { accountId: account.id, projectId: s.a.id, permissions: ["read"] },
          },
        ],
      },
      "room-request",
      async () => true,
    );
  await expect(link("scoped")).rejects.toThrow("identity required");
  expect(ask).not.toHaveBeenCalled();
  await link("room");
  expect(ask.mock.calls[0][0]).toEqual({ roomThreadId: "room" });
  expect((await stored(account.id)).grants[s.a.id]).toEqual(["read"]);
  await expect(
    s.social.callRoomOwnerTool(
      "room",
      "owner.read",
      { action: "automations.list", input: { accountId: account.id } },
      "read",
      async () => true,
    ),
  ).rejects.toThrow("no permission");
});
