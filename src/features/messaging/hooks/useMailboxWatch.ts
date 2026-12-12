import { invoke } from "@tauri-apps/api/core";
import { useEffect } from "react";
import { isCurrentMessagingAccount, subscribeMessagingCaches } from "../model/messagingCache";
import type { MessagingAccount } from "../model/messagingTypes";

/** The normal list refresh remains the fallback for unsupported, busy or offline mailboxes. */
export function watchMailbox(account: MessagingAccount, refresh: (ids: string[]) => void) {
  const accountId = account.id;
  let stopped = false;
  let token: string | undefined;
  let timer: ReturnType<typeof setTimeout>;
  const run = async () => {
    if (stopped || !isCurrentMessagingAccount(account)) return;
    try {
      token = crypto.randomUUID();
      const changed = await invoke<boolean>("messaging_watch_inbox", {
        accountId,
        revision: account.updatedAt,
        token,
      });
      if (stopped || !isCurrentMessagingAccount(account) || !changed) return;
      refresh([accountId]);
      timer = setTimeout(run, 2_000);
    } catch {
      if (!stopped) timer = setTimeout(run, 60_000);
    } finally {
      token = undefined;
    }
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    clearTimeout(timer);
    if (token) void invoke("messaging_stop_watch", { accountId, token }).catch(() => undefined);
  };
  const unsubscribe = subscribeMessagingCaches((id) => {
    if (id === accountId) stop();
  });
  // Quick tab switches should not establish a second IMAP connection.
  timer = setTimeout(run, 5_000);
  return stop;
}

export function useMailboxWatch(
  accounts: MessagingAccount[],
  active: boolean,
  mailboxId: string | null,
  refresh: (ids: readonly string[]) => void,
) {
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Own native mailbox watches only while the selected Mail view is active.
  useEffect(() => {
    if (!active) return;
    const stops = accounts
      .filter(
        (account) =>
          account.provider === "email" &&
          account.connected &&
          (!mailboxId || account.id === mailboxId),
      )
      .slice(0, 4)
      .map((account) => watchMailbox(account, refresh));
    return () => stops.forEach((stop) => stop());
  }, [accounts, active, mailboxId, refresh]);
}
