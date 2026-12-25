import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";

/** Reading again is cheap below this time, so rows are not reused. */
const MIN_READ_MS = 3_000;
const MAX_AGE_MS = 60_000;
const MAX_CALLERS = 256;

type Program = { reads: unknown; code: string; requestId: string };
type Recent = { reads: string; requestId: string; queries: Set<string>; at: number };

const programOf = (input: Record<string, unknown>) => input.program as Program | undefined;

/** The query without its request ID, which is new for every query. */
const queryKey = (input: Record<string, unknown>) =>
  JSON.stringify({ ...input, program: { ...programOf(input), requestId: undefined } });

/**
 * Lets a caller refine the code of a slow query without reading every page again: the same reads
 * with other code continue under the request ID of the first query, whose replies the Host still
 * holds. The same query always reads again, so polling sees changes, and a write forgets the reads.
 */
export class BywireReuse {
  private readonly recent = new Map<string, Recent>();

  /** The plan to run, and the age of its rows when it continues an earlier query. */
  prepare(caller: string, input: Record<string, unknown>) {
    const program = programOf(input);
    const known = this.recent.get(caller);
    if (!program || !known) return { input };
    const ageMs = elapsedSince(known.at);
    if (ageMs > MAX_AGE_MS || known.reads !== JSON.stringify(program.reads)) return { input };
    if (known.queries.has(queryKey(input))) {
      this.recent.delete(caller);
      return { input };
    }
    return { input: { ...input, program: { ...program, requestId: known.requestId } }, ageMs };
  }

  /**
   * Records a query that started at `startedAt`. A failed one counts too: the Host keeps the pages
   * it did read, so the corrected query, or the same one again, reads only what is missing.
   */
  finished(caller: string, input: Record<string, unknown>, startedAt: number, ok: boolean) {
    const program = programOf(input);
    if (!program) return;
    const known = this.recent.get(caller);
    if (known?.requestId === program.requestId) {
      if (ok) known.queries.add(queryKey(input));
      return;
    }
    if (elapsedSince(startedAt) < MIN_READ_MS) return;
    this.recent.delete(caller);
    this.recent.set(caller, {
      reads: JSON.stringify(program.reads),
      requestId: program.requestId,
      queries: new Set(ok ? [queryKey(input)] : []),
      at: startedAt,
    });
    if (this.recent.size > MAX_CALLERS) this.recent.delete(this.recent.keys().next().value!);
  }

  forget(caller: string) {
    this.recent.delete(caller);
  }

  /** Runs a query, on earlier rows where that is safe, and says so in the reply. */
  async run(
    caller: string,
    given: Record<string, unknown>,
    execute: (input: Record<string, unknown>) => Promise<unknown>,
  ): Promise<unknown> {
    const { input, ageMs } = this.prepare(caller, given);
    const startedAt = monotonicNow();
    let reply: unknown;
    let failure: { error: unknown } | undefined;
    try {
      reply = await execute(input);
    } catch (error) {
      failure = { error };
    }
    const ok = !failure && (reply as { isError?: boolean } | undefined)?.isError !== true;
    const message = failure ? String(failure.error) : ok ? "" : JSON.stringify(reply);
    // A changed connection refuses the earlier request ID, so read again under the new one.
    if (ageMs !== undefined && message.includes("requestId was already used")) {
      this.forget(caller);
      return await execute(given);
    }
    this.finished(caller, input, startedAt, ok);
    if (failure) throw failure.error;
    return ok && ageMs !== undefined ? withNote(reply, ageMs) : reply;
  }
}

function withNote(reply: unknown, ageMs: number) {
  const result = reply as {
    structuredContent?: { data?: Record<string, unknown> };
    content?: { type: string; text?: string }[];
  };
  const envelope = result?.structuredContent;
  if (!envelope?.data) return reply;
  const before = JSON.stringify(envelope);
  const notes = [
    ...((envelope.data.notes as string[] | undefined) ?? []),
    `Rows are from your query ${Math.max(1, Math.round(ageMs / 1000))} s ago. Repeat the same query to read again.`,
  ];
  const next = { ...envelope, data: { ...envelope.data, notes } };
  return {
    ...result,
    structuredContent: next,
    content: result.content?.map((part) =>
      part.text === before ? { ...part, text: JSON.stringify(next) } : part,
    ),
  };
}
