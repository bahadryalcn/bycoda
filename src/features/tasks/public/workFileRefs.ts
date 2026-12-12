import { WorkAttachmentsSchema } from "../../../shared/model/host-contracts/session-commands";
import type { RemoteAttachment } from "../../connections/public/protocol";

/** Strict Host input. Omission leaves existing files alone, an empty array clears them. */
export function parseWorkFiles(value: unknown): { attachments?: RemoteAttachment[] } {
  return value === undefined ? {} : { attachments: WorkAttachmentsSchema.parse(value) };
}

/** Never serialize paths, thumbnail URLs, payloads or attachment readers into a work record. */
export function workFileRefs(files: readonly RemoteAttachment[] | undefined) {
  return files === undefined
    ? {}
    : {
        attachments: files.map(({ id, kind, name, mimeType, size }) => ({
          id,
          name,
          mimeType,
          kind,
          size,
        })),
      };
}
