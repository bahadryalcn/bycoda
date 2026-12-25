import type { Account } from "../accounts";
import type { Network } from "../mail/smtp";
import { resources } from "./dav";
import { graphAgenda } from "./graph";
import { occurrences } from "./occurrences";
import type { EventRefs } from "./refs";
import type { Agenda } from "./time";

export async function agenda(
  a: Account,
  signal: AbortSignal,
  range: { start: string; end: string },
  network: Network,
  refs: EventRefs,
): Promise<Agenda> {
  const [start, end] = [Date.parse(range.start), Date.parse(range.end)];
  if (a.calendar?.kind === "graph") return graphAgenda(a, signal, start, end, network, refs);
  const rows = await resources(a, signal, range, network, refs);
  return occurrences(rows, a.timeZone, start, end, signal);
}
