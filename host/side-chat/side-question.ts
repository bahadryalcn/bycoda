import type { z } from "zod";
import type { SideQuestionParamsSchema } from "../../src/shared/model/host-contracts/side-chat";
import { buildBtwPrompt } from "../../src/features/sessions/model/btw";
import { BtwThreadError } from "../../src/features/sessions/model/btwError";
import type { Session } from "../../src/features/sessions/model/session";
import { registerBuiltinHarnesses } from "../../src/integrations/harness/core/register";
import { runHarnessTextPrompt } from "../../src/integrations/harness/core/registry";
import { sideQuestionRunInput } from "./run-input";
import { acquireHostSlot, releaseHostSlot } from "./run-slots";

type Params = z.output<typeof SideQuestionParamsSchema>;

/** Waiting for a free place and answering together, below the 150 s response limit. */
export const SIDE_QUESTION_TIMEOUT_MS = 120_000;
export const SIDE_QUESTION_BUSY_MESSAGE = "A side question is already running for this session.";
const sessionsInFlight = new Set<string>();

type Ports = {
  session(sessionId: string): Promise<{ session: Session }>;
  authorize(): Promise<void>;
  run?: typeof runHarnessTextPrompt;
  deadlineMs?: number;
};

/**
 * Answers one by-the-way question from a snapshot of the session, exactly like the desktop side thread:
 * an isolated, non-persistent text run that never writes to the session. `authorize` re-checks the
 * caller after the transcript is read and before the provider is started.
 */
export async function askSideQuestion(
  params: Params,
  ports: Ports,
  signal?: AbortSignal,
): Promise<{ answer: string }> {
  // One question per session at a time: a retry or double tap gets a clear refusal, not a second provider run.
  if (sessionsInFlight.has(params.sessionId)) throw new Error(SIDE_QUESTION_BUSY_MESSAGE);
  sessionsInFlight.add(params.sessionId);
  // Not every transport passes a signal, so this deadline also ends the wait for a place.
  // A question that expires there never starts a run.
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  let timedOut = false;
  const deadline = setTimeout(() => {
    timedOut = !controller.signal.aborted;
    cancel();
  }, ports.deadlineMs ?? SIDE_QUESTION_TIMEOUT_MS);
  try {
    // Waiting for a slot happens before the snapshot is read, so a queued question still reads the current transcript.
    await acquireHostSlot(controller.signal);
    try {
      return await answerSideQuestion(params, ports, controller.signal);
    } finally {
      releaseHostSlot();
    }
  } catch (error) {
    if (timedOut)
      throw new BtwThreadError("timedOut", "The side question took too long. Try again.");
    throw error;
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener("abort", cancel);
    sessionsInFlight.delete(params.sessionId);
  }
}

async function answerSideQuestion(
  params: Params,
  ports: Ports,
  signal: AbortSignal,
): Promise<{ answer: string }> {
  registerBuiltinHarnesses();
  const { session } = await ports.session(params.sessionId);
  const input = await sideQuestionRunInput(session);
  const lastBlock = session.blocks[session.blocks.length - 1];
  if (!lastBlock) throw new Error("The session has no messages yet.");
  const now = Date.now();
  const messages = [
    ...(params.history ?? []).map((message, index) => ({
      id: `h${index}`,
      role: message.role,
      text: message.text,
      createdAt: now,
    })),
    { id: "q", role: "user" as const, text: params.question, createdAt: now },
  ];
  const prompt = buildBtwPrompt({
    blocks: session.blocks,
    cwd: input.cwd,
    thread: {
      id: "side",
      sourceEndBlockId: lastBlock.id,
      createdAt: now,
      updatedAt: now,
      status: "running",
      messages,
    },
  });
  await ports.authorize();
  signal.throwIfAborted();
  const answer = await (ports.run ?? runHarnessTextPrompt)({
    ...input,
    prompt,
    timeoutMs: SIDE_QUESTION_TIMEOUT_MS,
    signal,
  });
  const trimmed = answer.trim();
  if (!trimmed) throw new Error("The agent returned no answer.");
  return { answer: trimmed.slice(0, 64000) };
}
