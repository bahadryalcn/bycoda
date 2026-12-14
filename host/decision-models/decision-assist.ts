import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import {
  DECISION_ASSIST_MAX_STATE_BYTES,
  parseDecisionAssistParams,
  type DecisionAssistKind,
  type DecisionAssistParams,
  type DecisionAssistResult,
} from "../../src/shared/model/host-contracts/decision-assist";
import { DEFAULT_ADAPTER_LIMITS } from "./contract-adapters/common";
import type {
  DecisionAnswer,
  DecisionAnswerErrorCode,
  DecisionQuestion,
  DecisionRequest,
  DecisionService,
} from "./decision-types";

export type DecisionAssistSpec = {
  readonly kind: DecisionAssistKind;
  readonly title: string;
  readonly instructions: string;
};

/**
 * Advisory-only decision prompts for all ten Bycoda Decision features.
 * Every kind returns advice only and never approves actions, mutates tasks or switches providers.
 */
export const DECISION_ASSIST_SPECS: Readonly<Record<DecisionAssistKind, DecisionAssistSpec>> = {
  model: {
    kind: "model",
    title: "Cost-aware model suggestion",
    instructions:
      "Suggest the single most cost-effective model option that can reliably complete the described task. Prefer cheaper, faster options for routine, localized, or mechanical work; recommend higher-cost options only when complex architecture, subtle debugging, or high-risk reasoning clearly requires them. Advisory only; choose exactly one option key.",
  },
  session: {
    kind: "session",
    title: "New vs existing session",
    instructions:
      "Decide whether the described request belongs in an existing session (same topic, active codebase scope, and useful prior context) or should start a new session (unrelated topic, stale context, or risk of cross-task confusion). Advisory only; choose exactly one option key.",
  },
  error: {
    kind: "error",
    title: "Error class",
    instructions:
      "Classify the described failure or diagnostic output into the single most accurate error category based strictly on the provided evidence (such as transient/network/rate-limit, auth/permissions, invalid input/configuration, missing environment/tooling, or code/test regression). Advisory only; choose exactly one option key.",
  },
  loop: {
    kind: "loop",
    title: "Repeated agent action",
    instructions:
      "Assess whether the described sequence of recent agent actions shows an unproductive repetition loop versus meaningful incremental progress, and choose the single best advisory assessment. Never trigger approvals or switch providers; choose exactly one option key.",
  },
  completion: {
    kind: "completion",
    title: "Task completion evidence",
    instructions:
      "Evaluate whether the described diffs, verification checks, and outputs provide concrete evidence that the task requirements are satisfied, or whether evidence is incomplete, unverified, or failing. Never assume unrun checks passed. Advisory only; choose exactly one option key.",
  },
  context: {
    kind: "context",
    title: "Relevant context",
    instructions:
      "Select the single most relevant context candidate (file, note, document, session, or snippet) for answering or executing the described request based strictly on direct technical relevance. Advisory only; choose exactly one option key.",
  },
  mcp: {
    kind: "mcp",
    title: "MCP tool relevance",
    instructions:
      "Select the single most relevant MCP tool or server option for the described request based on tool capabilities and state, or pick a none/not-needed option when provided and no MCP tool clearly applies. Advisory only; choose exactly one option key.",
  },
  notification: {
    kind: "notification",
    title: "Notification priority",
    instructions:
      "Classify how urgently the described notification should surface to the owner (such as immediate interrupt, digest/batch, quiet log, or ignore) based on whether timely owner attention is genuinely needed. Advisory only; choose exactly one option key.",
  },
  git: {
    kind: "git",
    title: "Git to task",
    instructions:
      "Match the described Git activity (branch, commits, diff, or pull request) to the single most relevant task or outcome choice based on touched files, scope, and stated intent. Advisory only; never mutate tasks or Git state; choose exactly one option key.",
  },
  visual: {
    kind: "visual",
    title: "UI regression review",
    instructions:
      "Review the described UI layout or visual comparison evidence and choose the single best regression assessment (such as regression detected, acceptable/expected change, or needs manual inspection) based strictly on observed evidence. Advisory only; choose exactly one option key.",
  },
};

const ASSIST_STEP_TIMEOUT_MS = 12_000;
const utf8Encoder = new TextEncoder();

/** Builds the System One choice question for one advisory assist kind and choice map. */
export function buildDecisionAssistQuestion(
  kind: DecisionAssistKind,
  choices: Record<string, string>,
): Extract<DecisionQuestion, { type: "choice" }> {
  return {
    type: "choice",
    instructions: DECISION_ASSIST_SPECS[kind].instructions,
    criteria: choices,
  };
}

/**
 * Builds the gateway DecisionRequest for a single-round assist question.
 * Always marks `personalData: true` (honoring `localOnlyPersonalData`) and `remoteHttpsApiOnly: true`
 * (using only explicitly configured remote HTTPS API routes, never local models in product).
 */
export function buildDecisionAssistRequest(
  params: DecisionAssistParams,
  questions: Record<string, DecisionQuestion> = {
    assist: buildDecisionAssistQuestion(params.kind, params.choices),
  },
): DecisionRequest {
  return {
    taskType: "generic",
    personalData: true,
    remoteHttpsApiOnly: true,
    state: { kind: params.kind, context: params.state },
    questions,
    timeoutMs: ASSIST_STEP_TIMEOUT_MS,
  };
}

type AnswerEntry = DecisionAnswer | { error: DecisionAnswerErrorCode } | undefined;

function mapAnswer(
  entry: AnswerEntry,
  allowedChoices: Record<string, string>,
): DecisionAssistResult {
  if (!entry) return { choice: null, confidence: 0, status: "unavailable" };
  if ("error" in entry) {
    return {
      choice: null,
      confidence: 0,
      status: entry.error === "below_threshold" ? "below_threshold" : "unavailable",
    };
  }
  if (
    typeof entry.value !== "string" ||
    !Object.hasOwn(allowedChoices, entry.value) ||
    typeof entry.confidence !== "number" ||
    !Number.isFinite(entry.confidence) ||
    entry.confidence < 0 ||
    entry.confidence > 1
  ) {
    return { choice: null, confidence: 0, status: "unavailable" };
  }
  return { choice: entry.value, confidence: entry.confidence, status: "ok" };
}

/**
 * Runs one advisory `decision.assist` call through the existing DecisionService gateway.
 *
 * - Validates input bounds (<= 16 KiB UTF-8 state, 2..32 ASCII id choices).
 * - Uses only explicitly configured remote HTTPS API routes and respects `localOnlyPersonalData`.
 * - Supports 2..16 choices in one gateway call and 17..32 choices via a 2-round tournament so every
 *   valid contract size fits within `DEFAULT_ADAPTER_LIMITS.maxChoices` (16).
 */
export async function runDecisionAssist(
  decisions: Pick<DecisionService, "decide">,
  rawParams: unknown,
): Promise<DecisionAssistResult> {
  const params = parseDecisionAssistParams(rawParams);
  const entries = Object.entries(params.choices);
  const maxChoices = DEFAULT_ADAPTER_LIMITS.maxChoices;

  if (entries.length <= maxChoices) {
    const result = await decisions.decide(buildDecisionAssistRequest(params));
    return mapAnswer(result.answers.assist, params.choices);
  }

  // 17..32 choices split into two balanced groups (each <= 16) sent in one batched gateway call.
  const mid = Math.ceil(entries.length / 2);
  const firstChoices = Object.fromEntries(entries.slice(0, mid));
  const secondChoices = Object.fromEntries(entries.slice(mid));
  const roundOne = await decisions.decide(
    buildDecisionAssistRequest(params, {
      group_0: buildDecisionAssistQuestion(params.kind, firstChoices),
      group_1: buildDecisionAssistQuestion(params.kind, secondChoices),
    }),
  );

  const first = mapAnswer(roundOne.answers.group_0, firstChoices);
  const second = mapAnswer(roundOne.answers.group_1, secondChoices);

  // Never pick a finalist if the other half of the choices could not be evaluated.
  if (first.status === "unavailable" || second.status === "unavailable") {
    return { choice: null, confidence: 0, status: "unavailable" };
  }
  if (first.status === "ok" && first.choice && second.status === "ok" && second.choice) {
    const finalists: Record<string, string> = {
      [first.choice]: params.choices[first.choice],
      [second.choice]: params.choices[second.choice],
    };
    const runoff = await decisions.decide(
      buildDecisionAssistRequest(params, {
        assist: buildDecisionAssistQuestion(params.kind, finalists),
      }),
    );
    return mapAnswer(runoff.answers.assist, finalists);
  }
  if (first.status === "ok" && first.choice) return first;
  if (second.status === "ok" && second.choice) return second;
  return { choice: null, confidence: 0, status: "below_threshold" };
}

/** Bounds structured advisory state text to fit within the 16 KiB UTF-8 wire limit. */
export function boundAssistState(sections: ReadonlyArray<[label: string, value: string]>): string {
  const raw = sections
    .map(([label, value]) => [label.trim(), value.trim()] as const)
    .filter(([, value]) => value.length > 0)
    .map(([label, value]) => (label ? `${label}: ${value}` : value))
    .join("\n");
  if (utf8Encoder.encode(raw).byteLength <= DECISION_ASSIST_MAX_STATE_BYTES) return raw;
  // Binary-search grapheme count so even multi-byte grapheme clusters always fit within 16 KiB UTF-8.
  let low = 0;
  let high = raw.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = truncateGraphemes(raw, mid);
    if (utf8Encoder.encode(candidate).byteLength <= DECISION_ASSIST_MAX_STATE_BYTES) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return truncateGraphemes(raw, low);
}
