# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.7.119]

### Changed

- Stopping a dev server on Windows takes well under a second. Before, it took four to six seconds on a computer with many processes.
- A page check with several views starts fewer processes, which makes it faster on a busy computer. This needs bykit 0.4.41; with an older bykit it works as before.
- Agents start a dev server, check a page and clean up without asking for the tool descriptions first.
- A long table in an answer stays smooth while it streams in.

### Fixed

- On Windows, a server started with `npm run dev` in Git Bash is listed with its conversation and really ends when it is stopped. Before, it kept running.
- Find in a conversation opens the folded work, tool result or code block that holds the match, brings the match into view and keeps it clear of the search bar. The current match stands out from the others.
- Closing Find returns the keyboard to where you were.
- Loading earlier or newer messages keeps your place and your text selection.
- The selection menu follows the text when something above it folds.
- The section links of a long answer appear without pushing the answer down, and include all of its sections.
- The buttons of a code block no longer cover its text or each other, and a code block that you expanded stays expanded.
- A wide formula scrolls in place instead of being cut off.
- The toolbar of an HTML preview no longer covers its source, and shows on touch screens.

## [0.7.118]

### Added

- The Host can suggest the next message to a connected device. It uses the model chosen for message suggestions, or else a light model of the conversation's provider.

### Fixed

- On a Mac, the assistant types text and punctuation again, also with a keyboard layout such as Turkish Q, and replaces or adds to the text of a document.
- On a Mac, pasting works again and the clipboard gets its old content back, also pictures and files.
- On a Mac, no modifier key stays down after a shortcut, and a key that you hold yourself stays as it is.
- On a Mac, a suggestion list, a menu or a sheet of the target window no longer stops an action as a changed target.
- On a Mac, move, resize, snap, minimize and close act on exactly the chosen window, also when another one has the same title and place.
- On a Mac, files can be dragged in Finder, and a drag no longer stops by mistake because the mouse seemed to be taken over.
- On a Mac, a new volume level keeps the sound muted when it was muted.
- On a Mac, windows without a title are listed under the name of their app.
- The first text recognition after a macOS update says that it is being prepared, and prepares it in the background.
- A turn that starts while many other sessions write keeps its restore point. Before, the check for shared folders could give up too early.

## [0.7.117]

### Added

- Computer use can hold keys during a click, drag or scroll, hold a key or the mouse button down, drag with the right or middle button, and draw along a path of points. In a routine it can also wait until a window or text is gone. On Linux only held keys for clicks and scrolling, and a hold before a drop, are available.
- Computer use can copy files or an image, to paste them in another app.

### Fixed

- The assistant reads the folders and sessions of a project first. Before, a long list of icons came first and could use up the request.
- In a routine, a click on a control by its accessible name is no longer refused as a changed target.
- The assistant no longer skips a part of a long result when it reads on.
- A finished answer of the assistant is no longer lost when the Host checks its work queue at the same moment.

## [0.7.116]

### Added

- The page check can report the requests a page makes and count the external ones, so an agent can show that a page loads nothing from outside without an own browser script.

### Changed

- The Host bundles Bykit 0.4.40.
- Claude sessions have the Bycoda tools from the start and no longer search for them before the first page check or server start.
- In a page check, clicks, keys, fields and waits run in the order the agent writes them. Before, a click always ran before a key, so Escape came too late to close a dialog.
- Workflows opens on the computer you use. New work, sprints, automations and crews start there, and another computer is used only when you choose it.
- A computer that does not answer is named once in Workflows, with the reason and what to do. A computer you turned off yourself is not reported as a problem.

### Fixed

- A failed step of a page check no longer fails the next ones: a dialog it left open over their target is closed, and the result says so.
- Phone widgets stay current while the app is closed: they now include sessions that wait for their subagents or a pull request, sessions with an unsent draft and sessions that hit a usage limit, with the time the work started. They also update when the finished, waiting and failed notifications are switched off.
- iPhone widgets show a change sooner: the computer no longer spends the few background updates iOS allows an hour on messages without news, and an update that iOS delivers late is shown with its own time instead of being dropped.
- A computer that comes back is reached again sooner, also after a network change, and its work returns in Workflows without **Retry**.
- One slow or unreachable computer no longer holds back the work, sprints, automations and crews of the others.
- Drafts of work, automations and crews stay when a computer stops answering or the page is left.
- Many smaller faults in tasks, epics, sprints, automations and crews are fixed, such as missed or repeated runs, wrong limits and times, and actions that failed without a message.

## [0.7.115]

### Added

- An agent checks several states of a page in one call, such as light, dark, compact, an open dialog and mobile, and gets a result and a picture for each. In a check it can also hover, click with the real mouse, drag, fill fields, choose options and press keys.

### Changed

- Codex sessions with full access start with about 1,100 fewer tokens where many commands were approved before: the list of approved commands is left out, because nothing is asked there.
- Agents know all inputs of the page check from the start and no longer search for them.
- A script that an agent wrote to start its own browser is sent to the built-in page check also when it is in a file. Test suites and the project's own scripts still run, and the agent can name a reason to use its own browser.
- This check now also covers Codex, Grok, Antigravity, OpenCode 2 and Pi.

### Fixed

- Starting a dev server on a known port answers as soon as the port is open, not after a scan of all processes.
- Starting a dev server no longer waits behind screen refreshes on a busy computer. A slow start or stop names its slow step in the log.

## [0.7.114]

### Changed

- A message that another session wrote is a quiet row with the logo and name of its author, the first two lines and **Show more**, not a blue bubble. The top bar marks a started session with one icon that opens the session that started it.
- The voice says that access to a project is being confirmed again after a Host restart, not that it was never allowed.

### Fixed

- The Host no longer stops for minutes when a command and other work of the same conversation wait for each other.
- Assistant requests about a visible project work in the desktop app. The app now enrolls itself on the Host of its own computer, unless you revoked that installation.
- Assistant requests about a project work again after a Host restart, without restarting the app.
- Opening or switching a project no longer ends an assistant request that is running.
- An assistant request continues when you leave its conversation.
- The assistant answers you also when all work slots are taken, for example by sessions that wait for an approval.
- A request that no model read is refused at once with the reason and can be sent again. A request that never arrived no longer blocks its conversation.
- When the assistant reports finished work but no action ran, it is asked to do the work, or its reply says that no action was carried out.
- The assistant says that computer use is off before it asks for approvals.

## [0.7.113]

### Changed

- The list of changed files also names the files that a shell command wrote, in the folder where the command ran. The path hint appears only when the row does not show the whole path.

### Fixed

- A page in the browser panel stays visible while a menu is open beside it. It is hidden only when a menu or dialog covers it.
- The tooltip of a day in the activity calendar opens also when the data is refreshed while the pointer rests on that day.
- The voice assistant works again in the desktop app: the app's own window can now take part in a request, which the Host had refused.
- An app update that only spells project paths differently no longer holds the privacy protection, which made the assistant refuse every request.
- An earlier message about a hidden project is left out of a new request instead of refusing it, and a request that never started can be asked again.
- An answer that follows an interrupted request is shown. It was replaced by "This message is unavailable".
- A failed voice request gives its reason in plain words, without connection codes.
- The voice answers with the model you chose from the first sentence. It had prepared the default model, and with OpenCode the change of model could fail with "The previous provider has not stopped yet".
- The voice also uses the chosen model when the app has just started, and in a conversation without a message it uses the model that the composer shows.
- A spoken "stop" shows "Stopped." in the voice panel as soon as the work has ended.
- "Stop" ends the running work at once in longer forms too, such as "stop the work" or "dur, işi durdur", without waiting for a model.
- "Stop" also ends a request whose connection was lost, and that request is not sent again.
- A message to the assistant that got no answer in time no longer blocks its conversation. The conversation says that no answer came, and you can write on.
- The voice assistant keeps what was said in the call when the computer does not know every project in your list.
- The assistant can be turned on with any provider that is ready, not only with Codex.
- Words that you begin to say before the voice assistant has recognized your "stop" are answered. They were lost without a sign.
- "Stop" in Turkish also works when the speech recognition leaves out marks, as in "isi" for "işi".
- Words that the assistant says without a model, such as "Stopped.", are in your language in the installed app.
- Stopping a development server on a Mac no longer fails when one of its processes ends by itself at that moment.
- Setting up a Host on another Windows computer waits longer while the computer scans the new files.
- Starting the Host no longer fails now and then because its state file appeared while it was being read.

## [0.7.112]

### Added

- The voice assistant does what you ask in your own words, also in several steps and across apps. The voice talks with you while the assistant on your computer does the work with the model you chose, and checks the result before it says that the work is done.
- You can keep talking while the assistant works, correct it, or stop it by saying "stop". A result that you missed because the call ended is told in a new call within ten minutes.
- **Heard, not answered** shows when the voice heard speech that was not meant for it.
- **Settings > Skills** has one list with groups and computers on its left side. **Choose skills** fills a group from a checklist, and **Group with AI** suggests groups that you can change before you save them.
- **Remove this computer** in the account settings removes the computer from your account and signs it out.
- Paired phones can receive separate notifications for questions, finished work and the assistant, and can hide project and session text in them.

### Changed

- Settings are simpler: file and navigation settings share one page, optional features are together under **Experimental features**, and each notification event has one row with all its channels.
- Voice settings are grouped into Conversation, Voice activation, Appearance and Speech recognition.
- Usage limits have one account filter and one window selector.

### Fixed

- A voice request that was heard just before the connection dropped is taken up again once after the reconnect, and work already handed over is not sent twice.
- File paths are checked by the rules of the computer that holds the files, so a Windows path works from a Host on another system.

## [0.7.111]

### Changed

- The Host bundles Bykit 0.4.39.
- While Bykit is on, a Claude command that reads files with `cat`, `sed` or `grep` runs again and Claude is reminded to use Bykit from the next command on, at most once in 20 commands. Stopping it cost an extra reply.

## [0.7.110]

### Added

- YouTube accounts connected through the browser take videos up to 256 GiB, as Google connections already did. The post is saved only after the upload has finished. An interrupted browser upload starts again.

### Fixed

- The list of running agents above the composer scrolls smoothly in conversations with hundreds of finished runs.

## [0.7.109]

### Changed

- While Bykit is on, Claude is reminded to change files with `bykit replace` or its edit tool after it edits them with `sed -i`, `perl -i` or a small script. The command still runs.
- An agent can press a whole shortcut such as `Control+K` on a browser page in one step.
- When an agent sends a wrong field to a bycoda tool, the error shows an example of the right form.

### Fixed

- bycoda uses much less memory when a conversation has many finished subagents. It keeps only what their cards show, and loads the whole run when you open one. Finished subagents are also not loaded again each time you return to the conversation.

## [0.7.108]

Update every computer you connect, so that all of them have the same fixes.

### Added

- The Devices panel works with more Android phones, from Android 5, and with emulators on Windows, macOS and Linux. It finds Android SDKs in more places and does not need Java to list emulators.
- The Devices panel names what is missing and what to do, for example when the phone waits for **Allow**, blocks control from a computer, or the emulator has no virtualization. It continues by itself once the phone is ready.
- When a port is taken, a dev server that an agent starts moves to the next free port. An agent can also close all pages and servers of its conversation at once. Servers you started stay open.
- Large pictures in a conversation can load as small previews, which saves data on a phone.

### Changed

- Word documents open for reading only. Use **Open in default app** to change them. Older drafts stay available for recovery.
- Sheet and UDF files keep your draft while they are being saved, also when saving fails.
- While Bykit is on, Claude reads files with Bykit instead of `cat`, `sed` and `grep`, which uses fewer tokens.
- Buttons and menu items that are off say why, in Devices, Source control, Terminal, Tasks, Settings and more places.
- Error messages say what happened and what you can do next, and more of them are translated.

### Fixed

- Control of a device no longer ends early, or stays on too long, when the clocks of two computers differ.
- Queued messages keep your edit when several windows are open, and a failed action stays visible with a way to retry.
- Tasks, crews and sprints recover better after a pause, a budget stop or a restart, and tell loading, failed and missing apart.
- Saving or turning on a repeating post no longer fails sometimes because AI was still starting a draft for the next account.
- Git: branch lists, stashes, worktrees and pushes show the real error and can be tried again without losing your selection.
- SSH: IPv6 jump hosts, certificates, proxies and broken saved servers are handled correctly, and file transfers can be finished after a lost connection.
- Notes keep their pictures and unsaved text when a save fails or a conflict appears.
- MCP: importing a server keeps its folder and headers, and says which sign-in details you still have to add.
- Voice: the dictionary keeps words added in another window, and a failed setup step shows its details.
- Usage, model prices and local models show their current state after an account or provider changes.
- Installing or repairing the Host keeps the working version when a step fails.
- The composer no longer leaves an empty gap while you read earlier messages, and long conversations use less memory.

## [0.7.107]

Back up the Host database before you update. Social Media data is converted once and an older version cannot read it afterwards. Rules that collect people and are on start working on new people after the update, so turn off the ones you do not want first.

### Added

- The Browser panel opens web pages as real pages on Windows and macOS instead of a live picture. On Windows the assistant works on the same page, and **Take control** gives it back to you. On macOS the assistant keeps its own page.
- AI can collect people, manage lists and prepare message series in Social Media within the level you choose.

### Changed

- Social Media has six sections: Overview, Posts, Inbox, People, Rules and Accounts. Calendar, results, library and live streaming are in Posts, and every automation is in Rules.
- **What AI may do** has three levels: **Only prepares**, **Asks me** and **By itself**. **Ask AI** opens one chat about Social.
- An approval shows the accounts, the people, the full text and the time before anything is sent.
- The Devices panel shows the picture and sends touches over one connection, so it answers sooner and scrolls more smoothly. Android emulators draw on the graphics card.
- Clicks and typing on a browser page of another computer no longer wait for a reply to each one.
- Your phone stays quiet while you use a computer that has Bycoda open, also when the app is in the background. It takes over about two minutes after your last input, or when you lock the computer.
- **Waiting for subagents** opens to show the subagents, also when they started in an earlier turn.

### Fixed

- The Devices panel no longer stays empty after an emulator is closed and opened outside it.

## [0.7.106]

### Changed

- Bold text and headings in a conversation are softer: less weight and less contrast, with smoother text on macOS.
- Bycoda ships Bykit 0.4.37.

### Fixed

- **Queue message** and Shift+Tab work while subagents run in a conversation that the Host runs. The message goes out when the last subagent ends, also with the app closed. **Send** still starts a turn at once.
- A steer whose turn ended first is sent at once instead of waiting for subagents.

## [0.7.105]

Update every computer you connect. An older version does not know the new privacy records and can show a hidden project.

### Added

- Session folders and manual order are stored on the Host, so every connected computer shows the same arrangement. Each device still remembers which folders you collapsed.
- Projects on another computer show the logo they ship.
- A reminder set on one computer shows and is announced on every connected one.
- Archiving or deleting a conversation that is still working asks first, then stops its turn.
- The sync line of a computer says which changes did not sync and which wait for privacy protection.

### Changed

- Working, waiting and finished come from the Host. A conversation started on another computer shows and announces the same way everywhere, and opening a finished one clears its mark on all of them.
- A folder is one project however its path is written, such as `G:/app` and `G:\app`. Projects listed twice are joined with all their conversations when the Host starts after the update.
- Changes made on two computers are joined field by field. When both changed the same field, the value the Host received first stays and a notice says so.
- Hidden projects stay hidden on every connected computer. A protected project stays on its own computer until the Host has accepted the protection.

### Fixed

- A hidden or locked project no longer shows in some lists and agent tools, and deleting a group with its projects no longer deletes the data of a hidden one.
- A refused delete of a running conversation no longer cancels its subagents, and a project with running work cannot be removed or renamed.
- Several windows no longer announce the same event, and an answered question clears its notification.
- Cleaning up unused attachments no longer blocks the Host for up to a minute on a large database.
- macOS no longer limits the CPU and disk use of the background Host and its agents.
- A live view whose refresh met a busy Host closes properly instead of holding its place until the next reconnect.

## [0.7.104]

### Added

- A skill's page says how each agent gets it, and the list warns when a skill that is on did not arrive in the last session.
- **View > Working section** shows running conversations under their own header or in the same place without one.

### Changed

- The switch in Settings > Skills decides what agents get. An added account gets the same skills as the CLI's own login, and turning a skill off also turns off a plugin's copy of it. Hooks are not carried over.
- Running conversations lead every view of All sessions. Projects with running work come first and never hide it under **Show more**.
- A subagent's result continues the previous reply instead of looking like a new prompt.
- A conversation that is still loading shows a quiet outline of messages above the message box.
- Subagents of a conversation appear one by one while they load, the running ones first.
- Account number badges keep the account's own color.
- Agents are asked for visuals that fit a phone, and a preview reports a page that is too wide for one.

### Fixed

- Scrolling back to the end of a running conversation shows every newer message and follows it again, instead of leaving some hidden behind **Load newer messages**.
- A turn no longer waits long for a Git command that has already ended. When Bycoda cannot save an undo point, the turn still runs and the conversation says so.
- A short connection loss in Devices no longer shows an error for each tap or key. Input that never reached the computer is sent once the connection is back, and the error closes by itself.
- A parent that already waited for a subagent's result is not told about the same result again.
- Conversation text no longer shows in the gap below the message box, and changed files are not listed twice after a subagent's result.
- Accounts of another computer show the color chosen there.

## [0.7.103]

### Changed

- Updating the Host on Windows keeps its scheduled task and changes what it starts in one step, instead of removing the task and creating it again.
- While another computer updates this one, the app says that its Host is updating.
- A new workspace that never got created is closed after seven days.

### Fixed

- A Host update no longer waits up to 45 seconds for one open request or a model check.
- When two computers update the same Host at once, the second one waits and then uses the new version, instead of showing a failed update.
- A failed conversation is announced once. Its sound no longer repeats every time the app starts.
- The finished notification waits for the last subagent, also for conversations on another computer.
- Restarting the app after an update on macOS no longer leaves a second icon in the Dock.

## [0.7.102]

### Changed

- While subagents still work after a turn ends, the activity bar says "Waiting" and shows how long the longest one has run. The end of the turn says "Waiting for subagents" with their number.

## [0.7.101]

### Added

- ChatGPT Computer Use can read windows and press their controls on macOS while its app is open. The built-in helper does the rest.
- On Linux, ByPilot gains screenshots with masked secrets, on-screen text, the app list and system controls.
- The end of a turn shows how many subagents still work. Review and Undo wait for the last one.

### Changed

- Every live background moves softly between replies, and scenes with little motion gained more of it.
- You can name an app in your language or in English when you ask the assistant to open or use it.
- When a subagent ends, its parent is told to fix gaps or return them.
- Local dictation without a graphics card reads unclear speech once instead of up to six times, and uses all performance cores on a Mac.

### Fixed

- Windows Store apps such as Calculator can be opened, focused and controlled under their own name.
- `bycoda session send` queues the message when a turn starts at the same moment, instead of ending with an error.
- Agents that start together right after the Host opens no longer lose the record of one of them, and a conversation settled at that moment stays settled.
- Removing a worktree on a busy Windows PC no longer fails while PowerShell is still starting.

### Removed

- The "scan limited" note above the repository list in Source control.

## [0.7.100]

### Added

- Social can be run from a conversation: link accounts, turn on bots and automatic publishing, post a file by its path, cut clips, make preview links, and import or export contacts. Changes that only you may make appear as one question in the desktop app.
- An agent can close the one simulator or emulator it names when it is done. Closing all devices at once stays blocked.

### Changed

- The Host bundles Bykit 0.4.36.
- Agents start sooner: most checkpoints of a folder with changes no longer start Git processes, and the agent of your message opens before background model-list checks.
- An agent's message to a Codex conversation carries its "not written by the owner" note beside the text instead of inside it.

### Fixed

- Session lists no longer wait on every device while the Host reads a model list after a model change or prepares a worktree for a new conversation.
- The Hermes model list appears even when Hermes needs more than 30 seconds to answer.
- The local browser preview on macOS starts below the title bar, reports a page that did not load, allows embedded frames, and no longer closes the app when the first load failed.
- Links that ask for a new window open in the same local browser preview.
- Enter in the Devices panel is sent as a key on iOS and on devices attached to a Mac, instead of tapping the middle of the screen. Backspace works on Android from every computer.
- The Devices panel keeps control through a short connection loss and notices a device that was closed elsewhere.
- On macOS and Linux, a turn that replaces a folder with a file no longer loses its list of changes.

## [0.7.99]

### Added

- The Guide wiki has articles about Computer use and about ByWire, Bykit and ByPilot.
- All sessions by Status can hide its section headers: one list in the same order, with the status on each conversation.
- All sessions can group by Date: conversations that need you or are running come first, then today's, yesterday's and older ones.
- Project, Status and Date grouping can be on together in All sessions: the first makes the sections, the others order the conversations inside.
- **Auto-compact window** is available for Grok, OpenCode, Pi and omp. When the conversation reaches the chosen size, it is compacted before your next message.

### Changed

- All sessions by Status is one continuous list: thin lines part the sections instead of cards and gaps.
- The model picker is smaller, and its **Settings** and **Agents** tabs share one flat layout.
- The Guide wiki is rewritten to match the current app, with the same text in the app, at bycoda.codes/guide and at account.bycoda.codes/guide.
- Agents start sooner on a busy computer: the agent opens while the checkpoint is still being saved, and your message is sent when the checkpoint is ready.
- The Inbox refreshes projects you are not looking at less often in the background. Opening the Inbox refreshes all of them.

### Fixed

- On Windows, a new message no longer waits up to 15 seconds for a Git command that has already finished.
- On Windows, starting an agent no longer fails now and then because another of its processes is closing at that moment.
- Guide cards, tours and help messages name the current Settings pages.
- The account chooser in the model picker is above the models again.
- The **Agents** tab of the model picker has the same background as the rest of the picker, and a long subagent list folds instead of scrolling inside the tab.
- Models show readable names, such as "Opus 5.6", even before the model list has loaded.
- Changing provider in a conversation marks the switch with the provider's logo and the model name.
- The model picker no longer lists the internal `startedBy` value as a setting.
- Claude account folders that share one sign-in appear as one account.

## [0.7.98]

### Added

- Computer use on Windows and macOS covers card numbers, keys, tokens and passwords it recognizes in pictures and on-screen text before the assistant sees them, and does not read windows of known password managers. If this cannot run, the picture is not shared.
- Press Esc twice quickly to cancel the desktop work the assistant is doing, without turning Computer use off. While you move the mouse, its next click or key waits until you rest.
- Short voice commands in English and Turkish, such as "Open Calendar", "Scroll down" or "Sesi kıs", run at once instead of waiting for the assistant's reply. With Full access, an app named at the start of a longer request can open while you are still speaking.

### Changed

- **Agent finished** is announced once, when the turn ends. It no longer appears while background commands are still running.

### Fixed

- Cards, fields and menus no longer look strongly colored on a black or nearly black background. With the **Pure** background they lift from neutral black.

## [0.7.97]

### Changed

- When a dev server's port is already taken, the agent is told which free port to use and how to write the start command for your shell, so it no longer needs an extra turn to find out. bycoda does not close the other program or change the port by itself.

### Fixed

- Stopping a dev server that bycoda started ends it with all its child processes in one step on Windows, usually in a few seconds. Before, it could take over 15 seconds and still leave the server running. A server bycoda did not start is still closed by force only after you or the agent explicitly ask for it.
- When a dev server fails because a port is in use, the error names the port that collided instead of the one you expected.
- A Claude conversation no longer stops when a background command finishes while Claude is writing its reply. Before, the turn ended at that reply and the promised next step never ran until you sent a message.

## [0.7.96]

### Changed

- **Usage** counts tokens used outside bycoda in Grok Build, Antigravity, OpenCode, Pi and Oh My Pi, beside Claude Code and Codex, and counts a session once when both bycoda and the provider recorded it.
- **Usage** charts start with the estimated cost. **By provider** also names connected providers without usage in the period, and says **No list price** or **Not reported** where a value is missing. Prices cover the current Claude, GPT and Grok models, and one model no longer appears under two names.
- When a session finishes that an agent started, its result reaches the agent in the turn it is working in, or together with the other waiting results in one turn. Before, each result opened a turn of its own, and an agent that had already read the results answered every one of them again. A result the agent already read is no longer sent.
- Results of sessions an agent started no longer appear among your queued messages. The conversation shows each one as a short row with its outcome; open it for the reply and a link to the session.
- Agents can start a dev server, check a page or open the preview without searching for the tool first.

### Fixed

- Claude gets 60 seconds instead of 30 to answer when it starts, and bycoda restarts it once when it stays silent. Before, a slow start with several MCP servers ended the turn.
- On Windows, starting a dev server with an expected port no longer fails when the process list is slow to load.
- A turn no longer waits behind Git status refreshes before its agent starts.

## [0.7.95]

### Added

- **Add device** connects to a computer that runs bycoda on the same network or tailnet without an account, SSH or a link. Choose **Add**, compare the six-digit code and choose **Allow** on the other computer.
- **Add device > Share this computer** makes a link that adds this computer elsewhere. It works once, within an hour. For a computer on another network, add Tailscale, Cloudflare or both as backup connections. A connected computer learns backup addresses you open later by itself. Opening the link on the other computer fills it in for you.
- **Clone Git repository…** lets you pick which connected computer clones and opens the repository, and the composer's **Run on** picker includes **Add computer…** to connect another computer or VPS.

### Changed

- Connection screens and settings use consistent computer names. Session lists and activity indicators show related details together with fewer repeated labels.
- **All sessions** grouped by **Status** shows each status as a card with an icon and a count that you can collapse. Collapsed groups that are active, need you or failed keep their newest session in view. The **Activity** summary no longer repeats below this list.
- A shared Tailscale Funnel address now connects other computers even when phones may not use public tunnels.
- **Add device** no longer lists this computer's own earlier Tailscale name, marks computers shared by another Tailscale user, and says why a computer that is off cannot be added.
- Picking a computer that does not have the project yet clones it in the background instead of waiting in a dialog. A row under the composer shows progress and **Cancel** while you keep typing, sending waits until the draft moves to the new copy, a lost connection does not stop the clone, and failures offer **Retry**. On the phone, cloning shows progress with size and speed, **Cancel**, and readable errors when the Host supports background clones.

### Fixed

- The changed files under a reply on another computer show the path as that computer does instead of an internal `remote://` address, and a long path no longer cuts off the end of the file name.
- The model under a Claude reply always shows its version, also right after a restart, and names the model that answered when another one stood in.
- **Started by** and other session links open a session on another computer in its own project. Before, they showed that the computer isn't available and listed the session twice in **All sessions**.
- On Windows, starting an agent, a dev server or a command with secrets no longer freezes the Host for up to a few seconds. The optional stall profiler no longer starts while the Host is busy.
- Git views stop their Git commands when nobody waits for the answer, and views that ask for the same thing share one read. A turn that starts with many changed files records its checkpoint without scanning the whole folder again.
- Live views no longer stop updating after a long time because old subscriptions stayed open, and a large session loads again right after a Host restart.
- A Host update on macOS waits for a Host that is slow to stop instead of failing the first attempt.
- A folder that the Host refused and an image that no longer exists are not requested again and again.

## [0.7.94]

### Added

- Adding a mailbox starts with your email address. Gmail, Outlook, Yahoo and iCloud are recognized on this computer; for other domains bycoda looks up the servers in the Thunderbird provider directory and shows them before you enter a password. Manual setup is still one click away.
- Type `@mail:` in a message to pick an email conversation and share its text with the session.
- Sessions on this computer can search and read your connected mail with `sessionMail.search` and `sessionMail.read`. Each call asks for your approval unless the session has Full access. They cannot send, change or delete mail.
- **Settings > Appearance > Background > Live** has a new scene, **Mask**: a carved mask in fine dots, sunk in the dark, with a slow light crossing it while the AI replies.
- The voice assistant can read, search, draft, send and archive your mail and manage your calendar. Connect Gmail, iCloud, Outlook, Yahoo or another account in **Assistant settings > Connections**. Sending mail always asks you first.
- The voice assistant controls lights, curtains, climate and other devices through your own Home Assistant. Doors, garages, locks and alarms ask every time, and so does a switch until you mark it under **Everyday devices**.
- The voice assistant searches the web with your OpenAI or xAI sign-in, and reads a public page you name.
- **Computer use** can switch Wi-Fi and Bluetooth, lock, sleep, sign out, restart or shut down the computer, change the brightness on macOS, open links in other apps and write into an open document. Turning Wi-Fi off, signing out, restarting and shutting down always ask first.
- When the voice assistant cannot do something, it finds the cause, repairs what it safely can and tells you the next step.

### Changed

- **Install and restart** now updates everything that works together with one confirmation: the app, this computer's Host and the Hosts of computers connected over SSH. The confirmation lists every computer with its running sessions, and a button beside **Settings** follows each one while it updates. A computer that is off is updated when it returns.
- Conversations stopped by an update continue on their own afterwards, even when they are not open in the app. **Automatically continue interrupted turns** turns this off.
- **Settings > Tools > Computer use** has one on/off switch. Turning it off stops a running action immediately, so the separate **Stop computer use** and **Resume** buttons are gone from settings. The helper, ByPilot and permission are each shown once.
- Settings pages no longer offer two controls for the same choice. The local dictation model, the default terminal shell, the default provider and the live background are each chosen in one place, and a skill's **Machines** tab has one switch per computer. Statuses that only repeated a switch, and second **Retry** or **Refresh** buttons, are gone.
- Social has one switch for all sending on this computer. Turning it off stops everything immediately. Turning on sending, an **Autonomous** level, an automatic reply rule or a follow-up rule no longer asks a second time.
- When you turn off a model, conversations, advisors and subagents that still use it move to the newest enabled model of the same family. When you remove an account, they continue on the account of the same project or type, never crossing between **Work** and **Personal**. The conversation says what changed.
- **Settings > Models > Defaults** shows how many projects keep their own subagents and advisor, and puts them back on the shown settings in one step with **Undo**.
- The screen in **Devices** now takes the whole panel. The header row, status texts and **Fill panel** switch are gone: the device picker sits on the control rail, messages float over the screen, and a small warning mark appears only when something is wrong.
- Pages in **Browser** now fill the panel at its own size and follow it when you resize it, instead of being shown as a scaled 1280 × 720 picture. Choose a fixed size in the viewport menu or under **Default viewport** in Settings.
- **MCP Hub** and **ByFuse** are now one product, **ByWire**. Agents find, call and combine every connected MCP server through one tool, `bywire`, instead of choosing between two. MCP clients outside bycoda need the new address `/mcp/bywire`, or the command `bywire-mcp`; `/mcp/byfuse` and `byfuse-mcp` no longer exist.
- Phone notifications about a session name its project and title. Projects in a locked group stay unnamed, and so does every project while the desktop app is closed.

### Fixed

- An MCP call that needs approval asks once instead of twice, a single call to a service connected in **Settings > Integrations** works, and subagents can search and combine the MCP servers they may use.
- A conversation that cannot continue at a usage limit now says the real reason, such as a model order with only accounts of the other project type, instead of always reporting that no quota is left.
- Stopping the Host for an update no longer waits up to 45 seconds for a program that an assistant's process left behind.
- After an update, the voice assistant and sessions can keep using the computer, such as opening Chrome, without you opening **Computer use** settings first. On macOS the assistant reported a missing helper although every permission was granted.
- Voice loads the conversation history again by itself once the Host is back, instead of keeping **Conversation history could not be loaded** until you select **Try again**.
- Live view in **Devices** no longer stops its video after a tap that changes nothing on the screen, and keeps retrying video instead of staying on slow still captures. **Last frame** appears only when the picture is really out of date.
- Live view in **Browser** follows the page at its display rate, keeps moving while you scroll, click or an agent works, and always ends on the page's latest picture.
- **Review** moved from the bottom of a pull request's Summary to its header, so you can approve, comment or request changes from every tab. The button counts your comments on lines, and closing the form keeps your text.
- A cancelled check reads **cancelled** instead of **failed** in a pull request, and **Rerun failed** sits beside the checks it reruns.
- The Inbox list has fewer buttons: sorting, row density and **Side by side** share the **List view** menu, and mark as read and refresh sit beside **Issues** and **Pull requests**.
- Selecting text in a note opens one toolbar with formatting, **Add to chat** and **Copy**, instead of two that covered each other. It stays off the tabs above the page and waits until you finish selecting.
- A note's text no longer jumps down when you click into it. The formatting row that did nothing in **Document** is gone, and in **Split** the row acts on the side you are editing.
- An image added in a note's **Document** view goes in at the caret instead of always at the end. A new note is ready to type, **Enter** in the title moves into the text, and a click anywhere on the page starts writing.
- Typing works again after you click a pasted file, image or link in the message box. The keyboard stayed on the clicked item, so what you typed went nowhere.
- A file pasted into a message goes where you pasted it, even if you keep typing while it is saved, and **Adding attachment…** shows when that takes a moment. It no longer splits a word, adds a second space, scrolls a long message to its top or takes the keyboard from a field you moved to.
- The file editor no longer underlines valid code for a moment when a busy computer has not finished reading the file.
- A task you stop while its check is finishing stays stopped instead of moving to review.

## [0.7.93]

### Fixed

- A message is no longer refused with **Host persistence is unavailable** when usage is saved while a terminal command uses the same computer's data.
- On macOS, full-screen voice no longer draws the assistant's name and project under the window buttons, and its conversation history notice is centered with the rest of the call.
- A due session reminder no longer shows the session title on the phone's notification when its project is in a locked group, or when the desktop app is closed and that cannot be known.

## [0.7.92]

### Added

- Social: move planned posts on the calendar by dragging them or with **Change time**, see drafts and program posts there, and duplicate a post. A notice says when upcoming posts need this computer to be on.
- Social: give each channel its own text or let AI adapt it, add a first comment, pick the next open posting time, repeat a post daily, weekly or monthly, and reuse account sets, signatures and a media library.
- Social: turn an RSS or Atom feed into drafts, let a follow-up rule comment on or repost a post that does well after you confirm it, and share a read-only preview of a post for feedback.
- Social: **Analytics** keeps a history of your posts' numbers and suggests best times, and **Studio** cuts short captioned clips from a long video with FFmpeg.
- Social: publish to Threads, Bluesky and Pinterest.

### Changed

- bycoda now starts in dark mode on a pure black background with a dot grid that ripples while a reply arrives. The agent crew is off until you turn it on in **Settings > Appearance > Motion**. Choices you already saved stay as they are.
- On the Pure background, the conversation area is fully black in dark mode instead of dark gray.
- Messages no longer have a background by default: replies and your own messages sit directly on the conversation. **Settings > Appearance > Chat** can add them back.
- The **Comfortable** chat width is wider, so replies, tables and code have more room on each line.
- Running steps stay folded under one line that names the current step, such as **Running pnpm test** or **Reading App.tsx**. Select it to see them all; a step that waits for you still opens by itself.
- Command output no longer ends with a sentence about shortened text. An ellipsis marks where text was left out.
- Charts and screen previews in a conversation look like part of it: they share the chat's background and card color, buttons use the app font, and the card fits its content without empty space or an inner scrollbar. MCP app cards follow the same look. Assistants check previews in your own theme and are told when text is too small to read.
- The live backgrounds are redrawn to be calmer: no flicker, slower motion, less light behind the text and more shape at the sides. The three faces are now featureless figures named **Silhouette**, **Code shadow** and **Stillness**, and ASCII mask is now **AI core**. Your saved choice stays.
- Live backgrounds can follow **Neutral**, **Theme** or **Accent** colors in **Settings > Appearance > Background**, and there are seven new ones: Skyline, Peaks, Pines, Flock, Crosses, Halftone and Facets.
- Computer use: in **Ask every time**, reading the text of a whole monitor now asks first, because it takes in every app and notification on it. Reading one window still needs only that app's approval.
- Computer use: `desktop.open` opens only links, folders and documents. Programs, scripts, shortcuts, web pages and files without an extension are refused, with the reason.
- ByFuse: a call that names a page, offset or cursor reads that page only and says when more exist.
- The bundled Bykit is 0.4.35.
- **Devices & sharing** is redesigned: two tabs, **Devices** and **Access**, one sentence that says how your devices are connected, one **Add device** button, and a status that matches the real connection.
- A computer added over SSH now also connects directly, over your home network or Tailscale.
- **Remote media** moved to the Chat settings.

### Fixed

- A long conversation no longer slows down its whole computer while it runs. Steering, commands and renames inside a running turn save only what changed instead of the full conversation, so other conversations open and sync without waiting.
- A conversation that waits for its subagent sessions no longer reports that it finished. One notification comes when the last of them is done.
- A conversation summary that waits for another try no longer stops waiting when the computer sleeps at the wrong moment.
- A message is no longer refused with **Host persistence is unavailable** when a terminal command uses the same computer's data for a moment.
- Opening a conversation from another computer no longer shows a yellow **Loading conversation…** line above the message box or a second **Loading…** in the branch picker. Send waits quietly, and pressing Enter early says why; the yellow line is only for problems that need you.
- Deleting a conversation on a busy computer no longer looks like it failed. The deletion is confirmed as soon as it is done, and deleting it again after a lost connection succeeds.
- An open conversation that was deleted on its computer says so. Before, it could keep waiting for the Host to answer, with **Continue** and Send turned off.
- MCP: a write that never reached the server can be sent again at once. A write whose result is unknown no longer stays blocked for days: the same call without a request ID is accepted again after ten minutes.
- MCP: remote servers keep working after they restart and forget the session, one cancelled call no longer breaks others that are starting, and new or changed tools show up without restarting bycoda.
- MCP: signing in again is no longer undone by an older sign-in refresh that finishes later, and no server process starts after bycoda quits. The Host log now says why a server failed.
- On a busy computer, a slow scan of your MCP servers no longer makes a new conversation start without bycoda's own tools.
- ByFuse: lists that name their next page as `next`, `cursor` or a link no longer look complete when they are not, and an error inside a successful reply is reported. Numbers sent as text sort as numbers, and unknown field names are an error that lists the available ones.
- ByFuse: code that ends with a semicolon or uses methods such as `rows.find` works, and a failed early read no longer fails the whole query.
- Computer use: **Stop** halts a window, open or system action that is already running, not only pointer input.
- Computer use on macOS: input no longer goes to another window that covers the target, and **Cmd+L** works.
- Computer use reports clicks, drags, scrolling, typing and unread window changes as sent, not as confirmed.
- Computer use: renamed or moved files keep their modified time, and starting an app that is already open no longer opens a second copy.
- Bykit updates install while Bykit is running, and starting bycoda never replaces a newer Bykit with an older one.
- Computers reconnect by themselves within a minute on any network, and at once after a network change or when the computer wakes.
- Phone access works at home and over Tailscale from one QR code, and recovers when networks change.
- Adding a computer a second way keeps the first one, and a failed add keeps what you typed.

## [0.7.91]

### Added

- When you ask a conversation to split work into separate sessions, it can name them, set their reasoning effort, place them in a sidebar folder, wait for them to finish, and receive a one-time notice when each started session completes its first turn.
- The Host command line can list, start, message, inspect and wait on sessions (`bycoda-host session list|start|send|show|wait`), with `--wait` to print the reply and `--json` for scripts.

### Changed

- Conversations are calmer to read. Replies use a narrower column with slightly larger text on one surface, secondary text has more contrast, tables and code are quieter, and steps show their outcome first. New settings apply where you have not chosen your own; **Settings > Chat** still offers every reading surface and width.
- When a reply is finished, short progress notes fold into the work line above it. Questions, lists and longer messages stay in the reply. The model name moved from that line to the end of the reply.
- Sent images and files are arranged by how many there are, and the image viewer steps through all images of a message.
- Subagent lists show the provider's icon and the model name in every row, also in narrow panes.
- Reasoning effort is a capsule that fills and changes color with the level, instead of unlabeled bars. Click a level or drag to it; the line above names the level and says what it is for. Modes such as Ultra and Persistent have their own buttons. The model picker, Settings and the quick message window use the same capsule. The quick message window shows models and their settings side by side.
- The model picker shows the strength and price of each model, lists recent models beside favorites and folds older ones away. Search finds models of every provider at once. The speed setting is named **Speed** everywhere.
- A stopped reply offers **Continue** next to its status, and the changed files card shows the total with a **Review** button.
- The voice assistant has one new look in every size: a wave of fine lines that follows the voice, on a calm background with one blue. **Settings > Voice assistant > Call appearance** still offers the orb, the face and the silhouette.

### Fixed

- A conversation that moves to another pane stays at the message you were reading, or at its end while you follow it. Before, it jumped to the first message.
- Reasoning levels match what each provider offers. Pi and OMP models list only the levels they take, Hermes models have a Reasoning setting, and the Persistent level of Codex has a proper name.
- Hermes models that run at a faster tier have a Speed setting, and Claude Haiku 4.5 has a switch that turns its thinking off.
- The account choice stays in the model picker when the selected model has no other settings.
- In the quick message window you can scroll to all model settings. Before, the reasoning level could stay out of reach below the window.
- The End key and long arrow-key jumps in long lists always bring the chosen row into view.
- A task given to a crew no longer stays running with a paused crew when you press Start again, move it in the queue, or edit it while the crew is starting. An edited task starts a new crew with the new text.
- When a model gives ByFuse a wrong or shortened server name, a tool without its server, or arguments as text, the error names the right server or tool or the needed form. This helps small local models, and Antigravity conversations that run in different projects at the same time.
- Opening a conversation that was not read recently no longer freezes the Host, and every connected window and phone with it, while its reader process starts.
- Large session lists and conversations travel compressed to paired phones, so they open faster on mobile data and use less of it.

## [0.7.90]

### Added

- **Read-only tools** in the details of an MCP server: when a server does not say which of its tools only read, choose them yourself. They then run without asking and work in read-only connections such as ByFuse. Tools the server adds later stay unchosen.

### Changed

- Claude sessions use the Bykit CLI and hook without its MCP server from Bykit 0.4.34, which saves the tokens of its tool schemas in every turn. An entry you add to Claude yourself still loads.

### Fixed

- The description of one MCP tool shows its argument rules in full (up to 4,000 characters) instead of the first 700, so agents guess arguments less often.
- ByFuse no longer rejects code that opens the rows of a declared list when the server names two row shapes, or when TypeScript suggests a similar field name.

## [0.7.89]

### Changed

- ByFuse replies to a single tool call carry the data once instead of twice, and long number lists inside rows are cut with a note, so agents spend fewer tokens.
- When an agent refines the code of a slow ByFuse query within a minute, the rows already read are reused and the reply says how old they are. The same query and any write read again.
- ByFuse lists the fields of tools with long output types, so agents can query them without a trial call.
- A conversation starts with the same MCP tool list as a standalone ByFuse connection, including tools it has not used yet, and marks the ones that count as writes. Agents rarely need to search for a tool first.
- An agent can call an MCP tool that does not declare itself read-only through ByFuse without a request ID. Permission rules are unchanged, and the Host refuses the same call again within 30 seconds or while the first outcome is unknown.

### Fixed

- ByFuse follows lists that return a nested page token or their rows as an object keyed by name.
- ByFuse says when a server's tools are unavailable because they do not declare themselves read-only, instead of leaving them out silently.
- ByFuse no longer rejects code that uses a field which may be empty when every row has it, or code that returns a list per row.
- ByFuse no longer rejects code that sorts rows by position, such as `(a, b) => b[1] - a[1]`. A refused read names the arguments the tool takes, so agents correct it without looking the tool up.

## [0.7.88]

### Changed

- Idle conversations no longer move to **Settled** on their own. Turn it on, with the number of days, in **Settings → Chat → Auto-settle after**.
- A link to a server on another paired computer, such as `http://localhost:5173`, opens on the computer or phone you are holding, over the paired connection and with no setup. Any program listening on that computer works, over HTTP or HTTPS, not only servers the project started. **Settings → Devices & sharing → Access → Open server links on paired devices** turns it off.
- Right-clicking such a link on the desktop offers **Open**, **Copy link** and **Create public link…**.
- Videos and other files on a paired computer open on the phone up to 1 GiB instead of 100 MiB for videos and 20 MiB for the rest. They stream straight to the phone's storage, show how much has arrived and ask first above 100 MiB, or above 4 MiB while Data saver is active. The question warns about mobile data, and a download that started on Wi-Fi stops and asks again when the phone moves to mobile data. A text file too long to preview opens in another app instead of being refused.
- ByFuse starts independent reads of one query together, and several ByFuse reads no longer wait for each other over the stdio proxy.
- ByFuse remembers which fields a tool returned, without their values and across Host restarts. A standalone ByFuse connection lists its tools when it opens, and a conversation starts with the MCP reads its project used before. Agents need fewer calls before the actual query.
- ByFuse queries that read one item per row, such as every message of a list, no longer wait for each item in turn.
- ByFuse asks for the largest page a tool allows and confirms when no row is missing, so agents stop checking the same list again.
- An agent can check a page and get its screenshot with one `headless.page` call, also for a local project file without a server.
- Opening a new project folder starts at most three provider CLIs at a time to read their models, so the first turn's checkpoint waits less for the computer.

### Fixed

- Files an agent links in a chat open on the phone again when the link is a `file:///` URL on macOS or Linux, or when only part of its name is percent-encoded, such as a Turkish name with `%20` for spaces. They answered "This file is not named in the conversation."
- Browser and device previews that show still frames no longer keep every past frame in memory until the app restarts.
- The Social live browser view, its saved page captures and device screenshot exports release their images too, instead of keeping each one in memory until the app restarts.
- ByFuse no longer answers from the first page of a paged list or counts a list wrapper as one row. It follows cursor, token, page and offset pagination on its own and adds a note when a listing may be incomplete. A server that returns fewer rows per page than requested no longer ends the list early.
- ByFuse queries can read lists with long texts, such as issues with their descriptions: up to 4 MiB per read and 16 MiB per query instead of 512 KiB and 2 MiB.
- ByFuse search and describe replies are about half as long, include output types and tell the agent how to query tools that declare no output. A read that fails midway says how many rows it had.
- ByFuse retries a page that fails in the middle of a list once, reads lists that carry extra counters such as `resultSizeEstimate`, finds the rows when an agent guesses a wrong list path, and no longer rejects valid JavaScript that sorts totals by value.
- Agents and terminals use the Node.js version from your own PATH again. The Host's bundled Node was first and hid it; now it is only the fallback, and folders of removed Host versions no longer stay on the PATH.
- Agents can keep opening browser previews while their conversation is not open on the desktop. After four such previews the tool answered "Preview verification is busy" for the rest of the conversation.
- ByFuse groups and ranks rows with empty values, accepts optional fields and lists of plain values, and reports which line of a query failed and why.
- A new chat no longer opens to "An unfinished request needs recovery" because of an old request saved by another conversation. Saved requests stay readable after six days, a request that cannot be read holds only its own conversation, its notice shows the message with a copy action, and archiving it opens the conversation right away.
- A window that reconnects to a computer right after it disconnects no longer loses live updates because its earlier subscription was still registered.
- On macOS, the background Host now uses the Accessibility, Screen Recording and folder access granted to bycoda, so the voice assistant no longer reports missing permissions that are already on. macOS may ask once more for folders that were allowed for `node`.

## [0.7.87]

### Fixed

- Kept mid-turn agent messages visible after a turn settles instead of folding them into the worked-for tool and reasoning trail, while preserving Zen visibility showing only the final answer (#1999).

## [0.7.86]

### Added

- Work Board Control Room upgrade: interactive 4-tile KPI strip (`Needs you`, `Blocked`, `Running`, `Done today`) inside `TaskSummaryPanel`, `Cmd/Ctrl+K` `TaskQuickJump` across tasks, epics, sprints, and stewards, resizable non-modal `Sheet` task detail inspector with `Copy task ID`, live `Automations` attention badge in `TaskToolbar`, smooth 7-day sprint trend chart in `SprintReports`, and steward overview cards.
- Servers & Machines (SSH) Control Room upgrade: live Host health and port-forwarding KPI strip (`Hosts`, `Online Hosts`, `Unreachable Hosts`, `Running forwards`) synchronized with filter controls, `Saved SSH` row badges, `Cmd/Ctrl+K` `ServersQuickJump` separating Inspect, Connect, and Quick Connect actions, resizable server detail inspector, address copy buttons, and bookmarkable activity timeline.
- Skills Library Control Room upgrade: 4-tile KPI strip (`Enabled`, `Off`, `Groups`, `Remote machines`) with source filtering and explicit unknown-policy handling, `Cmd/Ctrl+K` `SkillQuickJump` across skills, groups, and machines, resizable non-modal `SkillInspector` preserving drafts and disk baselines, and clearer installation target and per-machine status summaries.
- Inbox & Messaging Control Room upgrade: unified `InboxOverview` strip, inline GitHub Issues / Pull requests and All / Unread triage controls, scoped All / Unread messaging triage with reactive seen counts, `Cmd/Ctrl+K` `InboxQuickJump`, and resizable `InboxBoardInspector` on Jira boards.

### Changed

- Extended shared `Sheet` `role` support with `"complementary"` alongside updated UI catalog documentation and 26 new localized strings across all 21 languages.

## [0.7.85]

### Added

- Assistant Room Control Room redesign: full-width Today KPI strip with inline job status filtering, Active Sessions overview card, 7-day smooth area activity charts, global `Cmd/Ctrl+K` Quick Jump (`RoomCommandDialog`), live Today/Sessions navigation badges, wide resizable non-modal Job Inspector with `Copy job ID` and chronological `Timeline`, Sessions summary strip, History 7-day trend with Problems category filter, and Memory/Notes quick category filters across all 21 locales.
- Live Stream Control Room upgrade: 4-tile live readiness KPI strip (`OBS`, `Destinations`, `Live intake`, `Session`), category-filtered `Timeline` event feed, chronological viewer trend chart, complete session totals (`Likes`, `Follows`, `Peak viewers`), and public channel/scene copy actions.
- Crews Control Room upgrade: 4-tile overview KPI strip (`Teams`, `Members`, `Ongoing work`, `Needs attention`), persistent tab filters, selectable multi-run list, `All / In teams / Unassigned` member library filter, non-modal resizable `Sheet` run inspector with `Copy run ID`, and `Cmd/Ctrl+K` Quick Jump.
- Automations Control Room upgrade: 4-tile KPI strip (`All`, `Active`, `Paused`, `Needs attention`), always-visible status filter, `Skipped` status badge, 7-day run trend chart from full history, non-modal resizable `AutomationInspector` `Sheet`, and draft-safe `Cmd/Ctrl+K` Quick Jump.
- ByPilot desktop control additions including bounded admin click helpers, file search and workflow history support, and explicit voice stop/quiet pause classification.

### Changed

- Regenerated the closed Host schema manifest to include `files.manage` alongside desktop-control and Git worktree contract updates, preserving full mobile compatibility.
- Hardened remote connection probes, pull request live status badges, provider account quota caching, and ByKit runtime/MCP guidance.

### Fixed

- Preserved locked-project privacy across Assistant Room Quick Jump, Crews active cross-project activity, and Automations inspector/overview views.
- Fixed voice evaluation regression corpus alignment for explicit `"stop"` interruption handling and kept Automations row titles unclipped at 800px width.

## [0.7.84]

### Added

- Social Media adds live platform metrics in Analytics, a Mentions view and New Automation dialog in Inbox, and refined Content, Accounts, Shell, and Studio settings layouts.
- Remote inbox and messaging RPCs expose full email message details, HTML body support, and compose workflows.

### Changed

- Markdown file link parsing, cross-machine path resolution, and Host attachment lookups handle richer file reference formats consistently.
- Read-scoped presentation Hub tools are classified cleanly in the Host pre-tool authorization hook and child backend runtime guidance.

### Fixed

- Hardened Windows child-backend MCP wiring test waits and trimmed redundant Social feature stylesheets below the UI vocabulary budget.

## [0.7.83]

### Added

- Universal MCP and ByFuse support: automatic negotiation for legacy HTTP+SSE (2024-11-05) MCP endpoints alongside Streamable HTTP, loopback server discovery, first-class MCP resources and prompts in ByFuse with schema-less tabular inspection, and read-only `.mcp.json` project import review before launching external servers.
- Google AI Ultra Studio surface in Social Media with Gemini media generation, FFmpeg composition, studio budget controls, and browser download handling.
- Expanded Social Media analytics, automations, and Snapchat Public Profile publishing workflows.

### Changed

- Remote Host method allowlists now expose usage limits and Studio status, settings, and job controls while stripping newer desktop result fields for older remote clients.
- Model limit notices keep one-click fallback model chips available alongside clear inline setting guidance.

### Fixed

- Scrolling inside an overflowing Explorer context menu no longer dismisses the menu before an action can be clicked.
- The Social Content Published view and New post action remain accessible when no draft campaigns exist yet.
- Restored the missing `tauri::Manager` import in the macOS voice screen marker module.

## [0.7.82]

### Added

- Pairing QR codes now automatically embed both local network and Tailscale private routes when both listeners are ready, and the QR pairing view adds a Save QR PNG export button alongside Copy code.

### Changed

- The Connect modal clarifies that computer connect links (`bycoda://connect/v1/...`) are for connecting another computer and detects pasted QR pairing codes with clear guidance.

### Fixed

- Disabling a private LAN or Tailscale listener clears any prior address-change notice so its status returns to setup-required instead of unavailable.

## [0.7.81]

### Changed

- Windows native provider binary inspection reads PE version metadata directly for default `claude` and `omp` binaries instead of launching them cold, and background CLI probes run on the background execution lane off the Host main thread.
- Checkpoint status checks scope Git probes to recorded session paths, overlap `HEAD` verification, defer cold overlap scans when not needed, and reuse cached diff stats and tokens across record cache refreshes.
- Assistant presence checks skip SQLite write transactions when presence has not changed, preventing unnecessary database queue stalls during steady-state ticks.
- ByPilot Windows screen guidance adds Host-side window and control inspection alongside refined transcript activity summaries, inline copy controls, and title bar navigation.

### Fixed

- Background `environment.describe` probes pause while a remote SSH tunnel is closed and resume automatically after recovery without blocking explicit retries.
- Background media validation decodes images asynchronously and yields decoder teardown and state settlement out of media event listeners to prevent main-thread animation stalls.

## [0.7.80]

### Added

- ByPilot screen guidance on Windows lets the voice assistant observe the foreground window through the active Computer use driver and point to visible controls with a temporary, click-through arrow and label without moving the cursor or taking focus.

### Changed

- OpenAI Realtime voice now receives supported PNG and JPEG images returned by external MCP tools.
- Local voice interruptions respond faster to clear short spoken words while keeping the microphone live during recognition, and resume playback when noise or echo is rejected.
- When a rewritten voice session brief is rejected for unfamiliar wording, the companion can fall back to the owner's checked verbatim request for the same target.

## [0.7.79]

### Changed

- Large workspaces start and finish checkpoints with fewer Git commands. Checkpoints reuse file history reads and keep staged changes separate from edits on disk.
- Editing the text of a draft with large attachments transfers less data and reduces database writes.
- Startup checks share provider lookups. Windows runs more background tools off the Host's main thread.
- Inactive remote tabs pause routine queue checks while active deliveries and recovery continue.

### Fixed

- Daily briefings no longer wait for an open Assistant Room to provide action history.
- Background requests pause when an SSH tunnel closes and resume after recovery. A missing tunnel no longer implies automatic reconnect was turned off.
- Browser input and frame refreshes run in order so a refresh cannot interrupt typing or pasting.

## [0.7.78]

### Changed

- Active conversations and drafts appear ahead of idle sessions when grouped by status. Answering a set of questions in the composer sends the answers together and keeps your earlier draft.
- The Host batches workspace and usage lookups, keeps more reads available during saves, and checks large checkpoint histories in a separate worker.
- Model discovery shares duplicate checks. Local dictation can reuse a warm speech recognizer when switching from wake listening.
- ByFuse accepts arguments for individual reads and supports JavaScript helpers in multi-step programs.

### Fixed

- Reconnecting a window releases its old live subscriptions. Active chats keep priority when many projects are open.
- Background assistant updates no longer wait for Room history. Opening the Room still checks history permissions.
- Session review refreshes follow the current folder, and repeated error messages no longer appear twice in the transcript.

## [0.7.77]

### Added

- The composer suggests a follow-up in faint text after a reply, including in remote conversations and when only recent messages are loaded. Press Tab to copy it into your draft or Esc to dismiss it. Suggestions are on by default. Choose a model in Helper models or turn them off in Settings > Chat.
- MCP workflows can run typed read operations in parallel and reuse saved templates.

### Changed

- The search dialog expands as results arrive. Exact names and prefixes appear before content and approximate matches. Session and project names now match Turkish spellings such as `BEKİR` and `bekir`.
- Conversation rows show a draft indicator only when a draft is available. Narrow layouts keep subagent titles and project navigation accessible.

### Fixed

- Existing OAuth sign-ins are preserved when adopting MCP provider profiles.

## [0.7.76]

### Changed

- The composer folds queued messages while you read earlier replies. It stacks subagent avatars below Clear and keeps the scrollbar at the outer edge.
- Questions from the conversation can be answered in the composer without losing a draft.
- Desktop builds can select Supabase for account sign-in.

### Fixed

- Stop responds immediately while the Host finishes retiring the active turn.

## [0.7.75]

### Changed

- Subagent groups open by default and respect manual collapse as progress arrives.
- Quick Composer releases idle panels only when the draft is empty and unchanged.
- Usage indexing batches file checks and skips expired files.

### Fixed

- Dictation respects keyboard layout and keeps microphone recordings in the draft.
- Attachment cleanup rechecks ownership before deleting files.

## [0.7.74]

### Changed

- Turn off the voice assistant and hide its controls while keeping message dictation available.
- Animated backgrounds and working indicators now pause by default when another window has focus. Working labels refresh at up to 30 frames per second.
- Reduce repeated work when listing sessions, searching files and previewing generated documents.

## [0.7.73]

### Changed

- Open authorized folders on connected computers in your file manager without setting up a share. Existing folder mappings still work.
- Open remote HTML in Chrome with relative links, images, styles and scripts served through a temporary read-only connection.
- Edit rich Markdown, use decision assistance and view inline visuals alongside conversations. Live backgrounds now fill the pane at native CSS pixel scale.

### Fixed

- Keep streamed text and visibility in sync when switching between conversations.
- Keep the activity header clickable on narrow screens and retain completed visual results when tool output is shortened.

## [0.7.72]

### Changed

- The first Git file group now holds the filter and list/tree controls. Find Summarize in Commit options.
- A single file toolbar button switches between preview and source, tree and raw JSON, or log and raw text.

### Fixed

- Updates and quits retry slow windows and count only confirmed running chats. If a window still does not respond, Bycoda asks before closing without claiming a chat will resume.

## [0.7.71]

### Added

- Expand the chat composer to edit long drafts with Markdown formatting, undo and redo while a turn is running or idle. Escape restores the compact composer without stopping the turn.

### Changed

- Keep the desktop voice provider preference in sync with the local Host for phone calls.
- Refine live backgrounds and the layout of sent messages and attachments.
- Show coverage alongside measured Bykit usage totals.

## [0.7.70]

### Added

- Usage now shows local Bykit activity and savings.

### Fixed

- Multiple questions in a reply can be answered together with choices or custom text. Repeated prompts are hidden while the matching form is open.
- Active remote sessions remain visible when a draft exists. Advisor settings distinguish accounts and explain usage credit requirements.

## [0.7.69]

### Fixed

- Session lists distinguish remote drafts, keep stopped chats in recency order and avoid moving rows when opened.
- The live session timer counts from your last message across automatic follow-ups and agent notifications.
- Host reads and attachment maintenance spend less time blocking other requests. Subscription controls can retry safely during bursts without restarting the connection.
- Large folders outside Git avoid repeated history scans after reaching the file limit. Windows background probes now close unused input and hide console windows.

## [0.7.68]

### Fixed

- Changes shows local results while branch details load. On Windows, worktree scans give priority to interactive Git reads.
- Local chats can reference folders and large files by path. Remote file uploads support up to 100 MB per file.
- Remote video, GIF and document previews handle more files. Unsupported desktop formats can be opened with a local app.
- The Host browser retries interrupted captures during redirects and clears the warning when a fresh frame arrives.
- A saved send can be confirmed from its matching message in the same conversation without sending it again.

## [0.7.67]

### Fixed

- Replies from subagents stay with the sending agent while the main conversation is running.
- Codex auto-compact thresholds respect the usable context window reported for the session.
- Background usage updates no longer scan the entire usage history for each new turn.
- Stop and Retry can release an idle conversation while preserving an unconfirmed message for review.

## [0.7.66]

### Added

- Choose animated chat backgrounds and adjust typography and display density across the workspace.
- Attach files to work requests and use the desktop dictation controls to insert text or delegate work.

### Changed

- Browse projects and groups in one tree. Notifications are in the title bar and account controls are in Settings.
- Show local Git changes while branch information loads and guide browser profile imports through setup and recovery.
- Keep conversation replies, image galleries and compact composer controls alongside the refreshed workspace.

### Fixed

- Clear viewed failures and usage limits from Activity and retain the selected device when opening conversation tools.

## [0.7.65]

### Added

- Reply to a finished answer from the conversation toolbar or select a passage to cite. Repeated replies reuse the same reference and leave the existing draft intact.
- Find each occurrence within a message and keep the current match selected as earlier history loads.
- Preview sent screenshots at their original proportions and open individual images from a gallery.

### Changed

- Group subagents under an expandable summary. Runs that need input or encounter a problem stay visible.
- Shortened the workspace controls, tightened message spacing and moved secondary answer actions into a menu.
- Added a read-only Host query for session browser activity that leaves browser slots and idle timeouts unchanged.

### Fixed

- Kept Stop and send controls reachable in narrow panels, explained blocked sends and prevented hidden actions from intercepting clicks.
- Removed nested scrolling in expanded work history and kept status counts apart in narrow conversations.
- Improved device focus and browser synchronization, reduced live stream flicker and corrected file identity checks on Windows.
- Fixed a macOS shutdown race that could report a failed Host stop while the database was still closing.
- Kept assistant briefings off phone notifications and updated older user-owned Bykit binaries on the search path.

## [0.7.59]

### Added

- Added live DevTools profile import for app-bound Chromium browsers with remote debugging setup guidance.
- Added Antigravity account limits support and unified the Limits tab with the sidebar's shared quota cache.
- Added Bykit global setup auto-sync, session `--cwd` binding, and MCP/hook policy enforcement.

### Changed

- Simplified Usage & limits screens: capped Recorded sessions to the top 50 highest-usage sessions with single-line tabular rows, made Active time a compact strip, added removable active-filter chips, and added a one-click Back to all days control for heatmap drilldowns.
- Folded temporary worktree and repository subfolder paths into their parent projects in the Host usage ledger and cleaned up unnamed account labels.

### Fixed

- Fixed Host SQLite writer-lock starvation during usage ledger indexing and pruning by eliminating quadratic session joins, chunking file writes, bounding refresh waits, and short-circuiting empty retention prunes.
- Kept unpriced and duration-only providers visible in Usage breakdowns and preserved real Grok quota error details under Details.
- Improved provider inbox sync, GitHub check handling, and account style persistence.

## [0.7.58]

### Added

- Added a 365-day Host usage ledger with provider and account breakdowns, hourly usage, and subagent activity.
- Added tool discovery improvements, per-action descriptions, and a pre-tool hook for runtime guidance.

### Changed

- Moved live questions and inline choices into the composer.
- Standardized error notices so short reasons are readable in place and technical diagnostics remain available under Details.

### Fixed

- Improved Host connection recovery, database sleep handling, and checkpoint consistency.
- Fixed project session refresh, Git repository discovery, and mixed session diffs.
- Preserved the Servers catalog's scroll position when leaving and reopening it.

## [0.7.57]

### Added

- Redesigned Appearance settings and AI Studio theme generation, adding text size/color controls, alternating sidebar row striping, and Community theme sharing.
- Unified inline choice docks with the chat composer and polished the subagent activity UI.
- Added GitHub pull request tracking, MCP Hub support across providers, and inspectable transcript commands.
- Added unified Source Control master-detail workspace, single active worktree header, and live worktree sync.
- Added expanded project and session folder icons, bulk session settle/un-settle controls, and skill path management.

### Changed

- Unified Settings section column widths, header alignment, and spacing.
- Improved transcript turn actions, offline remote connection handling, and Host startup/diagnostics stability.
- The Host bundles Bykit 0.4.12 with streamlined Settings update controls and manual update toasts.

## [0.7.55]

### Added

- Added more interface languages, including right-to-left Arabic.
- Added desktop network and device controls, repository cloning, and UDF document previews.

### Changed

- Improved project organization, session navigation, document editing, and appearance controls.
- Updated direct connections, mobile pairing, and attachment transfers across computers.
- Improved Antigravity session titles, model handling, and tool discovery.
- Excluded browser UI locale catalogs from the bundled Host runtime so Host artifacts stay compact.

## [0.7.54]

### Added

- Added more interface languages, including right-to-left Arabic.
- Added desktop network and device controls, repository cloning, and UDF document previews.

### Changed

- Improved project organization, session navigation, document editing, and appearance controls.
- Updated direct connections, mobile pairing, and attachment transfers across computers.
- Improved Antigravity session titles, model handling, and tool discovery.

## [0.7.53]

### Added

- Chat composer subagent activity now shows an overlapping provider avatar stack (full color for active runs, monochrome for finished runs, with `+N` overflow) and lets you click anywhere on the activity bar to open or close the docked subagent drawer.
- Appearance generation supports auto-starting background image drawings for generated looks and swapping reviewed looks between live backgrounds and generated images.

### Changed

- Unified active and idle subagent lists in the standard docked panel above the composer: finished subagents show as a right-aligned monochrome stack beside `Working`, and idle sessions open the same docked history panel from the composer corner.
- Inline visuals use a frameless layout with a compact floating hover toolbar, and the composer access control stays icon-only at all widths.

### Fixed

- Removing a provider account now cleans up stale references across local defaults, project overrides, Host model routing, and open sessions, including automatic reconciliation on startup.
- Clamped oversized conversation-tool discovery limits (`limit`, `maxChars`), extended Host RPC timeouts for long `agents.wait` and owner-approval actions, and pre-approved `bycoda-conversation` MCP access for Codex advisors in Plan mode.
- Avoided unnecessary transcript block re-renders during streaming by subscribing `InlineChoiceList` directly to `TranscriptChoiceContext`.

## [0.7.52]

### Added

- Accounts in Settings > Models now support a `Shared` kind alongside `Personal` and `Work`, and saved skill groups sync to the local Host (`skill_groups_get` / `skill_groups_set`) for remote and mobile sessions.

### Changed

- Settings > Models > Automatic models groups Antigravity and OpenCode under `Personal accounts` or `Work accounts` according to their account kind; only accounts explicitly marked `Shared` appear under `Shared models`.
- The Advisor picker in shared Defaults now lists real accounts directly without synthetic `"Chat's account"` rows.

### Fixed

- Fixed `"Not signed in"` appearing twice in Advisor rows and refreshed stale signed-out account status when opening Defaults.
- `Set up with rules` and `Set up with AI` now deduplicate effort-suffixed Antigravity variants, filter disabled models, respect Antigravity and OpenCode account kinds, and remove stale disabled or unavailable model rows.
- Settings model pickers now keep a retired or missing model's readable name instead of displaying the provider's fallback default model.
- Legacy Crew records containing retired policy fields (such as `allowUnknownCost`) are sanitized on Host read so the Sessions sidebar loads reliably.
- Normalized Windows drive paths with a leading slash (`/C:/...`) when opening referenced file attachments on the Host.

## [0.7.51]

### Added

- Settings > Models > Automatic models AI setup accepts optional custom instructions and can update chat defaults on the local Host alongside model order, groups, roles, and delegation.

### Changed

- Session lists, chat controls, Tasks, Inbox, and Devices share quieter controls, clearer spacing, and consistent status indicators.
- Terminal and conversation tools sit in the title bar, and provider usage is available in the sidebar.
- Settings > Models moves Agent behavior (bykit) to the bottom of Defaults, places Subagents first under Helpers and delegation, and streamlines helper descriptions into on-demand info tooltips.
- The Host bundles Bykit 0.4.6.

### Fixed

- Changing subagents or advisor settings in Settings > Models or during an active turn now updates open sessions immediately without waiting for a new conversation or revoking session approvals.
- Saving Defaults for All projects and All providers clears conflicting provider and account overrides so the global choice applies across providers.
- Set up with AI no longer requests unsupported web-fetch tools, hardens JSON parsing, surfaces failure details, and falls back across ranked planning models.
- Failed Host reads in the Sessions sidebar now show a clear message with raw transport details kept behind Details.

## [0.7.50]

### Added

- Source Control shows checks for the current branch's pull request above the commit graph.
- Usage shows Antigravity quota information.

### Changed

- Bundled Bykit updated to 0.4.1 (multi-file `read`, `refs`, `deps` tsconfig aliases & dynamic imports, `read --rev`, `diff A..B`/`--conflicts`, `history -S`, `run --grep`/`--tail`/`--detach`, `check --changed`, `wait --match`/`pid:N`, 6-agent hooks, C#/Kotlin/Swift/SQL/CSS outlines, `doctor`, `capabilities`, and `BYKIT_SESSION`/`BYKIT_EVENTS`/`BYKIT_READ_ONLY` governance).
- Merged worktrees are cleaned up automatically when their retention policy allows it.

### Fixed

- All sessions stays open when selected, preserves existing rows through Host disconnects, and recovers sessions with no project.
- Notification history keeps timestamps and actions aligned, and empty session layouts fit narrower windows.
- Source Control commit checks include submodule pointers, and browser inspection attachments accept the fields produced by the existing tool.

## [0.7.49]

### Added

- Mail shows all connected mailboxes together or one at a time, and each keeps its own search and selected conversation. Gmail sign-in opens the Google account picker.
- Mail shows formatted messages with their embedded images, blocks remote images and offers a Plain text view.
- The mail editor formats text, adds links, Cc and Bcc, files and inline images up to 10 MiB in total, and keeps the draft and its files when sending fails.
- All sessions has a project filter bar, and Alt+1 to Alt+9 jump to the first nine conversations.
- Long replies list their sections so you can jump to a heading.
- Images in a connected conversation load inline and open in the image viewer.

### Changed

- bycoda no longer bundles fonts, so the installer is about 8.8 MB smaller. The font pickers list the fonts installed on your computer, with System default first; code and terminal list fixed-width fonts only. A previously chosen bundled font that is not installed falls back to the system font, and font pairings are gone.
- Loading problems that clear within a few seconds no longer flash a warning while a conversation, the model list or the message queue loads. A problem that lasts 3 seconds is shown, and sign-in and permission errors are shown at once.
- Each speed choice carries the same icon everywhere: footprints for Standard, a bolt for Fast, a rocket for Ultrafast and a turtle for Flex.
- Command details and Copy keep the output's indentation, blank lines and final line break.
- The Host bundles Bykit 0.3.5, which adds repository skill installation, short browser element references, log waits and read-only CSV and JSONL queries.

### Fixed

- A side question with an attached file or card is refused with a reason instead of going to the main conversation, and files dropped on the side-question composer no longer reach the main draft.
- Refused edits in Settings > Models show their reason.
- Updating an ACP agent from the registry keeps its custom name, context window, sign-in method and environment.
- A note whose first save fails no longer stays locked, and Review brief no longer overwrites an unsent job brief.
- Unplugging the microphone ends a local voice call's listening state, and a missing saved microphone shows an error instead of retrying for half an hour.
- Settings > Secrets hides projects in locked or hidden groups.
- The usage chip tooltip and work-item badges follow the app language.
- Copying messages with attachments no longer grows the browser storage without limit.
- The session import result counts stored conversations correctly and no longer blames the first conversation for a run-level error.

## [0.7.48]

### Added

- Left and Right step through one message's images, video and audio in the preview, and video and audio play in the same viewer.
- Projects with a conversation that waits for you show a clock on the project row, its collapsed group and the compact rail.
- Announcements carry a severity and close on their own.

### Changed

- The plus button in the message box opens the file picker directly. Type the skill trigger to choose a skill.
- Image, video and audio previews in a reply sit below their paragraph or list item, and the file name stays clickable.
- An advisor call that the conversation did not wait for reads Skipped.
- An advisor that follows the chat shows the chat's account name.
- The floating voice window follows the app theme and accent, and shows Review when a voice action waits for your approval.
- Repeated weekly-limit failures with the same reset time show only the latest notice.
- A busy conversation no longer holds up the Host's storage, and the session list is re-read on one shared schedule while the window is in front.
- Returning to the window refreshes in small groups instead of all at once, and the working pulse draws with less work.
- Model lists that failed to load or were provisional are retried while the app is open.

- The Host ships with a pinned bykit 0.3.4. `bykit json --expect` and `--expect-each` write only while the old values are still there, so an agent does not overwrite a change made since it read the file. `bykit run` and `bykit check` lead with the short output and point to the saved log, `page` and `shot` timeouts name the step that ran out of time, SQLite lock waits share the query's five-second deadline, and `port --kill` tells a busy port from a failed check.

## [0.7.47]

### Added

- A coding conversation can list the conversations of other visible projects, pass a message to another conversation and start a new conversation to hand out work. The sidebar row and the header show who started a conversation, and the sender's transcript shows where each message went.
- Sessions can list, update and turn on or off their project's MCP connections, and ask for an MCP sign-in.
- Voice can use your MCP connections, check and control a project's devices, and read task limits, shell profiles, review notes and stewards. Global voice reads Inbox items across visible projects.

### Changed

- Voice shows Working… while it transcribes and prepares a reply, including the gaps between actions.
- All sessions rows lead with the project's logo and name and keep the branch readable beside the date.
- The sidebar tools are Servers, Inbox, Notes, Social Media, Work and Room, and the title bar toggle shows the sidebar state.
- Count badges share one style, menus with a single action run it directly, and status labels that repeated a visible action are gone.
- A reopened review shows its diff at once, and split reviews scroll natively.
- A running command's output is no longer written to disk on every update; it is saved with the command's next step and when it finishes.
- A finished command's long output keeps both its start and its end, with a note of how much was left out in between.
- The Host compacts old command output once, in the background while nothing runs, and the database file shrinks.
- An idle Host uses less CPU.
- Animations stop while the window is hidden or minimized, or while they are out of view.
- The voice visuals draw with less work.
- Spinners and progress bars keep moving on fast displays instead of freezing.
- The Host no longer reads every conversation once a second to answer a status check.
- Search indexing and attachment cleanup no longer block other requests.

## [0.7.46]

### Added

- Settings > MCP imports servers from other providers' config files, with Update from source and Remove, and adds Test connection, a view of the built-in bycoda tools and a Server process setting for local servers.
- Tools can show interactive cards in the chat, and an action that changes something asks you to confirm first.
- Settings > Skills > Start cost shows how much each skill adds to the start of a conversation.
- Settings > Privacy > Data sharing keeps a history of what was shared.
- Voice has a Speaking appearance setting, including an ASCII silhouette.
- Session folders take an icon, a color and a header background. Agents can rename, group and style projects and sessions, and register project folders.
- GitHub, Jira, Linear, GitLab and Azure DevOps links open in an editor tab.

### Changed

- Agents start with a smaller set of bycoda tools and find the others by search.
- A project's MCP connection replaces the global one for the same server.
- A call to an external MCP tool in a supervised conversation asks for your approval, including tools the server marks read-only. Full access still skips the prompt.
- Setup and Settings offer the same data sharing choices: Do not send, Ask every time and Send every time.
- Session rows are more compact.
- After you stop a turn, Resume replaces Send. Groups of tool steps stay folded while they run, and a bold italic value copies with one click.

### Fixed

- A long-running Codex command no longer writes its whole output to the session log on every update.
- Dragging a splitter or the window edge no longer redraws the live background on every frame, and the voice rings, the visualizer and streaming text no longer update on every frame of a high-refresh display.
- A voice call keeps listening and asks you to repeat when it loses your speech.
- A failed Advisor call shows its reason, and a model that needs credit shows a warning.
- The tools of a Social account no longer appear twice or lose what you typed when the account status refreshes.

## [0.7.45]

### Fixed

- The usage bar and Accounts no longer report Claude as signed out on a Mac that keeps an older signed-out Keychain item under another account.
- Packaging the Host retries a stalled Node runtime download instead of failing the release.

## [0.7.44]

### Fixed

- After a Host startup failure the app finds the local Host again as soon as it answers, instead of keeping the failure for up to five minutes.
- Retry after a failed restore checks the saved conversations on the Host again before it reloads the tabs.

## [0.7.43]

### Added

- Antigravity runs over its new `agy acp` mode when the installed CLI offers it, and then supports Steer like the other providers.

### Changed

- A message waiting to steer shows in the conversation as a faded sent message with "Steers when ready" under it, instead of in the queue.
- Pasted or copied attachment references open from the files this app already holds.
- Work Repeats is now Automations, and assistant and voice settings are grouped again.
- Project secrets carry the project prefix, and each environment name points to its own secret.
- Theme previews stay inactive until you choose Apply, and you can save a theme on its own.
- Quota and unavailable-provider errors keep the provider's own message, and a commit message that could not be generated is reported as not sent.

### Fixed

- A pending approval ends when its conversation moves to another window.
- Full CI runs take about 37 minutes instead of 55.

## [0.7.42]

### Added

- Hold a key to dictate and press it again to stop, including Caps Lock and Ctrl+Win on Windows. Words that can still change are faded, and Send waits for the last words.
- Voice has a simpler screen with the conversation and actions in a side panel, and a new animated orb with an optional face.
- Generate with AI is one screen for themes, images, live scenes and motion presets. Work continues on the Host when you close it, and finished results survive a restart.
- Start crews and members from chat with mentions or `/crew:name`.
- Room and agents can message this project's chats on this computer, including closed, new and worktree chats, without sending a request twice.
- You can message Claude and Codex subagents again through the main agent, which cannot guarantee delivery.
- Side questions (`/btw`) work again with Claude, Codex, OpenCode, Pi and OMP, survive restarts, and can be stopped and retried.
- `/task` also works from queued messages and mobile.
- Questions and approvals from projects and chats without a project appear in Activity on connected desktops without opening the chat.
- Notes and inbox items reach the agent as context, and you can reopen an inbox discussion after a restart.
- Settings > Services lists every service at once with its connection state.
- Messages that wait for a connection, account, helpers or budget are saved first and listed as not sent if bycoda closes meanwhile.
- Unsent messages are saved one by one with their cards and files, and bycoda asks before closing a tab would delete one.
- Workspaces line up with projects under their group.

### Changed

- Inbox shows Mail and Slack as separate sources, shows HTML details that a short plain text version used to hide, and copes with very large or malformed mail, slow accounts and messages with many links.
- Auto-compact and Fast have simpler choices, the auto-compact window is a slider, and any Claude account can be the advisor.
- A Claude advisor stays on the chat's account unless you choose another one, and changing model keeps your advisor, subagent and image model settings.
- In new desktop chats, an advisor and subagents you did not choose follow the project and computer. When an unsent chat moves to another computer, its helpers do not keep this computer's accounts, and the message waits until the account is clear.
- Voice errors show what went wrong, failed actions show their reason, and changed speakers are a notice. If a speaker fails, audio restarts on the system default, and local voices continue where they stopped.
- Voice scenes in Generate with AI run at about the same speed on every display, and a design you are using can be removed.
- Cloud dictation and cloud voice can show speech recognition already set up on this computer while you speak.
- Commands run from chat show the real exit code in PowerShell, and after a confirmed Stop you can add the output so far.
- Terminal results show labelled details, look clickable, and copy and search by command name.
- Retrying a turn keeps each message's own files and results.
- Edit from here keeps your unsent draft, and indented code in a message no longer starts a crew.
- Steering keeps the conversation in place: running work no longer folds and the message no longer jumps to the top.
- A second opinion on a review gets the original request, and shortened requests on cards say so.
- New chats keep the model chosen for them and use the right account after changing project. New terminal opens in the chat's project.
- Handoffs and second opinions started through the Host also work in chats without a project, and handoffs link back to their source.
- You can start a new chat from a reply again, and new chats, handoffs and second opinions say when they work on different files.
- Voice messages, CI repairs, Resume at reset and Stop work in chats whose tabs are asleep, and Resume at reset lets your own messages go first and never guesses a reset time.
- Smaller text selection menu: Copy and Add citation keep labels, other actions are icon buttons.
- Task routing and MCP session startup use the standard settings rows.
- The Host ships with a pinned bykit 0.3.2 with new `wait` and `mv` commands, YAML and TOML edits, `find -A`/`-B`, repeated `json --delete`, more `bykit run` summaries, richer `bykit page` tabs, and better hiding of passwords and tokens in `page --a11y` and `--network`. Closing the headless browser can now take up to 70 seconds.

### Fixed

- Text an agent wrote, its answers to questions, and text from reviews, checks or other agents no longer start skills. Only the words you saved do.
- Note, server and file mentions work again, and work items mentioned in a message send their details to the agent.
- A long typed answer to a question now sends, up to 100,000 characters, and a longer one is flagged with its text kept.
- Pasted text stays in the message if it cannot be saved as a file, and a paste that is too long is stopped before your draft changes.
- Code, quotes and names that are also files start no crew. Stop prevents further starts, and Retry does not start the same work twice.
- Two windows no longer create the same task twice, and a task that cannot be created returns your text to the message box or keeps it as an unsent message.
- A side question you stop before it is sent is never sent. Cursor and Grok are not supported for side questions.
- A Git rewind of a Host chat is refused while a turn runs and no longer stops it, and a refused rewind or clear keeps the conversation.
- A subagent result no longer stays stuck when the queue empties at the same moment, and results waiting for the parent no longer show in the queue.
- Queues with messages from other chats load again, and one refused queue change no longer blocks the others.
- Undoing the removal of a queued message keeps track of who wrote it.
- Renaming a workspace's folder or removing a project's data on one computer no longer takes projects out of their groups or locks.
- Adding a Claude, Codex or Grok account works again, and a failed sign-in shows the real cause.
- Waiting tasks and crew assignments start at once, reconnecting no longer reuses a closed Host connection, and the message box is not measured again on every streamed update.
- A project that is on two computers shows one session list.
- The message box no longer disappears while a message is being sent, progress shows on the Send button, and a new chat that goes out returns to the newest message.
- The best match leads when you search skills.
- Project pickers list every computer's projects in groups with readable paths, and keep 200 projects per computer.
- Accounts and defaults shows the default provider, account and model first, offers only enabled providers, and asks for an account when a helper's account is unclear instead of using another sign-in.
- Dictation finishes on this computer when the provider's quota is used up, starts after holding the key for 0.6 seconds by default, and old connections no longer close a new voice session.
- The browser has back and forward buttons and mouse keys, can show Full HD, imports Chrome, Firefox, Zen and Helium profiles without reporting partial imports as done, and can create a profile by signing in.
- Phones no longer see work, sprints, notes and automations of locked or hidden projects, and changing one project no longer stops work in another.
- Settings and session queues are read without waiting for writes, and one unreadable project no longer stops the other chat lists.
- Saved theme results from older versions open again instead of counting as damaged.
- Notification channels and other labelled checkboxes line up.
- Event automations run on the Host for tasks, messages, pull requests and issues, never start themselves, and run at most 20 times a day unless you choose a limit. New project automations can choose their workspace.
- Recover draft is back in the Assistant Room, and drafts of two windows no longer replace each other.
- When Git does not trust a folder, the chat says so and offers to trust it.
- Removing an account first stops its CLIs, and on macOS also removes the Claude sign-in from the Keychain. Reminder notifications show on the desktop again and open their chat.
- Unsaved files keep their recovery copy through late Hosts, restarts and other windows, and recovered files are listed again.
- Deleting a worktree keeps its `temp` folder in the Git folder, removes only what you reviewed, and works again when its commits stay on a branch or its folder is gone.
- A chat whose worktree was removed can continue in a folder you choose and never runs in another one, and extra folders reach agents in local chats again.
- Removed the always-on "Up to date" tick from the chat header, which flickered while a turn ran.
- Claude advisor calls with no answer say "No answer" instead of "Interrupted".
- Add model in a group adds one model per pick and closes the picker.
- A link to a chat's source no longer scrolls that chat at a later visit, and shortened CI text keeps emoji whole.

## [0.7.36]

### Added

- One New work form creates a task, a plan or a repeat from the board, crews and chat, and the assistant can create work the same way.
- Automations can run a plan as a tracked epic, and repeats have a schedule editor.
- A parent conversation wakes when a subagent it started reports back, and shows how many of the group are done.
- Agents can check pages with `headless.page`, a private headless browser per conversation that keeps its page between calls, and end it with `headless.close`.

### Changed

- Tasks is now Work, with Work items, Repeats and Sprints tabs on one board; epics are parent rows. Crews and the assistant link to the filtered board.
- Goals are now called epics in the app, the Host and the agent tools. Stored data keeps its names. A desktop and a Host from different sides of this change cannot manage epics together, so update both.
- Tasks created by an automation are reviewed by default; an automation can turn this off.
- Session, draft, activity and provider-default state stays in step across machines.
- Background preview and controls stay visible while the library scrolls.
- The Host ships with a pinned bykit 0.2.5: `bykit run` prints one line per failing pytest, cargo test, Vitest or tsc problem and per ESLint problem, `bykit port` no longer starts netstat on Windows, `bykit page --session` keeps a browser tab open between calls and can fill fields and press keys, and `bykit find` is faster.

### Fixed

- Dates in automations follow the app language instead of the operating system's.
- A pending usage renewal shows as a note instead of an error.
- Collapsing a parent repository keeps its child repositories listed.
- A delegation that never started is reported to the parent, and queued launches retry with backoff.
- The Host build no longer bundles packages from a `node_modules` folder above the checkout.

## [0.7.32]

### Added

- Session history loads page by page, so long histories open quickly.
- Chat backgrounds can be a video, an HTML scene or a saved design.
- Source control changes have filtered bulk actions.
- Remote project terminals run on the Host when SSH is unavailable.
- The rail's working count uses a shared solid badge.
- SSH shell suggestions are filtered in the view from a catalog read when the prompt appears.
- Dotenv files are highlighted, and terminals of a removed worktree restart in the project.
- The model picker shows each provider's last model list right after launch, then refreshes it from the provider.

### Changed

- Generated themes apply across all Appearance tabs, and the AI generator opens from the Appearance header.
- Workspace navigation and the worktree picker are refined; worktrees with changes open by default.
- Remote machine discovery, pairing and sharing are clearer, and sessions recover after a reconnect.
- The update dialog is larger and groups release notes into scrolling sections.
- The Host ships with a pinned bykit 0.2.1.

### Fixed

- A Stop no longer waits for the file scan of an abandoned turn, and session file revert is more robust.
- Room privacy changes that never reached the Host are retried automatically.
- Failing outreach enrollments back off instead of retrying at once.
- Workspace cleanup inventories links without blocking off Windows.

## [0.7.30]

### Added

- Social accounts can publish, moderate and read insights for Instagram, Facebook, TikTok, X, YouTube, LinkedIn and Snapchat, with owner review before anything is sent.
- Live streaming goes live on several Social accounts at once from OBS.
- Realtime voice calls can run through the Host.
- Empty, error and offline states share one set of illustrations.
- Browser profile import finds Chrome, Edge, Brave, Vivaldi, Opera, Chromium and Firefox on macOS and Linux too.
- Room privacy protection can be rebuilt after an interrupted change, without dropping any lock.

### Changed

- The Tasks screens are simpler:
  - A new task uses one form with the same machine, project, model, access and working copy choices as the message box. The title is optional and comes from the description when left empty.
  - The page has Tasks and Sprints tabs, one Filter button and count chips that filter the list.
  - Tasks are grouped into Needs you, Blocked, Running, To do and Done.
  - Each sprint page has its report.
- The Crews screens are simpler:
  - The page has Teams, Members and Work tabs with one main action each.
  - Work opens first when a crew needs a decision, and keeps run history and work in other projects on the same tab.
  - Crew and member forms have one More options section, and the sidebar no longer lists crew work.
- The Automations screens are simpler:
  - One editor uses the same project, model, access and working copy choices as the message box. The name comes from the instructions when left empty.
  - Triggers, run history and templates each have one place in the editor.
- The voice assistant is simpler:
  - Voice settings has Assistant, Conversation and Dictation groups, and a cloud provider's privacy note is always visible.
  - The live voice call has one More menu. The overlay's Full screen mode and the launcher's wake popover are gone.
  - The message box's dictation menu holds Language only.
- The interface follows one design system:
  - Toasts, alerts and the notification center share one feedback language.
  - Unavailable actions say why.
  - Optional help sits behind info buttons instead of paragraphs.
  - Tooltips appear only when they add something.
- Renamed projects keep their names in Tasks, Search and Notes.

### Fixed

- Sessions without a project open and list correctly.
- The new task form no longer shows a "Merge automatically" option that had no effect.
- Default settings apply to all providers again: per-provider copies that matched the shared default no longer block changes.
- Running tasks that wait for input are listed under Needs you.
- Live streaming start and stop no longer time out after 30 seconds on remote machines.
- Narrow layouts: settings rows, the composer Stop button, the task details panel, notification rows and the account footer no longer overflow or clip.
- Shortened English labels are restored.

## [0.7.25]

### Added

- Automations can hold recipes: versioned, ordered task and owner-decision steps. **Repeat this** on a finished task prefills one, and a declined decision or blocked step stops the recipe with its reason.
- Tasks show who ran the work and why they stopped or are waiting, list their helper delegations and flag failed helpers on the board card.
- Tasks, epics, crews and automations share one executor choice (agent, crew or auto); new work defaults to **Use settings**.
- Browser profiles can be managed in Settings, together with the access each profile grants.
- Dictation and voice can use local GGUF transcription models.
- Daily active-time sharing offers **Send once**, **Send for today**, **Ask later** and **Never send**, with at most one receipt per local day.

### Improved

- Settings show every row in full; collapsible rows are gone.
- Background work sessions (task workers and reviewers, planners, automations, stewards and crews) stay out of session lists, search and restored tabs unless pinned or **Show background sessions** is on.
- Epic tasks and crew assignments open from their parent card instead of separate board rows.
- Task runtime counts only observed time, so sleep or a stall no longer blocks a task.
- Chat, voice, Room and automation tasks are created through one path and keep the owner's request word for word; **/task** creates the task directly.
- Computer use and Jira board changes follow Assistant access permissions, and approval queues and notification review share one flow.
- Follow-ups to Claude wait in the queue while its provider is starting.

### Fixed

- Bare MCP authorization tokens are sent with the Bearer scheme.
- Queued messages survive deferred history loading and interrupted turns, and **Load newer messages** appears only when newer turns are hidden.

## [0.7.23]

### Added

- **Ctrl+B** (Command+B on macOS) cycles the workspace through three pane layouts; **Ctrl+Shift+B** still toggles the session sidebar.
- On Windows and macOS, a loopback address in the Browser panel opens a direct local preview; **Shared host browser** keeps viewports, element selection and recording.
- Voice calls can show presented views built from the app's own components (tables, charts, forms, copyable drafts and buttons that run tools), and the companion opens Settings, Inbox, Notes and other views by voice.
- Right-click a conversation and choose **Link GitHub issue or PR** to link it to a GitHub item.
- **Settings > Models > Background work > Prepare setup draft** fills providers, model order, groups and job bindings in one step; **By account** groups models under each account with its live quota.
- MCP server details show the signed-in account when the server advertises a profile tool.
- Commit message generation has its own account and model picker per checkout.

### Improved

- **Settings > Privacy** chooses **Do not send**, **Ask every time** or **Send every time** per sharing category; diagnostic reports ask for approval by default and show the redacted data before sending.
- Live device view streams Android devices on Windows and macOS Hosts and iOS simulators on a Mac, keeping the last frame visible during short interruptions.
- The model picker, workspace footer and Usage & limits share one account reading, and keep the last measured percentage visible when a refresh fails.
- Usage shows token totals and recorded time as soon as local logs are read, before prices and quotas load.
- File mentions rank project files faster, and a draft holds up to 20 attachments.
- The update prompt compares the installed and available versions and offers **Remind me tomorrow**.
- Saved remote connection tokens are encrypted with a key kept in the system credential store.

### Fixed

- Stop on a conversation run by this computer's Host stays pending until the Host confirms the turn ended.
- Session reads and checkpoint status stay current after background changes.

## [0.7.22]

### Added

- Link a project across machines and open terminals on a paired SSH machine at the project's folder.
- Pasting 8,000 or more characters into a chat saves the text as a **Pasted text** attachment instead of filling the draft.
- Remote conversations open matching HTTP development links in your system browser through a private forward, labeled with the computer's saved name.
- **Settings > Chat > Advanced conversation settings > At usage limit, continue on** chooses what a conversation does when its provider stops it at a usage limit.
- Jira Inbox changes an issue's status from its detail and shares filters across the list, Kanban and backlog views.
- MCP sign-in can be cancelled while the browser step is pending.
- Local video and audio files play inline in conversations, above the reply that links them or the sent message that attaches them.

### Improved

- The queued message editor uses the same controls as the chat composer.
- In narrow chat panes, Access and Mode move to the model panel's **Settings** tab, and Queue and Steer take priority over Stop while you have a draft.
- Activity lists failed and unseen completed sessions with a count per state in its header.
- Long messages expand in place; **Expand** opens them in a dialog with the same formatting.
- Markdown previews zoom with Ctrl and the mouse wheel, and chat links open Markdown files in Preview.
- Device and Browser panels obtain control automatically and stream live frames where the Host supports it.
- Assistant access presets apply one permission level and show **Custom** whenever grants differ.
- Remote sessions load faster, and workspace file navigation follows the project on each machine.
- The notification bell sits beside Settings at the bottom of the left sidebar, and moves to the workspace footer when the sidebar is hidden.

### Fixed

- Pressing End in a long model list scrolls to the last model in WebKit after the list was filtered or resized.
- Escape right after opening the Access or Mode menu in the model panel closes only that menu.
- A Host closing during startup no longer stops with an unhandled error.
- Transcript activity labels show their separators and ellipses correctly.
- WebView2 recovery on Windows relaunches the app when the browser process exits.

## [0.7.20]

### Changed

- The local Host now runs with the desktop app and stops when you quit, after listing running sessions and stopping them gracefully. Turn on "Keep this computer reachable when bycoda is closed" under Settings → Connections → Computers to keep it running as a login service.

### Improved

- Remote session synchronization uses fewer database write-queue admissions, and large sync responses reuse their encoded payload.
- Long referenced message drafts keep their selection and undo history when a very long wrapped line switches to the native text field.
- Windows login-service Hosts use normal scheduling priority.
- Starting local voice reuses a recent successful runtime check. Compatible speech and recognition workers can start together.
- Typing in a long draft pauses background scene rendering and keeps the current frame visible.
- Native buffer reads reuse one long-lived git reader instead of starting three git processes per read.
- The Host no longer checks the desktop database files with blocking disk calls, so a stalled disk (a restore point, an antivirus scan) cannot freeze it.
- Social audit records are kept for 30 days, and the notification poller's old read records are removed.

### Fixed

- Refreshing an open Git review after a file becomes clean clears the diff and preserves the baseline needed to stage subsequent edits.
- Restoring projects waits for the initial Host connection before listing sessions. Background session discovery no longer fetches attachment previews before they are needed.
- Restored workspace panels share SSH discovery and stagger their initial file and Git reads. A connection already in progress no longer triggers account route recovery. Cancel and approval actions keep their own timing during discovery retries.
- The Send button stays on the model row in a narrow composer, including when the selected model has a long name.
- Scrolling up through a long conversation continues to load earlier messages while the wheel gesture is still moving.
- On Linux WebKit, message bubbles keep their translucent backgrounds and borders without a separate blur layer per message, making long conversations faster to scroll.
- Worktree removal detects unsaved files opened through alternate paths, including Windows short directory names.
- Switching streams preserves pending project and session lists. Browser annotations retain their details beside inline images.
- Reopened sessions can use their original desktop attachment when a Host copy is unavailable. A temporary Codex catalog failure keeps previously loaded models available.
- On macOS and Linux, cancelling a Git operation also stops its helper processes. Worktree removal recognizes active sessions opened through an alternate path.

## [0.7.15]

### Added

- Set up a local Ollama server from the app and use its models with OpenCode.
- Show Claude Workflow subagents in the chat, and GitHub inbox layouts with richer Markdown previews.
- Choose the model that writes commit messages, with immediate feedback while a push runs.

### Improved

- Bound Host queues, scans, uploads, retention and blocking work so long sessions, crews and automations stay responsive.
- Pause background polling and timers while windows are hidden, and keep settled chat messages from re-rendering on focus changes.
- Show one clear notice when a remote machine cannot be asked, and clearer messages when a saved choice or remote action could not be confirmed.
- Format diagnostics values, dates, bytes and durations consistently in every language.
- Give voice connections more time to start and refresh their connection key before it expires.
- Keep the Host responsive with many worktrees, subagent runs and long transcripts: branch names, network status and session reads no longer start extra processes on every poll.
- The Host log reports real event-loop stalls (with a saved CPU profile when they repeat) instead of every held long poll.

### Fixed

- Crew and automation runs no longer stay pending after scheduler cleanup.
- Workspace setup retries a locked database instead of failing.
- Large native uploads no longer time out over WebSocket.
- The Windows Host launcher keeps its real exit code, cleans up child processes and updates without a half-moved install.
- Closing a tooltip no longer blocks focus from returning to the field that opened it.
- The composer keeps its fill in dark mode, and the voice panel no longer overflows sideways.
- Voice no longer stays on "Connecting voice…" when a step never answers; it names the stalled step and retries.
- Worktree cleanups whose recovery branch was deleted finish instead of retrying on every launch.
- Restoring the editor position after an update no longer logs a layout error.

## [0.7.13]

### Improved

- Route models by saved order with usage failover, smart setup and clearer model order limits.
- Show working sessions in the sidebar and device hosts in the device panel.
- Queue a message while delegated subagents still run; it sends when the last one finishes.
- Recover remote sessions and shared queues more reliably after reconnects.

### Fixed

- A `/goal` mention inside a message no longer creates a bycoda Epic; only an explicit Epic request does.
- An idle window keeps a single shared-queue timer.

## [0.7.12]

### Improved

- Manage paired devices in one panel and show live desktop state on connected machines.
- Save settings pages through one shared save bar that warns before leaving unsaved changes.
- Refresh smart model setup, model order limits and role groups with live catalog facts.
- Show toast history and clearer copy, notes and question flows.

### Fixed

- Keep queued sends and remote group locks consistent after reconnects.
- Recover local network pairing when the LAN address changes.

## [0.7.11]

### Improved

- Discover machines on your account, pair desktops through the account or a published Quick Tunnel, and show each machine as a summary row with routes and an on/off switch.
- Keep remote links alive across short outages: one reconnecting notice per machine, page session streams and retry interrupted reads.
- Unify the interface on one component system with shared surfaces, settings rows, disclosure triggers and a single message timeline.
- Centralize model order, nested pools and roles in Settings, with smart model setup, multi-target provider defaults and Automatic subagents.
- Add Assistant authority, Room automations, Work settings and agent messaging between sessions.
- Track session attention and owner notifications across devices.
- Add Social owner requests, account signup and browser workflows.
- Add Run in terminal for PowerShell and POSIX code in chat, tracker mentions, project replace and skill groups.
- Support named Grok accounts and shared CLI account settings.
- Generate Git commit text through the repository's Host.
- Tell agent sessions to use bykit when it is installed, with a switch in Settings > Tools.
- Reduce transcript streaming work for remote sessions and parse long Markdown in a worker.

### Fixed

- Fix machine discovery authentication, routing and cancellation, and preserve healthy SSH tunnels during recovery.
- Keep deferred stream deltas and slow Host probes from marking machines offline.
- Reload failed first loads on reconnect and ask to repeat actions once the link is back.
- Restore committed conflicts and hold uncertain crew dispatch instead of repeating it.
- Rebase owner binding saves on the stored version after a failed write.
- Finish workspace close without waiting for retention and restore standard compact rail and footer sizes.
- Pin macOS cloudflared archives to their verified SHA-256 digests.

## [0.7.9]

### Improved

- Add Assistant work modes, role-based model pools and safer drive and home-folder selection.
- Add Crew tool profiles and improve member controls and the work view.
- Scan decision-model folders, test and add local models, and configure routing for individual tasks.
- Separate global and project MCP configuration and recognize Codex arrays-of-tables configurations.
- Expand Usage breakdowns, CSV export and quota history; recognize Grok CLI quotas and Claude weekly limits.
- Refine project and workspace navigation, group appearance controls, compact rail buttons and account/update actions.
- Add separate search controls for split diff panes and improve shared appearance and accessibility.

### Fixed

- Restore removed queued messages with Undo while preserving their target, attachments and order across local and remote sessions.
- Render terminal colors and text styles in command output and remove control codes from copied text.
- Dismiss ordinary error and status toasts after ten focused seconds, pausing their timers while the app is unfocused.
- Keep narrow workspace headers and row actions within their bounds and preserve workspace-return navigation.
- Keep model settings in place while reading their help and retain compact rail counters.
- Keep read-only diff panes keyboard accessible and narrow search fields readable.
- Show the reason for disabled actions even when their labels fit.
- Keep unsaved Assistant settings as drafts when choosing Keep editing.
- Require confirmation for Host updates and retain recovery data when retiring missing workspaces.

## [0.7.8]

### Improved

- Stream live Host browser and Android device views.
- Add crew model pools, member tool extras and seeded member avatars.
- Add assistant model pool editing, wake/sleep phrases and approval persistence.
- Stabilize assistant settings and voice effects for React 19.
- Improve shared pane backgrounds, translations and package artifact uploads.

## [0.7.7]

### Account (optional)

- Sign in with a bycoda account from the desktop (browser sign-in with PKCE, tokens in the system keychain); without an account every local feature keeps working. Builds without `BYCODA_*` settings stay guest-only.
- Account center in Settings: profile, security (opens the web account page), devices with remote sign-out and "Sign out of all other devices", active time, notifications with a daily digest e-mail switch, privacy and data, support requests, account status (deactivate, delete).
- Sidebar footer with the account avatar and availability, account menu, update icon and a dismissible GitHub star that returns once after each update.
- Send feedback (idea, problem, praise) from the sidebar, the account menu or Support, signed in or without an account; app version and system are attached only when you tick the box.
- After some days of use, bycoda asks once whether you want to contribute: it clones the source code and opens it as a project. Also available in Settings → About.
- Announcements appear as notices; anonymous statistics are asked once and stay off unless you turn them on.

### Today and activity

- Today view with this computer's and connected computers' active time; Usage shows active time; history syncs to your account when signed in.

### Sessions and composer

- Replace close and reopen with settle and idle auto-settle, owned by the Host.
- Quote citation tokens in the composer; delegated advisors and subagents stay on the parent activity panel.
- Keep mixed-provider queues moving when a steer was not sent, and queue busy turns with Shift+Tab.
- Settled sessions: filter them in place, archive them automatically after a chosen time, and Archive all or Delete all from the Settled section; nothing is deleted on its own.
- Voice side panel beside the companion, a project run catalog, and a session filter for settled conversations.

### Integrations

- MCP hub with inventory, HTTP bridge and child process wiring; owner approvals in chat or the in-app confirmation.
- Messaging over IMAP, Slack, Discord and Teams, browser Gmail and Slack sign-in, decision models and expanded Social workflows.
- `secrets.run` with stored, redacted secrets and conversation image tools.
- Git panel: hideable Stashes and Graph sections, Auto Fetch, and submodule pointer changes on the submodule's own row with stage and unstage.
- Inbox reviews approve once for the exact content and show a structured preview; image merge conflicts compare as pictures.

### Settings and appearance

- Provider defaults stay pending until Save, which names where they apply: Global, a project, a group or a workspace.
- Settings rail grouped by area with the account row pinned at the bottom; more theme fields for typography, interface, background and motion.

### Releases and reliability

- Signed preview builds after green `main` CI; CI runs on `release/*` branches; native Windows Host launcher.
- Separate browser viewing from control, recover session-store WAL orphans, and skip the saved SSH approval only for full-access coding sessions.

## [0.7.5]

### Remote hosts and two-computer use

- Report a Host refusal (lease held by another computer, drain lease, changed shared queue, session already running) as not sent instead of an unknown outcome, so the other computer waits instead of showing an error.
- Reconcile a pending remote command automatically after a reconnect, recovery or focus: settle it when the Host has a receipt, otherwise resend the same command id; offline sends are kept and sent after reconnect.
- Wait up to 90 seconds for a reconnect before queue and command requests fail, and fall back to HTTP for WebSocket requests that were provably not sent.
- Keep shared queues running while the other computer is busy, put a queued message back at the head when the session is not ready, and back off before offering it again.
- Retry outbox writes that conflict with another window or tab instead of failing the send.
- Keep a WebSocket lane usable while a Host restarts (503 for internal authentication errors, limited retries after an earlier successful sign-in), keep live streams running when another window joins, and detach a window's connection on page reload.

### Reliability and data safety

- Repair a damaged owner lock or tunnel state automatically, keeping a quarantined copy, unless the damaged lock names a live legacy Host.
- Retire command receipts after a 30-day replay horizon: new request ids carry their issue time and the Host refuses expired ids instead of running them again.
- Reconcile social media references in the background so Host start is not blocked; media is quarantined or purged only after reconciliation completes.
- Stop lists from crashing after many distinct searches, and keep typed search text out of list state keys.
- Make cross-drive moves work on Windows, remove the recovery copy after a verified move, and stop renaming a symlink from replacing its target.
- Keep social workspaces and the Host inbox working beyond 1000 social jobs, and clean up unused social media files.
- Release the installer lock after the installer exits and allow automatic Host maintenance on existing installations.
- Match non-ASCII text case-insensitively in desktop search on macOS.

### Quality

- Fix Rust test compilation, clippy, formatting and lint findings; enforce file-size structure limits by moving helpers into feature modules.

## [0.7.4]

### Conversations and navigation

- Keep owner-stopped turns distinct from interrupted work in conversation lists, history and recovery across desktop and Host reads.
- Preserve undelivered input when project-folder preparation is rejected or fails before a turn starts.
- Edit, remove or send local saved drafts from their cards, restoring text and attachments to the unsent composer when editing. Host-bound drafts retain Send and Remove.
- Allow the Host's retirement window to finish before desktop run-lease acquisition times out, and retain uncertain ownership guards until an unrenewed lease expires.
- Make attachment cards more compact while retaining filenames, reference tokens, metadata and full-screen access.
- Add direct assistant-room navigation and keep Settings pinned at the bottom of the project rail and sidebar, including short windows.

### Task board reliability

- Keep task-change subscriptions stable across background polls to avoid repeated invalidation and refresh loops.
- Refresh task data silently in the background while retaining visible progress for initial loading and owner-requested refreshes.

## [0.7.3]

### Voice and assistant

- Add a professional conversation preset with automatic turn ending, longer pauses and interruption support.
- Handle requests to pause, listening acknowledgments and resumed answers without losing the current conversation turn.
- Track played and interrupted audio per response so conversation history and assistant briefings reflect what was delivered.
- Improve recognition of bycoda feature names without including private project or session names in transcription hints.
- Avoid return briefings when presence is unknown and reserve spoken return updates for meaningful activity.
- Reorganize assistant settings with explicit saves, confirmation of saved changes and protection for unsaved drafts.
- Group assistant history by day and make saved memory searchable by rules, profile information and learned facts.

### Conversations and previews

- Quote selected message text with source references, comments and matching highlights.
- Add recent conversations across accessible projects and retain the provider and model history of submitted turns and handoffs.
- Refine attachment references, session rows, sidebar controls and translated interface text.
- Open inline visuals in a resizable side panel or expanded view, with shared preview, source and reload controls.
- Choose the project when starting a new conversation and summarize work already listed in the current project without duplicating its running sessions.
- Preserve interrupted status and last activity when reading stored conversations.
- Attach, paste or drop files into free-text question answers, retain them with the question draft and upload them to the executing Host before remote delivery.

### Connected servers

- Run an exact command on a saved SSH server through the conversation tools, with native owner approval and strict host-key verification.
- Read bounded command output and request cancellation by operation ID, with explicit unknown outcomes when remote termination cannot be confirmed.

### Reliability

- Validate provider history in remote session reads and retain large-response deletion safeguards.

- Keep streaming output following the latest reply after delayed WebKit scroll updates while preserving deliberate history scrolling.
- Consolidate remote connection notices and fall back to HTTP when a WebSocket connection is slow to become ready.
- Preserve independent Git subscriptions across windows and validate authenticated subscription requests consistently.
- Keep cross-machine sprint planning available while filtering tasks by project.
- Make task starts and queue ordering atomic, preserve board state during pending or failed changes, and improve review recovery.
- Keep queued messages in a recoverable waiting state when delivery is deferred, with clear progress instead of reporting an unconfirmed send as complete.

## [0.7.2]

### Voice and assistant

- Keep voice connected across navigation and bind each spoken request to the conversation it was made in.
- Start dictation while the recognizer loads, keep it warm for five minutes, and report a dropped connection instead of stopping silently.
- Keep the dictation connection alive while buffered phrases finish after you stop.
- Approve desktop actions on an assistant thread without a coding session.
- Offer a one-million token draft budget and re-check setup before saving.
- Keep follow-up activity on the original run until its children finish, and resolve bare filenames against a folder named in the same reply.
- Announce voice errors and speakers reliably to screen readers.

### macOS permissions

- Ask for Screen Recording before quick-composer screenshots and open the right Privacy & Security pane when microphone or screen access is missing.
- Declare local network, removable and network volume, Apple Events and camera usage so macOS can prompt for them.
- Sign the app and the desktop-control helper with a Developer ID and notarize them when Apple credentials are configured, so permissions survive updates.

### Security and reliability

- Refuse hidden files such as `.env` in HTML previews and stop previews from sending data to other sites.
- Reject invalid social webhook signatures instead of accepting them, and keep the Host running when an asynchronous error is not handled.
- Keep Turkish and other non-ASCII text intact in large formatter and CLI inputs, and refuse to save files that are not UTF-8 or that became symlinks.
- Retry a failed LAN gateway configuration load, use a free port when the saved one is taken, and start background services independently.
- Rate-limit MCP requests per token and report rate limiting clearly.
- Give secondary windows only the permissions they use.
- Enable the microphone on Linux and bundle the correct Host on Intel Macs.

### Interface

- Refit running terminals after renderer changes so returning from a hidden panel uses the current cell size without restarting the shell.
- Add missing translations, translate remaining English messages and keep keyboard focus in translated menus.
- Follow the light theme during startup, keep SSH jump host order and focus when reordering, and show errors when a link cannot be opened.
- Use shared icons, errors, tooltips and typography across the assistant, voice and desktop-control screens.

### Build and verification

- Run format, lint, translation, color, UI and documentation checks in CI, and require Node.js 22.12 or newer.
- Stop tracking the unused npm lockfile and a stray process file.

## [0.7.1]

### Personal assistant

- Add persistent jobs, session supervision, owner decisions, notes and memory that remain available when voice is disconnected.
- Simplify the assistant Room, conversations and settings while preserving drafts, approvals and recovery controls.
- Show colored availability indicators and recognize project display names alongside folder names.

### Voice and reliability

- Keep essential voice setup controls visible and retain advanced preferences in a compact disclosure.
- Keep following live output after returning from earlier conversation history.
- Add explicit turn-ending controls for longer requests and recover safely when audio cleanup cannot be confirmed.
- Preserve session ownership, task follow-up status and saved daily summaries across reconnects and retries.
- Keep abandoned attachment cleanup working alongside indexed assistant history while retaining active references.

### Sounds

- Replace the six interface sounds with CC0 recordings from Openverse/Freesound; credits are in CREDITS.md.

## [0.7.0]

### Reliability

- Preserve run ownership when the same desktop renews an expired lease.
- Keep shortcut recording, conflict feedback and reset actions usable in narrow Settings layouts.
- Refresh remote skill restrictions with the catalog without persisting remote policy as local preferences.

### Build and verification

- Build shared web and Host JavaScript once per release candidate, while retaining platform packaging, signatures and packaged launch/migration checks.
- Check contracts and Rust formatting before long CI jobs, and distribute browser and Host tests without dropping regression coverage.

## [0.6.94]

### Edit from here

- Add Edit from here to every message you sent: rewind the chat to before that message and get its prompt and attachments back in the composer.
- Choose Revert and keep changes to keep your files, or Revert files too to also restore the files this session changed since that message; files someone else changed meanwhile are skipped and listed.

### Sessions and workspaces

- Start new sessions, tasks, goals and automations in the current checkout by default; a worktree is now an explicit choice per session or a project setting.
- Make worktree sessions lightweight: no whole-project snapshot or provider restart on every turn, and no turn locks. Exact Git rewind remains available as an experimental setting, off by default.
- Sessions that were stuck with "A different managed turn is still active" continue normally after updating.
- Start handoffs and second opinions in the current checkout, and keep a failed first send from switching the session to a worktree.

### Model switches

- Never block a message when switching provider or model: use the model's real context window, shorten the transferred history or recap when needed, and show a notice when earlier conversation could not be transferred.

## [0.6.92]

### Sessions

- Start sessions in the current checkout even while the Host has not yet been updated for managed workspaces, when Current checkout is chosen explicitly.
- Explain that a pending Host update installs automatically once active sessions finish, offer Use current checkout in the composer, and clear the notice automatically after the Host reconnects with the new capabilities.

## [0.6.91]

### Worktree-first sessions and tasks

- Run new coding sessions, tasks, goal tasks, writing automations and steward discovery in their own managed Git worktree and branch by default; existing current-checkout sessions keep working unchanged.
- Review a session's changes and deliver them only with owner approval: SHA-bound merge into the target branch, or push and create a pull request from one dialog. Agents can commit on their own branch but cannot merge, push or publish.
- Rewind a conversation together with its worktree: files and commits made after the selected turn are restored, Undo rewind brings them back, and displaced commits stay in recoverable refs.
- Clean up finished, merged, abandoned and idle worktrees automatically after configurable periods, with quick delete, pinning, a storage budget and Windows-safe removal that detaches dependency junctions first and never deletes uncommitted or unmerged work.

### Verification and build identity

- Give each worktree its own dependency install and leased dev-server, HMR, host and debug ports, with an isolated dev host profile for parallel native runs.
- Stamp local builds with source branch, commit and dirty-state identity; `build:status` reports which source the installed app and running host contain.

### Agent guidance

- Replace the shared-checkout rules with worktree-first instructions, scope tiers that cover every surface of a named feature, verification that scales with the change, and project feature cards for the most-used areas.
- Fix cross-platform path handling for linked temp and home directories on macOS and Linux, and align RPC metrics labels with sprint and task requests.

## [0.6.90]

### Sessions and host reliability

- Improve provider and model identity validation, queued questions, handoffs and session recovery.
- Reduce host database contention and strengthen authenticated session tool relays.
- Add device image annotation and improve device controls, voice settings and remote workflows.

### Planning and interface

- Add project-scoped sprint planning, management and reports across connected hosts.
- Refine compact navigation, shared controls, split diffs and live backgrounds.
- Expand social publishing, media validation, registration review and channel management.
- Improve mobile model selection, text selection and translated interface labels.

## [0.6.78]

### Performance and reliability

- Move host persistence, Notes processing and workspace search into asynchronous workers to reduce blocking.
- Improve remote session decoding, synchronization and recovery across machines.
- Strengthen bundled host lifecycle checks and resumable local updates.

### Tasks and workspace

- Add task acceptance evidence, freshness checks, final review and cumulative execution budgets.
- Improve saved workflows and task preparation checks.
- Refine shared controls across tasks, crews, settings, social tools and file previews.
- Improve editable Notes previews, session deletion and translation controls.

## [0.6.75]

### Remote sessions and coordination

- Improve remote session discovery, transcript paging, previews and synchronization across machines.
- Strengthen shared queues, run leases, checkpoint coordination and recovery from interrupted work.
- Refine task, goal, steward and crew workflows, including shared default instructions.

### Host tools and workspace

- Expand reviewed file operations and improve host tool concurrency, caching and device discovery.
- Improve document and spreadsheet previews, including background processing for Word documents.
- Refine local voice setup, runtime discovery and settings.
- Improve translation defaults, result workflows and ambient backgrounds.
- Improve server controls, shared interface components and workspace presentation.
- Expand regression and performance coverage across native, host and desktop workflows.

## [0.6.70]

### Idle performance

- Stop the live chat background from repainting while no turn is running or the window is unfocused (thanks @gorkemduman, #272); new installs start with no live background.
- Stop decorative scenes, working indicators, tickers and per-row pulses when nothing is working or the window is hidden or unfocused.
- Hold terminal output for off-screen terminals, batch terminal runtime logs and skip status polls for unfocused windows.
- Cut idle host work: event-driven project session lists, cached desktop metadata, skipped crew, social and inbox scans, and fewer git spawns.
- Prune checkpoint refs, ignore them in the git watcher, and stop rewriting the git index while counting changes.
- Lazy-load transcript images, contain settled transcript turns, and let stale or long-unseen tabs hibernate.
- Rebuild the tray menu, dock badge and window glass only when they change.

### Host install

- Fix the macOS host service install that failed on long launchd listings and left a new runtime folder on every retry (thanks @gorkemduman, #271).
- Keep only the current and previous host runtimes after an install.
- Reuse a verified host package across failed desktop install retries and back off between retries.

### Voice and interface

- Add a local voice companion with on-device transcription and speech.
- Move shell, connections and automations controls to the shared button, type and icon scales.

## [0.6.68]

### Providers and onboarding

- Show discovered providers first and remember explicitly added providers.
- Validate custom executable paths before adding a provider, with safer cancellation and clearer inline feedback.
- Refine provider account actions, onboarding layout and terminal profile controls.

### Workspace reliability

- Close unused remote chat tabs only when they have no host binding, pending work or unsent draft.
- Keep never-sent remote shells out of recovery history while preserving later recovery eligibility.
- Expand onboarding, provider settings and remote workspace regression coverage.

## [0.6.67]

### Providers and onboarding

- Check Claude and Codex sign-in through the provider's own status command and show it in onboarding and provider settings.
- Refine the onboarding agent step and terminal profile discovery.

### Connections

- Improve Termius import, including reading its local data store.

## [0.6.66]

### Workspace performance

- Hibernate tabs that stay hidden for ten minutes, releasing their panes while keeping the tab, its order and unsent drafts; busy, waiting, editor and terminal tabs stay mounted.
- Close never-used new chats of other projects on launch and when switching projects, keeping any chat with typed text, attachments or activity.

## [0.6.65]

### Host tools and session workflows

- Expand conversation tools for projects, files, browsers, servers, tasks, goals and crews, with bundled application guidance.
- Improve contextual handoffs, second opinions, note context and session recovery.
- Strengthen reviewed desktop actions, Inbox integration and host access controls.
- Refine provider discovery and process handling, and remove the legacy Gemini CLI integration.

### Workspace and connections

- Improve SSH terminals, server workflows, project navigation and crew controls.
- Refine shared controls, transcript presentation, usage analytics and translations.
- Expand regression coverage across host tools, native bridges and workspace interactions.

## [0.6.64]

### Terminal and connection workflows

- Improve SSH environment detection, shell integration and remote terminal behavior.
- Refine terminal tools, remote suggestions and the Servers terminal workspace.

### Workspace and session reliability

- Improve checkpoint recovery, session synchronization and transcript rendering.
- Refine crew controls, project quick actions and source-control review panels.
- Improve window controls, session navigation, shared settings and translations.
- Expand regression coverage for the updated native, host and desktop workflows.

## [0.6.61]

### Providers

- Stop background model discovery from launching the legacy Gemini CLI, which could repeatedly open a browser sign-in on Windows, macOS and Linux. Hosts without Gemini sessions no longer probe it; individual Google accounts continue to use Antigravity CLI.
- Orchestration and provider settings no longer start Gemini CLI automatically; its models load when the model list is opened.

### Host and connections

- Run host services from a stable Node engine path so firewall identity survives host updates, with safe replacement and rollback.
- Share project colors, icons and logos with mobile and remote clients after privacy filtering.
- Improve the local update installer's engine handling and regression coverage.

## [0.6.60]

### Session and host reliability

- Improve shared queues, message delivery recovery, session renaming and remote session adoption.
- Strengthen checkpoint leases, configuration conflict handling and background task coordination.
- Improve provider cancellation, skill-policy handling and automation recovery.

### Workspace, connections and content

- Refine server management, SSH forwarding, terminal tools and connection status feedback.
- Improve project navigation, editor save handling, transcript selection and search.
- Strengthen note image handling, file access safeguards and project logo processing.
- Improve crew controls, Inbox notifications, shared preferences and translations.
- Include expanded regression coverage and updated CI documentation.

## [0.6.56]

### Connections and workspace reliability

- Improve remote session discovery, reconnection, adopted-session recovery and shared request queues.
- Show connection recovery progress and feature-specific errors in Servers and remote sessions.
- Improve editor save handling, remote file operations and SFTP transfer recovery.

### Source control

- Improve Git mutation ordering and selected-file staging, including index-state refresh and optimistic updates.
- Keep source-control panels synchronized after focus changes and file operations.

### Skills and providers

- Add per-provider skill policy controls and preferences with consistent provider capability reporting.
- Improve skill discovery, CLI command catalogs and model catalog caching.

### Editor and terminal

- Add workspace editor preferences and improve terminal suggestions, restoration and workspace tab behavior.

### Termius migration

- Import local Termius desktop servers from the Servers actions menu with searchable previews and bulk selection.
- Preserve names, addresses, users, ports, groups and tags, and skip connections already present in the inventory.
- Optionally migrate linked SSH private keys into protected local files without exposing their contents to the interface or logs.
- Show unsupported routing settings for review. Saved passwords, port forwards and snippets are not imported.

## [0.6.51]

### Editor tabs

- Add context-menu actions to close tabs to the left or right of the selected editor tab.
- Keep close and close-others actions together, disable unavailable directions, and preserve unsaved-file and terminal confirmations.

### Editor readability

- Add indentation and bracket guides, comment annotations, color swatches and inline diagnostics to code and conflict editors.
- Improve CSS variable completion and tag matching, with expanded editor selection coverage.

## [0.6.50]

### Crews

- Add reusable crews with coordinator, specialist and reviewer conversations, host-managed assignments and independent review.
- Configure member models, capabilities, budgets and project scopes, and inspect requests and assignment state from Sessions and Tasks.

### Connections and synchronization

- Improve desktop connection state, remote change refresh and automatic recovery controls.
- Reduce large synchronization outbox processing overhead and avoid redundant persistence for unchanged pull results.

### Workspace

- Refine workspace actions, terminal controls, project navigation and shared expanding action groups.
- Improve working-session indicators, approval notices and Star Wars crew animation.

## [0.6.46]

### Remote communication and recovery

- Retry failed conversation content reads automatically even when the host reports no new revision, preserving unsent drafts.
- Keep the content error visible while an automatic retry is waiting to run.
- Wake the shared session and task notification channel when the connection returns, the network comes online or the app regains focus.
- Refresh connected machines and library synchronization on app wake, coalescing overlapping discovery requests.
- Clear library sync backoff after verified host recovery while preserving request spacing and independent failure backoff for other machines.

## [0.6.43]

### Source control

- Stage, unstage and discard selected files in batches, preserving unrelated staged work and literal filenames.
- Serialize Git mutations across repository aliases and linked worktrees, with bounded lock retries and deadlines for local and remote operations.
- Preserve external Git locks and report failed conflict and safety checks instead of treating them as empty results.
- Correct rename unstaging and conflict inspection for filenames containing wildcard characters.

### Conversation queues

- Show loading, acceptance and actionable errors for Resume, Send next and Steer, and prevent duplicate queue actions.
- Resume paused queues during running turns and send restored messages through the normal acceptance path.
- Recover synchronization errors on the first retry and retain queued messages until the host acknowledges delivery.
- Keep Stop authoritative while Resume or Steer is preparing, and preserve rejected messages for recovery.

## [0.6.40]

### Terminals and workspace

- Add local command and history suggestions with inline ghost text and bounded native completion discovery.
- Refine server terminal sessions, terminal layouts and keyboard interactions.
- Extend native tool-window routing and improve workspace navigation and window controls.

### Editing and appearance

- Improve notes navigation and layouts, editor search controls and Windows replace shortcuts.
- Keep code highlighting aligned with the selected theme across editors and conversation code blocks.
- Refine shared controls, appearance previews and surface motion across the application.

## [0.6.39]

### Source control

- Clarify merge, rebase, cherry-pick and revert conflicts with branch and commit details.
- Accept either side across a file in one undoable action while preserving manual edits.
- Simplify conflict actions and layout controls, including narrow layouts and Turkish labels.
- Refresh local changes when returning to or interacting with the Git panel without discarding pending optimistic changes.

## [0.6.38]

### SSH identities

- Choose private SSH key files directly with Finder or File Explorer in server, group and jump-host settings.
- Search discovered keys by name or full path, distinguish matching filenames and inspect public key details.
- Refresh available keys without losing edits, return to SSH defaults, and recover from file-picker errors with manual path entry.

## [0.6.37]

### Servers and SSH

- Refresh the server workspace layout and consolidate SSH settings, identity selection and config imports.
- Refine server activity, files, forwards, snippets, organization and runbook controls.
- Improve narrow layouts and retain server workspace state across navigation.

### Terminal tools

- Show local command suggestions at the terminal cursor using the current visible shell prompt.
- Insert command completions without executing them or storing input history.
- Refine remote suggestions, search controls and keyboard interactions.

## [0.6.36]

### Reliability and workspace

- Preserve attachment ownership across remote reconnects, closed windows and host recovery.
- Protect unsaved editor changes during file and window close; bound PDF rendering memory.
- Improve SSH identity handling, server tools, forwards and remote session recovery.
- Stabilize Windows host diagnostics and service shutdown, provider limits and response timers.
- Refine terminal search, task previews, social interactions and shared inline editing.

### Release builds

- Prepare shared optimized Rust dependency caches on the default branch so release tags can reuse them.
- Verify Windows host diagnostics and upgrade recovery before building release packages.

## [0.6.35]

### Reliability and recovery

- Preserve queued messages, attachment readers, drafts and partial provider responses across limits, cancellation and recovery.
- Correct remote file identity, content search, Git history, submodule discovery and filesystem collision handling.
- Keep automation schedules and usage totals correct through daylight-saving transitions, including half-hour changes.
- Report PDF page failures with page-specific retry and keep nested Agent App sessions addressable.
- Bound runtime diagnostic capture without enumerating arbitrary objects; identify omitted fields and support explicit field/value arrays.

### Workspace and shared controls

- Open workspace tools in the current window and keep a single set of window controls in detached workspaces.
- Improve keyboard navigation, focus handling, responsive recovery actions and large message queues.
- Respect date picker bounds and preserve literal Markdown code during attachment edits.
- Include accumulated host, provider, workspace, settings and shared UI fixes with expanded regression coverage.
- Include SSH connection, reviewed execution, proxy, runbook and file-transfer improvements.

## [0.6.25]

### Workspace, sessions and automation

- Improve workspace navigation, keyboard shortcuts, session status and update handling.
- Refine composer controls, attachment previews, transcript search and terminal tools.
- Expand automation setup, workspace activity and task session previews.

### Shared controls and social workflows

- Improve question forms, recovery surfaces, loading indicators and theme transitions.
- Refine social setup, filtering, campaigns, publishing plans and inbox layouts.
- Refresh translations, contributor issue forms and regression coverage.

## [0.6.21]

### Response speed indicator

- Fill the speed bolt in four bands based on the last completed response's average TPS, independently of context usage.
- Keep the bolt outlined when speed is zero or unavailable, and explain the speed scale in the context details.
- Preserve compact actions, keyboard access, both themes and reduced-motion behavior, with expanded regression coverage.

## [0.6.20]

### Reliability and data preservation

- Preserve unsaved note drafts through failed saves and reconcile external note updates without silently overwriting local edits.
- Drain in-flight composer draft writes and retain failed writes for retry.
- Preserve repeated provider stream deltas and restored remote queue holds; enforce queue limits when editing messages.
- Keep active automation runs and daily limits reliable beyond displayed history, and retain input-needed state when overlap is skipped.
- Preserve concurrent remote saves and Unix file permissions; enforce busy-project guards for stash operations.
- Correct remote search, recursive filters, untracked-file coverage, path containment, worktree locks and Git diff accounting.
- Keep overnight frequency campaigns on schedule and reject frequencies that exceed minute-level scheduling capacity.

### Workspace and shared controls

- Refresh inline editors after cancellation and preserve drafts during IME composition.
- Run file-preview regular expressions outside the UI thread with bounded execution and cancellation.
- Restore native radio-group and disclosure keyboard traversal in modals; cancel slider gestures when disabled.
- Centralize image-preview action layout and review shared UI ownership boundaries.
- Include accumulated settings, usage, connection, workspace, transcript and host-tool improvements with expanded regression coverage.

## [0.6.13]

### Recovery controls and synchronization

- Keep the recovered-session control compact beside search.
- Omit deleted worktree paths from remote file pickers.
- Avoid shared queue conflicts caused by JSON key ordering.

## [0.6.12]

### Workspace rail and recovery controls

- Place recovered-session access beside search and working sessions below workspace tools.
- Distribute workspace tool actions across the available rail width.
- Keep recovery controls compact and readable in narrow layouts.
- Update maintainer attribution and rail regression coverage.

## [0.6.11]

### Session previews and workspace navigation

- Reuse session preview tabs while preserving drafts, active work and intentional layouts.
- Refine recent sessions, pinned-session limits and workspace navigation.
- Improve title bar actions and update notifications.
- Improve transcript layouts, local media previews and diff presentation.
- Refresh translations and expand browser regression coverage.

## [0.6.1]

### Search, notes and workspace controls

- Improve global search navigation, result previews and keyboard shortcuts.
- Keep note editor toolbars visible and improve split-view scrolling.
- Refine workspace tool navigation, sidebar renaming and activity controls.
- Improve attachment links, image previews and shared control behavior.
- Keep preview dialogs centered within the viewport across browser engines.
- Polish appearance settings, translations and browser regression coverage.

## [0.6.0]

### Desktop controls and workspace

- Unify workspace, settings and tool panels around shared Arc controls.
- Expand accessible menus, search, selections and form controls with consistent interaction states.
- Refine session composition, conversation clearing and transcript recovery.
- Improve host session storage, remote projects and workspace feedback.
- Expand UI boundary checks and browser coverage for the shared design system.
- Render project-local Markdown images safely and preserve native text context menus.
- Improve provider model discovery, deleted-worktree recovery and literal Git file paths.

## [0.5.95]

### Workspace and session tools

- Add usage budgets, a guide hub and subagent relay controls.
- Improve remote session synchronization, change notifications and repository selection.
- Refine shared controls, search, notes and Inbox views.
- Refresh automatic update checks without cached responses.

## [0.5.90]

### Host tools and workspace

- Add HTTP transport and external access controls for MCP tools.
- Add host-managed terminals and performance measurement tools.
- Improve session rendering, editor behavior and host recovery.
- Refine device and host tool panels, appearance settings and live backgrounds.

## [0.5.82]

### Source control

- Show nested submodule changes in source control.
- Improve GitHub review access and remote Inbox routing.
- Refine local host recovery notices and shared search controls.

## [0.5.81]

### Workspace controls and diffs

- Reuse shared Arc controls for branch creation and Markdown view actions.
- Synchronize diff view zoom and keep editor find controls visible.
- Improve split diff row alignment and visible content calculations.

## [0.5.80]

### Workspace and performance

- Improve workspace navigation, file opening and drag-and-drop handling.
- Refine conversation rendering, translations and session persistence.
- Expand shared query caching and optimize rendering and syntax highlighting.
- Improve task handoff, usage reporting, fullscreen controls and settings.
- Consolidate the current source into a single initial commit.

## [0.5.78]

### Conversations and workspace

- Add animated conversation backgrounds with configurable appearance settings.
- Improve merge conflict layout and result editing actions.
- Preserve remote conversation state when adopting and synchronizing sessions.
- Refine sidebar renaming, session filters and translated interface labels.

## [0.5.77]

### Conversations and workspace

- Add conversation rewind with native and replay-based provider strategies.
- Isolate provider environments by account and improve account authentication.
- Refine workspace layout, session ordering, project groups and checkout controls.
- Prioritize sidebar sessions by status and animate their position changes.
- Preserve editor focus when navigating changed files and refreshing change lists.
- Improve merge conflict resolution, bounded task output access and local updates.

## [0.5.72]

### Tasks and workspace

- Preserve task artifacts and safely clean up delivered worktrees.
- Add editable goal settings and workspace window routing.
- Refine checkout controls and provider account authentication.

## [0.5.71]

### Workspace and integrations

- Expand social programs with scheduling, image support and publishing controls.
- Add translation actions for conversation, composer and terminal selections.
- Refine shared controls, settings, onboarding and editor search interactions.
- Improve provider recovery, workspace checkpoints and session synchronization.

## [0.5.70]

### Devices and workspace

- Add staged Expo device previews, device controls and reconnect-safe remote support.
- Expand Arc controls across the application and unify shared theme colors.
- Refine device panels, host tools and responsive workspace interactions.

## [0.5.69]

### Workspace and chat

- Add session-owned workspace checkpoints for tracking and restoring conversation changes.
- Run tasks and goals directly in the selected checkout with explicit workspace controls.
- Refine Arc form controls, settings, task history and source-control interactions.
- Improve image zoom, trackpad gestures and animated workspace ordering.
- Separate AI questions from accepted user answers and preserve their attribution in saved conversations.

### Fixes

- Wait for steward turn and checkpoint cleanup before removing its checkout.

## [0.5.68]

### Workspace and chat

- Inspect saved tool output and code changes, preview chat documents and media, and open connected files and development servers through their owning host.
- Navigate application screens and place Conversation Tools through the session-scoped application API.
- Browse usage for each provider account without changing the account selected for the conversation.
- Runtime logs start reading when opened and keep capture controls, source filters and severity filters beside the stream.
- Expand Star Wars character performances and keep the crew on a readable crescent as helpers join.
- Improve editor navigation and formatting, Notes dialogs, workspace tabs and conversation hints.

### Fixes

- Preserve restored tool details and structured Codex results, and align remote file command discovery with the host.
- Canonicalize temporary transfer-test paths on macOS and Windows and allow the exhaustive motion test enough time on shared CI runners.

## [0.5.67]

### Workspace and chat

- Inspect saved tool output and code changes, and preview chat documents, tables, audio and video.
- Browse connected folders through temporary read-only access, open bounded local file copies, and access remote development servers through the paired host.
- Navigate application screens and place Conversation Tools through the session-scoped application API.
- Improve editor navigation, selection and formatting, Notes dialogs, workspace tabs and conversation hints.

### Fixes

- Preserve restored tool details and structured Codex results, and update transcript tests for compact successful calls.

## [0.5.66]

### Fixes

- Tests updated for session recovery, notification project names, the compact project rail and Codex reconnect status; all CI checks pass again.
- Connection handling refinements.

## [0.5.65]

### Workspace

- Choose a crew theme for the agent crew shown in new tasks and behind conversations; each character fills with color as its context fills.
- Diagnostics keep a sample history.
- Session recovery, the project rail, tasks, automations and conversation tools have further refinements.

## [0.5.64]

### Fixes

- The Windows host service no longer stays stuck after the host exits, so host updates and automatic restarts complete reliably.
- Session recovery and the project rail have layout and interaction refinements.

## [0.5.63]

### Host tools

- Connect devices to a conversation: connected Android and iOS devices are detected automatically, and their screens can be viewed and controlled.
- Capture website logs with active website monitors, and keep browser control clear about who holds it.
- Add an HTML file to a conversation as an interactive preview, or ask the agent to create a chart, diagram or prototype.
- Diagnostics show how much memory and CPU the host uses, and automatic refresh pauses after repeated failures.

### Sessions

- Session filters and hints in the session list.

## [0.5.62]

### Sessions

- Recover previous sessions from one list that shows which need attention and hides completed or idle ones; opening a session does not restart its work.
- Filter sessions and create a new branch from a chosen starting point.
- Provider reconnects show a temporary "Retrying" status and notification instead of a failure, and stay out of the transcript.

## [0.5.61]

### Tools and logs

- Open runtime logs as a separate panel or in a new window, and open all workspace tools together in one window.
- Monitor browser logs for a project source, port or URL, and watch every source in a project or computer at once.
- Choose where tool panels are placed in the layout.

### Notes

- Filter notes by project or tag, group and sort them, and see word counts.

## [0.5.60]

### Jira and projects

- Work with a Jira board inside bycoda: Kanban and backlog/sprint views, drag cards to change status, sprint or rank, and move issues from the keyboard.
- Workspace Git shows every repository in a multi-repository workspace with its changes.

### Workspace

- Maximize a panel and restore the panel layout.
- Window controls follow full-screen and focus changes.
- Recent approval requests are kept in a notification history on this device.
- More message-box tips on writing clear requests and reviewing results.
- External tunnels share a local development server or host access through ngrok or cloudflared.

## [0.5.59]

### Tasks and automation

- Run tasks continuously until they are complete, with planner recovery, dependency-aware queues and a choice of machine.
- Task cards show approvals, external verification and blocked work more clearly, and open their worker or review session in the normal transcript pane.
- Automations wait for a running operation to finish before they can be deleted.

### Host tools

- Browse a website on the project's host, take control for a limited time and interact with its screenshot.
- Check the host's memory and CPU usage on demand.
- View and control Android emulators and iOS simulators on the host after setup.

### Social

- Manage social accounts, drafts and campaigns from one workspace, with clearer host authorization and per-platform limits.

### Workspace

- Notes and the attention inbox are available to clients connected to a host.
- Prompt templates warn before overwriting changes made in another window.
- The message box shows rotating tips on writing requests, follow-ups and the message queue.
- Shell output handling and task persistence are more robust.

## [0.5.58]

### Providers

- Connect existing CLI sign-ins as terminal profiles: standard and named home profiles are found automatically, and another folder can be chosen.

### Conversations and queue

- Follow-up messages show whether they were delivered, are still being delivered, or may already have arrived, and wait for the active turn before retrying.
- Sending is held when the saved queue cannot be read, instead of dropping queued messages.
- A stopped turn no longer finalizes the turn that replaced it, locally or on a remote machine.

### Social

- Work with X through a browser session on the host.

### Development

- The dev server prepares lazily loaded dependencies up front, so the first start no longer reloads mid-request.

## [0.5.57]

### Projects

- Select several projects in the sidebar with Ctrl/Cmd-click or Shift-click, then group or delete them together. Working projects are skipped, and project folders on disk are kept.

## [0.5.56]

First public release.

### Workspace and terminal

- Open project terminals in a dedicated dock and keep workspace, worktree and branch controls close to the composer.
- Preview HTML files inside the app while working on a project.
- Support typed MCP input forms and keep editor state across sessions.

### Connections and source control

- Add and edit remote machines from Connections, including an alternate SSH address.
- Browse Git history and manage working-tree changes, branches and worktrees from the project workspace.
- Show CI checks, job details and repair for GitHub, GitLab and Azure DevOps pull requests.
- Refresh Git status when repository metadata changes and avoid waits in non-Git folders.
- Work with Git from a full-screen workspace: branch list, commit inspector, blame view, and
  create, rename, merge, rebase or delete branches locally and on the remote.
- Resolve merge conflicts in the app with current, incoming or combined choices, then save and stage.

### Projects and permissions

- Grant and revoke folder access explicitly; upgrading a read-only folder asks first.
- Keep hidden remote projects in the inbox scope.

### Interface

- Monochrome bycoda identity, project icons and appearance options.
- Organized Settings with provider account recovery.
- Access setup again from Settings to connect computers, configure agents and choose projects.
- Read this version's bundled release notes from **What's new**, even when automatic updates are disabled.
- See working, waiting and recent sessions in the system tray menu and open them from there.

### Updates and reliability

- Notify about new versions published on GitHub and install signed updates from the app.
- Settle agent sessions cleanly on cancellation and process exit, and queue model changes during running remote turns.

### Social media

- Connect X, Instagram, Facebook, LinkedIn and YouTube accounts to a host, with credentials kept in an OS-protected vault.
- Plan campaigns, drafts and replies per project with explicit approval, and give agent sessions scoped social tools.

### Files and hosts

- Open the closest existing folder when a linked file or folder is missing, and keep file action errors visible.
- Use the host running on this computer for host tools, and support projects below linked folders on every platform.

### Hosts

- Ship this computer's host inside the Windows and macOS installers; the app installs it and keeps it updated with the app, waiting while sessions run.
- Publish host packages with each release so SSH setup and **Update Host** work on every supported machine.

### Remote machines

- Show sessions started in the desktop app on a machine to other computers that open its projects.
- Recover library sync after a machine's host is reinstalled, and reconnect to a host that moved to another port.
- Replace a reinstalled machine's connection when it is added again instead of keeping a dead duplicate.
- Hide a reinstalled host's stale copies of projects that its current host already lists.
