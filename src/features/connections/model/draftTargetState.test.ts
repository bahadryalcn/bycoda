// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import {
  EMPTY_MACHINE_PROVIDER_DEFAULTS,
  HOST_PROVIDER_DEFAULTS,
  type MachineProviderDefaults,
} from "../../../shared/model/host-contracts/provider-defaults";
import { decodeAdvisor, encodeAdvisor } from "../../../shared/model/host-contracts/delegation";
import type { AgentModel } from "../../sessions/public/models";
import { draftTarget, saveDraftTarget, type DraftTarget } from "./draftTarget";
import {
  createDraftStore,
  resolveDraft,
  type DraftDefaults,
  type DraftPlace,
} from "./draftTargetState";
import { machineDraftConfiguration, readMachineProviderDefaults } from "./machineDraftDefaults";
import type { HostModelCatalog } from "./protocol";

vi.mock("./machineDraftDefaults", async (original) => ({
  ...(await original<typeof import("./machineDraftDefaults")>()),
  readMachineProviderDefaults: vi.fn(),
}));

const model = (harness: "claude" | "codex", id: string) =>
  ({ id: `${harness}:${id}`, name: id, harness, settings: [] }) as unknown as AgentModel;
const catalog = (patch: Partial<HostModelCatalog> = {}) =>
  ({
    models: {
      claude: [model("claude", "first"), model("claude", "chosen")],
      codex: [model("codex", "first"), model("codex", "chosen")],
    },
    ...patch,
  }) as HostModelCatalog;

/** Two computers whose defaults differ in everything, and two projects on each. */
const defaults = (prefix: string, provider: "claude" | "codex"): DraftDefaults => {
  const project = (name: string) => ({
    defaultHarness: provider,
    defaultModel: `${provider}:first`,
    accounts: {
      claude: `${prefix}-${name}-claude`,
      codex: `${prefix}-${name}-codex`,
    },
    defaults: { codex: { runtimeMode: "full-access" as const } },
  });
  return {
    kind: "ready",
    document: {
      ...structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS),
      projects: { "/work/shop": project("shop"), "/work/blog": project("blog") },
    } as MachineProviderDefaults,
  };
};
const home = defaults("home", "claude");
const build = defaults("build", "codex");
const reading: DraftDefaults = { kind: "reading" };

const place = (patch: Partial<DraftPlace> = {}): DraftPlace => ({
  hostPath: "/work/shop",
  catalog: catalog(),
  providers: ["claude", "codex"],
  ...patch,
});
const target: DraftTarget = {
  harness: "codex",
  model: "codex:chosen",
  settings: { crossAdvisor: "null" },
  mode: "supervised",
  chosen: "model",
};

beforeEach(() => {
  localStorage.clear();
  vi.mocked(readMachineProviderDefaults).mockReset();
});

it("keeps a chosen target and takes only its account from the place it is in", () => {
  for (const [machine, hostPath, account] of [
    [home, "/work/shop", "home-shop-codex"],
    [home, "/work/blog", "home-blog-codex"],
    [build, "/work/shop", "build-shop-codex"],
    // Back where it started: nothing remembers an earlier account.
    [home, "/work/shop", "home-shop-codex"],
  ] as const)
    expect(resolveDraft(target, machine, place({ hostPath }))).toEqual({
      kind: "ready",
      configuration: {
        harness: "codex",
        model: "codex:chosen",
        settings: target.settings,
        mode: "supervised",
        providerAccountId: account,
      },
    });
});

it("keeps a chosen account, also the default one", () => {
  for (const account of ["picked", null])
    for (const state of [reading, { kind: "failed" } as const, build])
      expect(resolveDraft({ ...target, account }, state, place())).toMatchObject({
        kind: "ready",
        configuration: { providerAccountId: account },
      });
});

it("never takes an account that is still unknown for the default one", () => {
  expect(resolveDraft(target, reading, place()).kind).toBe("reading");
  expect(resolveDraft(target, { kind: "failed" }, place()).kind).toBe("failed");
});

it("needs no account for a provider without accounts", () => {
  expect(
    resolveDraft({ ...target, harness: "opencode" }, reading, place({ providers: [] })),
  ).toMatchObject({ kind: "ready", configuration: { harness: "opencode" } });
});

it("uses the normal rule when a project sets no account or the computer does not list it", () => {
  const unlisted = catalog({ accounts: { codex: [{ id: "other", label: "Other" }] } });
  for (const result of [
    resolveDraft(target, home, place({ hostPath: undefined })),
    resolveDraft(target, home, place({ catalog: unlisted })),
  ]) {
    expect(result.kind).toBe("ready");
    expect(result.configuration.providerAccountId).toBeUndefined();
  }
});

it("uses this computer's project account only for its provider, on a Host without defaults", () => {
  const none: DraftDefaults = { kind: "none" };
  const shellAccount = { harness: "codex", account: "shell" };
  const account = (harness: "claude" | "codex") =>
    resolveDraft({ ...target, harness, model: `${harness}:chosen` }, none, place({ shellAccount }))
      .configuration.providerAccountId;
  expect(account("codex")).toBe("shell");
  expect(account("claude")).toBeUndefined();
});

it("refuses a choice the computer does not offer instead of replacing it", () => {
  expect(resolveDraft(target, home, place({ providers: ["claude"] }))).toMatchObject({
    kind: "refused",
    configuration: { harness: "codex", model: "codex:chosen" },
  });
  const gone = { ...target, model: "codex:gone" };
  expect(resolveDraft(gone, home, place())).toMatchObject({
    kind: "refused",
    configuration: { harness: "codex", model: "codex:gone" },
  });
  // Only the provider was chosen, so its first model can stand in.
  expect(resolveDraft({ ...gone, chosen: "provider" }, home, place())).toMatchObject({
    kind: "ready",
    configuration: { harness: "codex", model: "codex:first" },
  });
});

it("lets a computer replace what nobody chose", () => {
  const { chosen: _chosen, ...open } = target;
  expect(resolveDraft(open, home, place({ providers: ["claude"] }))).toMatchObject({
    kind: "ready",
    configuration: { harness: "claude", providerAccountId: "home-shop-claude" },
  });
});

const advisorOn = (model: string) => encodeAdvisor({ harness: "codex", model })!;
/** A computer with its own advisor for Codex, and other helpers on its "picked" account. */
const helpersOn = (advisor: string): DraftDefaults & { kind: "ready" } => ({
  kind: "ready",
  document: {
    ...structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS),
    global: {
      codex: { extras: { crossAdvisor: advisorOn(advisor), crossSubagents: "[]", fast: "on" } },
    },
    accounts: { codex: { picked: { extras: { crossSubagents: "auto" } } } },
  } as MachineProviderDefaults,
});
const open: DraftTarget = { ...target, settings: {}, helpersOpen: true };

it("fills only open helpers, with those a new chat gets on the computer it is on", () => {
  for (const advisor of ["codex:home", "codex:build"]) {
    const machine = helpersOn(advisor);
    const { configuration } = resolveDraft(open, machine, place());
    expect(configuration.model).toBe("codex:chosen");
    expect(configuration.settings).toEqual({
      crossAdvisor: advisorOn(advisor),
      crossSubagents: "[]",
    });
    const fresh = machineDraftConfiguration({
      document: machine.document,
      hostPath: "/work/shop",
      providers: ["codex"],
      models: () => catalog().models.codex ?? [],
      sticky: null,
    });
    expect(configuration.settings).toEqual(fresh?.settings);
    for (const settings of [{ crossAdvisor: "null" }, { crossSubagents: "[]" }, {}] as Record<
      string,
      string
    >[])
      expect(
        resolveDraft({ ...target, settings }, machine, place()).configuration.settings,
      ).toEqual(settings);
  }
});

it("takes the helpers of the account the chat runs on, else those of the provider", () => {
  const subagents = (account?: string | null) =>
    resolveDraft(
      { ...open, ...(account === undefined ? {} : { account }) },
      helpersOn("codex:home"),
      place(),
    ).configuration.settings.crossSubagents;
  expect(subagents("picked")).toBe("auto");
  expect(subagents(null)).toBe("[]");
  expect(subagents()).toBe("[]");
});

it("puts chosen helpers over the computer's, also one that was left without a value", () => {
  const { settings } = resolveDraft(
    { ...open, settings: { crossAdvisor: "null" }, helpersChosen: ["crossAdvisor", "imageModels"] },
    helpersOn("codex:home"),
    place(),
  ).configuration;
  expect(settings).toEqual({ crossAdvisor: "null", crossSubagents: "[]" });
});

it("gives an open helper account only one that is clear on this computer", () => {
  const moved: DraftTarget = {
    ...target,
    settings: {
      crossAdvisor: advisorOn("codex:chosen"),
      crossSubagents: JSON.stringify([{ harness: "claude", model: "claude:chosen" }]),
    },
    helperAccountsOpen: true,
  };
  type Account = { id: string; isDefault?: boolean; status?: "ready" | "signed-out" };
  const resolve = (codex: Account[], state: DraftDefaults = { kind: "none" }) =>
    resolveDraft(
      moved,
      state,
      place({
        catalog: catalog({
          accounts: {
            codex: codex.map((account) => ({ ...account, label: account.id })),
            claude: [{ id: "default", label: "Main" }],
          },
        }),
      }),
    );
  const main = { id: "default" };
  const work = { id: "work" };
  const advisor = (result: ReturnType<typeof resolve>) =>
    decodeAdvisor(result.configuration.settings.crossAdvisor)?.providerAccountId;

  const clear = resolve([main, { ...work, isDefault: true }]);
  expect(clear.kind).toBe("ready");
  expect(advisor(clear)).toBe("work");
  expect(JSON.parse(clear.configuration.settings.crossSubagents!)).toEqual([
    { harness: "claude", model: "claude:chosen", providerAccountId: "default" },
  ]);
  expect(advisor(resolve([main, work]))).toBe("default");
  for (const accounts of [
    [],
    [work],
    [{ ...main, status: "signed-out" as const }, work],
    [
      { ...main, isDefault: true },
      { ...work, isDefault: true },
    ],
  ]) {
    const unclear = resolve(accounts);
    expect(unclear).toMatchObject({ kind: "refused", reason: expect.stringContaining("account") });
    expect(advisor(unclear)).toBeUndefined();
  }
  // The project's own account on this computer comes first, and nothing is guessed before it.
  const project = {
    kind: "ready",
    document: {
      ...structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS),
      projects: { "/work/shop": { accounts: { codex: "work" } } },
    } as MachineProviderDefaults,
  } as const;
  expect(advisor(resolve([main, work], project))).toBe("work");
  expect(resolve([main, work], reading).kind).toBe("reading");
  expect(resolve([main, work], { kind: "failed" }).kind).toBe("failed");
  expect(resolveDraft(moved, project, place({ catalog: undefined })).kind).toBe("reading");
});

it("lets an advisor follow its Claude chat without an account of its own", () => {
  const advisor = encodeAdvisor({ harness: "claude", model: "claude:chosen" })!;
  const claude: DraftTarget = {
    ...target,
    harness: "claude",
    model: "claude:chosen",
    settings: { crossAdvisor: advisor },
    helperAccountsOpen: true,
  };
  expect(resolveDraft(claude, home, place())).toMatchObject({
    kind: "ready",
    configuration: { settings: { crossAdvisor: advisor } },
  });
});

it("uses the product's advisor and subagents when the computer saved none", () => {
  const empty: DraftDefaults = {
    kind: "ready",
    document: structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS),
  };
  const { settings } = resolveDraft(open, empty, place()).configuration;
  expect(decodeAdvisor(settings.crossAdvisor)).toMatchObject({
    harness: "codex",
    model: "codex:first",
  });
  expect(settings.crossSubagents).toBe("auto");
});

it("waits for open helpers even when the account is known or not needed", () => {
  const ready = helpersOn("codex:home");
  for (const waiting of [
    { ...open, account: "picked" },
    { ...open, harness: "opencode" as const },
  ]) {
    const here = place({ providers: [] });
    expect(resolveDraft(waiting, reading, here).kind).toBe("reading");
    expect(resolveDraft(waiting, { kind: "failed" }, here).kind).toBe("failed");
    expect(resolveDraft(waiting, ready, { ...here, catalog: undefined }).kind).toBe("reading");
    expect(resolveDraft(waiting, ready, here).kind).toBe("ready");
  }
});

it("fills nothing from another computer when the Host keeps no defaults", () => {
  const result = resolveDraft(open, { kind: "none" }, place({ catalog: undefined }));
  expect(result).toMatchObject({ kind: "ready", configuration: { settings: {} } });
});

it("does not let late defaults replace another window's choice", () => {
  const store = createDraftStore("chat");
  saveDraftTarget("chat", target);
  store.seed({ ...target, harness: "claude", model: "claude:first" });
  expect(store.get().target).toEqual(target);
  expect(draftTarget("chat")).toEqual(target);
});

it("reads again after a failure, and ignores the answer of a read it gave up on", async () => {
  let late!: (document: MachineProviderDefaults) => void;
  vi.mocked(readMachineProviderDefaults)
    .mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
    .mockResolvedValueOnce((build as { document: MachineProviderDefaults }).document);
  const store = createDraftStore("slow");
  store.connect("m", "build", undefined, true);
  store.connect("m", "build", [HOST_PROVIDER_DEFAULTS], false);
  expect(readMachineProviderDefaults).not.toHaveBeenCalled();
  store.connect("m", "build", [HOST_PROVIDER_DEFAULTS], true);
  store.giveUp();
  expect(store.get().defaults.kind).toBe("failed");
  late((home as { document: MachineProviderDefaults }).document);
  await Promise.resolve();
  expect(store.get().defaults.kind).toBe("failed");
  store.retry();
  expect(store.get().defaults.kind).toBe("reading");
  await vi.waitFor(() => expect(store.get().defaults).toEqual(build));
});

it("knows that a Host without the ability keeps no defaults, even offline", () => {
  const store = createDraftStore("old");
  store.connect("m", "build", [], false);
  expect(store.get().defaults).toEqual({ kind: "none" });
  expect(readMachineProviderDefaults).not.toHaveBeenCalled();
});
