import { skillInvocationTokens } from "../../../features/skills/model/skillTokens";
import { withoutOutsideCommand } from "./ownerText";

/** Machine-owned bycoda restrictions, intersected with the provider's own rules. */
export type SkillPolicy = {
  disabledNames: string[];
  disabledPaths: string[];
  /**
   * Entries of `disabledNames` that a crew, provider or installation target added for one operation.
   * They cover that name only, so a crew may allow `kit:review` and not `review`. Never stored.
   */
  exactNames?: string[];
};
export const EMPTY_SKILL_POLICY: SkillPolicy = { disabledNames: [], disabledPaths: [] };

/** Invocation visibility is separate from an owner's full disable. */
export function skillInvocationFlags(text: string): {
  modelInvocable?: false;
  userInvocable?: false;
} {
  const frontmatter = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
  if (!frontmatter) return {};
  return {
    ...(/^disable-model-invocation:\s*true(?:\s+#.*)?\s*$/m.test(frontmatter)
      ? { modelInvocable: false as const }
      : {}),
    ...(/^user-invocable:\s*false(?:\s+#.*)?\s*$/m.test(frontmatter)
      ? { userInvocable: false as const }
      : {}),
  };
}

export function skillPathKey(path: string): string {
  const normalized = path
    .replace(/\\/g, "/")
    .replace(/^\/\/\?\/UNC\//i, "//")
    .replace(/^\/\/\?\//, "")
    .replace(/\/+$/, "");
  return /^[a-z]:\//i.test(normalized) || normalized.startsWith("//")
    ? normalized.toLowerCase()
    : normalized;
}

/** Adds restrictions of one operation. Each name covers itself only, not a plugin's copy. */
export function restrictSkillPolicy(
  policy: SkillPolicy,
  added: { names: readonly string[]; paths?: readonly string[] },
): SkillPolicy {
  const exactNames = [
    ...new Set([
      ...(policy.exactNames ?? []),
      ...added.names.filter((name) => !policy.disabledNames.includes(name)),
    ]),
  ];
  return {
    disabledNames: [...new Set([...policy.disabledNames, ...exactNames])],
    disabledPaths: [...new Set([...policy.disabledPaths, ...(added.paths ?? [])])],
    ...(exactNames.length ? { exactNames } : {}),
  };
}

export function parseSkillPolicy(value: unknown): SkillPolicy {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid skill policy");
  const raw = value as Record<string, unknown>;
  const strings = (key: string) => {
    const values = raw[key];
    if (
      !Array.isArray(values) ||
      values.length > 5000 ||
      values.some((v) => typeof v !== "string" || !v || v.length > 4096)
    )
      throw new Error("Invalid skill policy");
    return [...new Set(values as string[])].sort();
  };
  const disabledNames = strings("disabledNames");
  if (disabledNames.some((name) => name.length > 300 || !/^[\w.:-]+$/.test(name)))
    throw new Error("Invalid skill name");
  return { disabledNames, disabledPaths: strings("disabledPaths") };
}

// Policies are immutable values: their normalized path keys are computed once, not per skill
// (opening a session filtered every skill against every disabled path, ~9 ms a click).
const disabledPathKeys = new WeakMap<SkillPolicy, Set<string>>();

/**
 * The Skills switch covers every copy of a name, so `review` also turns off a plugin's
 * `kit:review`. A plugin's full name turns off that plugin's copy only.
 */
export function skillNameDisabled(policy: SkillPolicy, name: string): boolean {
  if (policy.disabledNames.includes(name)) return true;
  const shared = name.slice(name.lastIndexOf(":") + 1);
  return (
    shared !== name && policy.disabledNames.includes(shared) && !policy.exactNames?.includes(shared)
  );
}

export function skillDisabled(
  policy: SkillPolicy,
  skill: { name: string; path?: string },
): boolean {
  if (skillNameDisabled(policy, skill.name)) return true;
  if (!skill.path || !policy.disabledPaths.length) return false;
  let keys = disabledPathKeys.get(policy);
  if (!keys) disabledPathKeys.set(policy, (keys = new Set(policy.disabledPaths.map(skillPathKey))));
  return keys.has(skillPathKey(skill.path));
}

export function assertSkillInvocationsEnabled(text: string, policy: SkillPolicy): void {
  for (const token of skillInvocationTokens(text)) {
    const name = token.name.replace(/^skill:/, "");
    if (skillNameDisabled(policy, name))
      throw new Error(
        `Skill "${name}" is disabled in bycoda. Enable it in Skills before invoking it.`,
      );
  }
}

/** Paths the names line does not already cover: a skill's folder carries its name. */
function pathsBeyondNames(policy: SkillPolicy): string[] {
  const names = new Set(policy.disabledNames);
  return policy.disabledPaths.filter((path) => {
    const folder = /([^\\/]+)[\\/]SKILL\.md$/i.exec(path)?.[1];
    return !folder || !names.has(folder);
  });
}

/** Repeat each turn: an old transcript/catalog must never override a new owner preference. */
export function skillPolicyInstructions(
  policy: SkillPolicy,
  options?: { omitDisabledPaths?: boolean },
): string {
  if (!policy.disabledNames.length && !policy.disabledPaths.length)
    return "bycoda skill restrictions (current owner settings): none disabled on this machine; this replaces older bycoda restrictions in the conversation. Provider restrictions still apply.";
  const paths = options?.omitDisabledPaths ? [] : pathsBeyondNames(policy);
  return [
    "bycoda skill restrictions for this machine (current owner settings; replaces older ones in the conversation):",
    `Disabled skill names: ${JSON.stringify(policy.disabledNames)}.`,
    ...(paths.length ? [`Disabled skill paths: ${JSON.stringify(paths)}.`] : []),
    "Do not read, invoke, delegate to or apply these skills or same-name copies from other sources, even if already loaded; never enable one yourself. Provider restrictions still apply to other skills.",
  ].join("\n");
}

export function withSkillPolicy<
  T extends {
    text: string;
    skillText?: string;
    runtimeInstructions?: string;
    skillPolicy?: SkillPolicy;
  },
>(harness: string, original: T, policy: SkillPolicy): T {
  const { skillText } = original;
  // Other text can start nothing, so a name in it must not stop the message.
  assertSkillInvocationsEnabled(skillText ?? original.text, policy);
  const input =
    skillText === undefined
      ? original
      : { ...original, text: withoutOutsideCommand(original.text, skillText) };
  // Codex enforces disabledPaths natively via thread/start skills.config; repeating
  // full filesystem paths on every turn only burns tokens.
  const instructions = skillPolicyInstructions(policy, {
    omitDisabledPaths: harness === "codex" && policy.disabledNames.length > 0,
  });
  if (!instructions) return { ...input, skillPolicy: policy };
  return {
    ...input,
    skillPolicy: policy,
    ...(harness === "codex"
      ? {
          runtimeInstructions: [input.runtimeInstructions, instructions]
            .filter(Boolean)
            .join("\n\n"),
        }
      : // Native commands parse their entire argument string. Supply restrictions through
        // launch/session controls; carry the current guidance on the next model prompt.
        {
          text: /^\s*\/[^\s/\\]+(?=\s|$)/.test(input.text)
            ? input.text
            : `${input.text}\n\n${instructions}`,
        }),
  };
}
