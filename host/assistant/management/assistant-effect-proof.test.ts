import { expect, it } from "vitest";
import { voiceToolCatalog } from "../../voice/voice-tools";
import { roomManagementToolAllowed } from "./assistant-management-dispatch";
import { callReadOnly } from "./assistant-turn-evidence";
import { readsThatShow, TurnEvidence, type ProofCall } from "./assistant-effect-proof";

const call = (action: string, input: Record<string, unknown> = {}, more = {}): ProofCall => ({
  family: "conversation",
  action,
  input,
  requestId: `request-${action}`,
  ...more,
});
/** What stays open after an effect nobody saw and the given looks. */
function after(effect: ProofCall, looks: [ProofCall, unknown][], uncertain = true) {
  const evidence = new TurnEvidence();
  evidence.failed(effect, uncertain ? "uncertain" : "applied");
  for (const [read, value] of looks) evidence.look(read, value);
  return evidence;
}
const settled = (effect: ProofCall, read: ProofCall, value: unknown = {}) =>
  !after(effect, [[read, value]]).unproven;
const windows = (...ids: string[]) => ({
  windows: ids.map((id) => ({ id, app: "Notes", title: "", pid: 1 })),
});
const snapshot = (windowId: string, app = "Notes") => ({
  snapshot: { snapshotId: `s-${windowId}`, app, windowId, treeJson: "" },
});

it("accepts for a sent mail only a read that can show that mail", () => {
  const send = call("mail.send", {
    accountId: "a",
    to: ["ali@example.org"],
    subject: "Quarterly figures",
    text: "The figures are attached.",
  });
  expect(settled(send, call("mail.accounts"), { accounts: [{ accountId: "a" }] })).toBe(false);
  expect(settled(send, call("mail.list", { accountId: "a" }), { messages: [] })).toBe(false);
  const search = (accountId: string, query: string) => call("mail.search", { accountId, query });
  expect(settled(send, search("a", "quarterly figures"), { messages: [] })).toBe(true);
  expect(settled(send, search("b", "quarterly figures"), { messages: [] })).toBe(false);
  expect(settled(send, search("a", "invoice"), { messages: [] })).toBe(false);
  expect(settled(send, call("remote.result", { requestId: send.requestId }))).toBe(true);
  expect(settled(send, call("remote.result", { requestId: "another" }))).toBe(false);

  // The message a reply answers is not the reply.
  const target = { accountId: "a", uid: 7, uidValidity: "1" };
  const reply = call("mail.reply", { ...target, text: "Agreed, see you Monday." });
  expect(settled(reply, call("mail.read", target), { text: "Shall we meet?" })).toBe(false);
  expect(settled(reply, call("mail.search", { accountId: "a", query: "see you monday" }))).toBe(
    true,
  );
  expect(settled(call("mail.archive", target), call("mail.read", target))).toBe(true);
});

it("accepts for a record the read of that record, or a list that proves it is missing", () => {
  const change = call("tasks.update", { taskId: "task-1", title: "New title" });
  expect(settled(change, call("tasks.get", { taskId: "task-1" }))).toBe(true);
  expect(settled(change, call("tasks.get", { taskId: "task-2" }))).toBe(false);
  const list = (value: object) => settled(change, call("tasks.list"), value);
  expect(list({ items: [{ taskId: "task-1" }], nextOffset: 30 })).toBe(true);
  expect(list({ items: [{ taskId: "task-9" }], nextOffset: 30 })).toBe(false);
  expect(list({ items: [{ taskId: "task-9" }], nextOffset: null })).toBe(true);

  const event = { title: "Dentist", start: "2026-12-31T10:00:00Z", end: "2026-12-31T11:00:00Z" };
  const create = call("calendar.create", { accountId: "a", event });
  const events = (start: string, end: string) =>
    settled(create, call("calendar.events", { accountId: "a", start, end }), { events: [] });
  expect(settled(create, call("calendar.list"), { calendars: [] })).toBe(false);
  expect(events("2026-12-31T00:00:00Z", "2027-01-01T00:00:00Z")).toBe(true);
  expect(events("2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z")).toBe(false);
});

it("accepts for a forwarded call its own forwarding read, never a description of the tool", () => {
  const external = call("mcp.tools.call", { server: "s", tool: "add", arguments: { title: "x" } });
  expect(settled(external, call("mcp.servers.describe", { server: "s", tool: "add" }))).toBe(false);
  const inWindow = call("voice.window.call", { name: "composer_send", input: { sessionId: "1" } });
  const read = (sessionId: string) =>
    call("voice.window.read", { name: "composer", input: { sessionId } });
  expect(settled(inWindow, read("1"))).toBe(true);
  expect(settled(inWindow, read("2"))).toBe(false);
  expect(settled(inWindow, call("voice.window.tools"))).toBe(false);
});

it("accepts for an external change only a read of the same server that can show it", () => {
  const external = (server: string, tool: string, input: object = {}) =>
    call("mcp.tools.call", { server, tool, arguments: input });
  const answer = (text: string, more: object = {}) => ({
    untrusted: true,
    source: "mcp-server",
    data: { server: "s", tool: "t", text, isError: false, truncated: false, ...more },
  });
  const seen = (effect: ProofCall, read: ProofCall, value: unknown) => {
    const evidence = after(effect, []);
    evidence.lookOutside(read, value);
    return { settled: !evidence.unproven, blocks: evidence.blocks(effect).length > 0 };
  };
  const add = external("s", "add_note", { title: "Shopping list", body: "Milk and bread" });
  const find = external("s", "find_notes", { query: "shopping" });
  // The note is there, or the search for it came back empty.
  expect(seen(add, find, answer('[{"title":"Shopping list"}]')).settled).toBe(true);
  expect(seen(add, find, answer("[]")).settled).toBe(true);
  expect(seen(add, external("s", "list_notes"), answer('[{"title":"Shopping list"}]'))).toEqual({
    settled: true,
    blocks: false,
  });
  // Another subject, another server, an error and a lost answer prove nothing about the note.
  for (const [read, value] of [
    [external("s", "list_labels"), answer('["red"]')],
    [external("other", "find_notes", { query: "shopping" }), answer("[]")],
    [find, answer("Try later", { isError: true })],
    [find, answer("No reply", { outcomeUnknown: true })],
  ] as const)
    expect(seen(add, read, value)).toEqual({ settled: false, blocks: true });
  // A value without a name is all such a server has to show.
  const volume = external("s", "set_volume", { level: 30 });
  expect(seen(volume, external("s", "get_volume"), answer("30")).settled).toBe(true);
  const close = external("s", "close_issue", { id: "issue-1" });
  const get = (id: string) => external("s", "get_issue", { id });
  expect(seen(close, get("issue-1"), answer("closed")).settled).toBe(true);
  expect(seen(close, get("issue-2"), answer("open")).settled).toBe(false);
  // The server's own word settles nothing outside that server.
  const mail = call("mail.send", {
    accountId: "a",
    to: ["a@b.c"],
    subject: "Hi there",
    text: "Yes",
  });
  expect(seen(mail, find, answer("Hi there Yes")).settled).toBe(false);
  expect(after(add, []).open[0].lookWith).toContain('read-only tool of the server "s"');
});

it("accepts for an input only a later look at its own window", () => {
  const evidence = () => {
    const seen = new TurnEvidence();
    seen.look(call("desktop.windows.list"), windows("w1", "w2"));
    seen.look(call("desktop.snapshot", { app: "Notes" }), snapshot("w1"));
    seen.failed(
      call("desktop.act", { snapshotId: "s-w1", ref: "e1", action: "click" }),
      "uncertain",
    );
    return seen;
  };
  const open = (action: string, input: object, value: unknown) => {
    const seen = evidence();
    seen.look(call(action, { ...input }), value);
    return seen.unproven;
  };
  // The list still names the window, so it says nothing about a click inside it.
  expect(open("desktop.windows.list", {}, windows("w1", "w2"))).toBe(true);
  expect(open("desktop.windows.list", {}, windows("w2"))).toBe(false);
  expect(open("desktop.snapshot", { app: "Notes" }, snapshot("w2"))).toBe(true);
  expect(open("desktop.snapshot", { app: "Mail" }, snapshot("m1", "Mail"))).toBe(false);
  expect(open("desktop.snapshot", { app: "Notes" }, snapshot("w1"))).toBe(false);
  // The click opened this one.
  expect(open("desktop.snapshot", { app: "Notes" }, snapshot("w3"))).toBe(false);
  expect(open("desktop.ocr", { scope: "screen" }, { ocr: { scope: "screen" } })).toBe(false);
  expect(open("desktop.system", { action: "status" }, { system: {} })).toBe(true);
  expect(open("mail.accounts", {}, {})).toBe(true);
  expect(evidence().open[0].lookWith).toContain("w1");
});

it("lets one look settle a run of ordinary inputs, but not an uncertain one before them", () => {
  const seen = new TurnEvidence();
  const delivered = { operation: { ok: true, delivery: "delivered_unverified" } };
  const inNotes = (action: string) =>
    call("desktop.pointer", { target: "window", app: "Notes", windowId: "w1", action });
  seen.changed(call("desktop.launch", { app: "Notes" }), delivered);
  seen.changed(inNotes("click"), delivered);
  seen.changed(inNotes("type"), delivered);
  expect(seen.open).toHaveLength(1);
  expect(seen.blocks(inNotes("press"))).toEqual([]);
  seen.look(call("desktop.snapshot", { app: "Notes" }), snapshot("w1"));
  expect(seen.unproven).toBe(false);

  seen.failed(inNotes("click"), "uncertain");
  expect(seen.blocks(inNotes("click"))).toHaveLength(1);
  seen.changed(call("desktop.clipboard", { action: "set", text: "abc" }), delivered);
  expect(seen.uncertain).toHaveLength(1);
});

it("frees other work after a look that cannot decide, without freeing a repeat", () => {
  const send = call("mail.send", { accountId: "a", subject: "Quarterly figures" });
  const seen = after(send, []);
  const other = call("tasks.create", { taskId: "t", title: "Call Ali" });
  expect(seen.blocks(other)).toEqual([send]);
  seen.look(call("web.search", { query: "weather" }), { results: [] });
  expect(seen.blocks(other)).toEqual([send]);
  seen.look(call("mail.list", { accountId: "a" }), { messages: [] });
  expect(seen.blocks(other)).toEqual([]);
  expect(seen.blocks({ ...send, requestId: "again" })).toEqual([send]);
  expect(seen.unproven).toBe(true);
});

const catalog = voiceToolCatalog().filter(
  (tool) =>
    roomManagementToolAllowed(tool.family, tool.action) ||
    roomManagementToolAllowed(tool.family, tool.action, "project"),
);
type Schema = { properties?: Record<string, unknown>; required?: string[] };
/** An input of the declared shape. Shared names get the same value, as a careful model would do. */
function sample(tool: (typeof catalog)[number], salt = ""): ProofCall {
  const schema = tool.inputSchema as Schema;
  const requestId = `request-${tool.family}-${tool.action}${salt}`;
  const value = (key: string) => {
    if (key === "requestId") return requestId;
    if (key === "input" || key === "arguments") return { note: `the note${salt}` };
    return `the ${key}${salt}`;
  };
  return {
    family: tool.family as ProofCall["family"],
    action: tool.action,
    requestId,
    input: Object.fromEntries((schema.required ?? []).map((key) => [key, value(key)])),
  };
}

it("offers for every changing tool a read that settles it, or leaves it honestly uncertain", () => {
  const unreadable: string[] = [];
  for (const tool of catalog) {
    const effect = sample(tool);
    if (callReadOnly(effect)) continue;
    const id = `${tool.family}:${tool.action}`;
    if (tool.action.startsWith("desktop.")) {
      const area = tool.action.split(".")[1];
      const reading = { clipboard: "get", system: "status", files: "read" }[area];
      const seen = after(effect, [
        reading
          ? [{ ...effect, requestId: "look", input: { ...effect.input, action: reading } }, {}]
          : [call("desktop.screenshot", { scope: "screen" }), {}],
      ]);
      expect(seen.unproven, id).toBe(false);
      continue;
    }
    const ways = readsThatShow(effect);
    const works = ways.filter((action) => {
      const read = catalog.find((entry) => entry.family === tool.family && entry.action === action);
      if (!read) return false;
      const accepts = Object.keys((read.inputSchema as Schema).properties ?? {});
      const look = sample(read, "-look");
      // Ask about the change itself, wherever the read lets us.
      for (const key of accepts) {
        if (key === "requestId" && !accepts.includes("item")) look.input[key] = effect.requestId;
        else if (effect.input[key] !== undefined && key !== "requestId")
          look.input[key] = effect.input[key];
      }
      if (accepts.includes("query"))
        look.input.query = Object.values(effect.input).findLast((item) => item !== "the accountId");
      // The best answer of the read: it repeats what was written.
      return settled(effect, look, { found: effect.input });
    });
    if (!works.length) unreadable.push(id);
    // A foreign look never settles it.
    for (const action of ["environment.describe", "tools.list", "web.search", "mail.accounts"])
      expect(settled(effect, call(action)), `${id} after ${action}`).toBe(false);
  }
  // Their areas have no read that could show the change. The turn then says it is uncertain.
  expect(unreadable).toMatchInlineSnapshot(`
    [
      "conversation:organization.patch",
      "conversation:work.compose",
      "social:segments.create",
      "social:messages.draft",
      "social:comments.draft",
      "social:automations.create",
      "social:audience.collect",
      "social:suppressions.add",
      "social:tiktok.changes.request",
      "social:linkedin.management.prepare",
    ]
  `);
});
