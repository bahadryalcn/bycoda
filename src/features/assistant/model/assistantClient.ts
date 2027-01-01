import { useEffect, useRef, useSyncExternalStore } from "react";
import { hostToolRequest } from "../../connections/model/hostFeatureClient";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import { t, useLocale } from "../../../shared/i18n";
import { shareStructure } from "../../../shared/lib/shareStructure";
import { AssistantResponseValidationSchema } from "../../../shared/model/host-contracts/assistant";
import type {
  AssistantNote,
  AssistantRequest,
  AssistantResponse,
  AssistantSnapshot,
} from "../../../shared/model/host-contracts/assistant";
import { captureAssistantHostRead } from "./assistantHostRead";
import { withAssistantControlSource } from "./useAssistantControlSource";

type State = {
  snapshot: AssistantSnapshot | null;
  environmentId: string | null;
  loading: boolean;
  error: string;
};
let state: State = { snapshot: null, environmentId: null, loading: false, error: "" };
const listeners = new Set<() => void>();
let pending: Promise<void> | null = null;
/** Bumped when a mutation completes; a read that started under an older value predates it. */
let mutationGeneration = 0;
let consumers = 0;
let backgroundConsumers = 0;
let profileReaders = 0;
let profileOnlyPoll = false;
let skippedSnapshot = false;
let roomReaders = 0;
let historyRevision = 0;
let poller: ReturnType<typeof setInterval> | undefined;
/** Notifies only when a field actually changes, so repeated identical refreshes are silent. */
const emit = (patch: Partial<State>) => {
  if (Object.entries(patch).every(([key, value]) => state[key as keyof State] === value)) return;
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
/** Explicit refreshes show `loading`; background polls stay silent unless the data changes. */
function runRefresh(showLoading: boolean, periodic = false): Promise<void> {
  // An explicit refresh joining a profile check still needs the complete reply.
  if (!periodic) profileOnlyPoll = false;
  if (pending) return pending;
  profileOnlyPoll = periodic && profileReaders === consumers;
  if (showLoading) emit({ loading: true });
  const startedGeneration = mutationGeneration;
  pending = (async () => {
    let patch: Partial<State> = { loading: false };
    try {
      const owner = await captureAssistantHostRead();
      const previousProfile = state.snapshot?.profile;
      if (
        profileOnlyPoll &&
        owner.passiveProfile &&
        owner.environmentId === state.environmentId &&
        !state.error &&
        previousProfile &&
        (!previousProfile.enabled || !previousProfile.setupComplete)
      ) {
        const { profile } = await assistantRequest({ op: "profile.get" }, owner.environmentId);
        if (
          profileOnlyPoll &&
          profileReaders === consumers &&
          profile &&
          shareStructure(previousProfile, profile) === previousProfile
        ) {
          skippedSnapshot = true;
          return;
        }
      }
      // Only the Room renders journal entries. Its native source needs the initial profile first.
      const history = roomReaders > 0 && owner.environmentId === state.environmentId;
      const result = AssistantResponseValidationSchema.parse(
        await hostToolRequest<AssistantResponse>(
          "",
          "assistant.v1",
          "assistant.request",
          {
            op: "snapshot",
            limit: 100,
            ...(owner.backgroundSnapshot && !history ? { omitActionHistory: true } : {}),
          },
          { kind: "local" },
          owner.environmentId,
        ),
      );
      if (!result.snapshot) throw new Error("The Host returned no assistant state.");
      // A mutation finished while this read was in flight: its data may be pre-mutation, so the
      // mutation's own follow-up read replaces it instead of the UI showing and then undoing it.
      if (startedGeneration !== mutationGeneration) return;
      skippedSnapshot = false;
      if (history) historyRevision++;
      // Unchanged slices keep their previous references; an identical poll returns the same snapshot.
      const previous = owner.environmentId === state.environmentId ? state.snapshot : null;
      patch = {
        ...patch,
        snapshot: shareStructure(previous, result.snapshot),
        environmentId: owner.environmentId,
        error: "",
      };
    } catch (cause) {
      const message = presentRemoteError(cause);
      if (message && startedGeneration === mutationGeneration) patch = { ...patch, error: message };
    } finally {
      pending = null;
      emit(patch);
    }
  })();
  return pending;
}

export function refreshAssistant(): Promise<void> {
  return runRefresh(true);
}

/** Background refresh: awaits fresh data without flipping `loading`, so unchanged data wakes nobody. */
export function refreshAssistantQuietly(): Promise<void> {
  return runRefresh(false);
}

/** Profile readers need the rest of the snapshot only while the Assistant is active. */
function retainSnapshotPolling(background = false, inactive?: "profile") {
  if (background) backgroundConsumers++;
  if (inactive) profileReaders++;
  else profileOnlyPoll = false;
  consumers++;
  if (consumers === 1) {
    void refreshAssistant();
    poller = setInterval(() => {
      if (backgroundConsumers > 0 || document.visibilityState !== "hidden") {
        void runRefresh(false, true);
      }
    }, 15_000);
  } else if (!inactive && skippedSnapshot) {
    void refreshAssistantQuietly();
  }
  return () => {
    if (inactive) profileReaders--;
    if (background) backgroundConsumers--;
    consumers--;
    if (consumers === 0) {
      clearInterval(poller);
      poller = undefined;
    }
  };
}

/**
 * Refresh after a mutation without flipping `loading`. A read already in flight may predate
 * the mutation: it is invalidated (its result is dropped), awaited so reads stay single-flight,
 * and then read again.
 */
async function refreshAfterMutation(): Promise<void> {
  mutationGeneration++;
  if (pending) await pending;
  await runRefresh(false);
  window.dispatchEvent(new Event("bycoda:assistant-changed"));
}

/** Apply acknowledged deletions to the captured Room, then reconcile once in the background. */
export function finishAssistantNoteDeletion(
  environmentId: string | undefined,
  confirmed: readonly Pick<AssistantNote, "id" | "updatedAt">[],
) {
  const snapshot = state.snapshot;
  if (snapshot && state.environmentId === environmentId && confirmed.length) {
    const deletedVersions = new Map(confirmed.map((note) => [note.id, note.updatedAt]));
    const notes = snapshot.notes.filter((note) => deletedVersions.get(note.id) !== note.updatedAt);
    if (notes.length !== snapshot.notes.length) emit({ snapshot: { ...snapshot, notes } });
  }
  void refreshAfterMutation().catch(() => {});
}

/** Mutation retries remain explicit. Callers retain their idempotency key and draft. */
export async function assistantRequest(
  request: AssistantRequest,
  expectedEnvironmentId?: string,
  options?: { deferNoteRefresh?: true },
): Promise<AssistantResponse> {
  const result = AssistantResponseValidationSchema.parse(
    await withAssistantControlSource(request, expectedEnvironmentId, () =>
      hostToolRequest<AssistantResponse>(
        "",
        "assistant.v1",
        "assistant.request",
        request,
        { kind: "local" },
        expectedEnvironmentId,
      ),
    ),
  );
  // The Room's delete batch applies the receipts and reconciles after the last attempt.
  if (request.op === "notes.delete" && options?.deferNoteRefresh) return result;
  if (
    ![
      "snapshot",
      "profile.get",
      "projects.list",
      "notifications.targets",
      "manual.list",
      "memory.search",
      "threads.messages",
      "threads.sendStatus",
      "threads.sendIdentity",
      "conversations.search",
      "notes.get",
      "questions.get",
      "models.pool.get",
      "folders.get",
      "alwaysOn.get",
    ].includes(request.op)
  ) {
    await refreshAfterMutation();
  }
  return result;
}

export type AssistantClientState = Readonly<State>;

/** Last complete snapshot. Inactive delivery checks may revalidate only its profile. */
export function latestAssistantSnapshot() {
  return state.snapshot;
}

/** Follows snapshot changes without rendering and keeps polling for background delivery. */
export function watchAssistantSnapshot(
  listener: (state: AssistantClientState) => void,
  inactive?: "profile",
) {
  let seen = state.snapshot;
  const unsubscribe = subscribe(() => {
    if (state.snapshot === seen) return;
    seen = state.snapshot;
    listener(state);
  });
  const stopPolling = retainSnapshotPolling(true, inactive);
  return () => {
    unsubscribe();
    stopPolling();
  };
}

/**
 * Without arguments returns the whole state plus `refresh` and re-renders on every change.
 * With a selector it returns only the selection and re-renders when `isEqual` says it changed.
 */
export function useAssistantSnapshot(
  select?: "room" | "profile",
): AssistantClientState & { refresh: typeof refreshAssistant };
export function useAssistantSnapshot<T>(
  select: (state: AssistantClientState) => T,
  isEqual?: (a: T, b: T) => boolean,
  inactive?: "profile",
): T;
export function useAssistantSnapshot<T>(
  select?: "room" | "profile" | ((state: AssistantClientState) => T),
  isEqual: (a: T, b: T) => boolean = Object.is,
  inactive?: "profile",
) {
  const cache = useRef<{ state: State; select: unknown; value: T } | null>(null);
  const value = useSyncExternalStore(subscribe, () => {
    if (typeof select !== "function") return state;
    const hit = cache.current;
    if (hit && hit.state === state && hit.select === select) return hit.value;
    const next = select(state);
    // Reuse the previous selection when equal so useSyncExternalStore sees a stable snapshot.
    const kept = hit && isEqual(hit.value, next) ? hit.value : next;
    cache.current = { state, select, value: kept };
    return kept;
  });
  const scope = select === "profile" ? "profile" : inactive;
  // Effect reason: keep the shared snapshot poller alive while this view is mounted.
  useEffect(() => retainSnapshotPolling(false, scope), [scope]);
  const roomHost = select === "room" ? (value as State).environmentId : null;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribe the mounted Room to Host history after bootstrap, including mid-poll opens.
  useEffect(() => {
    if (!roomHost) return;
    roomReaders++;
    const beforeOpen = historyRevision;
    const load = () => {
      // A profile probe may have upgraded to a full read after this Room joined.
      if (roomReaders && state.environmentId === roomHost && historyRevision === beforeOpen)
        void refreshAssistantQuietly();
    };
    if (roomReaders === 1) {
      if (pending) void pending.then(load).catch(() => {});
      else load();
    }
    return () => {
      roomReaders--;
    };
  }, [roomHost]);
  if (typeof select === "function") return value;
  return { ...(value as State), refresh: refreshAssistant };
}

/** Turkish proper-name possessive; other locales use a suffix-free room title. */
export function possessiveName(name: string) {
  const clean = name.trim();
  const vowels = [...clean.toLocaleLowerCase("tr")].filter((letter) => "aeıioöuü".includes(letter));
  const last = vowels[vowels.length - 1];
  if (!last) return clean;
  const suffix = "aı".includes(last)
    ? "ın"
    : "ei".includes(last)
      ? "in"
      : "ou".includes(last)
        ? "un"
        : "ün";
  return `${clean}'${/[aeıioöuü]$/.test(clean.toLocaleLowerCase("tr")) ? "n" : ""}${suffix}`;
}

export function assistantIdentity(
  profile: AssistantSnapshot["profile"] | undefined,
  locale: string,
) {
  const name = profile?.name.trim() ?? "";
  return {
    name,
    title: name ? (profile?.showTitle ? t("Assistant {p0}", { p0: name }) : name) : t("Set up"),
    room: name
      ? locale.startsWith("tr") && /[aeıioöuü]/.test(name.toLocaleLowerCase("tr"))
        ? t("{p0} room", { p0: possessiveName(name) })
        : t("Room for {p0}", { p0: name })
      : t("Set up"),
    setupComplete: profile?.setupComplete === true,
    voiceSetupComplete: profile?.voiceSetupComplete === true,
  };
}

function selectIdentity({ snapshot, loading, error }: State) {
  return { profile: snapshot?.profile, loading, error };
}

export function useAssistantIdentity() {
  const locale = useLocale();
  const { profile, loading, error } = useAssistantSnapshot(
    selectIdentity,
    (a, b) => a.profile === b.profile && a.loading === b.loading && a.error === b.error,
    "profile",
  );
  return { ...assistantIdentity(profile, locale), loading, error };
}

/** Rail label for the assistant room; before setup it names the tool instead of "Set up". */
export function useAssistantRoomLabel() {
  const identity = useAssistantIdentity();
  return identity.name ? identity.room : t("Assistant");
}

export type AssistantRoomTab = "today" | "memory" | "settings" | "history";

/** Opens the assistant room through the workspace tool panels. */
export function openAssistantRoom(tab: AssistantRoomTab = "today") {
  window.dispatchEvent(new CustomEvent("bycoda:open-assistant", { detail: { tab } }));
}

export function operationId() {
  return crypto.randomUUID();
}
