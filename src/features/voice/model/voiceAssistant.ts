type Decision =
  | { type: "reply"; text: string }
  | { type: "tool"; name: string; args: Record<string, unknown> };

const MAX_OUTPUT = 64_000;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Only an exact structured decision can reach the application dispatcher. */
export function parseVoiceAssistantDecision(output: string): Decision {
  if (output.length > MAX_OUTPUT) throw new Error("The voice assistant response is too large.");
  let value: unknown;
  try {
    value = JSON.parse(output.trim());
  } catch {
    throw new Error("The voice assistant response could not be read. Please try again.");
  }
  if (!record(value)) throw new Error("The voice assistant response is invalid.");
  if (
    value.type === "reply" &&
    Object.keys(value).every((key) => key === "type" || key === "text") &&
    typeof value.text === "string" &&
    value.text.trim() &&
    value.text.length <= 4000
  )
    return { type: "reply", text: value.text.trim() };
  if (
    value.type === "tool" &&
    Object.keys(value).every((key) => ["type", "name", "args"].includes(key)) &&
    typeof value.name === "string" &&
    /^[a-zA-Z][a-zA-Z0-9_]{0,127}$/.test(value.name) &&
    record(value.args)
  )
    return { type: "tool", name: value.name, args: value.args };
  throw new Error("The voice assistant response is invalid.");
}
