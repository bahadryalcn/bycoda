import {
  useSkillGroups,
  skillGroupPickerItems,
  cachedSkillPolicy,
} from "../../skills/public/skillGroups";
import { useMemo, useSyncExternalStore } from "react";
import { hasNativeCommands, rankSkills, type SlashToken } from "../../skills/model/skills";
import {
  loadPromptTemplates,
  subscribePromptTemplates,
  templateSkill,
  type PromptTemplate,
} from "../model/promptTemplates";
import { BTW_COMMAND } from "../model/btw";
import { COMPACT_COMMAND } from "../model/compact";
import { DRAFT_COMMAND } from "../model/draftCommand";
import { SUBAGENTS_COMMAND, TASK_COMMAND } from "../model/delegationCommands";
import { WORK_COMMANDS } from "../model/workCommands";
import { MCP_COMMAND } from "../model/mcpCommand";
import { CLEAR_SESSION_COMMAND, NEW_SESSION_COMMAND } from "../model/newSessionCommand";
import { OPERATOR_COMMAND } from "../model/operatorCommand";
import { ORCHESTRATOR_COMMAND } from "../model/orchestratorCommand";
import { PLAN_COMMAND } from "../model/plan";
import { RESUME_COMMAND } from "../model/resumeCommand";
import { SESSION_FOLDER_COMMAND } from "../model/sessionFolderCommand";
import type { HarnessId } from "../model/session";
import { useCliCommands } from "./useCliCommands";
import { useComposerCrewCommands } from "./useComposerCrewMentions";
import { useComposerSkills } from "./useComposerSkills";

const HOST_WORK_COMMANDS = [SUBAGENTS_COMMAND, TASK_COMMAND, ...WORK_COMMANDS];
const noPromptTemplates: PromptTemplate[] = [];
const emptyPromptTemplates = () => noPromptTemplates;

/**
 * Read-only slash / `$` inventory for the composer menus: file and native
 * skills, the CLI's own commands, prompt templates and the Bycoda commands that
 * apply to this session. Every list is scoped by harness and execution
 * directory inside the skill and command hooks, which reject results from a
 * previous scope. Nothing here reads or changes the draft; the Composer passes
 * the open token's trigger and query and keeps command execution itself.
 */
export function useComposerSlashInventory(input: {
  harness: HarnessId;
  executionCwd: string;
  /** The chat's project, whose crews the menu lists; a worktree chat runs in another folder. */
  projectCwd?: string;
  sessionId?: string;
  /** A slash, session-folder or MCP menu is open. */
  pickerOpen: boolean;
  remote: boolean;
  remotePlan: boolean;
  /** The chat's Host runs these modes. Operator is picked in the Mode menu, so it isn't listed. */
  remoteOperator?: boolean;
  remoteOrchestrator?: boolean;
  /** The chat has a local or registered remote project whose Host can list MCP servers. */
  mcpHere?: boolean;
  /** This chat can take side questions right now, so the menu offers `/btw`. */
  sideQuestions?: boolean;
  hideOrchestrator: boolean;
  canStartNewSession: boolean;
  canSaveDraft: boolean;
  canResumeProviderSession: boolean;
  slashTrigger: SlashToken["trigger"] | undefined;
  slashQuery: string;
}) {
  const {
    harness,
    executionCwd,
    projectCwd = executionCwd,
    sessionId,
    pickerOpen,
    remote,
    remotePlan,
    remoteOperator = false,
    remoteOrchestrator = false,
    mcpHere = false,
    sideQuestions = false,
    hideOrchestrator,
    canStartNewSession,
    canSaveDraft,
    canResumeProviderSession,
    slashTrigger,
    slashQuery,
  } = input;
  const skillCatalog = useComposerSkills({ harness, executionCwd, sessionId, pickerOpen });
  const skills = skillCatalog.skills;
  const crewCommands = useComposerCrewCommands(
    projectCwd,
    pickerOpen && slashTrigger !== "$" && slashQuery.toLowerCase().startsWith("cr"),
  );
  const groups = useSkillGroups();
  // Policy is re-read when groups or skills change; insertion re-checks authoritative policy.
  const groupItems = useMemo(
    () => skillGroupPickerItems(groups, skills, cachedSkillPolicy()),
    [groups, skills],
  );
  const promptTemplates = useSyncExternalStore(
    subscribePromptTemplates,
    loadPromptTemplates,
    emptyPromptTemplates,
  );
  const templateItems = promptTemplates.map(templateSkill);
  // The CLI's own commands never replace a Bycoda command or a skill that
  // Bycoda already lists under the same name.
  const takenNames = new Set([
    ...[
      PLAN_COMMAND,
      COMPACT_COMMAND,
      NEW_SESSION_COMMAND,
      CLEAR_SESSION_COMMAND,
      SESSION_FOLDER_COMMAND,
      MCP_COMMAND,
      OPERATOR_COMMAND,
      ORCHESTRATOR_COMMAND,
      DRAFT_COMMAND,
      BTW_COMMAND,
      RESUME_COMMAND,
      ...HOST_WORK_COMMANDS,
    ].map((command) => command.name),
    "mono",
    "bycoda",
    ...skills.map((skill) => skill.name),
  ]);
  const cliCommands = useCliCommands({
    harness,
    localCwd: executionCwd,
    sessionId,
    menuOpen: pickerOpen,
    taken: takenNames,
    files: skills,
  });
  const slashItems = useMemo(
    () => [
      ...(canStartNewSession ? [NEW_SESSION_COMMAND, CLEAR_SESSION_COMMAND] : []),
      ...(remote
        ? [
            // Composer hides it where the chat cannot be placed in a folder.
            SESSION_FOLDER_COMMAND,
            ...(remotePlan ? [PLAN_COMMAND] : []),
            ...(remoteOrchestrator && !hideOrchestrator ? [ORCHESTRATOR_COMMAND] : []),
            ...(canSaveDraft ? [DRAFT_COMMAND] : []),
            ...(mcpHere ? [MCP_COMMAND] : []),
            ...HOST_WORK_COMMANDS,
            ...crewCommands,
            COMPACT_COMMAND,
            ...(sideQuestions ? [BTW_COMMAND] : []),
            ...skills.filter(
              (skill) =>
                !(sideQuestions && skill.name === BTW_COMMAND.name) &&
                !(
                  remoteOperator && [OPERATOR_COMMAND.name, "mono", "bycoda"].includes(skill.name)
                ) &&
                !(
                  remoteOrchestrator &&
                  !hideOrchestrator &&
                  skill.name === ORCHESTRATOR_COMMAND.name
                ) &&
                skill.name !== NEW_SESSION_COMMAND.name &&
                skill.name !== CLEAR_SESSION_COMMAND.name &&
                (skill.kind === "native" ||
                  (skill.kind === "file" &&
                    skill.name !== SESSION_FOLDER_COMMAND.name &&
                    !(canSaveDraft && skill.name === DRAFT_COMMAND.name) &&
                    !(mcpHere && skill.name === MCP_COMMAND.name) &&
                    !HOST_WORK_COMMANDS.some((command) => command.name === skill.name))),
            ),
            ...cliCommands.slashCommands,
          ]
        : [
            SESSION_FOLDER_COMMAND,
            MCP_COMMAND,
            ...(hideOrchestrator ? [] : [ORCHESTRATOR_COMMAND]),
            PLAN_COMMAND,
            ...HOST_WORK_COMMANDS,
            ...crewCommands,
            ...(canSaveDraft ? [DRAFT_COMMAND] : []),
            COMPACT_COMMAND,
            ...(sideQuestions ? [BTW_COMMAND] : []),
            // Reading and replaying stored conversations is written against
            // Claude Code's own on-disk format, so the command only exists
            // where it works.
            ...((harness === "claude" || harness === "codex") && canResumeProviderSession
              ? [RESUME_COMMAND]
              : []),
            ...skills.filter(
              (skill) =>
                ![
                  NEW_SESSION_COMMAND.name,
                  CLEAR_SESSION_COMMAND.name,
                  OPERATOR_COMMAND.name,
                  "mono",
                  "bycoda",
                ].includes(skill.name) &&
                (skill.kind === "native" ||
                  (skill.name !== PLAN_COMMAND.name &&
                    skill.name !== COMPACT_COMMAND.name &&
                    skill.name !== SESSION_FOLDER_COMMAND.name &&
                    skill.name !== MCP_COMMAND.name &&
                    skill.name !== ORCHESTRATOR_COMMAND.name &&
                    skill.name !== DRAFT_COMMAND.name &&
                    skill.name !== RESUME_COMMAND.name &&
                    skill.name !== BTW_COMMAND.name &&
                    !HOST_WORK_COMMANDS.some((command) => command.name === skill.name))),
            ),
            ...cliCommands.slashCommands,
          ]),
      ...groupItems,
      ...templateItems,
    ],
    [
      harness,
      templateItems,
      groupItems,
      skills,
      cliCommands.slashCommands,
      remote,
      remotePlan,
      remoteOperator,
      remoteOrchestrator,
      mcpHere,
      sideQuestions,
      crewCommands,
      hideOrchestrator,
      canSaveDraft,
      canResumeProviderSession,
      canStartNewSession,
    ],
  );
  const skillLimit = hasNativeCommands(harness) ? Number.POSITIVE_INFINITY : undefined;
  const dollarSkills = cliCommands.dollarSkills;
  const dollarWithGroups = useMemo(
    () => [...dollarSkills, ...groupItems],
    [dollarSkills, groupItems],
  );
  const rankedSkills = useMemo(
    () =>
      rankSkills(
        slashTrigger === "$" ? dollarWithGroups : slashItems,
        slashQuery,
        slashTrigger === "$" ? undefined : skillLimit,
      ),
    [dollarWithGroups, slashTrigger, slashQuery, slashItems, skillLimit],
  );
  const skillNames = useMemo(
    () =>
      new Set([
        ...[OPERATOR_COMMAND, ...slashItems, ...dollarSkills]
          .filter((skill) => skill.kind !== "template")
          .map((skill) => skill.invocation),
        // Group tokens stay in the draft until send, so they paint and delete as one chip.
        ...groupItems.map((group) => group.invocation),
      ]),
    [slashItems, dollarSkills, groupItems],
  );
  const skillDetails = new Map(
    [...slashItems, ...dollarSkills].flatMap((skill) =>
      "description" in skill
        ? [
            [
              skill.invocation,
              {
                description: skill.description,
                path: skill.kind === "file" ? skill.path : undefined,
              },
            ] as const,
          ]
        : [],
    ),
  );
  return {
    skillCatalog,
    promptTemplates,
    dollarSkills: dollarWithGroups,
    rankedSkills,
    skillNames,
    skillDetails,
    skillGroups: groupItems,
  };
}
