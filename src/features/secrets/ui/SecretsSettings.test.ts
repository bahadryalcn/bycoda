// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SecretsSettings } from "./SecretsSettings";
import type { SecretsClient } from "../model/secretsClient";
import { LOADING_DELAY_MS } from "../../../shared/hooks/useDelayedVisible";
import { pathKey } from "../../../shared/lib/paths";
import { NOTHING_LOCKED, type LockSnapshot } from "../../group-lock/model/lockState";
import {
  INITIAL_CONNECTION,
  isPairingRefused,
  reduceConnection,
} from "../../connections/model/remoteConnection";

const mocks = vi.hoisted(() => ({
  machines: [] as Record<string, unknown>[],
  loading: false,
  error: undefined as string | undefined,
  /** The chosen machine when it is not connected; then nothing is selected. */
  entry: undefined as Record<string, unknown> | undefined,
  missing: false,
  lock: {
    lockedGroupIds: new Set<string>(),
    lockedProjectKeys: new Set<string>(),
  } as LockSnapshot,
  select: vi.fn(),
  refresh: vi.fn(),
  client: vi.fn(),
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke, isTauri: () => false }));
vi.mock("../../group-lock/public/useGroupLock", () => ({
  useLockSnapshot: () => mocks.lock,
}));
vi.mock("../../group-lock/public/projectLock", () => ({
  getGroupLockView: () => ({ lock: mocks.lock }),
}));
vi.mock("../../connections/public/settingsHosts", async (importActual) => ({
  ...(await importActual<typeof import("../../connections/public/settingsHosts")>()),
  useSettingsHostScope: () => ({
    loading: mocks.loading,
    checking: false,
    local: mocks.machines.find((entry) => entry.localHost),
    entries: [],
    entry: mocks.entry,
    missing: mocks.missing,
    selected: mocks.entry || mocks.missing ? undefined : mocks.machines[0],
    error: mocks.error,
    options: [],
    value: "",
    select: mocks.select,
    retry: mocks.refresh,
  }),
  SettingsHostPicker: () => null,
}));
vi.mock("../model/secretsClient", () => ({ secretsClient: mocks.client }));

const machine = (id: string, localHost = true) => ({
  id,
  localHost,
  name: id,
  endpoint: localHost ? "http://127.0.0.1:47321" : "https://remote.invalid",
  environmentId: id,
});
const metadata = {
  secretRef: "synthetic-ref",
  name: "FIXTURE_TOKEN",
  projectId: "p",
  purpose: "Synthetic purpose",
  createdAt: 1,
  expiresAt: null,
  materialized: false,
};
const client = (): SecretsClient => ({
  list: vi.fn(async () => ({ secrets: [metadata] })),
  projects: vi.fn(async () => []),
  revoke: vi.fn(async () => ({ revoked: true as const })),
});
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.machines = [machine("local")];
  mocks.loading = false;
  mocks.error = undefined;
  mocks.entry = undefined;
  mocks.missing = false;
  mocks.lock = NOTHING_LOCKED;
  mocks.select.mockReset();
  mocks.refresh.mockReset();
  mocks.client.mockReset();
  mocks.invoke.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const render = async () => {
  await act(async () => root.render(createElement(SecretsSettings)));
};
const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent === text || node.getAttribute("aria-label") === text,
  )!;
const confirmRemove = () =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    .find((node) => node.textContent === "Remove")!
    .click();

it("updates only due expirations while open and after focus without reloading secrets", async () => {
  vi.useFakeTimers();
  const start = Date.now();
  const inventory = client();
  vi.mocked(inventory.list).mockResolvedValue({
    secrets: [
      metadata,
      ...[1000, 3000].map((delay) => ({
        ...metadata,
        secretRef: String(delay),
        name: String(delay),
        expiresAt: start + delay,
      })),
    ],
  });
  mocks.client.mockReturnValue(inventory);
  await render();
  expect(container.textContent?.match(/Expires /g)).toHaveLength(2);
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(container.textContent?.match(/Expired/g)).toHaveLength(1);
  expect(container.textContent?.match(/Expires /g)).toHaveLength(1);
  vi.setSystemTime(start + 4000);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(container.textContent?.match(/Expired/g)).toHaveLength(2);
  expect(inventory.list).toHaveBeenCalledTimes(1);
});

it("shows the Host failure reason once and retries host discovery when no Host is selected", async () => {
  mocks.machines = [];
  mocks.error = "Host rejected request [RPC_AUTHORIZATION]";
  mocks.client.mockReturnValue(client());
  await render();
  expect(mocks.client).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Could not load saved secrets.");
  await act(async () => button("Retry").click());
  expect(mocks.refresh).toHaveBeenCalledOnce();
});

it("shows loading while the first local Host inventory is being discovered", async () => {
  vi.useFakeTimers();
  mocks.machines = [];
  mocks.loading = true;
  await render();
  await act(async () => {
    vi.advanceTimersByTime(LOADING_DELAY_MS);
  });
  await vi.waitFor(() =>
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Loading…"),
  );
  expect(container.textContent).not.toContain("Could not load");
});

it("shows read errors instead of empty inventory and retries the same local Host", async () => {
  const api = client();
  vi.mocked(api.list).mockRejectedValueOnce(new Error("synthetic-private-read-error"));
  mocks.client.mockReturnValue(api);
  await render();
  expect(container.textContent).toContain("Could not load saved secrets.");
  expect(container.textContent).not.toContain("No saved secrets");
  expect(container.textContent).not.toContain("synthetic-private-read-error");
  await act(async () => button("Retry").click());
  expect(container.textContent).toContain("FIXTURE_TOKEN");
  expect(api.list).toHaveBeenCalledTimes(2);
});

it("preserves metadata on cancellation and reloads only after confirmed successful removal", async () => {
  const api = client();
  mocks.client.mockReturnValue(api);
  await render();
  await act(async () => button("Remove").click());
  await act(async () => button("Cancel").click());
  expect(api.revoke).not.toHaveBeenCalled();
  expect(container.textContent).toContain("FIXTURE_TOKEN");
  vi.mocked(api.list).mockResolvedValueOnce({ secrets: [] });
  await act(async () => button("Remove").click());
  await act(async () => confirmRemove());
  expect(api.revoke).toHaveBeenCalledOnce();
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain("No saved secrets");
});

it("clears the previous Host inventory and pending confirmation before another Host loads", async () => {
  const first = client();
  const next = client();
  vi.mocked(next.list).mockImplementation(() => new Promise(() => {}));
  mocks.client.mockImplementation((id: string) => (id === "first" ? first : next));
  mocks.machines = [machine("first")];
  await render();
  await act(async () => button("Remove").click());
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  mocks.machines = [machine("next")];
  await render();
  expect(container.textContent).not.toContain("FIXTURE_TOKEN");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(first.revoke).not.toHaveBeenCalled();
  expect(next.revoke).not.toHaveBeenCalled();
});

it("keeps failed revocations retryable without displaying sensitive RPC payloads", async () => {
  const api = client();
  vi.mocked(api.revoke).mockRejectedValueOnce(new Error("synthetic-private-error-payload"));
  mocks.client.mockReturnValue(api);
  await render();
  await act(async () => button("Remove").click());
  await act(async () => confirmRemove());
  expect(document.body.textContent).not.toContain("synthetic-private-error-payload");
  expect(document.body.textContent).toContain("Could not remove the secret.");
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(container.textContent).toContain("FIXTURE_TOKEN");
  expect(api.revoke).toHaveBeenCalledWith("synthetic-ref");
});

it("shows the removal failure only in the confirmation and clears it once cancelled", async () => {
  const api = client();
  vi.mocked(api.revoke).mockRejectedValueOnce(new Error("synthetic-private-error-payload"));
  mocks.client.mockReturnValue(api);
  await render();
  await act(async () => button("Remove").click());
  await act(async () => confirmRemove());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Could not remove the secret.",
  );
  expect(container.textContent).not.toContain("Could not remove the secret.");
  await act(async () => button("Cancel").click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.body.textContent).not.toContain("Could not remove the secret.");
  expect(container.textContent).toContain("FIXTURE_TOKEN");
});

const refusal = () =>
  new Error(
    "Host rejected request [RPC_AUTHORIZATION] (secrets.owner.list) synthetic-private-read-error",
  );

it("shows localized access guidance for another machine's authorization refusal, never raw codes or payloads", async () => {
  const api = client();
  vi.mocked(api.list).mockRejectedValueOnce(refusal());
  mocks.client.mockReturnValue(api);
  mocks.machines = [machine("remote", false)];
  await render();
  expect(container.textContent).toContain("Could not load saved secrets.");
  expect(container.textContent).toContain(
    "The other computer no longer accepts this pairing. Add it again in Settings → Devices & sharing.",
  );
  expect(container.textContent).not.toContain("RPC_AUTHORIZATION");
  expect(container.textContent).not.toContain("synthetic-private-read-error");
  expect(container.textContent).not.toContain("Reconnect");
  expect(button("Retry")).toBeDefined();
});

it("shows localized proof advice for proof-invalid and proof-required refusals, and falls back for unknown refusals", async () => {
  const api = client();
  mocks.client.mockReturnValue(api);
  mocks.machines = [machine("remote", false)];

  // Invalid proof gives clock/re-pair guidance without showing the raw code or payload.
  vi.mocked(api.list).mockRejectedValueOnce(
    new Error(
      "Host rejected request [RPC_PROOF_INVALID] (secrets.owner.list) synthetic-proof-payload",
    ),
  );
  await render();
  expect(container.textContent).toContain("Could not load saved secrets.");
  expect(container.textContent).toContain(
    "This computer’s device proof was not accepted. Check this computer’s clock, or pair it again.",
  );
  expect(container.textContent).not.toContain("RPC_PROOF_INVALID");
  expect(container.textContent).not.toContain("synthetic-proof-payload");

  // Proof-required takes precedence over broad authorization when both markers appear.
  vi.mocked(api.list).mockRejectedValueOnce(
    new Error(
      "Host rejected request [RPC_AUTHORIZATION] [RPC_PROOF_REQUIRED] (secrets.owner.list) synthetic-tunnel-payload",
    ),
  );
  await act(async () => button("Retry").click());
  expect(container.textContent).toContain(
    "Re-pair this computer over a private connection (SSH, local network or Tailscale).",
  );
  expect(container.textContent).not.toContain("RPC_PROOF_REQUIRED");
  expect(container.textContent).not.toContain("RPC_AUTHORIZATION");
  expect(container.textContent).not.toContain("synthetic-tunnel-payload");

  // Unknown refusals fall back to the generic failure message without leaking codes or payloads.
  vi.mocked(api.list).mockRejectedValueOnce(
    new Error(
      "Host rejected request [RPC_UNKNOWN_REASON] (secrets.owner.list) synthetic-unknown-payload",
    ),
  );
  await act(async () => button("Retry").click());
  expect(container.textContent).toContain("Could not load saved secrets.");
  expect(container.textContent).not.toContain("RPC_UNKNOWN_REASON");
  expect(container.textContent).not.toContain("synthetic-unknown-payload");
});

it("transitions remote connection state to identity-mismatch on authorization refusal, leaving invalid proof connected", () => {
  const connected = reduceConnection(INITIAL_CONNECTION, { type: "ok", at: 1 });
  const revoked = reduceConnection(connected, { type: "failure", error: refusal(), at: 2 });
  expect(revoked.status).toBe("identity-mismatch");
  expect(isPairingRefused(revoked)).toBe(true);

  const proofRequired = reduceConnection(connected, {
    type: "failure",
    error: new Error(
      "Host rejected request [RPC_AUTHORIZATION] [RPC_PROOF_REQUIRED] (secrets.owner.list)",
    ),
    at: 3,
  });
  expect(proofRequired.status).toBe("identity-mismatch");
  expect(isPairingRefused(proofRequired)).toBe(true);

  const proofInvalid = reduceConnection(connected, {
    type: "failure",
    error: new Error("Host rejected request [RPC_PROOF_INVALID] (secrets.owner.list)"),
    at: 4,
  });
  expect(proofInvalid.status).toBe("connected");
});

it("offers Reconnect when this computer's Host revoked its link, and pairs only when asked", async () => {
  const api = client();
  vi.mocked(api.list).mockRejectedValueOnce(refusal());
  mocks.client.mockReturnValue(api);
  mocks.invoke.mockResolvedValue({ ...machine("local"), environmentId: "local" });
  await render();
  expect(container.textContent).toContain("This computer’s access to bycoda was revoked.");
  expect(container.textContent).not.toContain("synthetic-private-read-error");
  expect(mocks.invoke).not.toHaveBeenCalled();
  await act(async () => button("Reconnect").click());
  expect(mocks.invoke).toHaveBeenCalledWith("local_host_reconnect", { machineId: "local" });
  expect(mocks.refresh).toHaveBeenCalledOnce();
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain("FIXTURE_TOKEN");
});

it("keeps the revoked notice and shows the reason when Reconnect fails", async () => {
  const api = client();
  vi.mocked(api.list).mockRejectedValue(refusal());
  mocks.client.mockReturnValue(api);
  mocks.invoke.mockRejectedValue(new Error("The local Host is not installed on this computer"));
  await render();
  await act(async () => button("Reconnect").click());
  expect(container.textContent).toContain("This computer’s access to bycoda was revoked.");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="Details"]')!.click(),
  );
  expect(document.body.textContent).toContain("The local Host is not installed on this computer");
  expect(api.list).toHaveBeenCalledOnce();
});

const unavailable = (status: string, isLocal = false) => ({
  id: "office",
  machine: machine("office", false),
  isLocal,
  name: "Office",
  status,
});

it("never reads secrets from a machine that is not connected", async () => {
  mocks.client.mockReturnValue(client());
  mocks.entry = unavailable("offline");
  await render();
  expect(mocks.client).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Could not load saved secrets. Office is offline.");
  expect(container.textContent).not.toContain("FIXTURE_TOKEN");
  await act(async () => button("Retry").click());
  expect(mocks.refresh).toHaveBeenCalledOnce();
});

it("tells the owner to pair a remote machine again from Connections, with no Reconnect", async () => {
  mocks.client.mockReturnValue(client());
  mocks.entry = unavailable("pair-again");
  await render();
  expect(mocks.client).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Pair it again from Settings → Devices & sharing");
  expect(container.textContent).not.toContain("Reconnect");
});

it("reports a removed machine and goes back to this computer only on request", async () => {
  mocks.client.mockReturnValue(client());
  mocks.missing = true;
  await render();
  expect(mocks.client).not.toHaveBeenCalled();
  expect(container.textContent).toContain("This computer is no longer available.");
  expect(mocks.select).not.toHaveBeenCalled();
  await act(async () => button("Use this computer").click());
  expect(mocks.select).toHaveBeenCalledWith(undefined);
});

it("hides secrets for locked, hidden and unresolved projects while any group is locked", async () => {
  const api: SecretsClient = {
    list: vi.fn(async () => ({
      secrets: [
        {
          ...metadata,
          secretRef: "ref-locked",
          name: "ACME_PORTAL_STRIPE_KEY",
          projectId: "p-locked",
        },
        { ...metadata, secretRef: "ref-open", name: "OPEN_APP_API_KEY", projectId: "p-open" },
        { ...metadata, secretRef: "ref-unknown", name: "MYSTERY_TOKEN", projectId: "p-missing" },
      ],
    })),
    projects: vi.fn(async () => [
      { id: "p-locked", name: "acme-portal", cwd: "/work/acme-portal" },
      { id: "p-open", name: "open-app", cwd: "/work/open-app" },
    ]),
    revoke: vi.fn(async () => ({ revoked: true as const })),
  };
  mocks.client.mockReturnValue(api);
  mocks.lock = {
    lockedGroupIds: new Set(["clients"]),
    lockedProjectKeys: new Set([pathKey("/work/acme-portal")]),
  };
  await render();
  expect(container.textContent).toContain("open-app");
  expect(container.textContent).toContain("OPEN_APP_API_KEY");
  expect(container.textContent).not.toContain("acme-portal");
  expect(container.textContent).not.toContain("ACME_PORTAL_STRIPE_KEY");
  expect(container.textContent).not.toContain("MYSTERY_TOKEN");

  // Re-checks the lock before revoking if the project locks while confirmation is open.
  await act(async () => button("Remove").click());
  mocks.lock = {
    lockedGroupIds: new Set(["clients"]),
    lockedProjectKeys: new Set([pathKey("/work/acme-portal"), pathKey("/work/open-app")]),
  };
  await act(async () => confirmRemove());
  expect(api.revoke).not.toHaveBeenCalled();
});

it("says project details are missing instead of showing bare ids without a word", async () => {
  const api = client();
  vi.mocked(api.projects).mockRejectedValue(new Error("synthetic"));
  mocks.client.mockReturnValue(api);
  await render();
  expect(container.textContent).toContain("FIXTURE_TOKEN");
  expect(container.textContent).toContain(
    "Could not load project details. Projects are listed by ID.",
  );
});

it("names the other machine a secret is deleted from", async () => {
  mocks.machines = [machine("Office", false)];
  mocks.client.mockReturnValue(client());
  await render();
  await act(async () => button("Remove").click());
  const dialog = document.querySelector('[role="dialog"]')!.textContent;
  expect(dialog).toContain("is deleted from Office");
  expect(dialog).not.toContain("this device");
});

const manyProjects = () => {
  const projects = ["alpha", "bravo", "clinic", "delta"];
  const api: SecretsClient = {
    list: vi.fn(async () => ({
      secrets: projects.map((name, index) => ({
        ...metadata,
        secretRef: `ref-${name}`,
        name: `${name.toUpperCase()}_TOKEN`,
        projectId: name,
        purpose: `Purpose for ${name}`,
        createdAt: index + 1,
      })),
    })),
    projects: vi.fn(async () => projects.map((name) => ({ id: name, name, cwd: `/work/${name}` }))),
    revoke: vi.fn(async () => ({ revoked: true as const })),
  };
  mocks.client.mockReturnValue(api);
  return api;
};
const summaries = () => [...container.querySelectorAll<HTMLElement>("details > summary")];
const isOpen = (name: string) =>
  summaries()
    .find((node) => node.textContent?.includes(name))!
    .closest("details")!.open;

it("shows a compact date, the purpose as one muted line and an icon-only Remove", async () => {
  mocks.client.mockReturnValue(client());
  await render();
  const remove = button("Remove");
  expect(remove.textContent).toBe("");
  expect(remove.querySelector("svg")).not.toBeNull();
  expect(container.textContent).toContain("Synthetic purpose");
  // The date is visible and compact; the full "Saved …" wording is for assistive technology.
  const saved = container.querySelector(".sr-only")!;
  expect(saved.textContent).toMatch(/^Saved /);
  expect(saved.nextElementSibling?.textContent).not.toContain("Saved");
});

it("wraps a long purpose in full inside the label column instead of truncating it", async () => {
  const purpose =
    "Clinic production stack'lerini Dokploy'da kurmak için API anahtarı. http://100.106.53.9:3000 > Settings > Profile > API/CLI bölümünden oluşturup buraya yapıştır. Sohbete yazma.";
  const api = client();
  vi.mocked(api.list).mockResolvedValue({ secrets: [{ ...metadata, purpose }] });
  mocks.client.mockReturnValue(api);
  await render();
  const note = [...container.querySelectorAll<HTMLElement>("span")].find(
    (node) => node.children.length === 0 && node.textContent === purpose,
  )!;
  expect(note).toBeDefined();
  // The note sits in the row label column, so it can never run under the date and Remove button.
  expect(note.closest(".settings-row-label")).not.toBeNull();
  expect(note.closest(".settings-row-control")).toBeNull();
  // Truncation (`white-space: nowrap`) would clip the sentence; wrapping keeps all of it readable.
  expect(note.hasAttribute("data-truncate")).toBe(false);
});

it("filters by project or secret, opens matches, and clears back to the full list", async () => {
  manyProjects();
  await render();
  expect(summaries()).toHaveLength(4);
  const search = () => container.querySelector<HTMLInputElement>('input[type="text"], input')!;
  const type = async (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        search(),
        value,
      );
      search().dispatchEvent(new Event("input", { bubbles: true }));
    });
  await type("clinic");
  expect(summaries().map((node) => node.textContent)).toEqual([expect.stringContaining("clinic")]);
  expect(isOpen("clinic")).toBe(true);
  expect(container.textContent).not.toContain("ALPHA_TOKEN");
  await type("bravo_token");
  expect(summaries()).toHaveLength(1);
  expect(isOpen("bravo")).toBe(true);
  await type("zzz");
  expect(summaries()).toHaveLength(0);
  expect(container.textContent).toContain("No results");
  await act(async () => button("Clear search").click());
  expect(summaries()).toHaveLength(4);
});

it("starts many projects collapsed and expands or collapses them all from one toggle", async () => {
  manyProjects();
  await render();
  expect(["alpha", "bravo", "clinic", "delta"].map(isOpen)).toEqual([false, false, false, false]);
  await act(async () => button("Expand all").click());
  expect(["alpha", "bravo", "clinic", "delta"].map(isOpen)).toEqual([true, true, true, true]);
  await act(async () => button("Collapse all").click());
  expect(["alpha", "bravo", "clinic", "delta"].map(isOpen)).toEqual([false, false, false, false]);
});

it("keeps few projects open and offers no collapse-all toggle", async () => {
  mocks.client.mockReturnValue(client());
  await render();
  expect(isOpen("p")).toBe(true);
  expect(container.textContent).not.toContain("Collapse all");
  expect(container.textContent).not.toContain("Expand all");
});
