import { afterEach, expect, it } from "vitest";
import type { HostModelCatalog } from "../../src/features/connections/model/protocol";
import {
  BACKGROUND_OWNER_KEY,
  CROSS_ADVISOR_KEY,
  decodeAdvisor,
  encodeAdvisor,
} from "../../src/shared/model/host-contracts/delegation";
import { modelRoutingProjectKey } from "../../src/shared/model/modelRoutingPools";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { readModelRouting, saveModelRouting } from "../model-routing/storage";
import { currentChatTarget, hostCurrentAccount } from "./current-target";
import { saveDisabledModels } from "./disabled-models";
import { saveProviderAccountStyles } from "./provider-account-styles";

afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

const model = (harness: string, id: string, name: string) => ({ id, harness, name, settings: [] });
const catalog = {
  models: {
    codex: [
      model("codex", "codex:gpt-6-sol", "GPT 6 Sol"),
      model("codex", "codex:gpt-6.1-sol", "GPT 6.1 Sol"),
      model("codex", "codex:gpt-6.1-luna", "GPT 6.1 Luna"),
    ],
  },
  errors: {},
} as unknown as HostModelCatalog;
const exists = async (_provider: string, id: string) => id !== "gone";

/** A chat on the removed Codex account `gone`, in a Work project with a Personal default account. */
async function removedAccountChat(modelId = "codex:gpt-6.1-sol") {
  const fixture = await setup();
  const { store, project, id, engine } = fixture;
  await saveProviderAccountStyles(store, {
    codex: {
      personal: { isDefault: true, label: "Personal", kind: "personal" },
      // The CLI's own profile, the only one that exists without files on this computer.
      default: { isDefault: false, label: "Office", kind: "work" },
    },
  });
  await saveModelRouting(
    store,
    (persisted) => ({
      ...persisted,
      projectKinds: { [modelRoutingProjectKey(project.cwd)]: "work" },
    }),
    (await readModelRouting(store)).version,
    1,
  );
  const stored = await store.session(id);
  await store.save(
    {
      ...stored,
      revision: stored.revision + 1,
      session: { ...stored.session, model: modelId, providerAccountId: "gone" },
    },
    { type: "test.account" },
  );
  engine.currentTarget = (value) => currentChatTarget(store, async () => catalog, value, exists);
  return fixture;
}

it("keeps a Work project's helper on the Work account when its own was removed", async () => {
  const { store, project } = await removedAccountChat();
  const resolve = (accountId?: string) =>
    hostCurrentAccount(store, { provider: "codex", accountId, projectId: project.id }, exists);
  expect(await resolve("gone")).toBe("default");
  expect(await resolve("personal")).toBe("personal");
});

it("follows the CLI's own profile to the account with the same sign-in", async () => {
  const { store, project } = await removedAccountChat();
  await saveProviderAccountStyles(store, {
    codex: {
      personal: { isDefault: true, kind: "personal" },
      office: { isDefault: false, kind: "work" },
      default: { duplicateOf: "personal" },
    },
  });
  expect(
    await hostCurrentAccount(
      store,
      { provider: "codex", accountId: "default", projectId: project.id },
      exists,
    ),
  ).toBe("personal");
});

it("moves a chat off a removed account and a turned-off model, and says so once", async () => {
  const { store, engine, id, turns, waitForTurnStart } = await removedAccountChat();
  await saveDisabledModels(store, ["codex:gpt-6.1-sol"]);
  const send = (commandId: string) =>
    engine.command({ type: "send", commandId, sessionId: id, text: "Go on", resumeAtReset: false });

  const receipt = await send("first");
  await waitForTurnStart();
  turns[0]!.finish();
  await engine.waitForRun(id, receipt.runId);
  // The client repeats a send whose answer it lost; that moves nothing again.
  expect(await send("first")).toEqual(receipt);
  const second = await send("second");
  await waitForTurnStart(2);
  turns[1]!.finish();
  await engine.waitForRun(id, second.runId);

  const { session } = await store.session(id);
  expect(session.model).toBe("codex:gpt-6-sol");
  expect(session.providerAccountId ?? "default").toBe("default");
  expect(turns[0]!.input.model).toBe("codex:gpt-6-sol");
  const notes = session.blocks.filter((block) => block.role === "system").map(({ text }) => text);
  expect(notes).toEqual([
    "The account of this conversation was removed. Continuing on Office. GPT 6.1 Sol is turned off. Using GPT 6 Sol.",
  ]);
});

it("replaces only a turned-off advisor and leaves the chat's own target", async () => {
  const { store, project } = await setup();
  await saveDisabledModels(store, ["codex:gpt-6-sol"]);
  const value = {
    projectId: project.id,
    session: {
      harness: "codex",
      model: "codex:gpt-6.1-luna",
      modelSettings: {
        effort: "high",
        [CROSS_ADVISOR_KEY]: encodeAdvisor({ harness: "codex", model: "codex:gpt-6-sol" })!,
      },
    },
  } as unknown as Parameters<typeof currentChatTarget>[2];
  const target = await currentChatTarget(store, async () => catalog, value, exists);
  expect(target).toMatchObject({ model: "codex:gpt-6.1-luna", modelSettings: { effort: "high" } });
  expect(target).not.toHaveProperty("providerAccountId");
  expect(decodeAdvisor(target!.modelSettings[CROSS_ADVISOR_KEY])).toMatchObject({
    model: "codex:gpt-6.1-sol",
  });

  // Background work keeps the target its run recorded.
  value.session.modelSettings = {
    ...value.session.modelSettings,
    [BACKGROUND_OWNER_KEY]: "task:1",
  };
  expect(await currentChatTarget(store, async () => catalog, value, exists)).toBeUndefined();
});

it("changes nothing while the model is on and the account is kept", async () => {
  const { store, id } = await removedAccountChat();
  const stored = await store.session(id);
  const kept = { ...stored, session: { ...stored.session, providerAccountId: "personal" } };
  expect(await currentChatTarget(store, async () => catalog, kept, exists)).toBeUndefined();
});
