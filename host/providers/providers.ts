import * as codex from "../../src/integrations/harness/providers/codex/codex";
import { listHostSkillCandidatesAsync } from "../skills/skills";
import { withInstalledSkillScope } from "../../src/features/skills/model/skillProviderScope";
import * as claude from "../../src/integrations/harness/providers/claude/claude";
import * as cursor from "../../src/integrations/harness/providers/cursor/cursor";
import * as grok from "../../src/integrations/harness/providers/grok/grok";
import * as opencode from "../../src/integrations/harness/providers/opencode/opencode";
import * as pi from "../../src/integrations/harness/providers/pi/pi";
import * as omp from "../../src/integrations/harness/providers/omp/omp";
import * as fx from "../../src/integrations/harness/providers/fx/fx";
import * as hermes from "../../src/integrations/harness/providers/hermes/hermes";
import * as genericAcp from "../../src/integrations/harness/providers/generic-acp/genericAcpAdapter";
import * as antigravity from "../../src/integrations/harness/providers/antigravity/antigravity";
import { antigravityAdapter } from "../../src/integrations/harness/providers/antigravity/antigravityAdapter";
import { antigravitySteerOffered } from "./antigravity-transport";
import { createAntigravityOutcomeWatcher } from "./antigravity-outcome";

import { setAntigravityUsageReader } from "../../src/integrations/harness/providers/antigravity/antigravityUsage";
import { readAntigravityUsage } from "./antigravity-usage";

setAntigravityUsageReader(readAntigravityUsage);
antigravity.setAntigravityOutcomeWatcher(createAntigravityOutcomeWatcher());
import type {
  SendTurnInput,
  SteerTurnInput,
  CompactContextInput,
  RewindLastTurnInput,
  RewindLastTurnResult,
  ApprovalDecision,
  HarnessOperationContext,
} from "../../src/integrations/harness/core/types";
import type { UserQuestionReply } from "../../src/features/sessions/model/userQuestion";
import type { TaskListMeta } from "../../src/features/sessions/model/session";
import type { RemoteProvider } from "../../src/features/connections/model/protocol";
import type { GeneratedSessionTitle } from "../../src/features/sessions/model/sessionTitle";
import { generateCodexSessionTitle } from "../../src/integrations/harness/providers/codex/codexTitle";
import { generateClaudeSessionTitle } from "../../src/integrations/harness/providers/claude/claudeTitle";
import { generateCodexBranchName } from "../../src/integrations/harness/providers/codex/codexGit";
import { generateClaudeBranchName } from "../../src/integrations/harness/providers/claude/claudeGit";
import { generateCursorSessionTitle } from "../../src/integrations/harness/providers/cursor/cursorTitle";
import { generateGrokSessionTitle } from "../../src/integrations/harness/providers/grok/grokTitle";
import { generateOpenCodeSessionTitle } from "../../src/integrations/harness/providers/opencode/opencodeTitle";
import {
  generatePiSessionTitle,
  generateOmpSessionTitle,
} from "../../src/integrations/harness/providers/pi/piTitle";
import { generateAntigravitySessionTitle } from "../../src/integrations/harness/providers/antigravity/antigravityTitle";
import { PI_FLAVOR, OMP_FLAVOR } from "../../src/integrations/harness/providers/pi/piFlavor";
import { respondQuestion as respondPiQuestion } from "../../src/integrations/harness/providers/pi/piFamily";
import { featureSkillsOff, readSkillPolicy, withFeatureSkills } from "../skills/skill-policy";
import { crewDeniedSkills, crewNativeInput } from "../crews/crew-native-tools";
import { withSubagentSelection } from "./subagent-selection";
import {
  restrictSkillPolicy,
  withSkillPolicy,
} from "../../src/integrations/harness/core/skillPolicy";
import { leanContext } from "../../src/integrations/harness/core/nativeToolLimits";
import { cancelGrokChatOnly, sendGrokChatOnly } from "./grok-chat-only";
import { cancelGeminiChatOnly, sendGeminiChatOnly } from "./gemini-chat-only";
import {
  getReportedCommands,
  reportedSkillRestrictions,
} from "../../src/integrations/harness/core/reportedCommands";

export type HostPolicyInput =
  | SendTurnInput
  | CompactContextInput
  | RewindLastTurnInput
  | SteerTurnInput;

export interface HostProvider {
  send(input: SendTurnInput): Promise<void>;
  /**
   * `send` awaits `beforePrompt` after its process is ready, so the turn runner may call it while
   * the turn's checkpoint still runs. For other providers the runner waits before `send`.
   */
  awaitsBeforePrompt?: true;
  /** Capture machine restrictions for one handoff's budget and final provider input. */
  prepareSendPolicy?(): (input: SendTurnInput) => SendTurnInput | Promise<SendTurnInput>;
  /** Async metadata preparation must precede the caller's final authority guard. */
  prepareOperationPolicy?<T extends HostPolicyInput>(input: T): Promise<T>;
  steer?(input: SteerTurnInput): Promise<void>;
  steerReady?(sessionId: string): boolean;
  /** False while this machine's provider build cannot steer at all; absent means `steer` decides. */
  steerSupported?(): boolean;
  compact?(input: CompactContextInput): Promise<void>;
  rewind?(input: RewindLastTurnInput): Promise<RewindLastTurnResult>;
  cancel(id: string, context?: HarnessOperationContext): Promise<void>;
  stop(id: string, context?: HarnessOperationContext): Promise<void>;
  /** Retire only this settled original writer; no by-session fallback or history reset. */
  retireOriginal?(id: string, context: HarnessOperationContext): Promise<void>;
  /** Exact provider task only; omission must never mean cancel the whole turn. */
  stopItem?(id: string, callId?: string, context?: HarnessOperationContext): Promise<void>;
  bind(id: string, providerId: string, cwd: string, providerAccountId?: string): void;
  /** Reseeds provider task state from the persisted task panel after a stop or Host restart. */
  restoreTaskLists?(id: string, lists: TaskListMeta[]): void;
  approve(
    id: string,
    request: number,
    decision: ApprovalDecision,
    approvalOccurrenceId?: string,
    scope?: import("../../src/shared/model/sessionApprovalGrant").SessionApprovalScope,
  ): void | boolean;
  /** Only with `fromOwner` may the answer's text start skills. */
  answer(id: string, request: number, reply: UserQuestionReply, fromOwner?: boolean): void;
  generateTitle?(input: {
    sessionId: string;
    cwd: string;
    message: string;
    model?: string;
    modelSettings?: Record<string, string>;
    providerAccountId?: string;
    operationContext?: HarnessOperationContext;
  }): Promise<GeneratedSessionTitle | null>;
  generateBranchName?(
    cwd: string,
    message: string,
    context?: HarnessOperationContext,
  ): Promise<string | null>;
}

const providers: Record<RemoteProvider, HostProvider> = {
  acp: {
    send: genericAcp.sendGenericAcpTurn,
    cancel: genericAcp.cancelGenericAcpTurn,
    stop: genericAcp.forgetGenericAcpSession,
    bind: genericAcp.bindGenericAcpSession,
    approve: genericAcp.respondGenericAcpApproval,
    answer: () => genericAcp.respondGenericAcpQuestion(),
  },
  codex: {
    steer: codex.steerCodexTurn,
    steerReady: codex.codexSteerReady,
    send: codex.sendCodexTurn,
    awaitsBeforePrompt: true,
    compact: codex.compactCodexContext,
    rewind: codex.rewindCodexLastTurn,
    cancel: codex.cancelCodexTurn,
    stop: codex.forgetCodexSession,
    retireOriginal: codex.retireOriginalCodexWriter,
    bind: codex.bindCodexSession,
    approve: codex.respondCodexApproval,
    answer: codex.respondCodexQuestion,
    generateTitle: generateCodexSessionTitle,
    generateBranchName: generateCodexBranchName,
  },
  claude: {
    steer: claude.steerClaudeTurn,
    steerReady: claude.claudeSteerReady,
    stopItem: claude.stopClaudeBackgroundWork,
    send: claude.sendClaudeTurn,
    awaitsBeforePrompt: true,
    compact: claude.compactClaudeContext,
    cancel: claude.cancelClaudeTurn,
    stop: claude.forgetClaudeSession,
    bind: claude.bindClaudeSession,
    restoreTaskLists: claude.restoreClaudeTaskLists,
    approve: claude.respondClaudeApproval,
    answer: claude.respondClaudeQuestion,
    generateTitle: generateClaudeSessionTitle,
    generateBranchName: generateClaudeBranchName,
  },
  cursor: {
    steer: cursor.steerCursorTurn,
    send: cursor.sendCursorTurn,
    cancel: cursor.cancelCursorTurn,
    stop: cursor.forgetCursorSession,
    bind: cursor.bindCursorSession,
    approve: cursor.respondCursorApproval,
    answer: cursor.respondCursorQuestion,
    generateTitle: generateCursorSessionTitle,
  },
  grok: {
    send: (input) =>
      leanContext(input.modelSettings) ? sendGrokChatOnly(input) : grok.sendGrokTurn(input),
    compact: async (input) => {
      if (leanContext(input.modelSettings))
        throw new Error("Chat-only Grok uses Host transcript replay.");
      await grok.compactGrokContext(input);
    },
    cancel: async (id, context) => {
      if (!cancelGrokChatOnly(id, context)) await grok.cancelGrokTurn(id, context);
    },
    stop: async (id, context) => {
      if (!cancelGrokChatOnly(id, context)) await grok.forgetGrokSession(id, context);
    },
    bind: grok.bindGrokSession,
    approve: grok.respondGrokApproval,
    answer: grok.respondGrokQuestion,
    generateTitle: generateGrokSessionTitle,
  },
  opencode: {
    steer: opencode.steerOpenCodeTurn,
    send: opencode.sendOpenCodeTurn,
    compact: opencode.compactOpenCodeContext,
    rewind: opencode.rewindOpenCodeLastTurn,
    cancel: opencode.cancelOpenCodeTurn,
    stop: opencode.forgetOpenCodeSession,
    bind: opencode.bindOpenCodeSession,
    approve: opencode.respondOpenCodeApproval,
    answer: opencode.respondOpenCodeQuestion,
    generateTitle: generateOpenCodeSessionTitle,
  },
  pi: {
    steer: pi.steerPiTurn,
    send: pi.sendPiTurn,
    compact: pi.compactPiContext,
    rewind: pi.rewindPiLastTurn,
    cancel: pi.cancelPiTurn,
    stop: pi.forgetPiSession,
    bind: pi.bindPiSession,
    approve: pi.respondPiApproval,
    answer: (id, request, reply) => respondPiQuestion(PI_FLAVOR, id, request, reply),
    generateTitle: generatePiSessionTitle,
  },
  omp: {
    steer: omp.steerOmpTurn,
    send: omp.sendOmpTurn,
    compact: omp.compactOmpContext,
    rewind: omp.rewindOmpLastTurn,
    cancel: omp.cancelOmpTurn,
    stop: omp.forgetOmpSession,
    bind: omp.bindOmpSession,
    approve: omp.respondOmpApproval,
    answer: (id, request, reply) => respondPiQuestion(OMP_FLAVOR, id, request, reply),
    generateTitle: generateOmpSessionTitle,
  },
  fx: {
    send: fx.sendFxTurn,
    cancel: fx.cancelFxTurn,
    stop: fx.forgetFxSession,
    bind: fx.bindFxSession,
    approve: fx.respondFxApproval,
    answer: unsupportedQuestion,
  },
  hermes: {
    steer: hermes.steerHermesTurn,
    send: hermes.sendHermesTurn,
    cancel: hermes.cancelHermesTurn,
    stop: hermes.forgetHermesSession,
    bind: hermes.bindHermesSession,
    approve: hermes.respondHermesApproval,
    answer: unsupportedQuestion,
  },
  // The adapter picks ACP or agy's headless stream-json from the resolved binary.
  antigravity: {
    // Only `agy acp` joins a follow-up into the running turn; stream-json would run it later.
    steer: antigravity.steerAntigravityTurn,
    steerReady: antigravity.antigravitySteerReady,
    steerSupported: antigravitySteerOffered,
    send: async (input) => {
      if (!leanContext(input.modelSettings)) return antigravityAdapter.sendTurn(input);
      await input.beforePrompt?.();
      await sendGeminiChatOnly(input);
    },
    awaitsBeforePrompt: true,
    cancel: async (id, context) => {
      if (!cancelGeminiChatOnly(id, context)) await antigravityAdapter.cancelTurn(id, context);
    },
    stop: async (id, context) => {
      if (!cancelGeminiChatOnly(id, context)) await antigravityAdapter.forgetSession!(id, context);
    },
    bind: antigravityAdapter.bindSession!,
    approve: antigravity.respondAntigravityApproval,
    answer: antigravity.respondAntigravityQuestion,
    generateTitle: generateAntigravitySessionTitle,
  },
};

/** Machine-owned preparation is shared by handoff accounting and final enforcement.
 * Only exact objects prepared here may skip a second append at the send boundary. */
export function withMachineSkillPolicy(
  id: RemoteProvider,
  provider: HostProvider,
  readPolicy = readSkillPolicy,
  installedSkills: (
    cwd: string,
  ) =>
    | readonly import("../../src/features/skills/model/skillProviderScope").ProviderScopedSkill[]
    | Promise<
        readonly import("../../src/features/skills/model/skillProviderScope").ProviderScopedSkill[]
      > = async (cwd) => {
    const result = await listHostSkillCandidatesAsync(cwd);
    if (result.truncated)
      throw new Error("Skill discovery is incomplete; provider admission refused.");
    return result.skills;
  },
): HostProvider {
  type Candidates =
    readonly import("../../src/features/skills/model/skillProviderScope").ProviderScopedSkill[];
  const preparedInputs = new WeakMap<
    HostPolicyInput,
    { original: HostPolicyInput; candidates: Candidates; featuresOff: string[] }
  >();
  const apply = <T extends HostPolicyInput>(
    input: T,
    candidates: Candidates,
    featuresOff: string[],
    mode: string = id,
  ): T => {
    const machine = withFeatureSkills(readPolicy(), featuresOff);
    const native = reportedSkillRestrictions(getReportedCommands(input.sessionId));
    const policy = withInstalledSkillScope(
      restrictSkillPolicy(machine, {
        names: [...native.disabledNames, ...crewDeniedSkills(input.modelSettings, candidates)],
        paths: native.disabledPaths,
      }),
      id,
      candidates,
    );
    return "text" in input && typeof input.text === "string"
      ? (withSkillPolicy(
          mode,
          { ...input, text: input.text, installedSkills: candidates },
          policy,
        ) as T)
      : { ...input, skillPolicy: policy, installedSkills: candidates };
  };
  const prepare = async <T extends HostPolicyInput>(input: T): Promise<T> => {
    const [installed, featuresOff] = await Promise.all([
      installedSkills(input.cwd),
      featureSkillsOff(),
    ]);
    const candidates = installed.map((skill) => ({ ...skill }));
    const original = { ...input };
    const prepared = apply(original, candidates, featuresOff);
    preparedInputs.set(prepared, { original, candidates, featuresOff });
    return prepared;
  };
  const finish = <T extends HostPolicyInput>(input: T, mode: string = id): T => {
    const receipt = preparedInputs.get(input);
    if (!receipt) throw new Error("Skill policy preparation identity is missing.");
    preparedInputs.delete(input);
    // Preserve exact prepared-object identity while refreshing restrictions from
    // original prose; an appended preparation instruction is never appended twice.
    Object.assign(input, apply(receipt.original, receipt.candidates, receipt.featuresOff, mode));
    return input;
  };
  const dispatch = <T extends HostPolicyInput, R>(
    input: T,
    action: (prepared: T) => R,
    mode: string = id,
  ): R | Promise<R> => {
    if (preparedInputs.has(input)) return action(finish(input, mode));
    const unprepared = async (): Promise<R> => action(finish(await prepare(input), mode));
    return unprepared();
  };
  return {
    ...provider,
    prepareOperationPolicy: prepare,
    prepareSendPolicy: () => prepare,
    send: (input) => Promise.resolve(dispatch(input, (prepared) => provider.send(prepared))),
    ...(provider.compact
      ? {
          compact: (input: CompactContextInput) =>
            Promise.resolve(dispatch(input, (prepared) => provider.compact!(prepared))),
        }
      : {}),
    ...(provider.rewind
      ? {
          rewind: (input: RewindLastTurnInput) =>
            Promise.resolve(dispatch(input, (prepared) => provider.rewind!(prepared))),
        }
      : {}),
    ...(provider.steer
      ? {
          steer: (input: SteerTurnInput) =>
            Promise.resolve(dispatch(input, (prepared) => provider.steer!(prepared), "steer")),
        }
      : {}),
  };
}

/** A crew member's tool profile narrows provider-native tools; unsupported providers refuse. */
export function withCrewNativeTools(id: string, provider: HostProvider): HostProvider {
  return {
    ...provider,
    send: async (input) => provider.send(crewNativeInput(id, input)),
    ...(provider.compact
      ? {
          compact: async (input: CompactContextInput) =>
            provider.compact!(crewNativeInput(id, input)),
        }
      : {}),
    ...(provider.rewind
      ? {
          rewind: async (input: RewindLastTurnInput) =>
            provider.rewind!(crewNativeInput(id, input)),
        }
      : {}),
    ...(provider.steer
      ? { steer: async (input: SteerTurnInput) => provider.steer!(crewNativeInput(id, input)) }
      : {}),
  };
}

/** Every host entry point, including unattended tasks and follow-ups, uses machine settings. */
export const hostProviders = Object.fromEntries(
  Object.entries(providers).map(([id, provider]) => [
    id,
    withMachineSkillPolicy(
      id as RemoteProvider,
      withCrewNativeTools(id, withSubagentSelection(id, provider)),
    ),
  ]),
) as Record<RemoteProvider, HostProvider>;

function unsupportedQuestion(): never {
  throw new Error("This provider does not support questions");
}
