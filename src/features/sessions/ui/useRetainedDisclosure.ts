import { foldSearchText } from "../../../shared/lib/searchFold";
import { transcriptMatchOffsets, transcriptQuery } from "../model/transcriptFind";
import {
  type TranscriptSearchTarget,
  TranscriptVirtualizationContext,
  useTranscriptSearchTarget,
} from "./transcriptVirtualization";
import { useContext, useLayoutEffect, useState } from "react";
import { TranscriptRetentionContext } from "./TranscriptPool";

/** Disclosure values survive releasing the transcript DOM, without retaining it. */
export function useRetainedDisclosure<T extends boolean | null>(key: string, initial: T) {
  const retained = useContext(TranscriptRetentionContext);
  const virtual = useContext(TranscriptVirtualizationContext);
  const [value, setValue] = useState<T>(
    () =>
      (retained?.read().disclosures?.[key] as T | undefined) ??
      (virtual?.disclosures.get(key) as T | undefined) ??
      initial,
  );
  useLayoutEffect(() => {
    retained?.setDisclosure(key, value);
    virtual?.disclosures.set(key, value);
  }, [retained, virtual, key, value]);
  return [value, setValue] as const;
}

/** An expansion whose key follows its content: only the reader's own choice is stored, so text
 * that grows while it streams leaves no entry per frame behind. */
export function useRetainedExpansion(key: string) {
  const retained = useContext(TranscriptRetentionContext);
  const virtual = useContext(TranscriptVirtualizationContext);
  const [value, setValue] = useState(
    () => retained?.read().disclosures?.[key] ?? virtual?.disclosures.get(key) ?? false,
  );
  const choose = (next: boolean) => {
    setValue(next);
    retained?.setDisclosure(key, next);
    virtual?.disclosures.set(key, next);
  };
  return [value, choose] as const;
}

/** Opens a row when Find lands on a match only its closed body holds. The reader closes it as usual. */
export function useOpenForSearch(
  blockId: string,
  open: () => void,
  text: { shown: string; hidden: readonly (string | undefined)[] },
): void {
  const target = useTranscriptSearchTarget();
  const [handled, setHandled] = useState<TranscriptSearchTarget | null>(null);
  if (target === handled || target?.blockId !== blockId) return;
  setHandled(target);
  const query = transcriptQuery(target.query);
  const matches = (values: readonly string[]) =>
    !transcriptMatchOffsets(values.map(foldSearchText), query).next().done;
  if (target.occurrence === 0 && matches([text.shown])) return;
  if (matches(text.hidden.filter((value) => value !== undefined))) open();
}
