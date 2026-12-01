import { useEffect, useState, useSyncExternalStore } from "react";
import { preparingSend, sendInProgress, subscribeSendInProgress } from "../model/sendInProgress";

export function useSendInProgress(chatId: string): boolean {
  return useSyncExternalStore(subscribeSendInProgress, () => sendInProgress(chatId));
}

/** A pane's shared "preparing" flag. Closing the pane ends only its own attempt. */
export function usePreparingSend(chatId: string): { current: boolean } {
  const [preparing] = useState(() => preparingSend(chatId));
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- ends this pane's share of the module-level send state when the pane closes
  useEffect(
    () => () => {
      preparing.current = false;
    },
    [preparing],
  );
  return preparing;
}
