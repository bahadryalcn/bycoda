import { MAX_STEP_IMAGE_CHARS } from "../../../src/shared/lib/imageMime";
import { voiceToolResult } from "../../voice/voice-tool-error";
import { roomOperationReadOnly } from "./assistant-permissions";

type Call = { family: string; action: string; input: Record<string, unknown> };
type Row = Record<string, unknown>;
export const row = (value: unknown): Row | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : undefined;
export const rows = (value: unknown): Row[] =>
  Array.isArray(value) ? value.map(row).filter((entry) => entry !== undefined) : [];

/** Actions of otherwise changing tools that only read. The catalog marks the whole tool. */
export const READING_INPUTS: Record<string, readonly string[]> = {
  "desktop.system": ["status"],
  "desktop.clipboard": ["get"],
  "desktop.workflow": ["history"],
  "desktop.files.manage": ["read"],
};
export function callReadOnly(call: Call): boolean {
  const steps = rows(call.input.steps);
  return (
    roomOperationReadOnly(call) ||
    READING_INPUTS[call.action]?.includes(String(call.input.action)) === true ||
    // Looking at a window through the operator changes nothing.
    (call.action === "desktop.workflow" &&
      call.input.action === "operate" &&
      steps.length > 0 &&
      steps.every((step) => step.kind === "read" || step.kind === "wait")) ||
    // The receipt of an earlier request, whatever permission its transport needs.
    (call.family === "conversation" && /\.(?:status|result)$/.test(call.action))
  );
}

/**
 * Splits a tool result into the value the model reads and the image it looks at. Image bytes never
 * stay in the value, which becomes prompt text.
 */
export function splitToolResult(raw: unknown, action: string): { value: unknown; image?: string } {
  let image: string | undefined;
  const visit = (value: unknown, depth: number): unknown => {
    if (!value || typeof value !== "object" || depth > 6) return value;
    if (Array.isArray(value)) return value.map((item) => visit(item, depth + 1));
    const source = value as Row;
    const mime = source.mimeType ?? source.mime;
    const field = typeof source.data === "string" ? "data" : "base64";
    if (
      typeof mime === "string" &&
      mime.startsWith("image/") &&
      typeof source[field] === "string"
    ) {
      const { [field]: bytes, ...metadata } = source;
      const usable =
        (mime === "image/png" || mime === "image/jpeg") &&
        (bytes as string).length > 0 &&
        (bytes as string).length <= MAX_STEP_IMAGE_CHARS;
      if (usable) image = bytes as string;
      return { ...metadata, image: usable ? "attached to this message" : "not available" };
    }
    const result: Row = {};
    for (const [key, entry] of Object.entries(source)) {
      // Desktop workflows report through a JSON string; the model reads it better as data.
      if (key === "dataJson" && typeof entry === "string") {
        try {
          result.data = visit(JSON.parse(entry), depth + 1);
          continue;
        } catch {
          // Not JSON after all: keep the text.
        }
      }
      result[key] = visit(entry, depth + 1);
    }
    return result;
  };
  const value = visit(voiceToolResult(raw, action), 0);
  return image ? { value, image } : { value };
}

const UNCERTAIN = new Set(["unknown", "uncertain", "outcome-unknown"]);
const uncertain = (value: unknown, depth = 0): boolean => {
  if (!value || typeof value !== "object" || depth > 4) return false;
  if (Array.isArray(value)) return value.slice(0, 100).some((item) => uncertain(item, depth + 1));
  const source = value as Row;
  return (
    UNCERTAIN.has(String(source.state ?? source.status)) ||
    ["unknown", "delivery_uncertain"].includes(String(source.delivery)) ||
    // A workflow step that was interrupted may have reached its application.
    source.evidence === "stopped" ||
    ["operation", "receipt", "result", "data", "steps"].some((key) =>
      uncertain(source[key], depth + 1),
    )
  );
};

/**
 * A service reports the state its own work reached, each in its own words. Only a state that says
 * the work goes on, waits for someone or did not succeed leaves the result open.
 */
const OPEN_STATE =
  /ing$|^(?:queued|accepted|submitted|started|requested|prepared|proposed|planned|confirm|needs?[_-].*|awaiting[_-].*|not[_-].*|failed|error|refused|rejected|denied|declined|blocked|aborted|interrupted|unavailable|unsupported|ambiguous|skipped|suppressed)$/i;
/** The states a service's answer names, if every one of them is final. */
function reachedFinalState(source: Row | undefined): boolean {
  const states = [source, row(source?.operation), row(source?.receipt), row(source?.result)]
    .map((entry) => entry?.state ?? entry?.status)
    .filter((state) => typeof state === "string" && state !== "");
  return (
    states.length > 0 &&
    source?.ok !== false &&
    !states.some((state) => OPEN_STATE.test(String(state)))
  );
}
/** What an external server answered. The Host wraps it and says itself whether a reply was lost. */
const external = (value: unknown): Row | undefined => {
  const source = row(value);
  const reply = source?.source === "mcp-server" ? row(source.data) : undefined;
  return typeof reply?.isError === "boolean" ? reply : undefined;
};
/** An external server answered without an error. */
export function externalAnswer(value: unknown): boolean {
  const reply = external(value);
  return reply?.isError === false && reply.outcomeUnknown !== true;
}
export type EffectEvidence = {
  /** `none` proves that nothing changed. */
  effect: "none" | "applied" | "uncertain";
  /** The result itself shows the state after the effect. */
  observed: boolean;
};
/** The window an input went to, or a picture was taken of. */
export type ScreenTarget = { app?: string; windowId?: string };
/**
 * What a changing call's own result (from `splitToolResult`) proves about its effect. A window state
 * in that result counts only when `sameTarget` recognizes the window the effect went to.
 */
export function effectEvidence(
  value: unknown,
  action: string,
  sameTarget: (seen: ScreenTarget) => boolean = () => true,
): EffectEvidence {
  const reply = external(value);
  if (reply)
    return reply.outcomeUnknown === true
      ? { effect: "uncertain", observed: false }
      : { effect: "applied", observed: externalAnswer(value) };
  const source = row(value);
  const operation = row(source?.operation);
  const data = row(source?.data);
  const steps = rows(data?.steps);
  const next = row(source?.next);
  const desktop = action.startsWith("desktop.");
  const refused =
    (operation?.ok === false && operation.delivery === "not_delivered") ||
    (steps.length > 0 && steps.every((step) => step.delivery === "not_delivered"));
  if (refused) return { effect: "none", observed: false };
  // Whatever an uncertain call shows, the state may still change: it needs a separate look.
  if (uncertain(value) || operation?.ok === false) return { effect: "uncertain", observed: false };
  // Each input of an operator run may be delivered unverified, yet its last look at that window
  // came after them all. A run that stopped, or missed its expectation, names another reason.
  if (
    data &&
    String(data.state) === "delivered_unverified" &&
    (data.reason === undefined || /^unverified_step_\d+$/.test(String(data.reason)))
  ) {
    const seen = row(data.observation);
    const last = steps.at(-1);
    return {
      effect: "applied",
      observed:
        ((!!seen && seen.unavailable !== true) || (last?.kind === "read" && !!last.text)) &&
        sameTarget(seen ?? {}),
    };
  }
  if (source?.verified === false || data?.verified === false)
    return { effect: "applied", observed: false };
  const saved = [source, ...Object.values(source ?? {}).map(row)].some(
    (entry) =>
      !!entry &&
      typeof entry.id === "string" &&
      ["version", "revision", "updatedAt"].some((key) => entry[key] !== undefined),
  );
  const observed = desktop
    ? operation?.delivery === "delivered_verified" ||
      operation?.outcome === "window_reused" ||
      data?.verified === true ||
      source?.verified === true ||
      !!source?.system ||
      // A launch lists the window it opened.
      (action === "desktop.launch" &&
        rows(source?.windows).some(({ app, id }) =>
          sameTarget({ app: String(app), windowId: String(id) }),
        )) ||
      (!!next && !next.error && sameTarget(next))
    : // Services answer with the record or state they saved.
      source?.verified === true || reachedFinalState(source) || saved;
  return { effect: "applied", observed };
}

/** Reads that describe tools or the computer, never the state a call left behind. */
export const NOT_EVIDENCE: ReadonlySet<string> = new Set([
  "tools.search",
  "tools.list",
  "tools.describe",
  "tools.selfCheck",
  "desktop.status",
  "desktop.apps.list",
  "desktop.monitors.list",
]);
/** A read whose successful answer shows the state something is in. */
export function observes(call: Call, value: unknown): boolean {
  const source = row(value);
  const data = row(source?.data);
  return (
    callReadOnly(call) &&
    !NOT_EVIDENCE.has(call.action) &&
    row(source?.waitResult)?.found !== false &&
    row(source?.operation)?.ok !== false &&
    // A look through the operator that returned neither the window nor any of its text.
    (row(data?.observation)?.unavailable !== true ||
      rows(data?.steps).some((step) => !!step.text)) &&
    !uncertain(value)
  );
}
