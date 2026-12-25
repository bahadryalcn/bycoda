import { outboundAddresses } from "../../../shared/model/outboundAddresses";

const isNote = (job: unknown) =>
  (job as { quickAction?: { kind?: unknown } } | null)?.quickAction?.kind === "note";

/** The content of a tool that this client runs itself, without the Host's tool dispatcher. */
function clientTool(name: string, args: Record<string, unknown>) {
  if (name === "give_jobs" && Array.isArray(args.jobs))
    // A note opens nothing.
    return { tool: name, content: { jobs: args.jobs.filter((job) => !isNote(job)) } };
  if (name === "submit_work" || name === "assistant_reminder") return { tool: name, content: args };
  if (
    name === "app_tool_call" &&
    args.family === "workspace" &&
    /^workspace\.sessions\.(?:create|submit|send)$/.test(String(args.action))
  )
    return { tool: String(args.action), content: args.input };
  return undefined;
}

/** What the Host must check before this client runs the call; undefined when it names no address. */
export function clientToolAddresses(name: string, args: Record<string, unknown>) {
  const own = clientTool(name, args);
  return own && outboundAddresses({ action: own.tool, input: own.content }).length
    ? own
    : undefined;
}

/** True when the Host will compare an address in this call with the owner's saved words. */
export const callNamesAddress = (name: string, args: Record<string, unknown>) =>
  !!clientToolAddresses(name, args) ||
  (name === "app_tool_call" &&
    args.family === "conversation" &&
    outboundAddresses({ action: String(args.action), input: args.input }).length > 0);
