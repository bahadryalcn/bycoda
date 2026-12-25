import { desktopHealth } from "../voice/diagnosis/desktop";
import { DESKTOP_RELAY_STALE_MS } from "../conversation/conversation-desktop-relay";
import { readDesktopPresenceWithVoice } from "../desktop/desktop-voice-activity";
import type { DiagnosisPorts } from "../voice/diagnosis/tools";
import type { ServerBindings } from "./bindings";

export function diagnosisPorts(
  services: Pick<
    ServerBindings,
    "assistant" | "connections" | "conversationDesktop" | "desktopControl" | "desktopHelper"
  >,
  threadId: string,
  currentWake?: number,
): DiagnosisPorts {
  const inspect: DiagnosisPorts["inspect"] = async ({ authorized, signal }) => {
    const [desktop, presence, inputs] = await Promise.all([
      services.desktopControl.request(
        { op: "status" },
        { kind: "assistant", id: threadId },
        authorized,
      ),
      readDesktopPresenceWithVoice().catch(() => undefined),
      services.assistant.voiceHealthInputs(),
    ]);
    signal.throwIfAborted();
    const state = desktopHealth(desktop.status, presence);
    const { ageMs, pending } = services.conversationDesktop.health();
    const estimate = currentWake ?? inputs.budget.estimatedWakeTokens;
    // list() inspects saved sign-in metadata without refreshing access or testing providers.
    const accounts = await services.connections.personal.accounts.list().catch(() => undefined);
    signal.throwIfAborted();
    return {
      ...state,
      host: "ready",
      stale: false,
      relay:
        ageMs === null || ageMs > DESKTOP_RELAY_STALE_MS
          ? "offline"
          : pending >= 64
            ? "busy"
            : "ready",
      capture:
        desktop.status?.capabilities?.ready &&
        state.screenRecording !== "denied" &&
        state.presence === "unlocked"
          ? "ready"
          : "unavailable",
      accounts: !accounts
        ? undefined
        : !accounts.length
          ? "missing"
          : accounts.some((account) => account.needsSignIn)
            ? "expired"
            : "ready",
      folders: inputs.folders.length,
      budget: { ...inputs.budget, estimatedWakeTokens: estimate },
    };
  };
  return {
    inspect,
    repairs: {
      verifyBundle: async ({ authorized, signal }) => {
        const { status } = await services.desktopControl.request(
          { op: "status" },
          { kind: "assistant", id: threadId },
          authorized,
        );
        if (
          !status?.enabled ||
          status.stopped ||
          !status.capabilities?.driver ||
          !(await authorized())
        )
          throw new Error("Verification unavailable.");
        signal.throwIfAborted();
        await services.desktopHelper.prepared(status.capabilities.driver);
      },
      refreshStatus: async (context) => {
        await inspect(context);
      },
      // Relay polling belongs to the desktop. The helper runs on demand. Neither exposes
      // a safe restart or reconnect primitive to this Host.
    },
  };
}
