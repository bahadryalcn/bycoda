import { z } from "zod";
import { failures, type FailureCode } from "./failures";
import { VoiceToolError, voiceToolErrorDetails } from "../voice-tool-error";

const repairs = {
  DESKTOP_HELPER_MISSING: "verifyBundle",
  DESKTOP_HELPER_CHANGED: "verifyBundle",
  DESKTOP_HELPER_CHECKSUM: "verifyBundle",
  DESKTOP_HELPER_DEAD: "restartVerifiedHelper",
  DESKTOP_RELAY_OFFLINE: "restartDeadRelay",
  STATUS_STALE: "refreshStatus",
  CONNECTION_LOST: "refreshConnection",
} as const;
type RepairCode = keyof typeof repairs;
type Repair = (typeof repairs)[RepairCode];
const codes = Object.keys(repairs) as [RepairCode, ...RepairCode[]];
export const diagnosisTools = {
  "tools.diagnose": { type: "object", properties: {}, additionalProperties: false },
  "tools.repair": {
    type: "object",
    properties: { code: { type: "string", enum: codes } },
    required: ["code"],
    additionalProperties: false,
  },
} as const;
export const diagnosisReads = ["tools.diagnose"] as const;
export function diagnosisDescription(action: string) {
  return action === "tools.diagnose"
    ? "Read voice readiness and ordered fixes without opening capture or changing settings."
    : "Try one offered repair by code in this conversation. Never changes permissions or credentials.";
}

type Permission = "granted" | "denied" | "not_required";
export type VoiceHealth = {
  host?: "ready" | "busy" | "timeout" | "disconnected";
  relay?: "ready" | "offline" | "busy";
  computerUse?: "enabled" | "disabled" | "stopped";
  helper?: "verified" | "missing" | "changed" | "checksum" | "dead";
  accessibility?: Permission;
  screenRecording?: Permission;
  presence?: "locked" | "unlocked" | "unknown";
  capture?: "ready" | "unavailable";
  accounts?: "ready" | "missing" | "expired" | "no_quota";
  folders?: number;
  budget?: { remaining: number | null; perWakeTokenCap: number; estimatedWakeTokens?: number };
  stale?: boolean;
};

type Context = { signal: AbortSignal; authorized: () => Promise<boolean> };
export type DiagnosisPorts = {
  /** Status only. No capture, permission prompts, network sign-in or installation. */
  inspect(context: Context): Promise<VoiceHealth>;
  /** Bound by the Host to the current target. Recheck authority and state at dispatch. */
  repairs: Partial<Record<Repair, (context: Context) => Promise<void>>>;
};

function problems(s: VoiceHealth) {
  const found: FailureCode[] = [];
  if (s.host === "disconnected") found.push("CONNECTION_LOST");
  if (s.host === "timeout") found.push("HOST_RPC_DEADLINE");
  if (s.host === "busy") found.push("HOST_BUSY");
  if (s.stale) found.push("STATUS_STALE");
  if (s.relay === "offline") found.push("DESKTOP_RELAY_OFFLINE");
  if (s.relay === "busy") found.push("DESKTOP_RELAY_BUSY");
  if (s.computerUse === "disabled") found.push("DESKTOP_DISABLED");
  if (s.computerUse === "stopped") found.push("DESKTOP_STOPPED");
  if (s.helper === "missing") found.push("DESKTOP_HELPER_MISSING");
  if (s.helper === "changed") found.push("DESKTOP_HELPER_CHANGED");
  if (s.helper === "checksum") found.push("DESKTOP_HELPER_CHECKSUM");
  if (s.helper === "dead") found.push("DESKTOP_HELPER_DEAD");
  if (s.accessibility === "denied") found.push("ACCESSIBILITY_DENIED");
  if (s.screenRecording === "denied") found.push("SCREEN_RECORDING_DENIED");
  if (s.presence === "locked") found.push("SCREEN_LOCKED");
  if (s.presence === "unknown") found.push("PRESENCE_UNKNOWN");
  if (s.capture === "unavailable" && s.screenRecording !== "denied")
    found.push("CAPTURE_UNAVAILABLE");
  if (s.accounts === "missing") found.push("ACCOUNT_MISSING");
  if (s.accounts === "expired") found.push("PROVIDER_SIGN_IN_EXPIRED");
  if (s.accounts === "no_quota") found.push("NO_QUOTA");
  if (s.folders === 0) found.push("FOLDERS_MISSING");
  if (s.budget) {
    const { remaining, perWakeTokenCap, estimatedWakeTokens } = s.budget;
    const required = Math.max(1000, estimatedWakeTokens ?? 0);
    if (remaining !== null && remaining < required) found.push("TOKEN_BUDGET_EXHAUSTED");
    if (perWakeTokenCap < required) found.push("WAKE_CAP_LOW");
  }
  return found;
}

const checks = [
  "host",
  "relay",
  "computerUse",
  "helper",
  "accessibility",
  "screenRecording",
  "presence",
  "capture",
  "accounts",
  "folders",
  "budget",
] as const;

function manualRecovery(code: FailureCode) {
  if (code === "DESKTOP_RELAY_OFFLINE")
    return "Automatic restart unavailable. Open the desktop connected to this Host.";
  if (code === "DESKTOP_HELPER_DEAD")
    return "Automatic restart unavailable. Check the helper in Computer Use settings.";
  if (code === "CONNECTION_LOST") return "Reconnect to the Host from Settings > Devices & sharing.";
  return "Review the Host status. No further automatic repair is available.";
}

function available(code: FailureCode, state: VoiceHealth, ports: DiagnosisPorts) {
  if (!Object.hasOwn(repairs, code)) return;
  const repair = repairs[code as RepairCode];
  if (state.stale && repair !== "refreshStatus") return;
  if (repair === "verifyBundle" && state.computerUse !== "enabled") return;
  if (
    (repair === "restartVerifiedHelper" || repair === "restartDeadRelay") &&
    (state.computerUse !== "enabled" || state.presence !== "unlocked")
  )
    return;
  return ports.repairs[repair];
}

/** Retain one instance per verified conversation across reconnects. Ports are per-call. */
export class VoiceDiagnosis {
  private readonly attempted = new Set<FailureCode>();

  async call(action: string, input: unknown, ports: DiagnosisPorts, context: Context) {
    const parsed =
      action === "tools.diagnose"
        ? z.object({}).strict().safeParse(input)
        : action === "tools.repair"
          ? z
              .object({ code: z.enum(codes) })
              .strict()
              .safeParse(input)
          : null;
    if (!parsed) throw new VoiceToolError("VOICE_TOOL_UNKNOWN", "Unknown diagnosis tool.", true);
    if (!parsed.success)
      throw new VoiceToolError("VOICE_TOOL_INVALID_PARAMS", "Invalid diagnosis input.", true);
    const code = "code" in parsed.data ? (parsed.data.code as RepairCode) : undefined;
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(5000)]);
    const bound = { ...context, signal };
    let started = false;
    const check = async () => {
      if (signal.aborted)
        throw new VoiceToolError("REQUEST_CANCELLED", "Diagnosis interrupted.", !started);
      if (!(await context.authorized()))
        throw new VoiceToolError("AUTHORITY_REVOKED", "Authority revoked.", true);
      signal.throwIfAborted();
    };
    const run = async () => {
      await check();
      const state = await ports.inspect(bound);
      await check();
      const findings = problems(state);
      if (!code) {
        const unchecked = checks.filter(
          (key) =>
            state[key] === undefined ||
            (key === "budget" && state.budget?.estimatedWakeTokens === undefined),
        );
        return {
          ready: !findings.length && !unchecked.length,
          unchecked,
          findings: findings.slice(0, 6).map((id) => {
            const rule = failures[id];
            if (
              rule.next === "repair_available" &&
              (this.attempted.has(id) || !available(id, state, ports))
            )
              return {
                code: id,
                cause: rule.cause,
                next: "not_supported",
                fix: manualRecovery(id),
              };
            return { code: id, ...rule };
          }),
          omitted: Math.max(0, findings.length - 6),
        };
      }
      const repair = available(code, state, ports);
      const refusal = (fix: string) => ({
        status: "failed",
        code,
        cause: failures[code].cause,
        effect: "none",
        next: "not_supported",
        fix,
      });
      if (this.attempted.has(code)) return refusal("Repair already attempted. Report the blocker.");
      if (!findings.includes(code))
        return refusal("This cause is not confirmed. Read tools.diagnose.");
      if (!repair) return refusal(manualRecovery(code));
      // Reserve synchronously before dispatch, including failed, aborted and concurrent attempts.
      this.attempted.add(code);
      started = true;
      await repair(bound);
      await check();
      const after = await ports.inspect(bound);
      await check();
      const field = {
        verifyBundle: "helper",
        restartVerifiedHelper: "helper",
        restartDeadRelay: "relay",
        refreshConnection: "host",
        refreshStatus: "stale",
      } as const;
      const key = field[repairs[code]];
      const verified =
        after[key] === (key === "helper" ? "verified" : key === "stale" ? false : "ready");
      return verified && !after.stale
        ? { status: "repaired", code, effect: "applied" }
        : {
            status: "unconfirmed",
            code,
            effect: "unknown",
            next: "check_status",
            fix: "Read tools.diagnose. Do not repeat repair.",
          };
    };
    let rejectAbort: () => void;
    const interrupted = new Promise<never>((_, reject) => {
      rejectAbort = () =>
        reject(
          new VoiceToolError(
            context.signal.aborted ? "REQUEST_CANCELLED" : "HOST_RPC_DEADLINE",
            "Diagnosis interrupted.",
            !started,
          ),
        );
      signal.addEventListener("abort", rejectAbort, { once: true });
    });
    try {
      return await Promise.race([run(), interrupted]);
    } catch (error) {
      const details = voiceToolErrorDetails(error, !started);
      throw new VoiceToolError(details.code, details.error, !started);
    } finally {
      signal.removeEventListener("abort", rejectAbort!);
    }
  }
}
