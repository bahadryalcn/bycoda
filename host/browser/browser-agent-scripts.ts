/** Agent page scripts (browser.evaluate). Runs only with the owner's switch on and in the isolated
 * browser profile, so a script never sees the owner's imported sign-ins. Page content stays
 * untrusted: the result is data for the agent, never an instruction. */

export const BROWSER_SCRIPT_TIMEOUT_MS = 15_000;
export const BROWSER_SCRIPT_MAX_EXPRESSION = 16_000;
export const BROWSER_SCRIPT_MAX_RESULT = 64 * 1024;

export const BROWSER_SCRIPTS_OFF =
  "BROWSER_SCRIPTS_OFF: The owner turned off agent page scripts in Settings > Conversation tools > Browser.";
export const BROWSER_SCRIPTS_PROFILE =
  "BROWSER_SCRIPTS_PROFILE: Page scripts run only in the isolated browser profile. Open the page again with profile isolated.";

/** Validates browser.evaluate parameters. */
export function parseScriptParams(params: Record<string, unknown>) {
  const { expression, awaitPromise = true } = params;
  if (
    typeof expression !== "string" ||
    !expression.trim() ||
    expression.length > BROWSER_SCRIPT_MAX_EXPRESSION ||
    expression.includes("\0")
  )
    throw new Error(
      `expression must be 1 to ${BROWSER_SCRIPT_MAX_EXPRESSION} characters of JavaScript.`,
    );
  if (typeof awaitPromise !== "boolean") throw new Error("awaitPromise must be true or false.");
  return { expression, awaitPromise };
}

export type ScriptOutcome = { text: string; truncated: boolean };

/** Source for Playwright's string evaluation, which runs through the DevTools protocol and so is not
 * blocked by a page's Content-Security-Policy (an in-page eval would be). The page serializes the
 * value as JSON and caps it, so a huge value never crosses to the Host. `expression` is one
 * JavaScript expression; the newline keeps a trailing line comment from swallowing the wrapper. */
export function scriptSource(expression: string, awaitPromise: boolean, max: number): string {
  return `(async () => {
  const value = ${awaitPromise ? "await " : ""}(
${expression}
  );
  let text;
  try {
    text = JSON.stringify(value, (_key, item) =>
      typeof item === "bigint"
        ? item + "n"
        : typeof item === "function" || typeof item === "symbol"
          ? String(item)
          : item,
    );
  } catch {
    text = JSON.stringify("[Unserializable: " + String(value).slice(0, 200) + "]");
  }
  const json = text === undefined ? "null" : text;
  return { text: json.slice(0, ${max}), truncated: json.length > ${max} };
})()`;
}

/** Bounds what the page returned: at most 64 KiB of UTF-8, with `truncated` set when cut. */
export function shapeScriptResult(outcome: unknown): { result: string; truncated?: true } {
  if (
    !outcome ||
    typeof outcome !== "object" ||
    typeof (outcome as ScriptOutcome).text !== "string"
  )
    throw new Error("The page returned an unreadable script result.");
  const { text, truncated } = outcome as ScriptOutcome;
  const bytes = Buffer.from(text, "utf8");
  if (bytes.byteLength <= BROWSER_SCRIPT_MAX_RESULT)
    return { result: text, ...(truncated ? { truncated: true as const } : {}) };
  // Cut on a character boundary so the decoded text never grows past the limit.
  let end = BROWSER_SCRIPT_MAX_RESULT;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return { result: bytes.subarray(0, end).toString("utf8"), truncated: true };
}
