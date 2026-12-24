import { randomUUID } from "node:crypto";
import type { HostSessionSummary } from "../../src/features/connections/model/protocol";
import { listedSessionTurnStatus } from "../../src/features/sessions/model/sessionIssue";
import { withSessionClient, type SessionClient } from "./client";
import {
  exitCode,
  readConversation,
  sendMessage,
  waitForConversations,
  type ConversationState,
} from "./conversation";
import { newConversationConfiguration } from "./new-conversation";
import { resolveProject } from "./project";

const MESSAGE_LIMIT_BYTES = 1024 * 1024;
const USAGE = 'Usage: session <list|start|send|show|wait>; run "help" for the options.';
const VALUES = ["project", "title", "harness", "model", "effort", "messages", "timeout"];
const FLAGS: Record<string, { values: string[]; switches: string[] }> = {
  list: { values: ["project"], switches: ["json"] },
  start: {
    values: ["project", "title", "harness", "model", "effort"],
    switches: ["wait", "json"],
  },
  send: { values: [], switches: ["wait", "json"] },
  show: { values: ["messages"], switches: ["json"] },
  wait: { values: ["timeout"], switches: ["any", "json"] },
};

export type SessionCommandContext = {
  args: string[];
  directory: string;
  cwd: string;
  readStdin: (limit: number, message: string) => Promise<string>;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  /** Ends the command early; the CLI aborts it on Ctrl+C and SIGTERM. */
  signal?: AbortSignal;
};

function parse(args: string[]) {
  const [action = "", ...rest] = args;
  const allowed = Object.hasOwn(FLAGS, action) ? FLAGS[action]! : undefined;
  if (!allowed) throw new Error(USAGE);
  const values = new Map<string, string>();
  const switches = new Set<string>();
  const positional: string[] = [];
  for (let index = 0; index < rest.length; index++) {
    const argument = rest[index]!;
    if (argument === "--") {
      positional.push(...rest.slice(index + 1));
      break;
    }
    if (!argument.startsWith("--")) {
      positional.push(argument);
      continue;
    }
    const name = argument.slice(2);
    if (allowed.switches.includes(name)) switches.add(name);
    // `--data-dir` and `--port` belong to every Host command; the CLI has read them already.
    else if (allowed.values.includes(name) || name === "data-dir" || name === "port") {
      const value = rest[++index];
      if (value === undefined || value.startsWith("--")) throw new Error(`Missing --${name} value`);
      values.set(name, value);
    } else if (VALUES.includes(name) || name === "wait" || name === "any")
      throw new Error(`session ${action} does not take --${name}.`);
    else throw new Error(`Unknown option --${name}.`);
  }
  return { action, values, switches, positional };
}

function positiveNumber(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new Error(`Invalid --${name} value`);
  return number;
}

function report(
  context: SessionCommandContext,
  state: ConversationState,
  settled: boolean,
  json: boolean,
) {
  if (json) context.stdout(JSON.stringify({ settled, ...state }));
  else if (state.lastReply) context.stdout(state.lastReply);
  if (!settled) context.stderr("Timed out; the conversation is still running.");
  else if (state.needsInput) context.stderr("Waiting for your answer in bycoda.");
  else if (state.status === "failed") context.stderr(state.error ?? "The turn failed.");
  else if (state.status === "stopped") context.stderr(state.error ?? "The turn was stopped.");
  return exitCode({ settled, sessions: [state] });
}

async function waitForOne(
  context: SessionCommandContext,
  client: SessionClient,
  sessionId: string,
  signal: AbortSignal,
  json: boolean,
  messageId?: string,
) {
  const result = await waitForConversations(client, [sessionId], { signal, messageId });
  return report(context, result.sessions[0]!, result.settled, json);
}

/** `session ...`: the owner drives conversations of the running Host from this computer. */
export async function runSessionCommand(context: SessionCommandContext): Promise<number> {
  const { action, values, switches, positional } = parse(context.args);
  const json = switches.has("json");
  const count = { list: 0, start: 1, send: 2, show: 1 }[action];
  if (count === undefined ? positional.length < 1 : positional.length !== count)
    throw new Error(USAGE);
  const messages = positiveNumber(values.get("messages"), "messages") ?? 10;
  const timeout = positiveNumber(values.get("timeout"), "timeout");
  let text = action === "start" ? positional[0]! : action === "send" ? positional[1]! : "";
  if (text === "-")
    text = await context.readStdin(MESSAGE_LIMIT_BYTES, "The message is too large.");
  if ((action === "start" || action === "send") && !text.trim())
    throw new Error("The message is empty.");
  const title = values.get("title")?.trim();
  if (title !== undefined && (!title || title.length > 120))
    throw new Error("--title takes 1 to 120 characters.");

  const controller = new AbortController();
  const signal = context.signal
    ? AbortSignal.any([context.signal, controller.signal])
    : controller.signal;
  const stop = () => controller.abort();
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const name of signals) process.once(name, stop);
  try {
    return await withSessionClient(context.directory, signal, context.stderr, async (client) => {
      if (action === "list") {
        const project = await resolveProject(client, values.get("project"), context.cwd);
        const listed = await client.call<HostSessionSummary[]>("sessions.list", {
          projectId: project.id,
        });
        const sessions = listed
          .filter((entry) => !entry.archived)
          .map((entry) => ({
            sessionId: entry.id,
            title: entry.title,
            status: entry.needsInput
              ? "needs-input"
              : entry.status === "running"
                ? "running"
                : (listedSessionTurnStatus(entry) ?? "idle"),
          }));
        if (json) context.stdout(JSON.stringify({ projectId: project.id, sessions }));
        else if (!sessions.length) context.stderr("No conversations in this project.");
        else
          for (const entry of sessions)
            context.stdout(`${entry.sessionId}\t${entry.status}\t${entry.title}`);
        return 0;
      }
      if (action === "start") {
        const project = await resolveProject(client, values.get("project"), context.cwd);
        const configuration = await newConversationConfiguration(client, project, {
          harness: values.get("harness"),
          model: values.get("model"),
          effort: values.get("effort"),
        });
        const commandId = randomUUID();
        const { sessionId } = await client.call<{ sessionId: string }>(
          "commands.dispatch",
          {
            type: "create",
            commandId,
            projectId: project.id,
            ...configuration,
            firstTurn: { type: "send", commandId: `${commandId}_send`, text },
          },
          // Preparing the project's workspace can run git for a while.
          120_000,
        );
        if (title)
          await client
            .call("sessions.update", { projectId: project.id, sessionId, title })
            .catch((error: unknown) =>
              context.stderr(
                `The conversation started, but the title was not set: ${error instanceof Error ? error.message : String(error)}`,
              ),
            );
        if (!switches.has("wait")) {
          context.stdout(json ? JSON.stringify({ sessionId }) : sessionId);
          return 0;
        }
        context.stderr(`Started ${sessionId}`);
        return waitForOne(context, client, sessionId, signal, json);
      }
      if (action === "send") {
        const sessionId = positional[0]!;
        const sent = await sendMessage(client, sessionId, text);
        context.stderr(
          sent.delivery === "queued" ? "Queued as the next message." : "Message sent.",
        );
        if (switches.has("wait"))
          return waitForOne(context, client, sessionId, signal, json, sent.messageId);
        if (json) context.stdout(JSON.stringify({ sessionId, delivery: sent.delivery }));
        return 0;
      }
      if (action === "show") {
        const sessionId = positional[0]!;
        const view = await readConversation(client, sessionId);
        const recent = view.session.blocks
          .filter(
            (block) =>
              !block.draft &&
              ["user", "assistant", "plan"].includes(block.role) &&
              block.text.trim(),
          )
          .slice(-Math.floor(messages))
          .map((block) => ({ role: block.role, text: block.text }));
        const shown = { sessionId, title: view.session.title, status: view.status };
        if (json) context.stdout(JSON.stringify({ ...shown, messages: recent }));
        else {
          context.stderr(`${shown.title} (${shown.status})`);
          for (const message of recent) context.stdout(`[${message.role}]\n${message.text}\n`);
        }
        return 0;
      }
      const ids = [...new Set(positional)];
      if (ids.length > 16) throw new Error("Wait for at most 16 conversations.");
      const result = await waitForConversations(client, ids, {
        any: switches.has("any"),
        ...(timeout === undefined ? {} : { timeoutMs: timeout * 1000 }),
        signal,
      });
      if (json) context.stdout(JSON.stringify(result));
      else
        for (const state of result.sessions) {
          context.stdout(`== ${state.sessionId} ${state.status}: ${state.title}`);
          if (state.lastReply) context.stdout(state.lastReply);
          if (state.error) context.stdout(state.error);
        }
      if (!result.settled) context.stderr("Timed out.");
      return exitCode(result);
    });
  } finally {
    for (const name of signals) process.removeListener(name, stop);
  }
}
