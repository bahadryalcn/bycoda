// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PROJECTLESS_SESSIONS_CAPABILITY } from "../../../shared/model/host-contracts/projectless-sessions";
import {
  hostSessionBinding,
  saveHostSessionBinding,
} from "../../../features/connections/model/sessionExecutionBinding";
import { newDefaultSession } from "../../../features/sessions/model/session";
import {
  getSessions,
  resetSessionsStore,
  sessionsRef,
} from "../../../features/sessions/model/sessionsStore";
import { useSessionMachineActions } from "./useSessionMachineActions";
import { projectMoveHeld } from "../../../features/connections/model/projectClones";

const mocks = vi.hoisted(() => ({ preview: vi.fn(), outbox: vi.fn(), toast: vi.fn() }));
vi.mock("../../../features/connections/model/connections", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../features/connections/model/connections")>()),
  loadRemoteCapabilities: mocks.preview,
}));
vi.mock("../../../features/connections/model/remoteOutbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../features/connections/model/remoteOutbox")>()),
  readDurableRemoteCommand: mocks.outbox,
}));
vi.mock("../../../features/group-lock/model/roomPrivacyProjection", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../features/group-lock/model/roomPrivacyProjection")
  >()),
  withRoomPrivacyMutation: async (run: () => void) => run(),
}));
vi.mock("../../../shared/ui/ToastRegion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/ui/ToastRegion")>()),
  toast: { show: mocks.toast },
}));

let root: Root;
let choose: ReturnType<typeof useSessionMachineActions>;
const capabilities = [PROJECTLESS_SESSIONS_CAPABILITY];
const onCwdChange = vi.fn();
const chooseProject = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  resetSessionsStore([newDefaultSession("~")]);
  root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      createElement(function Fixture() {
        choose = useSessionMachineActions({ sessionsRef, onCwdChange, chooseProject });
        return null;
      }),
    ),
  );
});

afterEach(() => act(() => root.unmount()));

it("holds one machine choice per draft until the new copy is ready", async () => {
  const draft = newDefaultSession("/work/app");
  resetSessionsStore([draft]);
  const copy = Promise.withResolvers<string>();
  chooseProject.mockReturnValueOnce(copy.promise);
  mocks.outbox.mockResolvedValue({});
  choose(draft.id, "office");
  choose(draft.id, "office");
  choose(draft.id, "other");
  choose(draft.id, undefined);
  expect(chooseProject).toHaveBeenCalledExactlyOnceWith("office", draft.cwd, draft.id);
  expect(projectMoveHeld(draft.id)).toBe(true);
  expect(onCwdChange).not.toHaveBeenCalled();
  await act(async () => copy.resolve("remote://office/work/app"));
  expect(onCwdChange).toHaveBeenCalledWith(draft.id, "remote://office/work/app", undefined);
  expect(projectMoveHeld(draft.id)).toBe(false);
});

it.each(["closed", "sent", "moved"])(
  "ignores a late clone when the draft was %s",
  async (state) => {
    const draft = newDefaultSession("/work/app");
    resetSessionsStore([draft]);
    const copy = Promise.withResolvers<string>();
    chooseProject.mockReturnValueOnce(copy.promise);
    choose(draft.id, "office");
    resetSessionsStore(
      state === "closed"
        ? []
        : [
            state === "sent"
              ? { ...draft, providerSessionId: "sent" }
              : { ...draft, cwd: "/other" },
          ],
    );
    await act(async () => copy.resolve("remote://office/work/app"));
    expect(onCwdChange).not.toHaveBeenCalled();
    expect(projectMoveHeld(draft.id)).toBe(false);
  },
);

it("keeps the latest machine choice when an older Host lookup finishes late", async () => {
  let resolveOffice!: (value: string[]) => void;
  mocks.preview.mockImplementation((environmentId: string) =>
    environmentId === "office"
      ? new Promise<string[]>((resolve) => {
          resolveOffice = resolve;
        })
      : Promise.resolve(capabilities),
  );
  const id = getSessions()[0].id;
  await act(async () => {
    choose(id, "office");
    choose(id, "build");
  });
  await act(async () => resolveOffice(capabilities));
  expect(getSessions()[0]).toMatchObject({ id, cwd: "~", remoteExecutionEnvironmentId: "build" });
  expect(onCwdChange).not.toHaveBeenCalled();
});

it("holds the original machine when the first turn is in its durable outbox", async () => {
  const original = { ...getSessions()[0], remoteExecutionEnvironmentId: "office" };
  resetSessionsStore([original]);
  mocks.outbox.mockResolvedValue({ command: { type: "create" } });
  await act(async () => choose(original.id, undefined));
  expect(getSessions()[0]).toBe(original);
  expect(mocks.outbox).toHaveBeenCalledWith(expect.any(String), "office", null, original.id);
  expect(mocks.toast).toHaveBeenCalled();
});

function unsentLocalDraft() {
  const draft = newDefaultSession("~");
  const bound = saveHostSessionBinding(draft, {
    kind: "local-host",
    machineId: "local",
    environmentId: "home",
    projectId: "projectless",
    sessionId: draft.id,
    authorityGeneration: null,
    created: false,
  });
  resetSessionsStore([bound]);
  return bound;
}

it("moves an unsent draft of this computer's Host to another machine", async () => {
  mocks.preview.mockResolvedValue(capabilities);
  mocks.outbox.mockResolvedValue({});
  const draft = unsentLocalDraft();
  await act(async () => choose(draft.id, "build"));
  expect(getSessions()[0]).toMatchObject({
    id: draft.id,
    cwd: "~",
    remoteExecutionEnvironmentId: "build",
    hostBinding: undefined,
  });
  expect(hostSessionBinding(getSessions()[0])).toBeUndefined();
});

it("holds a local draft whose first turn is in this computer's durable outbox", async () => {
  mocks.preview.mockResolvedValue(capabilities);
  mocks.outbox.mockResolvedValue({ command: { type: "create" } });
  const draft = unsentLocalDraft();
  await act(async () => choose(draft.id, "build"));
  expect(getSessions()[0]).toBe(draft);
  expect(mocks.outbox).toHaveBeenCalledWith(expect.any(String), "home", null, draft.id);
});
