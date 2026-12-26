// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listOtherComputers } from "../../../account";
import { copyText } from "../../../../platform/tauri/clipboard";
import { connectMachine } from "../../model/connections";
import { encodeConnectScheme } from "../../model/connectScheme";
import type { MachineCandidate } from "../../model/machineCandidates";
import type { RemoteMachine } from "../../model/protocol";
import { UnifiedConnectModal } from "./UnifiedConnectModal";
import { useAddDeviceDraft, type AddDeviceDraft } from "./useAddDeviceDraft";

const { remoteRequest } = vi.hoisted(() => ({ remoteRequest: vi.fn() }));
const account = vi.hoisted(() => ({
  state: { phase: "signed-out" } as { phase: string; deviceId?: string },
  request: (async () => undefined) as (...args: unknown[]) => Promise<unknown>,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));
vi.mock("../../../../platform/tauri/clipboard", () => ({ copyText: vi.fn(async () => undefined) }));
vi.mock("../../model/connections", () => ({
  remoteRequest,
  refreshRemoteMachines: vi.fn(),
  connectMachine: vi.fn(),
}));
vi.mock("../../model/remoteHealth", () => ({ notifyRemoteRecovered: vi.fn() }));
vi.mock("../../../account", () => ({
  watchPairingView: () => () => undefined,
  useAccountState: () => account.state,
  useAccount: () => ({ signIn: async () => undefined }),
  isSignedIn: (state: { phase: string }) => state.phase === "signed-in",
  listOtherComputers: vi.fn(async () => []),
  accountApi: () => ({}),
  accountDeviceInfo: async () => ({ name: "Laptop" }),
  reportAccountFailure: async () => undefined,
  requestDesktopPair: (...args: unknown[]) => account.request(...args),
}));

const local: RemoteMachine = {
  id: "local",
  name: "This computer (local sync)",
  environmentId: "env-local",
  endpoint: "http://127.0.0.1:3776",
  localHost: true,
};
const studio = { id: "m2", name: "Studio", environmentId: "env-1" } as RemoteMachine;
const link = encodeConnectScheme({
  v: 1,
  name: "Studio",
  environmentId: "env-1",
  ticket: "t".repeat(43),
  // Behind this computer's clock: the other computer decides, not this one.
  expiresAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  routes: [{ url: "https://studio.trycloudflare.com", kind: "tunnel" }],
});

let container: HTMLDivElement;
let root: Root;
let draft: AddDeviceDraft;
let candidates: MachineCandidate[];
let pair: () => Promise<RemoteMachine>;
const onAddSsh = vi.fn();
const onAdded = vi.fn();

/** The page: it keeps the draft while the dialog is closed. */
function Page({ open }: { open: boolean }) {
  draft = useAddDeviceDraft();
  return open
    ? createElement(UnifiedConnectModal, {
        machines: [local],
        draft,
        onClose: () => undefined,
        onAddSsh,
        onAdded,
      })
    : null;
}
const show = (open: boolean) => act(async () => root.render(createElement(Page, { open })));
const text = () => document.body.textContent ?? "";
const button = (label: string) =>
  [...document.body.querySelectorAll("button")].find((entry) => entry.textContent === label)!;
const press = (label: string) => act(async () => button(label).click());
const field = (label: string) =>
  document.body.querySelector<HTMLInputElement>(
    `#${CSS.escape(
      [...document.body.querySelectorAll("label")].find((entry) => entry.textContent === label)!
        .htmlFor,
    )}`,
  )!;
const type = (label: string, value: string) =>
  act(async () => {
    const input = field(label);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const ENTRY = "Connect link or address";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.clearAllMocks();
  candidates = [];
  pair = async () => studio;
  account.state = { phase: "signed-out" };
  vi.mocked(listOtherComputers).mockResolvedValue([]);
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "discover_machine_candidates") return candidates;
    if (command === "remote_pair_connect") return pair();
    throw new Error(`unknown command ${command}`);
  });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("keeps typed input while closed and reopens with a failed SSH address and its reason", async () => {
  await show(true);
  await type(ENTRY, "me@studio.local:2222");
  await show(false);
  await show(true);
  expect(field(ENTRY).value).toBe("me@studio.local:2222");
  await press("Connect");
  const plan = { target: "me@studio.local", port: 2222, name: "", alternate: null };
  expect(onAddSsh).toHaveBeenCalledExactlyOnceWith(plan);

  await show(false);
  await act(async () =>
    draft.failSsh(plan, "ssh: connect to host studio.local port 2222: Connection refused"),
  );
  await show(true);
  expect(field(ENTRY).value).toBe("me@studio.local:2222");
  expect(text()).toContain("studio.local does not accept SSH connections.");

  await type(ENTRY, "me@studio.local");
  expect(text()).not.toContain("does not accept SSH connections");
  await act(async () => draft.failSsh(plan, ""));
  expect(field(ENTRY).value).toBe("me@studio.local:2222");
});

it("connects a pasted link once, under this computer's name, and clears it", async () => {
  await show(true);
  await type(ENTRY, link);
  await press("Connect");
  expect(invoke).toHaveBeenCalledWith(
    "remote_pair_connect",
    expect.objectContaining({ environmentId: "env-1", deviceName: "Laptop" }),
  );
  expect(onAdded).toHaveBeenCalledExactlyOnceWith(studio);
  expect(draft.values.entry).toBe("");
});

it("keeps the link and says what to do when it was already used", async () => {
  pair = async () => {
    throw "This pairing code has expired or was already used.";
  };
  await show(true);
  await type(ENTRY, link);
  await press("Connect");
  expect(text()).toContain("This link has expired or was already used. Copy a new one on Studio.");
  expect(field(ENTRY).value).toBe(link);
  expect(onAdded).not.toHaveBeenCalled();
});

it("tells apart a broken link, a phone code, a Host URL and an unusable address", async () => {
  await show(true);
  const connect = async (value: string) => {
    await type(ENTRY, value);
    await press("Connect");
  };
  await connect(link.slice(0, 60));
  expect(text()).toContain("This link is not complete.");
  await connect('{"kind":"bycoda.mobile-pairing","version":1}');
  expect(text()).toContain("This is a phone pairing code.");
  await connect("my computer");
  expect(text()).toContain("Enter a connect link or an address");
  await connect("https://studio.example.com");
  expect(field("bycoda URL").value).toBe("https://studio.example.com");
  expect(onAddSsh).not.toHaveBeenCalled();

  vi.mocked(connectMachine).mockRejectedValueOnce(new Error("401"));
  await type("Device token", "secret-token");
  await act(async () => field("bycoda URL").form!.requestSubmit());
  expect(connectMachine).toHaveBeenCalledWith("", "https://studio.example.com", "secret-token");
  expect(text()).toContain("Could not connect. Check the URL and the token, then try again.");
  expect(field("Device token").value).toBe("secret-token");
});

it("asks a signed-in computer through the account when Add is pressed", async () => {
  account.state = { phase: "signed-in", deviceId: "me-1" };
  vi.mocked(listOtherComputers).mockResolvedValue([
    {
      deviceId: "dev-1",
      name: "Studio",
      platform: "macos",
      environmentId: "env-1",
      routes: [],
      lastSeenAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ] as never);
  let finish!: (value: unknown) => void;
  account.request = async () => ({
    code: "482913",
    expiresAt: "",
    outcome: new Promise((resolve) => (finish = resolve)),
    cancel: vi.fn(),
  });
  await show(true);
  await press("Add");
  expect(text()).toContain("On Studio, choose Allow if it shows this code:482913");
  await act(async () => finish({ state: "denied" }));
  expect(text()).toContain("The request was denied on Studio.");
  expect(button("Try again")).toBeDefined();
  expect(onAddSsh).not.toHaveBeenCalled();
});

it("asks the user name for a Tailscale computer nothing here knows over SSH", async () => {
  candidates = [
    {
      key: "ts:studio",
      name: "studio",
      sources: ["tailscale"],
      routes: [{ address: "100.64.0.5", kind: "tailscale" }],
      online: true,
      alreadyAdded: false,
    },
  ];
  await show(true);
  await press("Add");
  await type("User name on studio", "me");
  await press("Connect");
  expect(onAddSsh).toHaveBeenCalledExactlyOnceWith({
    target: "me@100.64.0.5",
    alternate: null,
    name: "studio",
  });
});

it("asks a computer that answers on this network directly, without an account", async () => {
  candidates = [
    {
      key: "env-1",
      name: "Studio",
      sources: ["lan"],
      routes: [{ address: "192.168.1.22", kind: "lan" }],
      directRoutes: [{ url: "https://192.168.1.22:3778", kind: "lan" }],
      environmentId: "env-1",
      online: true,
      alreadyAdded: false,
    },
  ];
  const value = "A".repeat(43);
  const native = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command !== "remote_nearby_call") return native(command, args);
    const { action } = args as { action: string };
    const started = { id: value, nonce: value, environmentId: "env-1", caPin: `sha256/${value}=` };
    return {
      status: 200,
      body: { result: action === "start" ? started : { state: "pending" } },
    };
  });
  await show(true);
  await press("Add");
  await vi.waitFor(() =>
    expect(text()).toMatch(/On Studio, choose Allow if it shows this code:\d{6}/),
  );
  expect(text()).not.toContain("Sign in to add this computer.");
});

it("asks for a link copied on a computer it cannot reach on its own", async () => {
  candidates = [
    {
      key: "ts:studio",
      name: "Studio",
      sources: ["tailscale"],
      routes: [{ address: "100.64.0.5", kind: "tailscale" }],
      sshReachable: false,
      online: true,
      alreadyAdded: false,
    },
  ];
  await show(true);
  await press("Add");
  expect(text()).toContain("bycoda did not answer on Studio.");
  expect(document.activeElement).toBe(field(ENTRY));
  expect(button("Add")).toBeUndefined();
  await press("Back");
  expect(button("Add")).toBeDefined();
});

it("copies this computer's link, and names the switch when others cannot reach it", async () => {
  const answers: Record<string, unknown> = {
    "environment.describe": { name: "Laptop" },
    "desktop.access.status": { enabled: false, state: "disabled" },
  };
  remoteRequest.mockImplementation(async (_id: string, method: string) => {
    if (!(method in answers)) throw new Error(`Unsupported host method: ${method}`);
    return answers[method];
  });
  await show(true);
  const tab = [...document.body.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (entry) => entry.textContent === "Share this computer",
  )!;
  await act(async () => tab.click());
  await press("Copy link");
  await vi.waitFor(() => expect(text()).toContain("turn on Allow my computers to connect"));
  expect(copyText).not.toHaveBeenCalled();

  answers["desktop.access.status"] = {
    enabled: true,
    state: "ready",
    caPin: `sha256/${"A".repeat(43)}=`,
    lan: { address: "192.168.1.10", port: 3778, endpoint: "https://192.168.1.10:3778" },
  };
  answers["mobile.pairing.create"] = {
    pairingId: "p1",
    environmentId: "env-local",
    ticket: "t".repeat(43),
    expiresAt: new Date(Date.now() + 120_000).toISOString(),
  };
  await press("Copy link");
  await vi.waitFor(() =>
    expect(copyText).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^bycoda:\/\/connect\/v1\//),
    ),
  );
  expect(text()).toContain("Works once, until");
  await press("Cancel link");
  expect(remoteRequest).toHaveBeenLastCalledWith("local", "mobile.pairing.cancel", {
    pairingId: "p1",
  });
  expect(text()).not.toContain("Works once");
});
