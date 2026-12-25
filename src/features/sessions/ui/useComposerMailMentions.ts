import { useEffect, useState, useSyncExternalStore } from "react";
import { subscribeGroupLock } from "../../group-lock/public/projectLock";
import { subscribeMailInvalidation } from "../../messaging/public/mailRefs";
import { mailMentionOptions } from "../../messaging/public/mailMentions";
import { useExperimentalFeature } from "../../settings/public/experimentalFeatures";
import {
  getMailMentionTitlesVersion,
  isMailMentionUnlocked,
  mailMentionHintRows,
  mailMentionItemRows,
  parseMailMentionQuery,
  subscribeMailMentionTitles,
  type MailMentionOption,
  type MailMentionRow,
} from "../model/mailMentions";

const MAIL_SEARCH_DEBOUNCE_MS = 150;

type SettledMailSearch = {
  key: string;
  options: MailMentionOption[];
  failed: boolean;
};

/** Local desktop mail mentions require email enabled, desktop unlocked and a local-host chat. */
export function useMailMentionAvailable(runsHere: boolean): boolean {
  const emailEnabled = useExperimentalFeature("messaging-email");
  const unlocked = useSyncExternalStore(subscribeGroupLock, isMailMentionUnlocked, () => false);
  return runsHere && emailEnabled && unlocked;
}

/** Reactive counter that bumps whenever remembered mail chip titles update or purge. */
export function useMailMentionTitlesVersion(): number {
  return useSyncExternalStore(
    subscribeMailMentionTitles,
    getMailMentionTitlesVersion,
    getMailMentionTitlesVersion,
  );
}

/**
 * Mail `@mail:` / `@email:` composer mentions.
 * Shows only the shortcut hint on unscoped queries; mailbox headers load only after explicit scope.
 */
export function useComposerMailMentions(input: {
  active: boolean;
  query: string;
  available: boolean;
}): {
  rows: MailMentionRow[];
  loading: boolean;
  failed: boolean;
  scoped: boolean;
  available: boolean;
  retry: () => void;
} {
  const { active, query, available } = input;
  const parsed = parseMailMentionQuery(query);
  const scoped = parsed !== null;
  const needle = parsed?.needle ?? "";
  const enabled = active && available;
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<SettledMailSearch | null>(null);
  const requestKey = `${attempt}:${needle}`;
  const retry = () => setAttempt((count) => count + 1);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Fetch mailbox results only in explicit mail scope; abort and purge state on close, lock, disable or query change.
  useEffect(() => {
    if (!enabled || !scoped) {
      setSettled(null);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const unsubscribe = subscribeMailInvalidation(() => {
      controller.abort();
      setSettled(null);
      setAttempt((count) => count + 1);
    });
    const load = () => {
      void mailMentionOptions(needle, controller.signal)
        .then((options) => {
          if (cancelled || controller.signal.aborted) return;
          setSettled({ key: requestKey, options, failed: false });
        })
        .catch(() => {
          if (cancelled || controller.signal.aborted) return;
          setSettled({ key: requestKey, options: [], failed: true });
        });
    };
    const delay = needle.trim() ? MAIL_SEARCH_DEBOUNCE_MS : 0;
    const timer = delay > 0 ? setTimeout(load, delay) : null;
    if (delay === 0) load();
    return () => {
      cancelled = true;
      unsubscribe();
      controller.abort();
      if (timer !== null) clearTimeout(timer);
    };
  }, [enabled, scoped, needle, requestKey]);

  if (!enabled) {
    return {
      rows: [],
      loading: false,
      failed: false,
      scoped: false,
      available: false,
      retry,
    };
  }
  if (!scoped) {
    return {
      rows: mailMentionHintRows(query),
      loading: false,
      failed: false,
      scoped: false,
      available: true,
      retry,
    };
  }
  const current = settled?.key === requestKey ? settled : null;
  return {
    rows: current && !current.failed ? mailMentionItemRows(current.options, needle) : [],
    loading: current === null,
    failed: current?.failed ?? false,
    scoped: true,
    available: true,
    retry,
  };
}
