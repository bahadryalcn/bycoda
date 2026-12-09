import { homedir } from "node:os";
import {
  listHostSkillCandidatesAsync,
  skillMatchesProvider,
  type HostSkillCandidate,
} from "./skills";
import { readSkillGroupsAsync, type HostSkillGroup } from "./skill-groups";
import { skillInvocationTokens } from "../../src/features/skills/model/skillTokens";
import { SKILL_INVOCATION_GUIDANCE } from "../../src/integrations/harness/core/skillGuidance";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { readSkillPolicyAsync } from "./skill-policy";
import {
  extractChatCitations,
  projectChatCitationsForProvider,
  withChatCitations,
} from "../../src/features/sessions/model/chatCitation";
import {
  assertSkillInvocationsEnabled,
  skillDisabled,
} from "../../src/integrations/harness/core/skillPolicy";
import {
  getReportedCommands,
  reportedSkillRestrictions,
} from "../../src/integrations/harness/core/reportedCommands";

type SkillToken = { name: string; start: number; end: number };
type SkillGroupUse = { name: string; start: number; end: number; members: string[] };

const READ_SKILL_FILES =
  "Before you start, read the SKILL.md file of each skill listed below. In a skill group, read only the skills relevant to this task.";
const MAX_DESCRIPTION = 200;

/**
 * Composers send a group chip as its members, one space apart with one introducer (`/a /b`).
 * Such a run of at least two members of one saved group is that group; the longest run wins.
 */
function skillGroupUses(
  text: string,
  tokens: readonly SkillToken[],
  groups: readonly Pick<HostSkillGroup, "name" | "skillNames">[],
): SkillGroupUse[] {
  const uses: SkillGroupUse[] = [];
  for (let i = 0; i < tokens.length; i++) {
    let best: SkillGroupUse | undefined;
    for (const group of groups) {
      const members = new Set(group.skillNames);
      let j = i;
      while (
        j < tokens.length &&
        members.has(tokens[j].name) &&
        (j === i ||
          (text.slice(tokens[j - 1].end, tokens[j].start) === " " &&
            text[tokens[j].start] === text[tokens[i].start]))
      )
        j++;
      if (j - i >= 2 && (!best || j - i > best.members.length))
        best = {
          name: group.name,
          start: tokens[i].start,
          end: tokens[j - 1].end,
          members: tokens.slice(i, j).map((token) => token.name),
        };
    }
    if (!best) continue;
    uses.push(best);
    i += best.members.length - 1;
  }
  return uses;
}

/**
 * Resolve on the host at send time; never send client paths or skill bodies.
 * `skillText` has the words of the owner. Only a skill named there runs, and only its names are
 * checked: the rest can be a terminal result, an agent's message or earlier context.
 * The owner's message goes first; each invoked skill follows as one line with its SKILL.md path,
 * so a large group cannot push the request out of a provider's input limit.
 */
export async function prepareHostSkillPrompt(
  text: string,
  cwd: string,
  home = homedir(),
  sessionId?: string,
  provider?: string,
  skillText?: string,
): Promise<string> {
  const { text: prose, citations } = extractChatCitations(text);
  const project = (prepared: string) =>
    projectChatCitationsForProvider(withChatCitations(prepared, citations));
  // Source snapshots and their comments are literal context, not skill
  // invocations. Strip their markers before policy/token discovery and append
  // their readable provider projection only after genuine owner skills resolve.
  text = prose;
  const own = skillText ?? text;
  let policy = await readSkillPolicyAsync(home);
  let native = reportedSkillRestrictions(getReportedCommands(sessionId));
  assertSkillInvocationsEnabled(own, policy);
  assertSkillInvocationsEnabled(own, native);
  // A command that the Host already replaced is not in the text any more.
  const typed = new Set(skillInvocationTokens(own).map((token) => token.name));
  const tokens = skillInvocationTokens(text).filter((token) => typed.has(token.name));
  if (!tokens.length) return project(text);
  const names = new Set(tokens.map((token) => token.name));
  const inventory = await listHostSkillCandidatesAsync(cwd, home);
  if (inventory.truncated)
    throw new Error("Skill discovery is incomplete; prompt preparation refused.");
  policy = await readSkillPolicyAsync(home);
  native = reportedSkillRestrictions(getReportedCommands(sessionId));
  assertSkillInvocationsEnabled(own, policy);
  assertSkillInvocationsEnabled(own, native);
  const installed = inventory.skills;
  const named = installed.filter(
    (skill) => skillMatchesProvider(skill, provider) && names.has(skill.name),
  );
  if (provider) {
    for (const name of names)
      if (
        !named.some((skill) => skill.name === name) &&
        installed.some(
          (skill) =>
            skill.name === name &&
            skill.installProvider &&
            skill.installProvider !== "all" &&
            skill.installProvider !== provider,
        )
      )
        throw new Error(`Skill "${name}" is not installed for provider "${provider}".`);
  }
  const picked = [
    ...new Map(
      named
        .filter((skill) => !skillDisabled(policy, skill) && !skillDisabled(native, skill))
        .reverse()
        .map((skill) => [skill.name, skill]),
    ).values(),
  ];
  for (const name of names)
    if (named.some((skill) => skill.name === name) && !picked.some((skill) => skill.name === name))
      throw new Error(`Skill "${name}" is disabled for this conversation.`);
  for (const skill of picked)
    if (skill.userInvocable === false)
      throw new Error(`Skill "${skill.name}" does not allow user invocation.`);
  if (!picked.length) return project(text);
  const finalPolicy = await readSkillPolicyAsync(home);
  const finalNative = reportedSkillRestrictions(getReportedCommands(sessionId));
  assertSkillInvocationsEnabled(own, finalPolicy);
  assertSkillInvocationsEnabled(own, finalNative);
  if (
    picked.some((skill) => skillDisabled(finalPolicy, skill) || skillDisabled(finalNative, skill))
  )
    throw new Error("Skill policy changed while preparing the prompt.");

  // Unreadable groups only lose their grouping; each member is still listed as a skill.
  const groups = skillGroupUses(text, tokens, await readSkillGroupsAsync(home).catch(() => []));
  const byName = new Map(picked.map((skill) => [skill.name, skill]));
  const inGroup = (token: SkillToken) =>
    groups.some((group) => token.start >= group.start && token.end <= group.end);
  const singles = [
    ...new Set(
      tokens.filter((token) => !inGroup(token) && byName.has(token.name)).map((t) => t.name),
    ),
  ];
  const line = (name: string) => skillLine(name, byName.get(name));
  const sections = [
    ...(singles.length ? [singles.map(line).join("\n")] : []),
    ...groups.map(
      (group) =>
        `Skill group "${group.name}":\n${[...new Set(group.members)].map(line).join("\n")}`,
    ),
  ];
  // The listing names a group's members, so its run in the message reads as the group.
  let message = text;
  for (const group of [...groups].reverse())
    message = `${message.slice(0, group.start)}[skill group: ${group.name}]${message.slice(group.end)}`;
  // A provider runs a leading `/name` as its own command; the listing already carries the skill.
  const lead = /^\s*\/([A-Za-z0-9][A-Za-z0-9_.:-]*)(?=\s|$)/.exec(message)?.[1];
  if (lead && byName.has(lead)) message = `Message:\n\n${message}`;
  return project(
    [
      message,
      "",
      "---",
      "",
      `${SKILL_INVOCATION_GUIDANCE} ${READ_SKILL_FILES}`,
      "",
      sections.join("\n\n"),
    ].join("\n"),
  );
}

function skillLine(name: string, skill: HostSkillCandidate | undefined): string {
  if (!skill) return `- ${name}: a provider skill without a file here.`;
  const description = truncateGraphemes(
    skill.description.replace(/\s+/g, " ").trim(),
    MAX_DESCRIPTION,
  );
  return `- ${name}: ${description ? `${description} ` : ""}Skill file: ${skill.path}`;
}
