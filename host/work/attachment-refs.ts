import type { RemoteAttachment } from "../../src/features/connections/model/protocol";
import { parseRemoteAttachments } from "../attachments/attachments";
import { legacyWorkResult } from "../attachments/work-attachments";
import { assertExpectedConfiguration } from "../configurationConflict";

function mentionsFiles(raw: unknown): boolean {
  const edit = raw as { attachments?: unknown; recipe?: { steps?: unknown } } | null;
  return (
    edit?.attachments !== undefined ||
    (Array.isArray(edit?.recipe?.steps) &&
      edit.recipe.steps.some((step) => step?.attachments !== undefined))
  );
}

/** Match the view an older editor received. A change to files always compares the full record. */
export function assertExpectedWorkEdit<T>(
  raw: unknown,
  previous: unknown,
  parse: (value: unknown) => T,
): void {
  const expected = (raw as { expectedConfiguration?: unknown }).expectedConfiguration;
  if (expected === undefined) return;
  const legacy = mentionsFiles(previous) && !mentionsFiles(expected) && !mentionsFiles(raw);
  assertExpectedConfiguration(raw, legacy ? legacyWorkResult(previous) : previous, parse);
}

/** Combine the shared inputs with a step or assignment's private files in delivery order. */
export function combineWorkAttachments(
  shared: RemoteAttachment[] = [],
  local: RemoteAttachment[] = [],
): RemoteAttachment[] {
  const files = new Map<string, RemoteAttachment>();
  for (const file of [...shared, ...local]) {
    const id = file.id.toLowerCase();
    const previous = files.get(id);
    if (
      previous &&
      (previous.name !== file.name ||
        previous.kind !== file.kind ||
        previous.size !== file.size ||
        previous.mimeType !== file.mimeType)
    )
      throw new Error("Conflicting attachment references.");
    if (!previous) files.set(id, file);
  }
  return parseRemoteAttachments([...files.values()]);
}
