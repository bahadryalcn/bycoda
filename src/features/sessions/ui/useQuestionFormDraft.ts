import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { useParentInputClosure, useParentInputsClosed } from "../data/parentInputClosure";
import {
  questionDraftKey,
  readQuestionDraft,
  reserveQuestionDraft,
  subscribeQuestionDraftCapacity,
  getQuestionDraftCapacitySnapshot,
  type QuestionDraft,
  type QuestionDraftFailure,
  type QuestionDraftReservation,
} from "../model/questionDrafts";
import type { UserQuestionPrompt } from "../model/userQuestion";

const EMPTY_DRAFT: QuestionDraft = { step: 0, answers: {}, custom: {} };

function initialQuestionDraft(
  prompt: UserQuestionPrompt | undefined,
  draftScope?: string,
): QuestionDraft {
  if (!prompt) return EMPTY_DRAFT;
  return readQuestionDraft(draftScope, prompt) ?? { step: 0, answers: {}, custom: {} };
}

export function useQuestionFormDraft(
  prompt: UserQuestionPrompt | undefined,
  draftScope?: string,
  parentSessionId?: string,
  containerRef?: RefObject<HTMLElement | null>,
) {
  const active = !!prompt;
  const draftKey = prompt ? questionDraftKey(draftScope, prompt) : null;
  const parentScope = parentSessionId ? undefined : "profile";
  const parentClosed = useParentInputsClosed(parentSessionId, parentScope);
  const capacityEpoch = useSyncExternalStore(
    subscribeQuestionDraftCapacity,
    getQuestionDraftCapacitySnapshot,
    getQuestionDraftCapacitySnapshot,
  );
  const reservation = useRef<QuestionDraftReservation | undefined>(undefined);
  const privateMountOwner = useRef({});
  const everReserved = useRef(false);
  const mounted = useRef(false);
  const [reservedState, setReservedState] = useState<{ key: string | null; value: boolean }>({
    key: draftKey,
    value: false,
  });
  const [capacityState, setCapacityState] = useState<{
    key: string | null;
    value: QuestionDraftFailure | undefined;
  }>({ key: draftKey, value: undefined });
  const [draftState, setDraftState] = useState<{ key: string | null; value: QuestionDraft }>(
    () => ({
      key: draftKey,
      value: initialQuestionDraft(prompt, draftScope),
    }),
  );
  const reserved = reservedState.key === draftKey ? reservedState.value : false;
  const capacityIssue = capacityState.key === draftKey ? capacityState.value : undefined;
  const draft =
    draftState.key === draftKey ? draftState.value : initialQuestionDraft(prompt, draftScope);
  const setCapacityIssue = (value: QuestionDraftFailure | undefined) =>
    setCapacityState({ key: draftKey, value });
  const setDraft = (value: QuestionDraft) => setDraftState({ key: draftKey, value });

  const draftRef = useRef(draft);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps ref aligned with committed draft for async attachment and delivery callbacks.
  useLayoutEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  const submitted = useRef(!!draft.delivery);
  const [submittingState, setSubmittingState] = useState<{ key: string | null; value: boolean }>(
    () => ({ key: draftKey, value: draft.delivery === "sending" }),
  );
  const [localUnknownState, setLocalUnknownState] = useState<{
    key: string | null;
    value: boolean;
  }>(() => ({ key: draftKey, value: draft.delivery === "unknown" }));
  const submitting =
    submittingState.key === draftKey ? submittingState.value : draft.delivery === "sending";
  const localUnknown =
    localUnknownState.key === draftKey ? localUnknownState.value : draft.delivery === "unknown";
  const setSubmitting = (value: boolean) => setSubmittingState({ key: draftKey, value });
  const setLocalUnknown = (value: boolean) => setLocalUnknownState({ key: draftKey, value });

  const form = useRef<HTMLFormElement>(null);
  const observedElement = containerRef ?? form;
  const parentChanged = useParentInputClosure(
    {
      kind: "question-draft",
      sessionId: parentSessionId,
      scope: parentScope,
      snapshot: () => ({
        source: "mounted-question-form",
        draftScope,
        questionKey: draftKey ?? "",
        prompt,
        draft: draftRef.current,
        submitted: submitted.current,
        submitting,
        localUnknown,
        customInputs: Array.from(
          observedElement.current?.querySelectorAll("textarea") ?? [],
          (field) => field.value,
        ),
        optionInputs: Array.from(
          observedElement.current?.querySelectorAll<HTMLInputElement>("input") ?? [],
          (field) => ({ value: field.value, checked: field.checked }),
        ),
      }),
    },
    observedElement,
    active,
  );
  const latestInputs = useRef({ prompt, draftScope });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps latest prompt/scope readable during key-change lifecycle reset without restarting reservation on streamed updates.
  useLayoutEffect(() => {
    latestInputs.current = { prompt, draftScope };
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- tracks mount lifetime and releases draft reservation when the question identity changes or unmounts.
  useLayoutEffect(() => {
    mounted.current = true;
    const { prompt: currentPrompt, draftScope: currentScope } = latestInputs.current;
    const initial =
      draftKey && currentPrompt
        ? (readQuestionDraft(currentScope, currentPrompt) ?? EMPTY_DRAFT)
        : EMPTY_DRAFT;
    draftRef.current = initial;
    submitted.current = !!initial.delivery;
    privateMountOwner.current = {};
    return () => {
      mounted.current = false;
      reservation.current?.release();
      reservation.current = undefined;
      everReserved.current = false;
    };
  }, [draftKey]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reserves or refreshes the bounded draft slot whenever the prompt or capacity changes.
  useLayoutEffect(() => {
    if (!prompt || !draftKey) return;
    mounted.current = true;
    const current = reservation.current;
    if (current) {
      if (!current.current()) {
        setReservedState({ key: draftKey, value: false });
        setCapacityState({ key: draftKey, value: "retired" });
        return;
      }
      const refreshed = current.refresh(prompt);
      if (!refreshed.ok) {
        setReservedState({ key: draftKey, value: false });
        setCapacityState({ key: draftKey, value: refreshed.reason });
        return;
      }
      setReservedState({ key: draftKey, value: true });
      return;
    }
    if (everReserved.current) return;
    const result = reserveQuestionDraft(
      draftScope,
      prompt,
      parentSessionId,
      privateMountOwner.current,
    );
    if (!result.ok) {
      setReservedState({ key: draftKey, value: false });
      setCapacityState({ key: draftKey, value: result.reason });
      return;
    }
    reservation.current = result.value;
    everReserved.current = true;
    const retained = result.value.read();
    if (retained) {
      draftRef.current = retained;
      setDraftState({ key: draftKey, value: retained });
      submitted.current = !!retained.delivery;
      setSubmittingState({ key: draftKey, value: retained.delivery === "sending" });
      setLocalUnknownState({ key: draftKey, value: retained.delivery === "unknown" });
    }
    setReservedState({ key: draftKey, value: true });
    setCapacityState({ key: draftKey, value: undefined });
  }, [draftKey, draftScope, prompt, parentSessionId, capacityEpoch]);
  const persistDraft = (next: QuestionDraft, external = false) => {
    const result = reservation.current?.write(next, external);
    if (!result?.ok) {
      if (mounted.current) setCapacityIssue(result?.reason ?? "retired");
      return false;
    }
    draftRef.current = result.value;
    if (mounted.current) {
      setDraft(result.value);
      setCapacityIssue(undefined);
      parentChanged();
    }
    return true;
  };
  const updateDraft = (update: (current: QuestionDraft) => QuestionDraft) => {
    if (!mounted.current || !reservation.current?.current() || !parentChanged.canMutate())
      return false;
    return persistDraft(update(draftRef.current));
  };

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reconciles local delivery flags with authoritative Host prompt delivery transitions.
  useEffect(() => {
    if (!prompt) return;
    if (prompt.delivery === "failed") {
      const current = draftRef.current;
      if (
        current.delivery &&
        !persistDraft({ ...current, delivery: undefined, pendingAction: undefined }, true)
      )
        return;
      submitted.current = false;
      setSubmittingState({ key: draftKey, value: false });
      setLocalUnknownState({ key: draftKey, value: false });
    } else if (prompt.delivery === "unknown" || prompt.delivery === "queued") {
      setSubmittingState({ key: draftKey, value: false });
    }
  }, [draftKey, prompt, reserved]);

  return {
    draftKey,
    draft,
    draftRef,
    setDraft,
    submitted,
    submitting,
    setSubmitting,
    localUnknown,
    setLocalUnknown,
    form,
    parentClosed,
    parentChanged,
    reserved,
    reservation,
    mounted,
    capacityIssue,
    persistDraft,
    updateDraft,
  };
}
