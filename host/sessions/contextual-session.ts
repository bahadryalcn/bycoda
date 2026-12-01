import { createHash } from "node:crypto";
import {
  DELEGATION_LIMITS,
  isReservedDelegationKey,
} from "../../src/shared/model/host-contracts/delegation";
import type {
  HostSession,
  ContextualSessionInput,
  ContextualSessionPreview,
  RemoteProvider,
} from "../../src/features/connections/model/protocol";
import {
  buildDeterministicHandoff,
  sessionThroughTurn,
} from "../../src/features/sessions/model/handoff";
import {
  buildSecondOpinionRequest,
  harnessForTurn,
  SECOND_OPINION_MAX_CHARS,
  shortFilePath,
  shortUserRequest,
  turnEditedFiles,
} from "../../src/features/sessions/model/secondOpinion";
import { runtimeModeUnavailableReason } from "../../src/features/sessions/model/session";

/** The most that a handoff card takes (`readHandoffCard`). */
const HANDOFF_MAX_CHARS = 16_000;
/** Block ids that the preview lists. The digest always covers all of them. */
const LISTED_BLOCKS = 200;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, canonical(entry)]),
    );
  return value;
}

/** Exact context from the authoritative source; never binds or invokes a provider. */
export function previewContextualSession(
  source: HostSession,
  input: ContextualSessionInput,
): ContextualSessionPreview {
  if (source.session.id !== input.sessionId || source.revision !== input.expectedRevision)
    throw new Error("The source conversation changed. Review the context again.");
  if (source.status === "running" || source.session.busy || source.session.worktreeRemoved)
    throw new Error("Wait for the source conversation to finish before transferring context.");
  const unavailableMode = runtimeModeUnavailableReason(input.harness, source.session.runtimeMode);
  if (unavailableMode) throw new Error(unavailableMode);
  const blocks = source.session.blocks;
  const selected = blocks.findIndex((block) => block.id === input.sourceBlockId);
  const reply = blocks[selected];
  if (
    !reply ||
    !["assistant", "plan", "tasks"].includes(reply.role) ||
    reply.streaming ||
    reply.draft ||
    reply.internal ||
    !reply.text.trim()
  )
    throw new Error("Select a completed reply from the source conversation.");
  let start = selected;
  while (start >= 0 && blocks[start]?.role !== "user") start--;
  if (start < 0) throw new Error("The selected reply has no source request.");
  let end = selected + 1;
  while (end < blocks.length && blocks[end]?.role !== "user") end++;
  const turn = blocks.slice(start, end).filter((block) => !block.draft && !block.internal);
  if (turn.some((block) => block.streaming))
    throw new Error("The selected turn is still streaming.");
  const from = harnessForTurn(blocks, turn, source.session.harness) as RemoteProvider;
  if (input.mode === "handoff" && input.harness === from)
    throw new Error(
      "Choose another provider for handoff. Account switching is not supported here.",
    );
  const sourceModel =
    turn.find((block) => block.role === "user")?.turnModel?.id ?? source.session.model;
  if (input.mode === "secondOpinion" && input.harness === from && input.model === sourceModel)
    throw new Error("Choose a different provider or model for a second opinion.");
  const cwd = source.session.worktreeCwd || source.session.cwd;
  const sliced = sessionThroughTurn(source.session, turn);
  const request = shortUserRequest(turn);
  const second =
    input.mode === "secondOpinion"
      ? buildSecondOpinionRequest({ from, to: input.harness, turn, cwd })
      : undefined;
  const contextText = second?.prompt ?? buildDeterministicHandoff(sliced);
  const files = turnEditedFiles(input.mode === "handoff" ? sliced.blocks : turn, cwd).map(
    shortFilePath,
  );
  const turnBlockIds = turn.map((block) => block.id);
  const sourceSettings = source.session.modelSettings ?? {};
  // What the turn holds is shortened above, so a long turn is never refused here. These check the
  // conversation's own fields, which must stay exact, and that the context fits its message.
  const boundedStrings: [unknown, number][] = [
    [source.session.id, 200],
    [source.projectId, 200],
    [cwd, 4096],
    [source.session.title, 10_000],
    [source.session.model, 200],
    [source.session.branch ?? "", 4096],
    [source.session.providerAccountId ?? "", 512],
    [contextText, second ? SECOND_OPINION_MAX_CHARS : HANDOFF_MAX_CHARS],
  ];
  if (
    Object.keys(sourceSettings).length > 20 ||
    Object.entries(sourceSettings).some(
      ([key, value]) =>
        key.length > 64 ||
        typeof value !== "string" ||
        value.length > (isReservedDelegationKey(key) ? DELEGATION_LIMITS.valueBytes : 128),
    ) ||
    boundedStrings.some(([value, limit]) => typeof value !== "string" || value.length > limit)
  )
    throw new Error("This conversation's details exceed the review limit.");
  // Bind exact outgoing content and its source identity, not unbounded historical tool output.
  // The independent revision check above still rejects a changed source before first adoption.
  const packet = JSON.stringify(
    canonical({
      source: {
        id: source.session.id,
        projectId: source.projectId,
        status: source.status,
        title: source.session.title,
        cwd,
        branch: source.session.branch,
        harness: source.session.harness,
        model: source.session.model,
        modelSettings: sourceSettings,
        runtimeMode: source.session.runtimeMode,
        providerAccountId: source.session.providerAccountId,
      },
      input: { ...input, expectedRevision: undefined },
      turnBlockIds,
      files,
      contextText,
    }),
  );
  const digest = createHash("sha256").update(packet).digest("hex");
  return {
    ...input,
    digest,
    sourceProvider: from,
    account: "host-default",
    cwd,
    projectId: source.projectId,
    runtimeMode: source.session.runtimeMode,
    request,
    files,
    turnBlockIds: turnBlockIds.slice(0, LISTED_BLOCKS),
    contextText,
    ...(second ? { secondOpinion: second.options.secondOpinion } : {}),
  };
}
