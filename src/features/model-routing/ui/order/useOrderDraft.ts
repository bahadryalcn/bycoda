import { errorText } from "../../../../shared/lib/errors";
import { useEffect, useState } from "react";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import { retainedTransactionValue, useRetainedTransaction } from "../../model/retainedTransaction";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useT } from "../../../../shared/i18n";
import {
  HOST_MODEL_ROUTING,
  type ModelRoutingState,
} from "../../../../shared/model/host-contracts/model-routing";
import type { HostSettings } from "../../../tasks/public/hostSettings";
import {
  listMachineLimits,
  parseHostSettings,
  saveMachineLimits,
  settingsMachine,
} from "../../../tasks/public/hostSettings";
import { useModelRouting } from "../../model/modelRoutingClient";
import {
  findUnavailableOrderEntry,
  orderDraft,
  prepareOrderSave,
  sameOrderDraft,
  unavailableOrderEntryId,
  type OrderDraft,
} from "../../model/modelRoutingDraft";
import { isRoutingSaveConflict, routingSaveMessage } from "../../model/routingSaveConflict";
import { setupCatalogQuery } from "../../model/smartSetupCatalog";
import { pendingCatalogRefetchMs } from "../../../../shared/model/modelCatalogPolling";

export function useOrderSettings(machineId: string) {
  const routing = useModelRouting(machineId, true);
  const catalog = useQuery({
    ...setupCatalogQuery(machineId, "progressive"),
    refetchInterval: ({ state }) =>
      state.status === "success" && state.data?.pending?.length
        ? pendingCatalogRefetchMs(state.dataUpdateCount - 1)
        : false,
  });
  const limits = useQuery({
    queryKey: ["model-routing-limits", machineId],
    queryFn: async () => {
      const machine = await settingsMachine(machineId);
      if (!machine) throw new Error("Work limits are unavailable on this Host.");
      const [state] = await listMachineLimits([machine]);
      if (!state) throw new Error("The Host did not return work limits.");
      return { machine, state };
    },
    retry: false,
  });
  return { routing, limits, catalog };
}

function routingWithoutRoles(state: ModelRoutingState): string {
  const { version: _version, updatedAt: _updatedAt, roles: _roles, ...rest } = state;
  return JSON.stringify(rest);
}

type Settings = ReturnType<typeof useOrderSettings>;
type Baseline = { routing: ModelRoutingState; limits?: HostSettings };
const defaultLimits = parseHostSettings({});

const baselineDraft = ({ routing, limits }: Baseline) =>
  orderDraft(routing, limits ?? defaultLimits);

/** One editing transaction; each separate Host acknowledgement becomes its own baseline. */
export function useOrderDraft(settings: Settings, initial: Baseline, machineId: string) {
  const t = useT();
  const client = useQueryClient();
  const [baseline, setBaseline] = useRetainedTransaction(`order:${machineId}:baseline`, initial);
  const [draft, setDraft] = useRetainedTransaction(
    `order:${machineId}:draft`,
    baselineDraft(initial),
  );
  const [pending, setPending] = useRetainedTransaction(`order:${machineId}:pending`, false);
  const [error, setError] = useRetainedTransaction(`order:${machineId}:error`, "");
  const [saveConflict, setSaveConflict] = useRetainedTransaction(
    `order:${machineId}:conflict`,
    false,
  );
  const [saved, setSaved] = useRetainedTransaction(`order:${machineId}:saved`, false);
  const [invalidFields, setInvalidFields] = useState<ReadonlySet<string>>(new Set());
  const [editError, setEditError] = useState("");
  const submitting = {
    get current() {
      return retainedTransactionValue<boolean>(`order:${machineId}:pending`) ?? false;
    },
    set current(value: boolean) {
      setPending(value);
    },
  };
  const base = baselineDraft(baseline);
  const dirty = !sameOrderDraft(draft, base);
  // Query notifications can lag a mutation's acknowledgement by one render.
  const observedRouting = settings.routing.state;
  const latestRouting =
    observedRouting && observedRouting.version >= baseline.routing.version
      ? observedRouting
      : baseline.routing;
  const latestLimits =
    client.getQueryData<{ state: HostSettings }>(["model-routing-limits", machineId])?.state ??
    settings.limits.data?.state ??
    baseline.limits;
  const changedElsewhere =
    latestRouting.version !== baseline.routing.version ||
    (baseline.limits !== undefined &&
      (latestLimits?.maxRunningTasks !== baseline.limits.maxRunningTasks ||
        latestLimits?.dailyAgentMinutes !== baseline.limits.dailyAgentMinutes));
  // What the retained transaction must catch up with, decided from this render's values and applied
  // after commit: writing the shared store during render updates other mounted editors mid-render.
  let sync: { baseline: Baseline; draft: OrderDraft; clearSaved?: boolean } | undefined;
  // The first successful limits read fills only fields the editor could not previously edit.
  if (!pending && !baseline.limits && latestLimits) {
    const limits = orderDraft(baseline.routing, latestLimits).limits;
    sync = { baseline: { ...baseline, limits: latestLimits }, draft: { ...draft, limits } };
  }
  // Refresh clean forms; background reads must never replace unsaved edits.
  else if (!pending && !dirty && changedElsewhere) {
    const next = { routing: latestRouting, limits: latestLimits };
    sync = { baseline: next, draft: baselineDraft(next), clearSaved: true };
  }
  // Who uses what saves the same document from the same screen. When only its job choices
  // moved and this draft left them alone, carry the draft onto the new version.
  else if (
    !pending &&
    dirty &&
    !saveConflict &&
    latestRouting.version !== baseline.routing.version &&
    latestLimits?.maxRunningTasks === baseline.limits?.maxRunningTasks &&
    latestLimits?.dailyAgentMinutes === baseline.limits?.dailyAgentMinutes &&
    routingWithoutRoles(latestRouting) === routingWithoutRoles(baseline.routing) &&
    JSON.stringify(draft.routing.roles) === JSON.stringify(baseline.routing.roles)
  ) {
    sync = {
      baseline: { routing: latestRouting, limits: baseline.limits },
      draft: {
        ...draft,
        routing: { ...draft.routing, roles: structuredClone(latestRouting.roles) },
      },
    };
  }
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Catches the retained editing transaction up with the Host's latest acknowledgement after commit.
  useEffect(() => {
    if (!sync) return;
    setBaseline(sync.baseline);
    setDraft(sync.draft);
    if (sync.clearSaved) setSaved(false);
  }, [sync, setBaseline, setDraft, setSaved]);
  const conflict = saveConflict || (dirty && changedElsewhere && !pending);
  const unavailable = findUnavailableOrderEntry(
    draft.routing.entries,
    settings.catalog.data,
    baseline.routing.entries,
  );
  let validation = "";
  try {
    prepareOrderSave(draft);
    if (unavailable)
      validation = t("Model {p0} is unavailable on this Host (entry {p1}).", {
        p0: unavailable.model,
        p1: unavailable.id,
      });
  } catch (cause) {
    validation = errorText(cause);
  }
  // A typed limit the draft could not take is not in the draft, so Save would drop it silently.
  if (invalidFields.size) validation = t("Fix the highlighted limit before saving.");

  /** Fields call this by key when they start or stop showing an unparsable value. */
  function fieldInvalid(key: string, invalid: boolean) {
    setInvalidFields((current) => {
      if (current.has(key) === invalid) return current;
      const next = new Set(current);
      if (invalid) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  function change(next: OrderDraft) {
    if (submitting.current) return;
    setDraft(next);
    setError("");
    setEditError("");
    setSaved(false);
  }

  /** Applies an edit; returns false (and shows the message) when it throws. */
  function edit(operation: (current: OrderDraft) => OrderDraft): boolean {
    if (submitting.current) return false;
    try {
      change(operation(draft));
      return true;
    } catch (cause) {
      setEditError(errorText(cause));
      return false;
    }
  }

  function revert() {
    if (submitting.current) return;
    setBaseline({ routing: latestRouting, limits: latestLimits });
    setDraft(baselineDraft({ routing: latestRouting, limits: latestLimits }));
    setError("");
    setEditError("");
    setSaveConflict(false);
    setSaved(false);
  }

  async function reload() {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    try {
      const [, result] = await Promise.all([
        client.refetchQueries(
          { queryKey: [HOST_MODEL_ROUTING, machineId], exact: true },
          { throwOnError: true },
        ),
        settings.limits.refetch(),
      ]);
      if (result.error && baseline.limits) throw result.error;
      const routing = client.getQueryData<ModelRoutingState>([HOST_MODEL_ROUTING, machineId]);
      if (!routing) throw new Error("Models could not be read.");
      const next = { routing, limits: result.data?.state };
      setBaseline(next);
      setDraft(baselineDraft(next));
      setError("");
      setSaveConflict(false);
      setSaved(false);
    } catch (cause) {
      setError(presentRemoteError(cause, { explicit: true }));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  /** True only once the Host acknowledged the whole draft; any refusal keeps it and says why. */
  async function save(): Promise<boolean> {
    if (submitting.current || !dirty || conflict || validation) return false;
    const input = prepareOrderSave(draft);
    const before = prepareOrderSave(base);
    submitting.current = true;
    setPending(true);
    setError("");
    let acknowledged = baseline;
    let routingSaved = false;
    // Only a refused routing save can mean a stale document; the limits save has no version.
    let savingRouting = false;
    try {
      if (JSON.stringify(input.routing) !== JSON.stringify(before.routing)) {
        savingRouting = true;
        const state = await settings.routing.save.mutateAsync({
          expectedVersion: baseline.routing.version,
          draft: input.routing,
        });
        savingRouting = false;
        acknowledged = { ...acknowledged, routing: state };
        routingSaved = true;
        setBaseline(acknowledged);
      }
      if (JSON.stringify(input.limits) !== JSON.stringify(before.limits)) {
        const machine = settings.limits.data?.machine;
        if (!machine) throw new Error("Work limits are unavailable on this Host.");
        const state = await saveMachineLimits(machine, input.limits);
        acknowledged = { ...acknowledged, limits: state };
        client.setQueryData(["model-routing-limits", machineId], {
          machine,
          state,
        });
      }
      setBaseline(acknowledged);
      setDraft(baselineDraft(acknowledged));
      setSaved(true);
      return true;
    } catch (cause) {
      const message = routingSaveMessage(errorText(cause));
      setSaveConflict(savingRouting && isRoutingSaveConflict(cause));
      setError(routingSaved ? `Models saved; work limits were not saved. ${message}` : message);
      return false;
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }
  return {
    draft,
    /** The acknowledged document as a draft; changes are listed against it. */
    base,
    change,
    edit,
    pending,
    dirty,
    conflict,
    validation,
    fieldInvalid,
    editError,
    error,
    invalidEntryId: unavailable?.id ?? unavailableOrderEntryId(error),
    saved,
    save,
    revert,
    reload,
  };
}
