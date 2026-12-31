import { createHash } from "node:crypto";
import { captureRoomProject } from "../../host/assistant/management/assistant-management-dispatch";
import type { RoomManagementCall } from "../../host/assistant/management/assistant-management-turn";
import { VoiceToolError } from "../../host/voice/voice-tool-error";

export const MAIL_ACCOUNT = "5b0f6a52-6d0e-4c39-9f57-2f1c5d8e7a10";
const UID_VALIDITY = "1700000000";

export type Project = {
  id: string;
  name: string;
  files?: Record<string, string>;
  sessions?: { id: string; title: string; state: "running" | "idle"; last: string }[];
  tasks?: { id: string; title: string; prompt: string; status: string }[];
};
export type Mail = { uid: number; from: string; subject: string; text: string };
export type Event = {
  id: string;
  title: string;
  start: string;
  end: string;
  etag: string;
  calendarId: string;
};
export type Setup = {
  projects?: Project[];
  mail?: Mail[];
  events?: Event[];
  pages?: Record<string, string>;
  /** The owner's answer to an approval of this action; approved when it is missing. */
  approve?: (action: string) => boolean;
};
type Input = Record<string, unknown>;

const refuse = (code: ConstructorParameters<typeof VoiceToolError>[0], message: string) =>
  new VoiceToolError(code, message, true);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** Services that ask the owner before they act, as the real ones do. */
const ASKS = new Set([
  "mail.send",
  "mail.reply",
  "calendar.create",
  "calendar.update",
  "calendar.delete",
  "sessions.message",
  "workspace.sessions.create",
  "workspace.sessions.submit",
  "preferences.patch",
  "tasks.delete",
  "tasks.start",
  "files.write",
  "work.compose",
]);

/** Bycoda's own services over state in memory: the part a request needs, in simplified records. */
export class Services {
  readonly projects: Required<Project>[];
  readonly mail: Mail[];
  readonly events: Event[];
  readonly sent: { to: string; text: string; replyTo?: number }[] = [];
  readonly messages: { sessionId: string; text: string }[] = [];
  readonly started: string[] = [];
  readonly preferences = { theme: "dark", density: "comfortable", language: "system" };
  readonly approvals: { action: string; approved: boolean }[] = [];
  private revision = 1;
  private clock = 1_750_000_000_000;
  private readonly done = new Map<string, unknown>();

  constructor(private readonly setup: Setup = {}) {
    this.projects = (setup.projects ?? []).map((project) => ({
      files: {},
      sessions: [],
      tasks: [],
      ...structuredClone(project),
    }));
    this.mail = structuredClone(setup.mail ?? []);
    this.events = structuredClone(setup.events ?? []);
  }

  folder(projectId: string) {
    return this.projects.some(({ id }) => id === projectId)
      ? `C:\\Projects\\${projectId}`
      : undefined;
  }
  /** Asks the owner, records the question and returns the answer. */
  ask(action: string) {
    const approved = this.setup.approve?.(action) ?? true;
    this.approvals.push({ action, approved });
    return approved;
  }

  async call(call: RoomManagementCall): Promise<unknown> {
    const project = this.projects.find(({ id }) => id === call.projectId);
    if (project) captureRoomProject(project.id, this.folder(project.id)!);
    const known = this.done.get(call.requestId);
    if (known) return known;
    if (ASKS.has(call.action) && !this.ask(call.action))
      throw refuse("INTENT_REFUSED", "The owner did not approve this request.");
    const result = this.answer(call.action, call.input, project);
    this.done.set(call.requestId, result);
    return result;
  }

  private answer(action: string, input: Input, project: Required<Project> | undefined): unknown {
    const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
    const account = { accountId: MAIL_ACCOUNT, label: "Personal", available: true };
    const own = () => {
      if (!project) throw refuse("PROJECT_REQUIRED", "Choose a project.");
      return project;
    };
    switch (action) {
      case "projects.organization.read":
        return {
          expectedRevision: `r${this.revision}`,
          projects: this.projects.map(({ id, name, sessions }) => ({
            id,
            name,
            sessions: sessions.map(({ id: sessionId, title }) => ({ id: sessionId, title })),
          })),
          total: this.projects.length,
        };
      case "projects.get":
        return { id: own().id, name: own().name };
      case "sessions.list":
        return {
          sessions: own()
            .sessions.filter(
              ({ state }) => !input.state || input.state === "all" || input.state === state,
            )
            .map(({ id, title, state }) => ({ id, title, state, busy: state === "running" })),
          nextCursor: null,
        };
      case "sessions.read":
      case "sessions.configuration": {
        const session = own().sessions.find(({ id }) => id === input.sessionId);
        if (!session) throw refuse("TARGET_CHANGED", "This session does not exist.");
        return {
          sessionId: session.id,
          title: session.title,
          state: session.state,
          ...(session.state === "running" ? { runId: `run-${session.id}` } : {}),
          exchanges: [{ role: "assistant", text: session.last }],
          delivered: this.messages.filter(({ sessionId }) => sessionId === session.id),
        };
      }
      case "sessions.message":
      case "workspace.sessions.submit": {
        const session = own().sessions.find(({ id }) => id === input.sessionId);
        if (!session) throw refuse("TARGET_CHANGED", "This session does not exist.");
        this.messages.push({ sessionId: session.id, text: text("text") });
        return { status: "sent", sessionId: session.id };
      }
      case "workspace.sessions.create": {
        const id = `session-${own().sessions.length + 1}-new`;
        own().sessions.push({
          id,
          title: text("prompt").slice(0, 60),
          state: input.submit === true ? "running" : "idle",
          last: "",
        });
        if (text("prompt")) this.messages.push({ sessionId: id, text: text("prompt") });
        return { status: "completed", sessionId: id };
      }
      case "tasks.list":
        return {
          tasks: own().tasks.map(({ id, title, status }) => ({
            taskId: id,
            title,
            status,
            updatedAt: this.clock,
          })),
        };
      case "tasks.get": {
        const task = own().tasks.find(({ id }) => id === input.taskId);
        if (!task) throw refuse("TARGET_CHANGED", "This task does not exist.");
        return { ...task, taskId: task.id, updatedAt: this.clock };
      }
      case "tasks.create":
      case "work.compose": {
        const draft = (action === "tasks.create" ? input : input.draft) as {
          title?: string;
          prompt?: string;
          request?: string;
          status?: string;
          when?: { kind?: string };
        };
        const now =
          action === "work.compose" ? draft.when?.kind === "now" : draft.status === "queued";
        const id = text("taskId") || `task-${own().tasks.length + 1}`;
        const prompt = draft.prompt ?? draft.request ?? "";
        own().tasks.push({
          id,
          title: draft.title ?? prompt.slice(0, 60),
          prompt,
          status: now ? "running" : "todo",
        });
        if (now) this.started.push(id);
        return { kind: "task", id, status: "saved", updatedAt: ++this.clock };
      }
      case "tasks.update":
      case "tasks.start": {
        const task = own().tasks.find(({ id }) => id === input.taskId);
        if (!task) throw refuse("TARGET_CHANGED", "This task does not exist.");
        if (action === "tasks.start") {
          task.status = "running";
          this.started.push(task.id);
        } else {
          if (text("title")) task.title = text("title");
          if (text("prompt")) task.prompt = text("prompt");
        }
        return { ...task, taskId: task.id, updatedAt: ++this.clock };
      }
      case "files.list":
      case "files.search": {
        const query = text("query").toLowerCase();
        return {
          entries: Object.keys(own().files)
            .filter((path) => path.toLowerCase().includes(query))
            .map((path) => ({ path, kind: "file" })),
        };
      }
      case "files.searchContent":
        return {
          matches: Object.entries(own().files)
            .filter(([, body]) => body.toLowerCase().includes(text("query").toLowerCase()))
            .map(([path, body]) => ({ path, text: body.slice(0, 400) })),
        };
      case "files.read": {
        const body = own().files[text("path").replace(/^\.?\//, "")];
        if (body === undefined) throw refuse("TARGET_CHANGED", "This file does not exist.");
        return { path: text("path"), content: body, hash: hash(body), truncated: false };
      }
      case "files.write": {
        const path = text("path").replace(/^\.?\//, "");
        const body = own().files[path];
        if (body === undefined || hash(body) !== input.expectedHash)
          throw refuse("TARGET_CHANGED", "The file changed after it was read.");
        own().files[path] = text("content");
        return { path, status: "saved", hash: hash(text("content")) };
      }
      case "preferences.read":
        return {
          expectedRevision: `p${this.revision}`,
          application: { ...this.preferences, appearance: { theme: this.preferences.theme } },
        };
      case "preferences.patch": {
        const change = input.change as { kind?: string; value?: unknown };
        if (input.expectedRevision !== `p${this.revision}`)
          throw refuse("TARGET_CHANGED", "The settings changed after they were read.");
        const kind = change.kind as keyof typeof this.preferences;
        const value =
          change.kind === "appearance"
            ? (change.value as { theme?: unknown } | undefined)?.theme
            : change.value;
        const key = change.kind === "appearance" ? "theme" : kind;
        if (!(key in this.preferences) || typeof value !== "string")
          throw refuse("VOICE_TOOL_INVALID_PARAMS", "Unknown setting.");
        this.preferences[key] = value;
        this.revision++;
        return { status: "applied", application: { ...this.preferences } };
      }
      case "mail.accounts":
        return { accounts: [{ ...account, address: "owner@example.com" }] };
      case "mail.list":
      case "mail.search": {
        const words = text("query").toLowerCase().split(/\s+/).filter(Boolean);
        return {
          messages: this.mail
            .filter((mail) => {
              const all = `${mail.from} ${mail.subject} ${mail.text}`.toLowerCase();
              return words.every((word) => all.includes(word));
            })
            .map(({ uid, from, subject }) => ({
              accountId: MAIL_ACCOUNT,
              folder: "INBOX",
              uid,
              uidValidity: UID_VALIDITY,
              from,
              subject,
            })),
        };
      }
      case "mail.read": {
        const mail = this.mail.find(({ uid }) => uid === input.uid);
        if (!mail) throw refuse("TARGET_CHANGED", "This mail is not there any more.");
        return { ...mail, accountId: MAIL_ACCOUNT, uidValidity: UID_VALIDITY };
      }
      case "mail.reply": {
        const mail = this.mail.find(({ uid }) => uid === input.uid);
        if (!mail) throw refuse("TARGET_CHANGED", "This mail is not there any more.");
        this.sent.push({ to: mail.from, text: text("text"), replyTo: mail.uid });
        return { status: "sent", to: mail.from };
      }
      case "mail.send":
        this.sent.push({ to: ((input.to as string[]) ?? []).join(", "), text: text("text") });
        return { status: "sent" };
      case "calendar.list":
        return {
          accounts: [account],
          calendars: [
            { accountId: MAIL_ACCOUNT, calendarId: "main", name: "Personal", writable: true },
          ],
        };
      case "calendar.events":
        return {
          events: this.events
            .filter(
              ({ start, end }) =>
                (!input.start || Date.parse(end) > Date.parse(text("start"))) &&
                (!input.end || Date.parse(start) < Date.parse(text("end"))),
            )
            .map((event) => ({ ...event, accountId: MAIL_ACCOUNT, eventId: event.id })),
        };
      case "calendar.create": {
        const event = input.event as { title: string; start: string; end: string };
        const id = hash(`event-${this.events.length + 1}`);
        this.events.push({ ...event, id, etag: `"${id}-1"`, calendarId: "main" });
        return { status: "saved", eventId: id };
      }
      case "calendar.update": {
        const event = this.events.find(({ id }) => id === input.eventId);
        if (!event || event.etag !== input.etag)
          throw refuse("TARGET_CHANGED", "The event changed after it was read.");
        Object.assign(event, input.event as object, { etag: `"${event.id}-${++this.revision}"` });
        return { status: "saved", event: { ...event, eventId: event.id } };
      }
      case "web.read": {
        const address = text("url")
          .replace(/^https?:\/\//, "")
          .replace(/\/$/, "");
        const page = this.setup.pages?.[address];
        if (page === undefined) throw refuse("SERVICE_UNAVAILABLE", "The page did not answer.");
        return { url: input.url, title: address, text: page, truncated: false };
      }
      default:
        throw refuse("SERVICE_UNAVAILABLE", `${action} is not available on this computer.`);
    }
  }
}
