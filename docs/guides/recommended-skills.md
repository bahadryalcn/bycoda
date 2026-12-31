# Recommended skills

Open **Settings > Skills > New > Discover skills** to browse ranked recommendations.

An installation shows **Installing…** while running. **Check status** shows
**Checking…** while reconciling an uncertain result; it does not start another install.

Searching Settings for skill folders opens **Skill folders** (also under **New**)
in the Skills page. Closing that dialog keeps it closed until another reveal request.
The order reflects broad usefulness, followed by specialized workflows; it is not
a benchmark score. Search by name, purpose or category. Each entry links to the
publisher's original repository and lists additional requirements. Open **Before you
install** for the replacement, permission and prerequisite notes.

The catalog covers interface design, React composition and performance, Expo native
development, PostgreSQL, Cloudflare Workers and Durable Objects, Stripe integrations,
Hugging Face tooling, property-based testing, MCP servers and PDF workflows. New
recommendations come from the original Vercel, Expo, Supabase, Cloudflare, Stripe,
Hugging Face, Trail of Bits and Anthropic repositories. Publisher links let you
inspect the current source before installation.
Expo's native UI workflows also use its companion `expo-ui` skill. Install the
relevant companion skills when the publisher's workflow calls for them.

Service workflows also include Firebase setup, Authentication, Firestore and its
Security Rules, Hosting, App Hosting, SQL Connect and AI Logic; Stripe Connect,
account verification, API/SDK upgrades, Stripe Apps, Metronome and documentation;
Neon platform/PostgreSQL and Better Auth. These entries use the service publishers'
own repositories. Additional CLIs, SDKs, accounts and billing plans are listed in
each entry. Installing a skill does not connect an account or provision services.

The list opens on **Not installed**: a recommendation whose skill name already exists
on the selected computer moves to **Installed**, where its button stays disabled. A
recommendation installed only on another connected computer names that computer.

Choose the computer, installation scope and provider before pressing **Install**:

- **Global · all projects** installs for your user account on the selected computer.
- **This project** installs in the open project on that computer. This choice is
  unavailable when that computer has no open project.
- **All providers** uses the shared skills folder. Choosing a provider uses that
  provider's folder and limits catalog-managed visibility within bycoda.

Only public third-party skill sources appear in this catalog. Personal and
project-owned skills are not imported into recommendations. Expand **Installation
command** to inspect and copy the command and open its installer reference.

Bycoda runs the public `skills@1.7.6` CLI against the publisher's source at one
resolved commit, then applies your selected scope and provider. This is the
standard public Skills installer; it is not a claim that every publisher endorses
that command instead of their own installer. Node.js 22.20 or newer, npm and Git
must be available on the selected computer. Missing prerequisites produce an error
next to the skill. Skill content is not redistributed in Bycoda packages.
Optional CLIs, browser runtimes, accounts and hooks require their own setup.
Existing skill folders are never replaced. A publisher's current skill may differ
from an older or customized copy already on another computer.

Installation does not enable a disabled skill or override provider permissions.
Skills already present on disk remain visible in the normal library. The library merges every
connected computer into one list, with one column per computer. A check mark means
the skill is on that computer; where it is missing, the cloud button in that column
copies it there. On the skill's **Machines** tab, **Replace…** asks for confirmation
before overwriting an existing copy. Changes take
effect on subsequent turns. Native tools outside bycoda retain their own discovery
and permission rules; catalog scope is not a filesystem security boundary.

Installation progress and errors appear next to the skill. If completion is
uncertain, use **Check status**; bycoda checks the original operation instead of
automatically downloading again. Confirmed failures can be dismissed before another
attempt. Reopen Discover skills to inspect the same window's retained operation.

## Skill groups in chat

Skill groups reference installed skills by name. In the composer, type `/` (or `$`) followed by `group-`, the group's name or the name of one of its skills, then choose a result. The best match comes first. A skill whose name or command matches appears before groups that only contain it. A group comes before skills only when its own name matches at least as well. Search also matches command aliases and words in skill descriptions. Group rows show the number of available members. The composer shows one group badge and sends the available member commands. Chat displays matching sequences of member commands as a group badge. Hover over the badge to see its members. Missing, disabled and non-user-invocable skills are skipped. Groups retain missing names so reinstalling a skill restores membership. Group insertion refreshes the current machine policy and preserves the draft if that refresh fails.

Groups work in the chat composer, the quick composer, a queued message's editor and the task and automation instruction fields. Saved drafts, side questions, queued messages and task or automation prompts store the member commands, so they still work when they run later. A group resolves against the skills available to that conversation's agent and machine. If none of a group's skills are available there, the message is not sent: the draft stays and a notice names the group. A group's command cannot reuse an installed skill's name, because the group would hide that skill. Groups are saved on this desktop and are not listed on other devices yet.

AI grouping uses the selected skill grouping provider and model, falling back to the title-generation utility choice. Only skill names, shortened descriptions and the names and members of your groups are sent. Generation returns a proposal; existing groups change only when that proposal is explicitly applied.

## Which agents get a skill

The switch in **Settings > Skills** decides which skills agents get. An added account
gets the same skills as the CLI's own login, while its sign-in, history and settings stay
its own. A change applies from the next message. Turning a skill off also turns off every
other copy of that name, including a plugin's; a plugin's full name (`plugin:skill`) covers
only that copy.

A skill's page says how each agent gets it:

- **Listed at start**: the agent sees the skill's name and description and can pick it.
- **Found by name through Bycoda**: the skill is in another agent's folder, or the agent
  has no list Bycoda can check. Bycoda tells the agent the skill's name at the start of
  the conversation and again after a change; the agent opens it through Bycoda.
- **Only when you name it**: the skill is marked as manual.
- **Did not arrive**: a session offered the skill and the agent did not list it. The
  list shows a warning beside the switch. The next session of that account and project
  checks again.
- **Made for another agent**: the skill was installed for one provider, or it is one of
  Codex's built-in skills about Codex itself.
- **Off in Settings**: the skill belongs to a feature that is off, such as bykit.

Claude Code plugins count only while Claude Code itself has them enabled. For an added
account Bycoda hands over a plugin's skills, not its hooks, MCP servers or commands.
Plugins that a claude.ai login syncs into an added account follow the choice you made in
your own Claude Code: one that you turned off there stays off in Bycoda's conversations,
unless the account's own settings turn it on.

## Check skill start cost

In **Settings > Skills**, open **More > Start cost** and choose a provider. If several
machines are available, choose the machine that will run the session. The
project's machine includes the open project's skill folders. Other machines
show their personal scope.

The estimate counts description characters for eligible skills and lists the
largest descriptions first. Tokens are approximate, at one token per four
UTF-8 bytes of description text, rounded up. The startup visibility line
explains whether the adapter can specify skill paths, observe the provider's
catalog, or cannot verify startup visibility. For providers whose personal
skill folders depend on the active login (Grok Build and Antigravity), the
estimate assumes the default account. A partial estimate counts only
the metadata the scan could include. Actual prompt usage depends on the
provider's configuration, packages, startup mode and how it builds context.

## Organize installed skills

Selecting a skill always opens its rendered **Preview**; choose **Edit** (or **Source** for read-only copies) or **Split** to change the view.

The left side of **Settings > Skills** decides what the list shows: **All skills**, **Ungrouped**, one of your groups or, when another computer is connected, one computer. Every list has the same rows, with a description, a switch and the skill's group. Search and the **All**, **Enabled** and **Off** filters apply to the open list. `Cmd/Ctrl+K` moves to the search. On a narrow window the back arrow beside the title shows the groups and computers. The open list is remembered locally.

A computer's list shows that computer's own copies: a switch there changes only that computer. A warning icon beside a computer means that its skills could not be read; open it to see why and retry.

Open a group to see its skills and the command that runs them. **Choose skills** lists every installed skill as a checklist: search, filter to **All**, **In group** or **Ungrouped**, and check or uncheck skills, or use **Select all shown** to add or remove a whole filtered set at once. Each change saves immediately, and a toggled row stays in place until you change the filter or search. The **+** beside **Groups** asks for a name, then opens the checklist for the new group. In any list, a skill's group name (or the folder icon when it has none) puts it in other groups, and its actions menu in an open group can remove it from that group. Rename and delete are in the menu beside **Choose skills**; deleting a group keeps its skills installed. Members that are no longer installed stay saved and are named above the list, with **Remove missing** to clear them.

**Group with AI** suggests small groups of skills that belong to one kind of job, named in your app language. When you already have groups, it works on **Ungrouped** skills: it adds them to your groups where they fit and suggests new groups only for the rest. Skills that fit nowhere stay ungrouped. Before saving you can rename a new group, clear its checkbox, or take single skills out and put them back. **Try again** asks for another suggestion. **Save groups** writes the result; until then nothing changes.

Choose **All skills** in the same dialog to plan every group again. Saving that plan deletes your current groups, so **Replace my groups** asks first. The gear opens **Settings > Accounts and defaults > Automatic models > Jobs**, where **Helper models > Skill grouping** sets the model. A large library can take about a minute.
