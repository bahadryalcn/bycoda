// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listOtherComputers } from "../../account";
import { DiscoveredMachines, MatchingMachines } from "./DiscoveredMachines";
import { useDiscoveredMachines } from "./useDiscoveredMachines";
import type { MachineCandidate } from "../model/machineCandidates";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));
const account = vi.hoisted(() => ({
  state: { phase: "signed-out" } as { phase: string; deviceId?: string },
}));
vi.mock("../../account", () => ({
  useAccountState: () => account.state,
  useAccount: () => ({ signIn: async () => undefined }),
  isSignedIn: (state: { phase: string }) => state.phase === "signed-in",
  listOtherComputers: vi.fn(async () => []),
}));

let container: HTMLDivElement;
let root: Root;
const native: MachineCandidate = {
  key: "ssh:box",
  name: "box",
  sources: ["ssh-config"],
  routes: [{ address: "box", kind: "name" }],
  sshUser: "me",
  alreadyAdded: false,
};
const old: MachineCandidate = {
  ...native,
  key: "known:10.0.0.9",
  name: "old-server",
  sources: ["known-hosts"],
  routes: [{ address: "10.0.0.9", kind: "lan" }],
};
const studio = {
  deviceId: "dev-1",
  name: "Studio",
  platform: "windows",
  environmentId: "env-1",
  routes: [],
  lastSeenAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};
const onAdd = vi.fn();

function List({ query }: { query: string }) {
  const discovery = useDiscoveredMachines([], true);
  return createElement(
    "div",
    null,
    createElement(DiscoveredMachines, { discovery, busy: false, onAdd }),
    createElement(MatchingMachines, { machines: discovery.machines, query, busy: false, onAdd }),
  );
}

async function render(candidates: MachineCandidate[] | "missing", query = "") {
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "discover_machine_candidates" && candidates !== "missing") return candidates;
    throw new Error("unknown command");
  });
  await act(async () => root.render(createElement(List, { query })));
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  onAdd.mockClear();
  account.state = { phase: "signed-out" };
  vi.mocked(listOtherComputers).mockResolvedValue([]);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const addButtons = () =>
  [...container.querySelectorAll("button")].filter((entry) => entry.textContent === "Add");

it("gives every found computer one Add, whatever it can be reached by", async () => {
  account.state = { phase: "signed-in", deviceId: "me-1" };
  vi.mocked(listOtherComputers).mockResolvedValue([studio] as never);
  const caPin = `sha256/${"A".repeat(43)}=`;
  await render([
    native,
    {
      key: "env-1",
      name: "Studio",
      online: true,
      sources: ["lan", "ssh-config"],
      routes: [{ address: "192.168.1.22", kind: "lan" }],
      directRoutes: [{ url: "https://192.168.1.22:3778", kind: "lan", caPin }],
      environmentId: "env-1",
      alreadyAdded: false,
    },
  ]);
  const rows = [...container.querySelectorAll("li")].map((row) => row.textContent);
  expect(rows).toEqual(["StudioYour accountAdd", "boxSSH configAdd"]);
  await act(async () => addButtons()[0]!.click());
  expect(onAdd).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ name: "Studio", accountPair: { deviceId: "dev-1", online: true } }),
  );
});

it("shows the sign-in prompt and an empty state when nothing is found or the command is missing", async () => {
  await render("missing");
  expect(container.textContent).toContain("Sign in to also find computers on your account.");
  expect(container.textContent).toContain("No other computers found");
  expect(addButtons()).toHaveLength(0);
});

it("hides computers that are already added and phones, which have their own tab", async () => {
  await render([
    { ...native, alreadyAdded: true },
    { ...native, key: "ts:phone", name: "My phone", sources: ["tailscale"], group: "mobile" },
  ]);
  expect(addButtons()).toHaveLength(0);
});

it("keeps confirmed native candidates through failed refreshes and skips overlapping ticks", async () => {
  vi.useFakeTimers();
  await render([native]);
  let rejectRefresh!: (reason: Error) => void;
  const read = vi.mocked(invoke);
  read.mockClear().mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectRefresh = reject;
      }),
  );
  const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  await advance(30_000);
  expect(read).toHaveBeenCalledExactlyOnceWith("discover_machine_candidates");
  await act(async () => rejectRefresh(new Error("Discovery temporarily unavailable")));
  expect(container.textContent).toContain("SSH config");
  read.mockResolvedValueOnce([]);
  await advance(10_000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(container.textContent).not.toContain("SSH config");
});

it("keeps computers that did not answer in a closed section until it is opened", async () => {
  await render([native, { ...native, key: "ssh:off", name: "asleep", online: false }]);
  // Same address, so give the second one its own.
  await act(async () => root.render(null));
  await render([
    native,
    {
      ...native,
      key: "ssh:off",
      name: "asleep",
      routes: [{ address: "asleep", kind: "name" }],
      online: false,
    },
  ]);
  expect(container.textContent).not.toContain("asleep");
  const toggle = [...container.querySelectorAll("button")].find((entry) =>
    entry.textContent?.includes("Not reachable now"),
  )!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await act(async () => toggle.click());
  expect(container.textContent).toContain("asleep");
});

it("leaves old SSH hosts out of the list until their name or address is typed", async () => {
  await render([native, old]);
  expect(container.textContent).not.toContain("old-server");
  await render([native, old], "OLD-");
  expect(container.textContent).toContain("old-server");
  await render([native, old], "root@10.0.0");
  expect(container.textContent).toContain("old-server");
  // A computer the list already shows is not repeated.
  await render([native, old], "box");
  expect(addButtons()).toHaveLength(1);
});
