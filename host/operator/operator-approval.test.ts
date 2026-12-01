import { afterEach, beforeEach, expect, it } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { recordSessionCaller } from "../sessions/session-caller";
import { HostStore } from "../store";
import { operatorCovers, withOperatorApproval } from "./operator-approval";
import { beginOperatorRun, endOperatorRun } from "./operator-grant";

let store: HostStore;
let own: object;
beforeEach(() => {
  store = new HostStore(":memory:");
  beginOperatorRun(store, "chat", "run", true);
  own = {};
  recordSessionCaller(own, { sessionId: "chat", runId: "run" });
});
afterEach(() => store.close());

function chat(patch: Record<string, unknown> = {}, session: Record<string, unknown> = {}) {
  return {
    projectId: "shop",
    revision: 4,
    status: "running",
    runId: "run",
    ...patch,
    session: {
      id: "chat",
      cwd: "/shop",
      runtimeMode: "auto",
      modelSettings: {},
      blocks: [],
      ...session,
    },
  } as unknown as HostSession;
}
const target = (patch: Record<string, unknown> = {}, session: Record<string, unknown> = {}) =>
  chat({ status: "idle", runId: undefined, ...patch }, { id: "other", ...session });

const folder = () => ({
  action: "projects.organization.patch",
  input: { change: { kind: "folderMove" } } as Record<string, unknown>,
});
const message = (requestId = "r", text = "Please check") => ({
  action: "sessions.message",
  input: { requestId, sessionId: "other", expectedRevision: 4, text } as Record<string, unknown>,
});
const covers = (
  operation: { action: string; input: Record<string, unknown> },
  other: HostSession = target(),
  source = chat(),
  principal = own,
) =>
  operatorCovers(store, operation, principal, source, async (id) =>
    id === source.session.id ? source : other,
  );

it("covers only its closed list", async () => {
  expect(await covers(folder())).toBe(true);
  for (const kind of ["projectName", "projectGroup", "groupName", "groupMove", "unknown"])
    expect(await covers({ ...folder(), input: { change: { kind } } })).toBe(false);
  expect(await covers({ ...folder(), input: {} })).toBe(false);
  for (const action of [
    "sessions.draft",
    "workspaces.prepare",
    "desktop.act",
    "git.commit",
    "git.push",
    "git.merge",
    "social.send",
    "sessions.configure",
    "sessions.cancel",
    "workspaces.close",
    "preferences.patch",
    "providers.quota.refresh",
    "ownerQuestions.answer",
    "commands.dispatch",
  ])
    expect(await covers({ action, input: message().input })).toBe(false);
  expect(await covers(folder(), target(), chat({ managedBy: { assistant: true } }))).toBe(false);
});

it("covers nothing for any caller but the run's own process", async () => {
  const earlier = {};
  recordSessionCaller(earlier, { sessionId: "chat", runId: "earlier" });
  for (const principal of [{}, { ...own }, earlier])
    for (const operation of [folder(), message()])
      expect(await covers(operation, target(), chat(), principal)).toBe(false);
  // None of them saved a limit, so the run's own request is still covered.
  expect(await covers(message())).toBe(true);
});

it("covers a message only to an own chat with no higher access, at the reviewed revision", async () => {
  expect(await covers(message("a"), target({}, { runtimeMode: "supervised" }))).toBe(true);
  expect(await covers(message("b"))).toBe(true);
  for (const other of [
    target({}, { runtimeMode: "full-access" }),
    target({}, { runtimeMode: "unknown" }),
    target({ revision: 5 }),
    target({ projectId: "other-project" }),
    target({ managedBy: { assistant: true } }),
  ])
    expect(await covers(message("c"), other)).toBe(false);
  // A refused check saves no limit, and the same request is never approved twice.
  expect(await covers(message("c"))).toBe(true);
  expect(await covers(message("c"))).toBe(false);
});

it.each(["/compact", "  /goal ship it", "/goal clear", "/review", " $skill check"])(
  "asks the owner about a message that looks like a command: %s",
  async (text) => {
    expect(await covers(message("r", text))).toBe(false);
  },
);

it("covers nothing if the run stops during the check", async () => {
  const source = chat();
  const covered = await operatorCovers(store, message(), own, source, async (id) => {
    if (id === "chat") return source;
    endOperatorRun(store, "chat", "run");
    return target();
  });
  expect(covered).toBe(false);
});

it("checks again at every step of an approved operation", async () => {
  const approved = folder();
  const asked = folder();
  expect(await covers(approved)).toBe(true);
  let session = true;
  const run = withOperatorApproval(approved.input, async () => session);
  // The owner approved this one, so Operator doesn't matter. Equal input is not the same request.
  const ownerApproved = withOperatorApproval(asked.input, async () => true);
  expect(await run()).toBe(true);
  session = false;
  expect(await run()).toBe(false);
  session = true;
  endOperatorRun(store, "chat", "run");
  expect(await run()).toBe(false);
  expect(await ownerApproved()).toBe(true);
});
