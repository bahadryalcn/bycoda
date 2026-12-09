# bycoda documentation

## User guides

- [Getting started](guides/onboarding.md): initial setup and provider accounts.
- [Personal assistant](guides/assistant.md): name, language, provider, permissions and daily budget.
- [Voice companion](guides/voice.md): opt-in voice launcher and speech controls.
- [Workbench navigation](guides/workbench.md): labels, tooltips and narrow-pane behavior.
- [Explorer and file content](guides/explorer-and-file-content.md): viewers for files opened beside a conversation.
- [Editor draft copies](guides/editor-draft-recovery.md): bounded local recovery copies of edited text.
- [Search and recovered sessions](guides/search-and-recovery.md): search scopes, filters and recovery.
- [Links to local conversations](guides/local-session-references.md): copy session links and references.
- [Terminal appearance and reading tools](guides/terminal.md): fonts, zoom and reading aids.
- [Source control review](guides/source-control.md): the Git panel, review target and checkouts.
- [Pull request tracking](guides/pull-requests.md): linked and watched pull requests, the panel and review guides.
- [Coding workspaces and delivery](guides/managed-workspaces.md): current checkout, worktrees and handoff.
- [MCP connections](guides/mcp.md): per-provider global and project MCP servers.
- [Working with bycoda tools](guides/agent-tools.md): tool discovery for the assistant.
- [Crews](guides/crews.md): coordinator, specialist and reviewer conversations.
- [Usage budgets](guides/usage-budgets.md): budget rules for projects, sessions and workspaces.
- [Diagnostics and reports](guides/diagnostics.md): runtime identity, redacted evidence and safe recovery.
- [Remote access](guides/remote-access.md): connect to projects on another machine.
- [Remote folder explorer](guides/remote-folder-explorer.md): browse connected machines.
- [Chat outputs and connected files](guides/chat-artifacts-and-connected-files.md): inspect code, preview documents and media, and open remote files and development servers.
- [Project privacy](guides/project-privacy.md): group locking and visibility.
- [Privacy policy](guides/privacy-policy.md): local storage, connected services and privacy contact.
- [Terms of use](guides/terms-of-use.md): permissions, warranties and liability.
- [Third-party services and data controls](guides/third-party-data.md): provider policies and removal of data.

## Integrations and workflows

- [Jira integration](integrations/jira.md): view Jira Cloud work in the inbox.
- [Antigravity CLI](integrations/antigravity-cli.md): provider installation and account setup.
- [Host browser control](integrations/host-browser-control.md): access and ownership contracts.
- [Conversation agent tools](integrations/conversation-agent-tools.md): MCP/CLI access, remote devices, terminals and task recovery.
- [Host devices](integrations/devices.md): host integrations.
- [Task corrections](integrations/task-corrections.md): recovery and review workflows.
- [External tunnels](integrations/external-tunnels.md): ngrok and Cloudflare Quick Tunnels.
- [Social Media integration](integrations/social.md): accounts, campaigns and conversations.
- [AI campaign programs](integrations/social-programs.md): campaign variants and jobs on the Social service.

## Technical reference

- [Design language](reference/DESIGN.md): product hierarchy, compact presentation,
  interaction, feedback and preservation principles.
- [Desktop UI design system](reference/ui-design-system.md): shared tokens,
  component ownership and implementation contracts.
- [Generated UI component catalog](reference/ui-components.md): interaction choices
  and current coverage.
- [Arc integration](reference/arc-ui.md): implemented desktop adapters and local
  adaptations.
- [Repository layout](reference/repository-layout.md): source, scripts, documentation, and local archives.
- [Code structure](reference/code-structure.md): feature folders per layer, file size budgets, import boundaries and the `check:structure` ratchet.
- [Testing and evidence](reference/testing.md): command scope, browser suite ownership and native acceptance boundaries.
- [Quality tooling](reference/quality.md): offline evals, advisory context/usage reports and dependency patch governance.
- [Platform foundation](reference/platform-foundation.md): module ownership, build inputs and release gates.
- [Release operations](reference/releases.md): exact-source candidates, package proof, opt-in preview and cache.
- [Failure log](reference/failure-log.md): mistakes that already cost time, each with the rule that prevents it.
- [Repository operations](reference/platform-operations.md): staged checks, hooks, advisory reports and bounded Linux retry.
- [Windows diagnostics](reference/windows-diagnostics.md): exact-file manual source checks and retained receipts.
- [Windows CI runners](reference/windows-runners.md): isolated local execution, warm caches, admission and activation.
- [Product identity](reference/fork.md): package, data, and host paths.
- [Localization](reference/localization.md): maintain application translation catalogs.
- [Remote session protocol](reference/remote-session-protocol.md): identity, authority, and recovery.
- [Repository hygiene](reference/repository-hygiene.md): tracked files and local artifacts.
- [Host runtime](reference/host-runtime.md): Host input path and WebSocket migration.
- [Managed workspaces](reference/managed-workspaces.md): registry, policy, delivery and retention contracts.
- [Shared theme colors](reference/theme-colors.md): palette source and color rules.
- [Agent tool management](reference/agent-tools.md): tool discovery and workflow metadata.
- [Development server tools](reference/dev-servers.md): listener discovery and sharing.
- [Runtime logs](reference/runtime-logs.md): browser, server and terminal output.
- [Skill policy](reference/skill-policy.md): skill availability and owner preferences.
- [Performance measurement](reference/performance-measurement.md): read-only measurement tool.

## Local operations

- [Local updates](local-update.md): Windows/macOS packaging and installation.

All repository documentation is maintained in English. Development plans,
dated validation reports, benchmarks, and review screenshots are excluded from Git.

See [CREDITS.md](../CREDITS.md) for upstream and community acknowledgments.
