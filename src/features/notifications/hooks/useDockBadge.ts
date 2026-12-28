import { useEffect } from "react";
import { getShellSessions, subscribeShell } from "../../sessions/model/sessionsStore";
import { subscribeAttentionRules } from "../model/attentionRules";
import { syncDockBadge } from "../model/dockBadge";
import { subscribeSocialWaiting } from "../model/socialWaiting";
import { subscribeUnopenedAttention } from "../model/unopenedSessions";

/** Native badge follows input/status changes without depending on shell renders. */
export function useDockBadge(): void {
  useEffect(() => {
    const sync = () => syncDockBadge(getShellSessions());
    const unsubscribe = [
      subscribeShell(sync),
      subscribeAttentionRules(sync),
      subscribeSocialWaiting(sync),
      subscribeUnopenedAttention(sync),
    ];
    sync();
    return () => unsubscribe.forEach((off) => off());
  }, []);
}
