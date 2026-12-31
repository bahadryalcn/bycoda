import {
  localDateFor,
  type ActivitySummary,
  type ActivityTotals,
} from "@bycoda/account-contracts/activity";
import { useEffect, useMemo, useRef, useState } from "react";
import { dateTimeFormat } from "../../../shared/lib/intl";
import { accountApi, reportAccountFailure, useAccountState } from "../../account";
import { useRemoteMachines } from "../../connections/public/connections";
import { loadCombinedActivity, machineRefs, type MachineActivity } from "../model/machineActivity";

const REFRESH_MS = 60_000;

/** `all`: the account's cloud summary over every device. `machines`: this machine plus connected Hosts. */
export type ActivityScope = "all" | "machines";

export type DeviceActivity = { id: string; name: string | null; totals: ActivityTotals };

export type ActivityOverview = {
  /** Where the figures come from: the cloud (signed in, scope `all`) or the machines read directly. */
  source: "cloud" | "machines";
  scope: ActivityScope;
  setScope: (scope: ActivityScope) => void;
  /** Offered only while signed in. */
  canChooseScope: boolean;
  summary: ActivitySummary | null;
  failed: boolean;
  /** Cloud summary failed before any cloud success, so machine figures are shown instead. */
  fallback: boolean;
  /** A refresh failed while retaining previously loaded totals from the active source. */
  stale: boolean;
  /** Per-machine totals (source `machines`). */
  machines: MachineActivity[];
  /** Per-device totals (source `cloud`). */
  devices: DeviceActivity[];
};

type Loader<T> = { key: string; load: () => Promise<T> };
const idle = () => Promise.resolve();

/**
 * Loads now and every minute while `loader` is set; `loader.key` identifies what it loads.
 * At most one load is in flight, ticks are skipped while the document is hidden, and it reloads
 * once when the window becomes visible again. `reload` reads at once, or joins the read already in
 * flight. `onError` fires on the first failure after a success.
 */
function usePolled<T>(loader: Loader<T> | null, onError?: (error: unknown) => void) {
  const [state, setState] = useState<{ key: string | null; value: T | null; failed: boolean }>({
    key: null,
    value: null,
    failed: false,
  });
  const key = loader?.key ?? null;
  const load = loader?.load;
  const read = useRef<() => Promise<void>>(idle);
  useEffect(() => {
    if (key === null || !load) {
      setState({ key: null, value: null, failed: false });
      return;
    }
    setState((current) =>
      current.key === key && !current.failed
        ? current
        : { key, value: current.key === key ? current.value : null, failed: false },
    );
    let cancelled = false;
    let pending: Promise<void> | null = null;
    let failing = false;
    const attempt = async () => {
      try {
        const value = await load();
        failing = false;
        if (!cancelled) setState({ key, value, failed: false });
      } catch (error) {
        if (!cancelled)
          setState((current) => ({
            key,
            value: current.key === key ? current.value : null,
            failed: true,
          }));
        if (!failing) {
          failing = true;
          onError?.(error);
        }
      }
    };
    const run = () => {
      if (pending) return pending;
      if (document.hidden) return idle();
      pending = attempt().finally(() => {
        pending = null;
      });
      return pending;
    };
    read.current = run;
    run().catch(() => undefined);
    const timer = setInterval(() => run().catch(() => undefined), REFRESH_MS);
    // Reload once on return to the foreground; the in-flight guard keeps this from overlapping a tick.
    const onVisible = () => {
      if (!document.hidden) run().catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      read.current = idle;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // `key` stands for the loader; `load` is a new closure on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see above
  }, [key]);
  const reload = () => read.current();
  return state.key === key
    ? { value: state.value, failed: state.failed, reload }
    : { value: null, failed: false, reload };
}

const zone = () => dateTimeFormat().resolvedOptions().timeZone;

/**
 * Active-time figures for the card. Signed out (guest): this machine plus every connected
 * machine, merged per day by union like the account does. Signed in: the cloud summary of all
 * the account's devices, with the machine view selectable; if the cloud cannot answer, the
 * machine view is shown instead.
 */
export function useActivityOverview(): ActivityOverview & {
  /** Reads the active source now; resolves once every read has settled. */
  reload: () => Promise<void>;
} {
  const account = useAccountState();
  const signedIn = account.phase === "signed-in";
  const [choice, setScope] = useState<ActivityScope>("all");
  const { machines } = useRemoteMachines();
  const refs = useMemo(() => machineRefs(machines), [machines]);
  // Device names survive ticks; the device list is fetched only when a summary device is unknown.
  const deviceNames = useRef(new Map<string, string>());

  const local = usePolled(
    refs.length > 0
      ? {
          key: refs.map((ref) => ref.id).join("|"),
          load: async () => {
            const timeZone = zone();
            const combined = await loadCombinedActivity(
              refs,
              localDateFor(new Date(), timeZone),
              timeZone,
            );
            if (!combined.machines.some((machine) => machine.status === "ok")) {
              throw new Error("No machine answered.");
            }
            return combined;
          },
        }
      : null,
  );
  const wantsCloud = signedIn && choice === "all";
  const cloud = usePolled(
    wantsCloud
      ? {
          key: "cloud",
          load: async () => {
            const timeZone = zone();
            const api = accountApi();
            const summary = await api.getActivitySummary({
              query: { timeZone, date: localDateFor(new Date(), timeZone) },
            });
            const names = deviceNames.current;
            if ((summary.perDevice ?? []).some((entry) => !names.has(entry.deviceId))) {
              try {
                for (const device of (await api.listDevices()).items) {
                  names.set(device.id, device.name);
                }
              } catch {
                // Names are decoration; ids still identify the devices.
              }
            }
            return { summary, names };
          },
        }
      : null,
    reportAccountFailure,
  );

  const useCloud = wantsCloud && cloud.value !== null;
  const devices: DeviceActivity[] = useCloud
    ? (cloud.value?.summary.perDevice ?? []).map((entry) => ({
        id: entry.deviceId,
        name: cloud.value?.names.get(entry.deviceId) ?? null,
        totals: { today: entry.today, week: entry.week, month: entry.month, year: entry.year },
      }))
    : [];
  const summary = useCloud ? (cloud.value?.summary ?? null) : (local.value?.summary ?? null);
  const fallback = wantsCloud && !useCloud && cloud.failed && local.value !== null;
  const stale = (useCloud && cloud.failed) || (!useCloud && local.value !== null && local.failed);
  const failed =
    summary === null &&
    (wantsCloud ? cloud.failed && (refs.length === 0 || local.failed) : local.failed);
  return {
    source: useCloud ? "cloud" : "machines",
    scope: signedIn ? choice : "machines",
    setScope,
    canChooseScope: signedIn,
    summary,
    failed,
    fallback,
    stale,
    machines: local.value?.machines ?? [],
    devices,
    reload: () => Promise.all([local.reload(), cloud.reload()]).then(() => undefined),
  };
}
