import { afterEach, beforeEach, expect, it } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import type { RuntimeMode, SessionMessageAuthor } from "../../src/features/sessions/model/session";
import { DELEGATION_PARENT_KEY } from "../../src/shared/model/host-contracts/delegation";
import { HostDomainRefusalError } from "../domains/context";
import { HostStore } from "../store";
import {
  assertOperatorLimit,
  beginOperatorRun,
  endOperatorRun,
  isOperatorMessage,
  operatorCovers,
  readOperatorMessage,
} from "./operator-access";

let store: HostStore;
beforeEach(() => {
  store = new HostStore(":memory:");
});
afterEach(() => store.close());

function chat(patch: Record<string, unknown> = {}, session: Record<string, unknown> = {}) {
  return {
    projectId: "shop",
    revision: 4,
    status: "running",
    runId: "run",
    ...patch,
    session: { id: "chat", runtimeMode: "auto", modelSettings: {}, blocks: [], ...session },
  } as unknown as HostSession;
}
const target = (patch: Record<string, unknown> = {}, session: Record<string, unknown> = {}) =>
  chat({ status: "idle", runId: undefined, ...patch }, { id: "other", ...session });

const folder = { action: "projects.organization.patch", input: { change: { kind: "folderMove" } } };
const message = (requestId = "r") => ({
  action: "sessions.message",
  input: { requestId, sessionId: "other", expectedRevision: 4, text: "Please check" },
});
const author = (operationId = "r", id = "chat"): SessionMessageAuthor => ({
  kind: "conversation",
  id,
  name: "Checkout",
  reason: "message",
  operationId,
});
const covers = (
  operation: Parameters<typeof operatorCovers>[1],
  other: HostSession = target(),
  source = chat(),
) =>
  operatorCovers(store, operation, source, async (id) =>
    id === source.session.id ? source : other,
  );
const read = (text: string, intent?: string, value = chat()) =>
  readOperatorMessage(store, value, text, intent);

it("reads the command, its alias and a request without text", async () => {
  expect((await read("/operator sort the chats"))?.text).toBe("sort the chats");
  expect((await read("/bycoda list notes", "default"))?.text).toBe("list notes");
  expect((await read("/operator"))?.text).toMatch(/Explain what you can do/);
  expect((await read("/operator     @crews:docs Go \n"))?.text).toBe("    @crews:docs Go");
  expect(await read("please use /operator")).toBeUndefined();
  expect(await read("/operators")).toBeUndefined();
  // The skill reader must not find a command in the added context.
  expect((await read("/operator x"))?.context).not.toMatch(/(^|\s)[/$][A-Za-z0-9]/);
  expect(isOperatorMessage("/operator x")).toBe(true);
  expect(isOperatorMessage("x /operator")).toBe(false);
});

it("refuses other modes, other commands and chats that other work owns", async () => {
  for (const intent of ["plan", "build", "orchestrate"])
    await expect(read("/operator go", intent)).rejects.toThrow(HostDomainRefusalError);
  for (const command of ["/review", "/goal ship it", "/task Fix it", "/crew:review x", "$skill"])
    await expect(read(`/operator ${command}`)).rejects.toThrow("another command");
  for (const value of [
    chat({ managedBy: { assistant: true } }),
    chat({}, { managedBy: { assistant: true } }),
    chat({}, { modelSettings: { [DELEGATION_PARENT_KEY]: "{}" } }),
  ])
    await expect(read("/operator go", undefined, value)).rejects.toThrow("your own chats");
});

it("belongs to one run of one Host", async () => {
  expect(await covers(folder)).toBe(false);
  beginOperatorRun(store, "chat", "run", true);
  expect(await covers(folder)).toBe(true);
  // Another chat, such as a branch, an import or a handoff.
  expect(await covers(folder, target(), chat({}, { id: "branch" }))).toBe(false);
  expect(await covers(folder, target(), chat({ runId: "next" }))).toBe(false);
  expect(await covers(folder, target(), chat({ status: "idle" }))).toBe(false);
  expect(await covers(folder, target(), chat({ status: "interrupted" }))).toBe(false);

  // An agent's message started or joined the run, or the run ended.
  endOperatorRun(store, "chat");
  expect(await covers(folder)).toBe(false);
  beginOperatorRun(store, "chat", "run", true);
  beginOperatorRun(store, "chat", "next", false);
  expect(await covers(folder)).toBe(false);
  expect(await covers(folder, target(), chat({ runId: "next" }))).toBe(false);

  // A restart opens a new store.
  beginOperatorRun(store, "chat", "run", true);
  const restarted = new HostStore(":memory:");
  const source = chat();
  expect(await operatorCovers(restarted, folder, source, async () => source)).toBe(false);
  await restarted.close();
});

it("gives nothing for old marks and command text in the transcript", async () => {
  const blocks = [{ id: "m1", role: "user", text: "/operator sort", bycoda: true }];
  expect(await covers(folder, target(), chat({}, { blocks }))).toBe(false);
});

it("covers nothing when a message of the current run holds an agent's text", async () => {
  beginOperatorRun(store, "chat", "run", true);
  const start = { id: "m2", role: "user", text: "/operator sort" };
  const steer = { id: "m3", role: "user", text: "Check", continuationOf: "m2" };
  const run = (...blocks: object[]) => covers(folder, target(), chat({}, { blocks }));
  const agent = { agentText: true };
  // Only messages of the current run count.
  expect(await run({ id: "m1", role: "user", text: "Old", ...agent }, start, steer)).toBe(true);
  expect(await run({ ...start, ...agent })).toBe(false);
  expect(await run(start, { ...steer, ...agent })).toBe(false);
  expect(await run(start, { ...steer, author: author() })).toBe(false);
  // A saved draft is not in the run. A steer that is still being delivered is.
  expect(await run(start, { id: "d", role: "user", text: "x", draft: true, ...agent })).toBe(true);
  expect(await run(start, { ...steer, draft: true, followUpDelivery: "pending", ...agent })).toBe(
    false,
  );
});

it("covers nothing if an agent joins the run during the check", async () => {
  beginOperatorRun(store, "chat", "run", true);
  const source = chat();
  const covered = await operatorCovers(store, message(), source, async (id) => {
    if (id === "chat") return source;
    endOperatorRun(store, "chat");
    return target();
  });
  expect(covered).toBe(false);
});

it("covers only its closed list", async () => {
  beginOperatorRun(store, "chat", "run", true);
  for (const kind of ["projectName", "projectGroup", "groupName", "groupMove", "unknown"])
    expect(await covers({ ...folder, input: { change: { kind } } })).toBe(false);
  expect(await covers({ ...folder, input: {} })).toBe(false);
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
  expect(await covers(folder, target(), chat({ managedBy: { assistant: true } }))).toBe(false);
});

it("covers a message only to an own chat with no higher access, at the reviewed revision", async () => {
  beginOperatorRun(store, "chat", "run", true);
  expect(await covers(message("a"), target({}, { runtimeMode: "supervised" }))).toBe(true);
  expect(await covers(message("b"), target({}, { runtimeMode: "auto" }))).toBe(true);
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

it("holds an approved message if the target's access is higher when it is sent", async () => {
  beginOperatorRun(store, "chat", "run", true);
  const limited = target({}, { runtimeMode: "auto-accept-edits" });
  expect(await covers(message(), limited)).toBe(true);
  endOperatorRun(store, "chat");

  const send = (access: RuntimeMode, by?: SessionMessageAuthor) =>
    assertOperatorLimit(store, "other", access, by);
  await expect(send("supervised", author())).resolves.toBeUndefined();
  await expect(send("auto-accept-edits", author())).resolves.toBeUndefined();
  for (const access of ["auto", "full-access", "unknown"] as RuntimeMode[])
    await expect(send(access, author())).rejects.toThrow(HostDomainRefusalError);
  // Messages that the owner approved or wrote have no limit.
  await expect(send("full-access", author("owner-approved"))).resolves.toBeUndefined();
  await expect(send("full-access", author("r", "another-chat"))).resolves.toBeUndefined();
  await expect(send("full-access")).resolves.toBeUndefined();
});
