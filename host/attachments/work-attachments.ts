import { writtenByAgent } from "../../src/features/sessions/model/agentText";
import type { Block } from "../../src/features/sessions/model/session";
import { WorkAttachmentsSchema } from "../../src/shared/model/host-contracts/session-commands";
import { assertDomainAuthority, type HostDomainContext } from "../domains/context";
import type { HostStore } from "../store";
import type { AttachmentOwnership } from "./attachment-ownership";
import { parseRemoteAttachments, resolveAttachments } from "./attachments";

type Ports = {
  engine: { store: HostStore };
  attachmentOwnership: Pick<AttachmentOwnership, "assertUnboundUpload">;
};
type Call = (raw: unknown, context: HostDomainContext, options?: { legacy?: boolean }) => unknown;

/** A tool can opt into the owner's current turn, never pick a path or reach back into history. */
export function currentWorkFiles(blocks: readonly Block[]) {
  const block = blocks.findLast((candidate) => candidate.role === "user");
  if (
    !block?.attachments?.length ||
    block.internal ||
    block.draft ||
    block.ciContext ||
    block.questionAnswers?.length ||
    writtenByAgent(block)
  )
    throw new Error("No owner attachments on this message.");
  return parseRemoteAttachments(
    block.attachments.map(({ id, name, size, mimeType, kind }) => ({
      id,
      name,
      size,
      mimeType,
      kind,
    })),
  );
}

function workFiles(raw: unknown) {
  const list = (raw as { attachments?: unknown } | null)?.attachments;
  if (list === undefined) return [];
  const refs = parseRemoteAttachments(WorkAttachmentsSchema.parse(list));
  if (refs.some((ref) => ref.browserAnnotation))
    throw new Error("Attach the screenshot without session annotations.");
  return refs;
}

/** Check the actual upload before saving any work that may run unattended later. */
export async function validateWorkFiles(ports: Ports, input: unknown, context?: HostDomainContext) {
  const shared = workFiles(input);
  const steps = (input as { recipe?: { steps?: unknown } } | null)?.recipe?.steps;
  const lists = [shared];
  if (Array.isArray(steps)) {
    if (steps.length > 20) throw new Error("Too many recipe steps");
    for (const step of steps) lists.push(workFiles(step));
  }
  if (!lists.some((list) => list.length)) return;
  if (context) await assertDomainAuthority(context);
  for (const list of lists) {
    const merged = list === shared ? list : [...shared, ...list];
    if (
      merged.length > 20 ||
      new Set(merged.map((file) => file.id.toLowerCase())).size !== merged.length
    )
      throw new Error("Use up to 20 distinct attachments per task.");
    for (const ref of list) await ports.attachmentOwnership.assertUnboundUpload(ref.id);
    await resolveAttachments(ports.engine.store, list);
  }
  if (context) await assertDomainAuthority(context);
}

export function withWorkFiles<Save extends Call>(ports: Ports, key: string, save: Save): Save {
  return (async (raw, context, options) => {
    await validateWorkFiles(ports, (raw as Record<string, unknown> | null)?.[key], context);
    return save(raw, context, options);
  }) as Save;
}

/** Older mobile builds strictly parse work records. Preserve the canonical result for other peers. */
export function legacyWorkResult(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    let copy: unknown[] | undefined;
    value.forEach((item, index) => {
      const next = legacyWorkResult(item);
      if (next !== item) (copy ??= value.slice())[index] = next;
    });
    return copy ?? value;
  }
  const record = value as Record<string, unknown>;
  let copy: Record<string, unknown> | undefined;
  for (const [key, item] of Object.entries(record)) {
    if (key === "attachments" && Array.isArray(item)) {
      delete (copy ??= { ...record })[key];
    } else {
      const next = legacyWorkResult(item);
      if (next !== item) (copy ??= { ...record })[key] = next;
    }
  }
  return copy ?? value;
}
