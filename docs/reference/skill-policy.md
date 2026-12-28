# Skill availability and owner preferences

Host and native policy writers preserve the shared lock/schema and sync staged
state before replacement. An unreadable, corrupt or dangling-linked policy stays
unavailable with its original bytes retained; it never becomes the unrestricted
default. Repair the owning machine's stored policy before retrying discovery or
invocation. Source edits and tests do not grant permission to enable skills.

Skill files, provider discovery, provider permissions, and bycoda preferences are
separate states. Installation and same-name precedence never grant enablement.

The Skills switch controls a **logical skill name on one machine**, across project,
personal, provider and plugin copies. Disabling a winner must not load a shadowed
copy. A bare name also covers every plugin's `plugin:name`; a plugin's full name covers
only its own copy, and turning that row on clears the bare name it was off by. A feature
that is off (bykit) adds its skill to the turn's policy, never to the stored file. The preference applies to every bycoda provider on that machine, not to other
machines or external CLI sessions. Provider restrictions remain independently
authoritative when the bycoda switch is enabled.

## Storage and migration

`~/.bycoda-host/skill-policy.json` contains `disabledNames` and `disabledPaths`.
The desktop and host share this file. UI changes persist before the switch changes;
failed saves remain visible. Changes are per-name mutations so unrelated preferences
are retained. Remote switches run against the owning host, including personal skills
without an open remote project. No conversation tool can change these preferences.

The desktop's legacy `bycoda.disabledSkillPaths` localStorage value is migrated once
on the owning machine. Remote path identities are translated only for that machine.
After migration the file is authoritative; a stale browser cache cannot restore old
disabled entries. Missing state means no bycoda restrictions; invalid or unreadable
state causes an error instead of silently re-enabling everything.

## Delivery to Claude and Codex

An account's own `CLAUDE_CONFIG_DIR` or `CODEX_HOME` has none of the owner's personal
skills or plugins. Nothing is linked into that folder, because an open conversation of the
same account would change with it. Each launch gets its own list instead:

- Claude: `host/skills/claude-skill-view.ts` keeps one folder of links per account folder,
  project and scope under `<data>/skill-views/` and passes it with `--add-dir` (every enabled
  skill from any agent's folder, unprefixed) and `--plugin-dir` (plugins the profile lacks, skills and their
  support folders only). Skills the profile lists itself are not linked twice. A plugin with
  a disabled skill is turned off for the process and replaced by a view without that skill.
  A link that cannot be removed refuses the turn; one that cannot be made is only reported.
  Views unused for 30 days are removed at Host start, without following links.
- Codex: `skills/extraRoots/set` names the shared folders for that process only.
- Antigravity: `host/skills/antigravity-skill-view.ts` makes a folder with an `exclude` list
  for the disabled skills, only while one is off, and passes it with `--add-dir`. agy cannot
  leave out one skill of a plugin, so that plugin is excluded and the folder holds copies of
  its other skills; the plugin's own agents and rules are missing from that process. A folder
  that cannot be made refuses the turn. agy does not read the
  desktop app's `~/.gemini/antigravity/skills`, and an added account sees only project skills;
  both are named to it instead.
- `@synced` plugins that a claude.ai login puts into an added account are off for the launch
  when the owner turned them off in `~/.claude`, unless the account's own settings name them.
- Every agent but Claude: `host/skills/skill-names-hint.ts` names the enabled skills that the
  agent's own list lacks in the session guidance, sent once and again only when it changes.
  The agent opens one with `skills.read`. Delegated children keep their short guidance.
- Claude gets the bykit text as a `CLAUDE.md` in a folder of its own (`memoryDir` in
  `claude-skill-launch.ts`, `--add-dir`), because it follows it there more reliably than in the
  system prompt. Memory files of the owner's extra folders stay unread, as before.
- Claude repeats the first request's system prompt on resume. When the instructions
  changed, the launch adds `--system-prompt-snapshot off`, so they reach open conversations.

`host/skills/skill-reach.ts` answers `list_skill_reach` for the Skills screen from the same
folder rules, corrected by what Claude's `init` listed (`observeClaudeSkills`). Claude's
user-level `CLAUDE.md` and hooks are not delivered, by the owner's decision; Bycoda adds
bykit's hooks itself.

## Enforcement by provider

All twelve providers use the common turn boundary: explicit disabled `/name`,
`$name` and Pi `/skill:name` invocations are rejected; current owner restrictions
are carried on model turns, including revocation of older bycoda restrictions.
Native commands keep their complete argument string intact. Host search, exact
reads, alternative-copy reads and skill prompt expansion enforce the same policy.

| Provider                                           | Additional native enforcement                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex                                              | Read effective native configuration and discovery, merge only disabled path overrides into thread start/resume configuration. Preserve existing native disables. Refresh native discovery and structured skill inputs; carry current restrictions in collaboration developer instructions. Rebind the process to the same conversation when policy changes. Never write the provider's global config. |
| Claude                                             | Per-process `skillOverrides: off` and `--disallowedTools Skill(name)`; retain ordinary commands and enabled skills. Rebind to the same conversation when policy changes. `skillOverrides` does not cover plugin skills: their plugin is replaced by a view without the disabled one (see above).                                                                                                      |
| OpenCode                                           | Append per-skill deny rules to session permissions, including full-access mode and resumed sessions. Permission update failures propagate.                                                                                                                                                                                                                                                            |
| Pi                                                 | Probe the provider's own catalog (including package resources), launch with `--no-skills` and explicit enabled `--skill` paths. Rebind when policy changes. Refuse incomplete catalogs that cannot preserve enabled skills safely.                                                                                                                                                                    |
| OMP                                                | When an installed skill is off, ask omp for its own catalog and launch with `--skills=<enabled names>`. Its catalog has names and no paths, so a copy that is off by path takes the whole name away. Rebind when the policy changes.                                                                                                                                                                  |
| Antigravity                                        | An added folder's `.agents/skills.json` and `plugins.json` exclude the disabled skills for that process (see above). Rebind to the same conversation when the policy changes. agy's own files stay unchanged.                                                                                                                                                                                         |
| Cursor / Grok / FX / Hermes / Gemini / generic ACP | Current instructions and bycoda-owned tools/invocation gates. The connected protocols do not provide a verified individual native skill-loading control. These are instruction-level restrictions, not a guarantee against independent native discovery or arbitrary filesystem reads.                                                                                                                |

## Startup cost estimate

`list_skill_start_costs` runs through the authenticated workspace route on
the selected machine. It projects the bounded asynchronous file scan into the
shared installation source and that provider's own source. It applies provider
markers before resolving same-name precedence, then excludes machine-disabled
and manual-only winners. App-owned instructions follow a separate delivery path.
The response contains only names, description character counts, description
totals and scan status. The scan does not expand skills or launch a provider.

The startup visibility estimate describes the adapter's normal workspace
launch capability. Explicit paths apply when the corresponding adapter has
effective restrictions. Provider-reported discovery can show a catalog or
names, with the exact roots owned by the provider. Other adapters leave native
startup visibility unknown. The file totals measure eligible local metadata.
They do not establish the provider's complete native catalog, session-specific
permissions, the contents of its startup prompt or its tokenizer usage.

## State and lifecycle boundaries

Recommended catalog installations retain a `.bycoda-install.json` provider target.
Host/native discovery filters that target before same-name precedence; composer
and provider turn boundaries also apply fresh per-operation exclusions. This does
not modify machine preferences or override provider restrictions. Legacy skills
without catalog metadata keep their existing visibility. See
[recommended skills](../guides/recommended-skills.md) for installation scope,
source provenance and uncertain-result recovery.

Search excludes bycoda-disabled and known provider-disabled skills. Returned
`enabled` refers to the bycoda gate; `providerEnabled` is `enabled` only when native
discovery establishes it, otherwise `unknown`. `active` continues to mean the
default same-name copy. A shadowed copy can be inspected only while enabled.
Provider-disabled and bycoda-disabled reports retain their reason, so an old
bycoda disable cannot permanently block re-enabling.

Invocation visibility is independent of full disablement. Frontmatter
`disable-model-invocation: true` is manual-only: automatic search/read excludes it
unless the latest owner message explicitly invokes `/name`, `$name` or
`/skill:name`. Tool arguments cannot grant that exception. `user-invocable: false`
is automatic-only: the owner picker and explicit expansion exclude it, while an
enabled model may still discover/read it. Native provider-specific visibility
settings remain owned by that provider.

Settings preview/export remains available for disabled files: inspecting or editing
owner settings is not an agent invocation. No skill body or supporting file is
deleted or rewritten by the switch. Existing provider accounts, plugin permissions
and unrelated configuration are preserved.

Changes take effect at subsequent turn boundaries. A running provider turn may
already have loaded instructions; neither its transcript nor an in-flight model
request can be retroactively erased. Host skill tools recheck persistent policy on
each call. Native commands are never modified by appending policy text to their
arguments. Tests establish source/protocol behavior; live installed-provider and
two-machine acceptance are separate checks.

Native contracts: [Codex configuration](https://developers.openai.com/codex/config-reference/),
[Claude skills](https://code.claude.com/docs/en/skills),
[OpenCode skills](https://opencode.ai/docs/skills/),
[Pi CLI](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/cli.md).
