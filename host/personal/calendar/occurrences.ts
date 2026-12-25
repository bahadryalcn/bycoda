import { PersonalError } from "../accounts";
import { untrustedOccurrences } from "../untrusted/run";
import type { Resource } from "./dav";
import type { Agenda } from "./time";

export async function occurrences(
  rows: Resource[],
  zone: string,
  start: number,
  end: number,
  signal: AbortSignal,
): Promise<Agenda> {
  if (!rows.length) return { items: [], unreadable: [] };
  const { unparsed, ...agenda } = await untrustedOccurrences(
    { rows: rows.map(({ data, eventId, etag }) => ({ data, eventId, etag })), zone, start, end },
    signal,
  );
  // Nothing at all is known, for example when a private link returns a web page.
  if (unparsed === rows.length) throw new PersonalError("Calendar data could not be read.");
  return agenda;
}
