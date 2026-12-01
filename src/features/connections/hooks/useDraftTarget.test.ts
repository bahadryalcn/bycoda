// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  EMPTY_MACHINE_PROVIDER_DEFAULTS,
  HOST_PROVIDER_DEFAULTS,
  type MachineProviderDefaults,
} from "../../../shared/model/host-contracts/provider-defaults";
import { decodeAdvisor, encodeAdvisor } from "../../../shared/model/host-contracts/delegation";
import type { AgentModel } from "../../sessions/public/models";
import { draftTarget, saveDraftTarget, type DraftTarget } from "../model/draftTarget";
import { readMachineProviderDefaults } from "../model/machineDraftDefaults";
import type { HostModelCatalog, RemoteProvider } from "../model/protocol";
import { useDraftTarget, type DraftTargetInput } from "./useDraftTarget";

vi.mock("../model/machineDraftDefaults", async (original) => ({
  ...(await original<typeof import("../model/machineDraftDefaults")>()),
  readMachineProviderDefaults: vi.fn(),
}));

const model = (harness: "claude" | "codex", id: string) =>
  ({ id: `${harness}:${id}`, name: id, harness, settings: [] }) as unknown as AgentModel;
const catalog = {
  models: {
    claude: [model("claude", "default")],
    codex: [model("codex", "chosen"), model("codex", "other")],
  },
} as unknown as HostModelCatalog;
const providers: RemoteProvider[] = ["claude", "codex"];
const document = (machine: string): MachineProviderDefaults =>
  ({
    ...structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS),
    projects: {
      "/work/shop": {
        defaultHarness: "claude",
        defaultModel: "claude:default",
        accounts: { claude: `${machine}-claude`, codex: `${machine}-codex` },
        defaults: { claude: { runtimeMode: "full-access" } },
      },
    },
  }) as MachineProviderDefaults;
const initial: DraftTarget = {
  harness: "codex",
  model: "codex:chosen",
  settings: {},
  mode: "supervised",
};
const base: DraftTargetInput = {
  chatId: "chat",
  initial,
  machineId: "m",
  environmentId: "home",
  capabilities: [HOST_PROVIDER_DEFAULTS],
  online: true,
  hostPath: "/work/shop",
  catalog,
  providers,
};

let cleanup: (() => Promise<void>)[] = [];
let answer: Record<string, (value: MachineProviderDefaults) => void> = {};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  answer = {};
  vi.mocked(readMachineProviderDefaults).mockImplementation(
    (_, environmentId) => new Promise((resolve) => (answer[environmentId] = resolve)),
  );
});
afterEach(async () => {
  for (const close of cleanup) await close();
  cleanup = [];
  vi.unstubAllGlobals();
});

/** Mounts one pane; a pane in another place or another window is another mount. */
async function pane(patch: Partial<DraftTargetInput> = {}) {
  const root = createRoot(globalThis.document.createElement("div"));
  let shown!: ReturnType<typeof useDraftTarget>;
  let drafts = 0;
  let last: unknown;
  function Pane(props: DraftTargetInput) {
    shown = useDraftTarget(props);
    if (shown.draft !== last) drafts += 1;
    last = shown.draft;
    return null;
  }
  const render = (next: Partial<DraftTargetInput>) =>
    act(async () => root.render(createElement(Pane, { ...base, ...next })));
  await render(patch);
  let open = true;
  const close = async () => {
    if (open) await act(async () => root.unmount());
    open = false;
  };
  cleanup.push(close);
  return { shown: () => shown, drafts: () => drafts, render, close };
}
const arrive = (machine: string) => act(async () => answer[machine](document(machine)));

it("gives a chosen target only the account of the computer it is on, also after a move", async () => {
  saveDraftTarget("chat", { ...initial, chosen: "model" });
  for (const environmentId of ["home", "build", "home"]) {
    const { shown, close } = await pane({ environmentId });
    expect(shown().draft.kind).toBe("reading");
    await arrive(environmentId);
    expect(shown().draft).toEqual({
      kind: "ready",
      configuration: {
        harness: "codex",
        model: "codex:chosen",
        settings: {},
        mode: "supervised",
        providerAccountId: `${environmentId}-codex`,
      },
    });
    await close();
  }
});

it("gives an ordinary new chat all defaults once, also after a restart", async () => {
  const first = await pane();
  await arrive("home");
  expect(first.shown().draft.configuration).toMatchObject({
    harness: "claude",
    model: "claude:default",
    mode: "full-access",
    providerAccountId: "home-claude",
  });
  await first.close();
  const restarted = await pane();
  expect(restarted.shown().draft).toMatchObject({
    kind: "reading",
    configuration: { harness: "claude", model: "claude:default", mode: "full-access" },
  });
});

it("keeps the owner's change over defaults that arrive later", async () => {
  const { shown } = await pane();
  act(() => shown().choose((current) => ({ ...current, model: "codex:other" })));
  await arrive("home");
  expect(shown().draft).toMatchObject({
    kind: "ready",
    configuration: { harness: "codex", model: "codex:other", providerAccountId: "home-codex" },
  });
  expect(draftTarget("chat")).toMatchObject({ chosen: "owner" });

  // Another provider without an account of its own gets that provider's account.
  act(() =>
    shown().choose((current) => ({
      ...current,
      harness: "claude",
      model: "claude:default",
      providerAccountId: undefined,
    })),
  );
  expect(shown().draft.configuration.providerAccountId).toBe("home-claude");
});

it("keeps an account the owner picked while the defaults were read", async () => {
  const { shown } = await pane();
  act(() => shown().choose((current) => ({ ...current, providerAccountId: null }), true));
  act(() => shown().choose((current) => ({ ...current, settings: { effort: "high" } })));
  await arrive("home");
  expect(shown().gate.read()).toMatchObject({
    kind: "ready",
    configuration: { harness: "codex", providerAccountId: null },
  });
});

const advised = (advisor: string): MachineProviderDefaults => ({
  ...document("home"),
  global: {
    claude: { extras: { crossSubagents: "auto", crossAdvisor: "null" } },
    codex: { extras: { crossSubagents: "[]", crossAdvisor: advisor } },
  },
});
const openHelpers: DraftTarget = { ...initial, chosen: "model", helpersOpen: true };

it("fills open helpers again after a restart, and keeps them open through other changes", async () => {
  saveDraftTarget("chat", openHelpers);
  for (let start = 0; start < 2; start += 1) {
    const { shown, close } = await pane();
    expect(shown().draft.kind).toBe("reading");
    await act(async () => answer.home(advised("null")));
    act(() => shown().choose((current) => ({ ...current, mode: "full-access" })));
    expect(shown().draft).toMatchObject({
      kind: "ready",
      configuration: { settings: { crossSubagents: "[]", crossAdvisor: "null" } },
    });
    expect(draftTarget("chat")?.settings).toEqual({});
    expect(draftTarget("chat")?.helpersOpen).toBe(true);
    await close();
  }
  const { shown } = await pane();
  await act(async () => answer.home(advised("null")));
  act(() =>
    shown().choose((current) => ({ ...current, harness: "claude", model: "claude:default" })),
  );
  expect(shown().draft.configuration.settings.crossSubagents).toBe("auto");
});

it.each([true, false])(
  "never replaces a helper the owner changed (defaults arrived first: %s)",
  async (arrived) => {
    saveDraftTarget("chat", openHelpers);
    const { shown } = await pane();
    if (arrived) await act(async () => answer.home(advised("null")));
    act(() =>
      shown().choose((current) => ({
        ...current,
        settings: { ...current.settings, crossSubagents: "auto" },
      })),
    );
    if (!arrived) await act(async () => answer.home(advised("null")));
    expect(shown().gate.read()).toMatchObject({
      kind: "ready",
      configuration: { settings: { crossSubagents: "auto", crossAdvisor: "null" } },
    });
    // Only that helper is chosen; the advisor still comes from the place.
    expect(draftTarget("chat")).toMatchObject({
      settings: { crossSubagents: "auto" },
      helpersOpen: true,
      helpersChosen: ["crossSubagents", "subagentModel"],
    });
    expect(draftTarget("chat")?.settings).not.toHaveProperty("crossAdvisor");
  },
);

const advisorOn = (harness: "claude" | "codex", account?: string) =>
  encodeAdvisor({
    harness,
    model: harness === "claude" ? "claude:default" : "codex:other",
    ...(account ? { providerAccountId: account } : {}),
  })!;
const chosenAdvisor = (advisor: string, rest: Partial<DraftTarget> = {}): DraftTarget => ({
  ...initial,
  chosen: "owner",
  settings: { crossAdvisor: advisor },
  helpersOpen: true,
  helpersChosen: ["crossAdvisor", "advisor"],
  ...rest,
});
const advisorOf = (shown: ReturnType<typeof useDraftTarget>) =>
  decodeAdvisor(shown.gate.read().configuration.settings.crossAdvisor);
const repick = (shown: ReturnType<typeof useDraftTarget>, setting: string) =>
  act(() => shown.choose((current) => ({ ...current }), false, setting));

it("keeps a helper the owner picked again with its current value, but not for another setting", async () => {
  const work = advisorOn("codex", "work");
  for (const setting of ["effort", "crossAdvisor"]) {
    saveDraftTarget("chat", openHelpers);
    const first = await pane();
    await act(async () => answer.home(advised(work)));
    repick(first.shown(), setting);
    // A model or permission change decides no helper either.
    act(() => first.shown().choose((current) => ({ ...current, model: "codex:other" })));
    act(() => first.shown().choose((current) => ({ ...current, mode: "full-access" })));
    await first.close();
    const other = await pane({ hostPath: "/work/blog" });
    await act(async () => answer.home(advised("null")));
    expect(other.shown().gate.read().configuration.settings.crossAdvisor).toBe(
      setting === "effort" ? "null" : work,
    );
    await other.close();
  }
});

it("keeps an Off that the owner picked again before the defaults arrived", async () => {
  const { shown } = await pane({ initial: { ...initial, settings: { crossAdvisor: "null" } } });
  repick(shown(), "crossAdvisor");
  await act(async () => answer.home(advised(advisorOn("codex", "work"))));
  expect(shown().gate.read().configuration.settings).toMatchObject({
    crossAdvisor: "null",
    crossSubagents: "[]",
  });
});

it("takes unchosen helpers from each project, for a seeded draft and a held send", async () => {
  const projects = (shop: string, blog: string): MachineProviderDefaults => {
    const project = (account: string) => ({
      defaultHarness: "codex" as const,
      accounts: { codex: account },
    });
    return {
      ...structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS),
      projects: { "/work/shop": project(shop), "/work/blog": project(blog) },
    } as MachineProviderDefaults;
  };
  for (const held of [false, true]) {
    localStorage.clear();
    const shop = await pane({
      initial: { ...initial, settings: { crossAdvisor: advisorOn("codex", "elsewhere") } },
    });
    if (held) shop.shown().gate.hold();
    await act(async () => answer.home(projects("work", "personal")));
    expect(shop.shown().gate.read().kind).toBe("ready");
    expect(advisorOf(shop.shown())?.providerAccountId).toBe("work");
    expect(draftTarget("chat")?.settings).not.toHaveProperty("crossAdvisor");
    await shop.close();
    const blog = await pane({ hostPath: "/work/blog" });
    await act(async () => answer.home(projects("work", "personal")));
    expect(advisorOf(blog.shown())?.providerAccountId).toBe("personal");
    await blog.close();
  }
});

it("keeps the tab's helpers for a send to a Host without defaults", async () => {
  const work = advisorOn("codex", "work");
  const { shown } = await pane({
    capabilities: [],
    initial: { ...initial, settings: { crossAdvisor: work } },
  });
  shown().gate.hold();
  expect(shown().gate.read()).toMatchObject({
    kind: "ready",
    configuration: { settings: { crossAdvisor: work } },
  });
});

const withAccounts = {
  ...catalog,
  accounts: {
    claude: ["default", "home-claude"].map((id) => ({ id, label: id })),
    codex: ["default", "work"].map((id) => ({ id, label: id })),
  },
} as HostModelCatalog;

it("leaves the advisor's account open when a Claude draft changes provider before it is known", async () => {
  saveDraftTarget(
    "chat",
    chosenAdvisor(advisorOn("claude"), { harness: "claude", model: "claude:default" }),
  );
  const first = await pane({ catalog: withAccounts, online: false });
  // What the pane does today: an unknown account reads as the default one.
  act(() =>
    first.shown().choose((current) => ({
      ...current,
      harness: "codex",
      model: "codex:chosen",
      settings: { ...current.settings, crossAdvisor: advisorOn("claude", "default") },
    })),
  );
  expect(first.shown().draft.kind).toBe("reading");
  expect(draftTarget("chat")).toMatchObject({
    settings: { crossAdvisor: advisorOn("claude") },
    helperAccountsOpen: true,
  });
  await first.close();
  // After an offline restart it takes the account its Claude chat would have had.
  const { shown } = await pane({ catalog: withAccounts });
  await arrive("home");
  expect(shown().gate.read().kind).toBe("ready");
  expect(advisorOf(shown())?.providerAccountId).toBe("home-claude");
  // Going on to another setting does not save that account as chosen.
  act(() => shown().choose((current) => ({ ...current, mode: "full-access" })));
  expect(draftTarget("chat")?.settings.crossAdvisor).toBe(advisorOn("claude"));
});

it("keeps the chosen account of a Claude chat for its advisor", async () => {
  saveDraftTarget(
    "chat",
    chosenAdvisor(advisorOn("claude"), {
      harness: "claude",
      model: "claude:default",
      account: "picked",
    }),
  );
  const { shown } = await pane({ catalog: withAccounts, online: false });
  act(() =>
    shown().choose((current) => ({
      ...current,
      harness: "codex",
      model: "codex:chosen",
      settings: { ...current.settings, crossAdvisor: advisorOn("claude", "picked") },
    })),
  );
  expect(draftTarget("chat")?.settings.crossAdvisor).toBe(advisorOn("claude", "picked"));
});

it("lets the owner settle or turn off an unclear helper account, also offline", async () => {
  for (const change of ["repick", "account", "off"]) {
    saveDraftTarget("chat", chosenAdvisor(advisorOn("codex"), { helperAccountsOpen: true }));
    const unclear = await pane({ catalog });
    await act(async () => answer.home(advised("null")));
    expect(unclear.shown().draft.kind).toBe("refused");
    await unclear.close();
    const { shown, close } = await pane({ catalog, online: false });
    if (change === "repick") repick(shown(), "crossAdvisor");
    else
      act(() =>
        shown().choose((current) => ({
          ...current,
          settings: {
            ...current.settings,
            crossAdvisor: change === "off" ? "null" : advisorOn("codex", "work"),
          },
        })),
      );
    expect(draftTarget("chat")?.settings.crossAdvisor).toBe(
      change === "off" ? "null" : advisorOn("codex", change === "account" ? "work" : "default"),
    );
    await close();
  }
});

it("sends the model shown at the send, and wakes the send when its account arrives", async () => {
  const { shown } = await pane();
  const { gate } = shown();
  gate.hold();
  const changed = gate.changed();
  await arrive("home");
  await changed;
  expect(gate.read()).toMatchObject({
    kind: "ready",
    configuration: { harness: "codex", model: "codex:chosen", providerAccountId: "home-codex" },
  });
});

it("keeps each window's own choice for its send", async () => {
  const one = await pane();
  const two = await pane({ machineId: "m2" });
  act(() => one.shown().choose((current) => ({ ...current, model: "codex:other" })));
  // Both windows ask the same machine; the last mount holds the pending answer.
  await arrive("home");
  act(() => two.shown().choose((current) => ({ ...current, model: "codex:chosen" })));
  expect(one.shown().gate.read().configuration.model).toBe("codex:other");
  expect(two.shown().gate.read().configuration.model).toBe("codex:chosen");
});

it("wakes a waiting send when the computer comes back or the pane closes", async () => {
  const { shown, render, close } = await pane({ online: false });
  const { gate } = shown();
  expect(readMachineProviderDefaults).not.toHaveBeenCalled();
  const back = gate.changed();
  await render({ online: true });
  await back;
  expect(gate.online()).toBe(true);
  const closed = gate.changed();
  await close();
  await closed;
});

it("drops the target once the Host has the chat, and keeps an unchanged draft's identity", async () => {
  saveDraftTarget("chat", { ...initial, chosen: "model", account: null });
  const { drafts, render } = await pane();
  await render({});
  expect(drafts()).toBe(1);
  await render({ sessionId: "host-chat" });
  expect(draftTarget("chat")).toBeUndefined();
});
