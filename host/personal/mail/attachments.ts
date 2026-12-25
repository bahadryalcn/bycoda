import { createHash } from "node:crypto";
import { PersonalError } from "../errors";
import type { Letter } from "./smtp";

export type ReadAttachment = (
  path: string,
  limit: number,
  signal: AbortSignal,
) => Promise<{ filename: string; bytes: Uint8Array }>;
export async function attach(
  message: Letter,
  paths: string[] | undefined,
  read: ReadAttachment | undefined,
  signal: AbortSignal,
) {
  const files = [];
  const review = [];
  let remaining = 10 * 1024 * 1024;
  for (const path of paths ?? []) {
    if (!read) throw new PersonalError("Assistant folder access required.");
    signal.throwIfAborted();
    const { filename, bytes } = await read(path, remaining, signal);
    if (
      !filename ||
      filename.length > 255 ||
      // oxlint-disable-next-line no-control-regex -- rejects control characters in mail data
      /[/\\\x00-\x1f\x7f]/.test(filename) ||
      bytes.byteLength > remaining
    )
      throw new PersonalError("Invalid attachment or total over 10 MiB.");
    const content = Buffer.from(bytes);
    remaining -= content.length;
    files.push({ filename, content });
    review.push({
      filename,
      size: content.length,
      sha256: createHash("sha256").update(content).digest("hex"),
    });
  }
  return {
    message: { ...message, attachments: files },
    review: { ...message, attachments: review },
  };
}
