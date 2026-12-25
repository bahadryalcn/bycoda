import { PersonalError } from "../errors";
import type { EventInput } from "../schema";
import { stamp } from "./dav";
const escapeText = (s: string) =>
  s
    .replace(/\\/g, "\\\\")
    .replace(/\r\n?|\n/g, "\\n")
    .replace(/[;,]/g, "\\$&");
function fold(s: string) {
  let line = "";
  let bytes = 0;
  for (const char of s) {
    const size = Buffer.byteLength(char);
    if (bytes + size > 75) {
      line += "\r\n ";
      bytes = 1;
    }
    line += char;
    bytes += size;
  }
  return line;
}
export function checkDates({ start, end }: { start?: string; end?: string }) {
  if (!start && !end) return;
  if (
    !start ||
    !end ||
    (start.length === 10) !== (end.length === 10) ||
    !(Date.parse(start) < Date.parse(end))
  )
    throw new PersonalError("Check event dates.", "invalid_arguments");
}
export function serialize(event: EventInput, organizer: string, uid: string, sequence: number) {
  checkDates(event);
  const date = event.start.length === 10;
  const format = (v: string) => (date ? ";VALUE=DATE:" + v.replaceAll("-", "") : ":" + stamp(v));
  const attendees = event.attendees ?? [];
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Bycoda//Calendar//EN",
    "BEGIN:VEVENT",
    "UID:" + escapeText(uid),
    "DTSTAMP:" + stamp(new Date().toISOString()),
    "SEQUENCE:" + sequence,
    "DTSTART" + format(event.start),
    "DTEND" + format(event.end),
    "SUMMARY:" + escapeText(event.title),
    ...(event.description ? ["DESCRIPTION:" + escapeText(event.description)] : []),
    ...(attendees.length
      ? ["ORGANIZER:mailto:" + organizer, ...attendees.map((v) => "ATTENDEE:mailto:" + v)]
      : ["CLASS:PRIVATE"]),
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ]
    .map(fold)
    .join("\r\n");
}
