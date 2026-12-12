import type { Automation, AutomationDraft } from "./automations";

/** Stable identity of an automation across local and machine-host sources. */
export function automationKey(automation: Pick<Automation, "id" | "host">): string {
  return JSON.stringify([automation.host?.machineId ?? null, automation.id]);
}

/** A draft keeps the machine ID separately from the saved automation. */
export function automationDraftKey(draft: Pick<AutomationDraft, "id" | "hostMachineId">): string {
  return JSON.stringify([draft.hostMachineId ?? null, draft.id]);
}

/**
 * The automation the editor acts on. An edit of a saved automation selects that automation;
 * once it leaves the list (deleted elsewhere, or its project hidden) the edit is `orphaned`
 * and nothing is selected, so Delete, Run and history never act on a fallback entry. Otherwise
 * the retained choice stands while the list is still arriving, then falls back to the first.
 */
export function automationSelection(
  automations: readonly Automation[],
  storedSelectedId: string | null,
  draft: Pick<AutomationDraft, "id" | "hostMachineId"> | null,
  loaded: boolean,
): { selectedId: string | null; orphaned: boolean } {
  const listed = (key: string) => automations.some((entry) => automationKey(entry) === key);
  if (draft?.id) {
    const key = automationDraftKey(draft);
    if (listed(key) || !loaded) return { selectedId: key, orphaned: false };
    return { selectedId: null, orphaned: true };
  }
  const selectedId =
    storedSelectedId && (!loaded || listed(storedSelectedId))
      ? storedSelectedId
      : automations[0]
        ? automationKey(automations[0])
        : null;
  return { selectedId, orphaned: false };
}
