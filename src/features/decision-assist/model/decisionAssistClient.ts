import { remoteMachineFor, remoteRequest } from "../../connections/public/connections";
import { localHostRequest } from "../../connections/public/localHost";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { invalidateDecisionAssistAvailability } from "./decisionAssistAvailability";
import {
  DECISION_ASSIST_METHOD,
  DECISION_ASSIST_MIN_CHOICES,
  prepareDecisionAssistState,
  sanitizeDecisionAssistChoices,
  type DecisionAssistRequest,
  type DecisionAssistResponse,
  type DecisionAssistStatus,
} from "./decisionAssistTypes";

const VALID_STATUSES = new Set<DecisionAssistStatus>(["ok", "unavailable", "below_threshold"]);

/**
 * Normalizes the Host `decision.assist` response and guarantees `choice` is an own key of `choices`
 * only when `status === "ok"`.
 */
export function parseDecisionAssistResponse(
  raw: unknown,
  choices: Record<string, string>,
): DecisionAssistResponse {
  if (!raw || typeof raw !== "object") {
    return { choice: null, confidence: 0, status: "unavailable" };
  }
  const record = raw as Record<string, unknown>;
  const status: DecisionAssistStatus =
    typeof record.status === "string" && VALID_STATUSES.has(record.status as DecisionAssistStatus)
      ? (record.status as DecisionAssistStatus)
      : "unavailable";
  const rawConfidence = typeof record.confidence === "number" ? record.confidence : 0;
  const confidence = Number.isFinite(rawConfidence) ? Math.min(1, Math.max(0, rawConfidence)) : 0;
  const rawChoice = typeof record.choice === "string" ? record.choice : null;
  const validChoice =
    status === "ok" &&
    rawChoice !== null &&
    Object.prototype.hasOwnProperty.call(choices, rawChoice)
      ? rawChoice
      : null;
  return {
    choice: validChoice,
    confidence,
    status: status === "ok" && validChoice === null ? "below_threshold" : status,
  };
}

/**
 * Calls the hosted `decision.assist` RPC through the conventional Host RPC bridge (`userInitiated: true`).
 * Defense-in-depth: scrubs auth tokens and bounds state to 16 KiB and 2..32 ASCII choices before send.
 */
export async function requestDecisionAssist({
  cwd,
  machineId,
  request,
}: {
  cwd?: string;
  machineId?: string;
  request: DecisionAssistRequest;
}): Promise<DecisionAssistResponse> {
  const choices = sanitizeDecisionAssistChoices(request.choices);
  if (Object.keys(choices).length < DECISION_ASSIST_MIN_CHOICES) {
    throw new Error("Decision assist requires at least two choices.");
  }
  const prepared = prepareDecisionAssistState(request.state);
  if (!prepared.state) {
    throw new Error("Decision assist requires non-empty context.");
  }
  // Dynamic IDs can contain filenames, account names or session identifiers.
  // Keep the lookup local while preserving semantic names for fixed actions.
  const aliases = new Map<string, string>();
  const wireChoices: Record<string, string> = {};
  for (const [id, label] of Object.entries(choices)) {
    let wireId = id;
    if (/^(model|file|mcp|pending|notif)_/.test(id)) {
      let index = aliases.size;
      do {
        wireId = `option_${index++}`;
      } while (Object.prototype.hasOwnProperty.call(choices, wireId) || aliases.has(wireId));
      aliases.set(wireId, id);
    }
    wireChoices[wireId] = label;
  }
  const payload: DecisionAssistRequest = {
    kind: request.kind,
    state: prepared.state,
    choices: wireChoices,
  };

  let raw: unknown;
  if (machineId) {
    raw = await remoteRequest<unknown>(machineId, DECISION_ASSIST_METHOD, payload, false, true);
  } else {
    const remote = cwd ? parseRemotePath(cwd) : null;
    if (remote) {
      const machine = await remoteMachineFor(remote.environmentId);
      if (!machine) {
        return { choice: null, confidence: 0, status: "unavailable" };
      }
      raw = await remoteRequest<unknown>(
        machine.id,
        DECISION_ASSIST_METHOD,
        payload,
        false,
        true,
        remote.environmentId,
      );
    } else {
      raw = await localHostRequest<unknown>(DECISION_ASSIST_METHOD, payload, true);
    }
  }
  const result = parseDecisionAssistResponse(raw, wireChoices);
  if (result.status === "unavailable") invalidateDecisionAssistAvailability();
  const original = result.choice && aliases.get(result.choice);
  return original ? { ...result, choice: original } : result;
}
