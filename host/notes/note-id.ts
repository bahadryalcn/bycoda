import { HostDomainRefusalError } from "../domains/context";

/** A note request the Host refuses before reading or writing anything. */
export function invalidNote(message: string): HostDomainRefusalError {
  return new HostDomainRefusalError("COMMAND_INVALID", "validation", false, message);
}

/** Note ids become file names and SQL keys; keep them to one safe, bounded alphabet. */
export function noteIdentifier(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(value))
    throw invalidNote("Invalid note ID");
  return value;
}
