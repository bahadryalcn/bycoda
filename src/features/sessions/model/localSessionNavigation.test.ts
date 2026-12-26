// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HostSession, RemoteMachine } from "../../connections/model/protocol";
import { saveHostSessionBinding } from "../../connections/model/sessionExecutionBinding";
import type { Session } from "./session";
import type { LocalSessionLocator } from "./localSessionReference";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  remoteRequest: vi.fn(),
  remoteMachineFor: vi.fn(),
  locked: false,
  lockedPath: undefined as string | undefined,
  privacy: { lock: {} } as { lock: object },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke, isTauri: () => false }));
vi.mock("../../connections/model/connections", () => ({
  remoteRequest: mocks.remoteRequest,
  remoteMachineFor: mocks.remoteMachineFor,
}));
vi.mock("../../group-lock/model/groupLock", () => ({
  getGroupLockView: () => mocks.privacy,
}));
vi.mock("../../group-lock/model/lockState", () => ({
  isProjectLockedIn: (_lock: object, cwd: string) => mocks.locked || cwd === mocks.lockedPath,
}));
import { localReferenceForSession, resolveLocalSessionReference } from "./localSessionNavigation";

const native: LocalSessionLocator = {
  kind: "native",
  sourceStoreId: "store",
  sourceProfileId: "profile",
  sessionId: "same-id",
};
const host: LocalSessionLocator = {
  kind: "host",
  environmentId: "local-origin",
  sessionId: "same-id",
};
const machine = {
  id: "local-machine",
  name: "This computer (local sync)",
  endpoint: "http://127.0.0.1:52111",
  environmentId: "local-origin",
  localHost: true,
} as RemoteMachine;
const project = { id: "project", name: "Project", cwd: "/project" };
const snapshot = {
  session: { id: "same-id", title: "Current title", blocks: [] },
  projectId: "project",
  revision: 7,
  status: "idle",
  archived: true,
} as HostSession;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.locked = false;
  mocks.lockedPath = undefined;
  mocks.privacy = { lock: {} };
  mocks.remoteMachineFor.mockResolvedValue(undefined);
  mocks.invoke.mockResolvedValue(machine);
  mocks.remoteRequest.mockImplementation(async (_machine, method) =>
    method === "projects.list" ? [project] : snapshot,
  );
});

describe("local session owner resolution", () => {
  it("refuses a paired computer's session whose remote project is locked here", async () => {
    const paired = {
      ...machine,
      localHost: false,
      name: "Paired",
      environmentId: "paired-env",
      endpoint: "https://paired.test",
    };
    const locator = { kind: "host" as const, environmentId: "paired-env", sessionId: "same-id" };
    mocks.remoteMachineFor.mockResolvedValue(paired);
    mocks.remoteRequest.mockImplementation(async (_machine, method) =>
      method === "environment.describe"
        ? { environmentId: "paired-env", capabilities: ["sessions.references.v1"] }
        : method === "projects.list"
          ? [project]
          : snapshot,
    );
    await expect(resolveLocalSessionReference({ locator })).resolves.toMatchObject({
      title: "Current title",
    });
    mocks.lockedPath = "remote://paired-env/project";
    await expect(resolveLocalSessionReference({ locator })).rejects.toThrow("unavailable");
  });

  it("retains a temporary Host resolution failure for the mounted session reader", async () => {
    const failure = new Error("Host is stopping.");
    mocks.remoteRequest.mockRejectedValue(failure);
    await expect(
      resolveLocalSessionReference({ locator: host }, { preserveTransientFailure: true }),
    ).rejects.toBe(failure);
    await expect(resolveLocalSessionReference({ locator: host })).rejects.toThrow("unavailable");
  });

  it("opens an exact paired Host only after checking its live reference capability", async () => {
    const paired = {
      ...machine,
      id: "paired",
      localHost: false,
      environmentId: "paired-env",
      endpoint: "https://paired.test",
    };
    const locator = { kind: "host" as const, environmentId: "paired-env", sessionId: "same-id" };
    mocks.remoteMachineFor.mockResolvedValue(paired);
    mocks.remoteRequest.mockImplementation(async (_machine, method) =>
      method === "environment.describe"
        ? { environmentId: "paired-env", capabilities: ["sessions.references.v1"] }
        : method === "projects.list"
          ? [project]
          : snapshot,
    );
    expect((await resolveLocalSessionReference({ locator })).host?.machine.id).toBe("paired");
    expect(mocks.remoteRequest).toHaveBeenCalledWith(
      "paired",
      "sessions.get",
      {
        sessionId: "same-id",
        preview: true,
        summary: true,
        reference: locator,
      },
      false,
      true,
      "paired-env",
    );
    mocks.remoteRequest.mockClear();
    mocks.remoteRequest.mockResolvedValue({ environmentId: "paired-env", capabilities: [] });
    await expect(resolveLocalSessionReference({ locator })).rejects.toThrow("unavailable");
    expect(mocks.remoteRequest).toHaveBeenCalledTimes(1);
  });

  it("resolves a foreign Native origin only through one paired Host's exact reference guard", async () => {
    const paired = { ...machine, id: "paired", environmentId: "paired-env" };
    mocks.invoke.mockImplementation(async (command) =>
      command === "remote_machines" ? [paired] : machine,
    );
    mocks.remoteRequest.mockImplementation(async (_machine, method) =>
      method === "environment.describe"
        ? { environmentId: "paired-env", capabilities: ["sessions.references.v1"] }
        : method === "projects.list"
          ? [project]
          : snapshot,
    );
    const target = await resolveLocalSessionReference({ locator: native });
    expect(target.locator).toEqual({
      kind: "host",
      environmentId: "paired-env",
      sessionId: "same-id",
    });
    expect(mocks.remoteRequest).toHaveBeenCalledWith(
      "paired",
      "sessions.get",
      {
        sessionId: "same-id",
        preview: true,
        summary: true,
        reference: native,
      },
      false,
      true,
      "paired-env",
    );
    mocks.invoke.mockResolvedValue([paired, { ...paired, id: "duplicate" }]);
    await expect(resolveLocalSessionReference({ locator: native })).rejects.toThrow("unavailable");
  });
  it("opens an old Native link on this computer's Host first, with the exact reference guard", async () => {
    mocks.invoke.mockImplementation(async (command) =>
      command === "remote_machines" ? [] : machine,
    );
    mocks.remoteRequest.mockImplementation(async (_machine, method) =>
      method === "environment.describe"
        ? { environmentId: "local-origin", capabilities: ["sessions.references.v1"] }
        : method === "projects.list"
          ? [project]
          : snapshot,
    );
    const target = await resolveLocalSessionReference({ locator: native });
    expect(target.locator).toEqual({
      kind: "host",
      environmentId: "local-origin",
      sessionId: "same-id",
    });
    expect(mocks.remoteRequest).toHaveBeenCalledWith(
      "local-machine",
      "sessions.get",
      { sessionId: "same-id", preview: true, summary: true, reference: native },
      false,
      true,
      "local-origin",
    );
    expect(mocks.invoke).not.toHaveBeenCalledWith("remote_machines");
  });
  it("asks the paired Hosts when this computer's Host refuses the Native link", async () => {
    const paired = { ...machine, id: "paired", environmentId: "paired-env", localHost: false };
    mocks.invoke.mockImplementation(async (command) =>
      command === "remote_machines" ? [paired] : machine,
    );
    mocks.remoteRequest.mockImplementation(async (id, method) => {
      if (method === "environment.describe")
        return {
          environmentId: id === paired.id ? "paired-env" : "local-origin",
          capabilities: ["sessions.references.v1"],
        };
      if (id === machine.id && method === "sessions.get") throw new Error("Reference unavailable");
      return method === "projects.list" ? [project] : snapshot;
    });
    const target = await resolveLocalSessionReference({ locator: native });
    expect(target.locator).toMatchObject({ environmentId: "paired-env" });
  });
  it("rejects a foreign Native origin without reading the same session id unguarded", async () => {
    await expect(resolveLocalSessionReference({ locator: native })).rejects.toThrow("unavailable");
    // Only the capability probe goes out; a bare session id is never read without the guard.
    expect(mocks.remoteRequest.mock.calls.map((call) => call[1])).toEqual(["environment.describe"]);
  });

  it("rejects another environment or a nonlocal endpoint before Host reads", async () => {
    for (const foreign of [
      { ...machine, environmentId: "other" },
      { ...machine, endpoint: "https://example.test" },
      { ...machine, ssh: {} },
    ]) {
      mocks.invoke.mockResolvedValue(foreign);
      await expect(resolveLocalSessionReference({ locator: host })).rejects.toThrow("unavailable");
    }
    expect(mocks.remoteRequest).not.toHaveBeenCalled();
  });

  it("uses authenticated local Host reads and verifies the returned project and exact id", async () => {
    const target = await resolveLocalSessionReference({ locator: host });
    expect(target).toMatchObject({
      locator: host,
      title: "Current title",
      archived: true,
    });
    expect(mocks.remoteRequest).toHaveBeenCalledWith(
      "local-machine",
      "sessions.get",
      { sessionId: "same-id", preview: true, summary: true },
      false,
      true,
      "local-origin",
    );
    mocks.remoteRequest.mockImplementation(async (_machine, method) =>
      method === "projects.list"
        ? [project]
        : { ...snapshot, session: { ...snapshot.session, id: "wrong-id" } },
    );
    await expect(resolveLocalSessionReference({ locator: host })).rejects.toThrow("unavailable");
    mocks.remoteRequest.mockImplementation(async (_machine, method) =>
      method === "projects.list" ? [] : snapshot,
    );
    await expect(resolveLocalSessionReference({ locator: host })).rejects.toThrow("unavailable");
  });

  it("rejects metadata when privacy changes in flight and while the project is locked", async () => {
    mocks.remoteRequest.mockImplementation(async (_machine, method) => {
      mocks.privacy = { lock: {} };
      return method === "projects.list" ? [project] : snapshot;
    });
    await expect(resolveLocalSessionReference({ locator: host })).rejects.toThrow("unavailable");
    mocks.locked = true;
    await expect(resolveLocalSessionReference({ locator: host })).rejects.toThrow("unavailable");
  });

  it("copies the saved Host binding instead of a renderer shell id or stale inline binding", async () => {
    const binding = {
      kind: "local-host" as const,
      machineId: "local-machine",
      environmentId: "local-origin",
      projectId: "project",
      sessionId: "same-id",
      authorityGeneration: null,
      created: true,
    };
    const shell = saveHostSessionBinding(
      {
        id: "display-shell",
        cwd: "/project",
        title: "Display",
        blocks: [],
      } as unknown as Session,
      binding,
    );
    expect(
      await localReferenceForSession({
        ...shell,
        hostBinding: { ...binding, sessionId: "stale-inline" },
      }),
    ).toEqual(host);
  });

  it("does not mint a link for an unsaved Host shell or missing Native row", async () => {
    const binding = {
      kind: "local-host" as const,
      machineId: "local-machine",
      environmentId: "local-origin",
      projectId: "project",
      sessionId: "same-id",
      authorityGeneration: null,
      created: false,
    };
    await expect(
      localReferenceForSession({ id: "draft-shell", hostBinding: binding }),
    ).rejects.toThrow("Save");
    await expect(localReferenceForSession({ id: "draft-native" })).rejects.toThrow("unavailable");
  });
});
