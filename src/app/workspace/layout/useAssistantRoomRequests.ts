import { useEffect, useState } from "react";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { useLeaveGuard } from "../../../shared/ui/settings";

type AssistantTab = "today" | "memory" | "settings" | "history";

/** Opens the assistant Room on a requested tab when anything dispatches `bycoda:open-assistant`. */
export function useAssistantRoomRequests(selectTool: (tool: "assistant") => void) {
  const [navigation, setNavigation] = useState<{ tab: AssistantTab; token: number }>({
    tab: "today",
    token: 0,
  });
  const { guard, dialog } = useLeaveGuard();
  const navigate = useStableCallback((tab: AssistantTab) => {
    guard(() => {
      selectTool("assistant");
      setNavigation((previous) => ({ tab, token: previous.token + 1 }));
    });
  });
  // Keep the window's Room deep links in sync with the same navigation as the tool bar.
  useEffect(() => {
    const openAssistant = (event: Event) => {
      const requested = (event as CustomEvent<{ tab?: string }>).detail?.tab;
      const tab =
        requested === "memory" || requested === "settings" || requested === "history"
          ? requested
          : "today";
      navigate(tab);
    };
    window.addEventListener("bycoda:open-assistant", openAssistant);
    return () => window.removeEventListener("bycoda:open-assistant", openAssistant);
  }, [navigate]);
  return { ...navigation, leaveDialog: dialog };
}
