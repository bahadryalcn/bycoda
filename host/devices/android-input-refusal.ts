import type { ChildProcess } from "node:child_process";

/** "Injecting input events requires … INJECT_EVENTS permission", with older Android wordings. */
const REFUSED = /\bInjecting\b[^\n]{0,200}\bINJECT_EVENTS\b/;
/** Covers a message split between two chunks. */
const TAIL_CHARS = 240;

/**
 * The phone refuses input from a computer. Some makers keep that behind a developer option of
 * its own, so the picture works while every tap and key is dropped.
 */
export class DeviceInputRefusedError extends Error {
  constructor() {
    super(
      'DEVICE_INPUT_NOT_ALLOWED: The phone refused input from this computer. In the phone\'s Developer options, turn on "USB debugging (Security settings)" or "Disable permission monitoring", then restart the phone.',
    );
    this.name = "DeviceInputRefusedError";
  }
}

export const isInputRefusal = (output: string) => REFUSED.test(output);

/** Calls `refused` for each refusal the device's input server prints; it answers in no other way. */
export function onInputRefused(
  server: Partial<Pick<ChildProcess, "stdout" | "stderr">>,
  refused: () => void,
) {
  for (const stream of [server.stdout, server.stderr]) {
    let tail = "";
    stream?.on("data", (chunk: Buffer) => {
      const text = tail + chunk.toString();
      const found = isInputRefusal(text);
      tail = found ? "" : text.slice(-TAIL_CHARS);
      if (found) refused();
    });
  }
}
