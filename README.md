<p align="center">
  <img src="public/brand/bycoda/app-icon.png" alt="" width="80" />
</p>

<h1 align="center">bycoda</h1>

<p align="center">
  <b>All your coding agents, their work and your Git in one desktop app.</b><br />
  Claude Code, Codex, Antigravity, Cursor, OpenCode, Grok and more, with the accounts you already have.
</p>

<p align="center">
  <a href="https://github.com/bahadryalcn/bycoda/releases/latest"><b>Download for Windows and macOS</b></a> ·
  <a href="https://bycoda.codes">Website</a> ·
  <a href="https://bycoda.codes/guide/">Guide</a> ·
  <a href="https://bycoda.codes/films/">Films</a>
</p>

<p align="center">
  <a href="https://bycoda.codes/films/#one-platform"><img src="docs/media/readme/film.gif" alt="Scenes from the launch film: agents splitting work, a sprint board, a review and the words One platform to rule them all" width="100%" /></a>
</p>

<p align="center"><sub><a href="https://bycoda.codes/films/#one-platform">Watch the whole film with sound</a> (58 seconds). Its screens show demo data.</sub></p>

## What it does

bycoda runs the agent CLIs on your computer and keeps every session next to its project. You read the
conversation, open the files, use the terminal and review the diff in the same window. Sign-in and model access
come from your own provider accounts; bycoda does not proxy or resell AI access.

<a href="docs/media/readme/hero.png"><img src="docs/media/readme/hero.png" alt="The bycoda window with projects, sessions and a conversation" width="100%" /></a>

### Several agents at once

Give each session its own agent, model and permissions. Put two side by side and read both while they work.

<img src="docs/media/readme/sessions.gif" alt="Codex and Claude Code get a question each in split view and answer at the same time" width="100%" />

### The right model for each part

Pick the main model, ask an [Advisor](https://bycoda.codes/features/models/#advisor) for a second opinion, and hand
parallel work to [subagents](https://bycoda.codes/features/models/#subagents) from other providers.

<img src="docs/media/readme/models.gif" alt="Choosing a main model, an Advisor and three subagents from different providers" width="100%" />

### From change to commit

Read every change line by line, keep or undo it, choose the files and commit. The app can draft the message.

<img src="docs/media/readme/review.gif" alt="Reading a diff, staging the files, writing a commit message and opening the new commit" width="100%" />

### Work that waits for your word

Queue tasks on a board. Agents take them through to review, and you approve what is finished.

<img src="docs/media/readme/tasks.gif" alt="Adding a task to the board, watching it start and approving finished work" width="100%" />

### Your look

Change the palette, light and dark mode, fonts and live backgrounds, or describe a theme and let a model build it.

<img src="docs/media/readme/themes.gif" alt="Switching palettes, light and dark mode and live backgrounds" width="100%" />

### And the rest of the day

<table>
  <tr>
    <td width="50%"><a href="docs/media/readme/crews.png"><img src="docs/media/readme/crews.png" alt="Six agent crews with their members and current work" /></a></td>
    <td width="50%"><a href="docs/media/readme/automations.png"><img src="docs/media/readme/automations.png" alt="Scheduled automations with next run times and recent results" /></a></td>
  </tr>
  <tr>
    <td valign="top"><b>Crews.</b> A coordinator, specialists and a reviewer on one piece of work.</td>
    <td valign="top"><b>Automations.</b> Schedule work that repeats and read every run in one list.</td>
  </tr>
  <tr>
    <td><a href="docs/media/readme/inbox.png"><img src="docs/media/readme/inbox.png" alt="A Jira issue in the Inbox with a button that sends it to an agent" /></a></td>
    <td><a href="docs/media/readme/remote.png"><img src="docs/media/readme/remote.png" alt="Linked computers and saved SSH servers in one list" /></a></td>
  </tr>
  <tr>
    <td valign="top"><b>Inbox.</b> Hand a GitHub or Jira issue to an agent.</td>
    <td valign="top"><b>Other machines.</b> Work on a <a href="docs/guides/remote-access.md">remote computer</a> over your network, Tailscale or SSH.</td>
  </tr>
</table>

<p align="center"><sub>Real screens of bycoda 0.7.99 with a demo project and scripted replies. Click an image for its full size.</sub></p>

- **Voice and notes.** Talk to the assistant, dictate, and keep notes per project.
- **Your history.** Import the Claude Code and Codex conversations already on your computer.

What an agent supports, and which models it offers, depends on its provider.

## Install

| System                | Download                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| Windows x64           | `x64-setup.exe` from the [latest release](https://github.com/bahadryalcn/bycoda/releases/latest) |
| macOS (Apple Silicon) | `aarch64.dmg` from the [latest release](https://github.com/bahadryalcn/bycoda/releases/latest)   |

bycoda is in beta and updates itself from signed releases. There is no desktop installer for Linux or Intel Macs
yet; both can run the [bycoda Host](docs/guides/remote-access.md), so you can work on them from another computer.

On first launch, choose this computer or a remote Host, check the agent CLIs it finds, then add a project folder.
Nothing is installed or imported without your choice. Details: [getting started](docs/guides/onboarding.md).

## Build from source

You need Node.js as pinned in [.nvmrc](.nvmrc), pnpm as pinned in [package.json](package.json), Rust with the
[Tauri prerequisites](https://tauri.app/start/prerequisites/), and at least one agent CLI, installed and signed in.

```sh
git clone https://github.com/bahadryalcn/bycoda.git
cd bycoda
pnpm install --frozen-lockfile
pnpm run tauri dev
```

The desktop app is built with Tauri (Rust) and React. A separate Node Host process owns sessions, projects and
remote connections. For packaging, see [local builds](docs/local-update.md).

## Documentation

- [Getting started](docs/guides/onboarding.md): agents, projects and importing conversations
- [Source control](docs/guides/source-control.md) and [pull requests](docs/guides/pull-requests.md)
- [Crews](docs/guides/crews.md), [voice](docs/guides/voice.md) and [usage budgets](docs/guides/usage-budgets.md)
- [Remote access](docs/guides/remote-access.md) and [project privacy](docs/guides/project-privacy.md)
- [Repository layout](docs/reference/repository-layout.md) and [everything else](docs/README.md)

## Privacy

Your work stays on your machines and with the services you connect. Sharing installation statistics, token totals
or estimated costs is off by default, and diagnostic reports ask first by default. Read the
[privacy policy](docs/guides/privacy-policy.md), the [terms of use](docs/guides/terms-of-use.md) and the
[third-party services](docs/guides/third-party-data.md). Contact: [info@bycoda.codes](mailto:info@bycoda.codes).

## Contributing

Bug reports, ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), or open an
[issue](https://github.com/bahadryalcn/bycoda/issues). Report security problems privately as described in
[SECURITY.md](SECURITY.md).

## Credits and license

bycoda is developed by [Bahadır Halil Yalçın](https://www.bahadrhllyalcn.com)
([GitHub](https://github.com/bahadryalcn)) and released under the [MIT license](LICENSE). Third-party code,
artwork and sounds keep their authors and licenses; see [CREDITS.md](CREDITS.md) and [NOTICE](NOTICE).
