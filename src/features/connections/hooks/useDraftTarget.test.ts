// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  EMPTY_MACHINE_PROVIDER_DEFAULTS,
  HOST_PROVIDER_DEFAULTS,
  type MachineProviderDefaults,
} from "../../../shared/model/host-contracts/provider-defaults";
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
      configuration: {
        settings: { crossSubagents: "auto", ...(arrived ? { crossAdvisor: "null" } : {}) },
      },
    });
    expect(draftTarget("chat")).not.toHaveProperty("helpersOpen");
  },
);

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
