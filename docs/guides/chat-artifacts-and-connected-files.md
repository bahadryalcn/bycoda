# Inspect chat output and connected-machine files

The session composer lets the chat background show through its theme fill. Reduced transparency
and forced colors use a solid fill.

When the AI asks a question, it appears as the last item of the chat, in the chat's own column and
scroll, so there is no second scroll above the composer. The composer below stays usable. If you
have scrolled up, the chat does not move; the **Jump to latest** button reads **Go to question**
while the question is out of view and still waits for your answer. A question taller than the window
opens at its first line, and typing in it never shifts it.

Markdown formatting appears in the chat composer as you type, including drafts with inline
attachments and links. Move the caret onto a Markdown marker to see and edit it. **Clear text**
empties the text field and keeps attached files and quotes. Use the editor's Undo shortcut to
restore the text. Long drafts grow
up to 224 px before scrolling inside the writing area. Sent messages
display Markdown. Click a long message to read it in the chat, or use **Expand** to open it in a
dialog with the same formatting. **Copy message** and **Save as note** use the original Markdown.

Click an inline code chip in the transcript to copy its value. In tables,
you can also use the copy icon to the right of the value. A tooltip confirms the clipboard write.
If the write fails, click again to retry. A complete HTTP,
HTTPS, or `mailto:` address written as inline code opens like a Markdown link. Right-click it
and choose **Copy link** to copy the address. File references have path-copy actions in their
context menu.

In a live reply, text inside a code fence is immediately available to select and copy.
Syntax colors appear as the fence closes or the reply finishes.

When Codex generates an inline image, a placeholder reserves its space in the conversation.
The finished image opens in the same frame. Select it for a full-screen preview, or use Save
beside the image details. A failed or stopped generation shows its status in place.
Press **Esc** to close the full-screen image preview and return to the conversation.

A single sent image keeps its own shape. Two or more form one group of at most six tiles;
**+N** on the last tile stands for the rest. Select any tile to open the viewer and use the
arrow keys to step through every image of the message. Four or more sent files are one list
that shows its first three rows until you choose to show more.
Consecutive generated images use up to three previews per row. Narrow panes wrap sooner. Local image paths written as inline code in an assistant reply
show a preview when the file can be read.
On desktop, supported images in a connected conversation can also load inline and open in the
image viewer. For paths outside a project, the owning Host must find the full absolute file
path in that conversation before it serves the image. The desktop uses a temporary,
single-file preview URL with current Hosts. It can still load the image from older Hosts.
For images, video and audio listed by filename, the preview can use a folder named
elsewhere in the same reply. After an image loads, select it to open the file.
The file link appears while the image loads and if the preview fails. Missing files
in assistant replies appear with their names crossed out. Media links use a teal tint
by default, shaded for the active theme.

Drafts with a very long unbroken line use the native text field so the caret stays visible
while typing. The draft keeps its text and attachment references.
**Copy message** includes file and image attachments, including those loaded from a connected machine or reopened from a saved conversation.
If an attachment cannot be read, copying fails with its file name in **Details** and keeps the previous clipboard contents.
If copying fails, press **Copy message** again to retry or open **Details** for the reason.
Pasting into a Bycoda draft restores the text, files and inline attachment references in place, including in Quick Composer and the queue editor.
Pasted standalone links and attachment chips leave a space for the next edit.
Undo and Redo move attachment paste and cut edits together with their draft text.
Plain-text copies include named attachment references. Bycoda keeps the copied bytes in
the current app profile so pasting a reference back from a text editor can restore the
attachment. If the copied record is unavailable, the reference stays in the draft as text.
Drop files anywhere in a desktop chat to attach them to its draft. In split view, drop over the conversation you want. Dropping outside the chat keeps the destination's own behavior.
Each draft holds up to 20 attachments. When a selection exceeds the remaining space, the composer attaches the files that fit and reports the limit.
Copied folders appear as paths at their original inline position or after the message if they had no inline reference.
You can also copy or cut a selection containing attachment references in the chat composer.
Undoing a cut restores the text and its attachments. Other apps can paste the plain message text.

Markdown replies and document previews up to 131,072 characters parse without a background worker. Longer content, including 1 MiB documents, parses in a background worker. Documents with many blocks fill in progressively while the rendering indicator remains visible; completed blocks stay selectable. If parsing fails, the complete source text remains visible with a warning. Closing the failed preview allows a fresh worker attempt when another preview opens.

When Host delegation is unavailable for a turn, the conversation notice uses your app language. Automatic without an effort ceiling permits built-in subagents; otherwise subagents remain limited to your selected models and effort ceiling. Model-facing fallback guidance stays in English.

Tool rows keep the conversation compact. A group of steps stays folded under its header, also while it runs. The header names the step that runs now, such as **Running pnpm test** or **Reading App.tsx**, and says what was done once the group is finished; select it to see the steps. A step that waits for your approval opens its group. Long command lines end in an ellipsis. Select the command row or its output chevron to inspect the saved command and result. Use **Changes** beside an edit to inspect its saved code or patch. Expanded text can be selected and copied. A failed command opens its output by itself; close it to hide it again. Edit rows show the number of added and removed lines. In the command inspector, an edit's diff switches between **Unified** and **Split**; Split needs a wide enough inspector and diffs of up to 1,200 lines. A failed call shows its error before any earlier output. The summary skips terminal control codes so startup sequences do not hide the error text.

Command and tool output starts collapsed. Failed rows show a failure icon and can be expanded to inspect the error. Approval prompts stay visible while they need a decision.

Command details and Copy preserve retained output indentation, blank output and final line breaks. A log containing the failure message remains available alongside the error. Chat messages arrive whole up to 1 MB. Large tool and command outputs keep a compact summary until you expand the row or open Command details, which loads the full output automatically. Any message the Host had to send in part loads by itself when it comes into view (newest first), while blocks over 1 MB wait for **Load full output**. If loading full output from a connected machine fails, its summary stays visible and **Retry** requests the same content again. It loads while the conversation keeps running, unless that output itself has changed.

Repeated Stop clicks share one pending request per target. After its unconfirmed timeout, another attempt is allowed; an older attempt's late error cannot change the newer attempt's feedback. A Stop acknowledgement alone does not confirm that the command ended.

Subagent rows in the transcript show status, elapsed time and step counts beside the name. Running and completed runs use a working mark or checkmark with progress. Runs that need input, fail, stop or are interrupted also show a text status. The status remains available to screen readers. Failed-step counts appear in red, independently of the run's outcome.

One subagent keeps its own row. Two or more share a summary that counts completed runs.
Runs waiting for input, failures and interruptions stay visible below the closed summary.
Select the summary to see every run. Groups of two, three, four or six use cards when
space permits. Other groups use aligned rows. Select a run's title to inspect its work.
In an expanded work history, the steps scroll together in one area.

In wide chat panes, use the composer toolbar to change Access or Mode. In narrow panes,
both controls move to the bottom of the model panel's **Settings** tab so the toolbar stays
on one row. Click the active mode icon in the composer to turn that mode off.

In narrow chat panes, Queue and Steer take priority while you have a draft. Use your Stop
shortcut to interrupt the turn while keeping the draft. Stop is visible again when the draft is empty.

When this computer's Host is running the conversation, Stop stays pending until
the Host reports that the targeted turn ended or the confirmation wait expires.
If the outcome is still uncertain, a notification lets you know you can try again.
This holds for conversations on another computer and at every early step: while the message is
still being sent, the session is being created or the provider is starting. The Stop button
itself shows "Stopping…" in place; no separate loading line appears beside the composer. Pressing
Stop again, or a Stop that reaches the Host after the turn already ended or after a newer turn
began, is not an error and never stops the newer turn. A Stop that really fails shows a notice and
the button returns, so you can try again.
After you press Stop, the conversation shows **Stopped by you**. When the session can resume,
the empty message box offers **Resume** in place of **Send**. Click the play button or press Enter
in the empty box to continue. Add a message or attachment to bring back **Send**.
The sidebar displays **Stopped** for owner stops and **Limit reached** for
credit or quota warnings.

## Composer mentions

Type `@` for connected trackers, crews, notes, members, folders and files.
Choose Jira or GitHub to search that tracker. Type `@notes:` to search and
reference a note, or `@crews:` to find a crew or member. Sending a crew or
member mention delegates work through the existing project permissions.
The agent receives the text of up to 10 mentioned notes, 64,000 characters in
all, and the project path of a mentioned file. A longer note is cut, and the
agent is told. It also gets the title, state, link and description of up to 5
mentioned work items, as far as the service gives them. They are read when the
message goes out, so a queued message gets their state at that time, and your
saved message stays as you typed it. A description is cut after 4,000
characters. GitHub, GitLab and Azure DevOps items must be in the project's own
repository. bycoda waits at most about 4 seconds for the details. If they are
missing, the agent gets the name, and the link if bycoda already knows it. For
GitLab, Azure DevOps, Jira and Linear, the app must be open on the computer
that runs the chat. Hidden Jira projects stay hidden. The agent reads saved
servers itself. If a note, file or server no longer exists, the agent is told
to tell you. The menu lists your notes and saved servers only in chats that run
on this computer. If a crew or member cannot take the work, the message still goes out
and the agent tells you why. References work the same in new, queued and
steered messages, but only in messages you write. The agent does not act on references
in another agent's message, a quote or a note. A provider's own command, such as
`/review`, goes out exactly as you type it.

Type `/` for bycoda's commands. `/subagents`, `/epic` and `/crew:<name>` change
what the agent is asked to do. `/task` saves your request as a to-do task,
and `/automation` opens a proposal for you to review. These two start no turn,
so you can use them while the agent works, and an attached note or inbox item
stays in the composer. If a task can't be created, your text returns to the
composer. If you have typed something new, or the chat is closed, your text stays
with the chat as an unsent message with the reason and **Try again**. If the
connection drops before the result arrives, send the
same text again within 24 hours. If the first try had created the task, bycoda
says so and offers **Open** and **Create new task**. If that task was deleted, or
bycoda can no longer check, it creates nothing until you choose **Create new task**.
The same applies if you moved the empty chat to another project or computer. If you
send the same text from two windows at the same time, bycoda creates one task.

A `/task` in a queued message or sent from mobile creates a to-do task without
starting a turn. If you press **Stop** after the task was created, the task stays.
Send `/automation` from the desktop composer; a queued message with it pauses the
queue and shows the reason.

If bycoda's command has the same name as a provider's own command, bycoda's
command runs. To run the provider's, put its id first, for example
`/claude:task`. The queued message editor leaves out `/automation`, because you
review its proposal in the desktop composer.

Complete references are highlighted in the draft and sent message. You can
still edit or copy the reference text.
Backspace after a reference or Delete before it removes the whole reference.

## Pasted text

When you paste 8,000 or more characters into a desktop chat that supports attachments, Bycoda prepares a UTF-8 file and shows a **Pasted text** card in the draft. Open the card to read the text, remove it from the draft, or use **Download** on the sent card to save a copy. If the file can't be saved, the text stays in the message and a notice says why.

Text with images stays in the message box. Bycoda places images at their original positions using clipboard bytes or references saved in the current Bycoda profile. If an image cannot be attached, the draft keeps its original Bycoda reference or shows **Image not attached** with the image name. A notice reports the missing attachments. Bycoda never opens links or file paths from pasted text. Image links inside code stay as text. Text without images becomes a file above the message limit when files can be attached. In a free-text answer to a question, the text always stays in the answer, and each attached image's place shows its file name.

## Image attachments

Recognized skills, attached images and files, quotes, file references and MCP
references show compact inline tokens with leading type icons while composing.
Tracker references retain their Jira, GitHub, GitLab or other provider mark.
Web links are compact in the inline chat editor. Quick Composer and other native
text fields highlight the full URL so following text stays aligned with the caret.
These decorations preserve the original draft text, selection and copied references.
Sent skills retain their skill icon alongside attachment and tracker identities.

Draft attachment tokens show a type icon and ordinal, with the original `[imageN]`
or `[fileN]` text preserved for copying and sending.

Backspace immediately after a recognized skill, image or file token removes the
whole reference. Delete immediately before it does the same. Removing the last
reference to an attachment also removes its card and renumbers remaining references. Selected
text and text inside code keep ordinary text editing.

Image attachments show small previews in the conversation, including saved images
from earlier messages. Previews load as their cards approach the visible area.
Click a preview to open it full screen; Escape returns to the conversation.
If loading fails, click the image icon to retry. Missing files stay marked as missing.
If the full-screen image fails, **Retry** reloads it from its owning Host or saved
file instead of reusing an expired temporary preview URL.

Pasted images are saved before they are accepted as attachments, so their file
reference survives closing and reopening the app. Synced conversation history
can reopen an image by its attachment ID when the Host still has the file. If
the file is gone, attach the original image again.

## Visual explanations

The assistant can include a diagram, comparison or interactive example directly
in its reply when it helps explain the answer. Each visual has a short subject
title and one compact toolbar. The icons show the original **Source**, **Reload
preview**, **Open in panel** and **Expand**; hover or focus an icon for its label.
The side panel can be resized while you continue using the conversation. Close
it or press Escape to return to the inline view. Switching to source and back
keeps the current preview running; reloading starts the example again.

Visuals reopen with the conversation on desktop, including conversations on a
connected Host that supports visual reads. They cannot access your files, the
network or application actions. A visual is an explanation or prototype, not an
implemented change to your project. Unsupported clients retain the source result.

## Quote and translate selected text

Use **Reply to this answer** beside **Copy response** to reference the final answer in your draft.
The reference goes at the end of the draft and keeps any text you highlighted there.
For long answers the reference quotes the opening passage, up to 4,000 characters.
To respond to a specific passage, select it and choose **Add citation**.
Repeating a citation with the same source, passage and comment reuses the existing reference.
**More actions** holds the available note, branch, handoff, second opinion and turn metrics options.

Select text in a message to open actions beside the selection. The menu uses frosted glass when blur is available. **Copy** copies the excerpt. **Reprompt** is available only for your own messages; translation remains available on replies too.

Copy and Add citation show their names. Reprompt, Translate and Add to notes are icon buttons; hold the pointer over one to read its name. A translate button shows its target language as EN or 中. Selection actions stay on one row. In a narrow window, scroll the action row horizontally or use its arrow keys to reach the remaining actions.

Use **Add citation** to attach the excerpt to your next message, with an optional comment. The reference appears above the writing area, and a `[quote1]` token is placed at your cursor so you can refer to it inside a sentence, the way `[image1]` refers to an attached image. Further citations become `[quote2]`, `[quote3]` and so on; removing a reference removes its token and renumbers the rest. In the sent message the token shows as a pill that highlights the quoted source. Reference labels show the first six words, with an ellipsis for longer text; unusually long words are also shortened. The full quote remains available in its tooltip and details. You can edit its comment, copy the excerpt, or remove the reference. Draft recovery keeps the quote and comment together. Sending includes the literal excerpt, your comment, and the source message identity as read-only context.

Hover or focus a reference to briefly highlight its exact source without scrolling. Click it to return to the source in the current conversation. If the source has changed or is unavailable, the saved quote remains readable; an equal phrase in another message is never substituted. The information control on a sent reference shows its full excerpt and comment.

Translation previews keep model selection, cancellation and retry. After applying a translation, the **Translation view** control switches between **Original text** and **Translation**. With the transcript focused, press **↑** for the original or **↓** for the translation. **Copy** copies the displayed version. **Close translation** dismisses the control and keeps the applied translation and saved message text.

These details describe the tool call at that point in the conversation. They do not reread the current file and present it as historical output. New code details are bounded to keep long conversations responsive; subagent history has a shared retention budget. Where text was left out, the viewer shows an ellipsis; inside a command's output it also shows how many characters are missing.

Completed turns list their recorded file edits below the reply. Repeated edits to the same file appear on one row with combined line counts when available. Select a file to open its diff or file view. The list stays with the conversation after reload.

## Working and follow-up messages

While a turn is open, **Queue message** or **Shift+Tab** saves your message for
after that turn finishes, including while the AI waits for background commands.
When there is nothing to queue, Shift+Tab moves focus back out of the composer.
**Steer** sends a follow-up to the current turn instead. Changing the model, settings,
account or permission mode during a turn applies from the next turn and does not turn
Steer off; a steer you type uses the current turn's settings. If a server or watcher
keeps the turn open, queued messages keep waiting; use the queued row's **Steer**
action to send one immediately. After the turn, while subagents it delegated still
run, **Queue message** and **Shift+Tab** stay available: queued messages show
"Sends when the subagents finish" and go out once the last one ends, while plain
Send still starts a new turn at once. Each queued row shows its saved model, account and
reasoning effort beside the provider icon. The drag handle stays visible for a
single message, but reordering is disabled until another message is queued.
Long queues reveal more rows as you scroll. Use **Show more** to reach the next
group from the keyboard.
Remove takes a message out immediately. A small **Message removed · Undo** notice
below the queue restores its text, attachments, saved target and original position.
The notice closes after five seconds; keyboard focus or a pending/failed restore
keeps the recovery action available. Removing several messages gives each its own Undo.

A Steer is saved on the Host as a queued row marked to steer the running turn. The
Host sends it into the turn as soon as the turn can take it, in queue order, and only
once. While the turn cannot take it yet (Claude only after its CLI reports command
lifecycle events), it already shows in the conversation as a faded sent message with
**Steers when ready** under it, not in the queue; it never goes back to the composer. If
the turn ends first, or the provider certainly did not take the message, it moves to the
queue and runs next, in its place. If the Host cannot tell whether the provider received
it, the row is held in the queue for your review and is never sent again on its own.
Stopping the turn leaves the row queued, not sent. Closing the app after sending a
Steer does not lose it. Only a Steer you send from the app can run next from the queue;
a steer from an agent or the assistant goes into its turn or is dropped, never queued
as a turn. Explicitly choosing **Queue message** always waits for dispatch.

If the Host refuses a message, or it is stopped before it is sent, and the composer cannot
take it back, the message stays in the chat as unsent. A notice lists each unsent message,
with its reason when bycoda knows it, plus **Try again** and **Delete message**. A later
message never replaces it. Each one is saved separately, and once saved it is still in its chat
after you close the pane or restart the app. If bycoda can't save one, the notice says so. It
stays in that window, and bycoda keeps trying to save it until you quit. If its chat doesn't
exist yet, closing the tab would delete the message, so bycoda asks first. Deleting a chat or
removing a computer also deletes its unsent messages.

While plain text goes back to the message box, its copy in the notice is locked until the draft
is saved. If bycoda can't confirm that, also after a restart, the copy offers only **Use this
copy**. Check the message box, the queue and the chat first, because the message may already
have been sent. Then use it to get **Try again** and **Delete message** back. A request that may
have reached the Host is checked under its original id and not sent as a new message.

A Steer never stops or restarts what is running: the earlier turn, its commands and its
background work carry on. On a queued row saved for another model, provider or settings,
**Steer** leaves the turn alone and the row waits for it to end, then runs with its own
model. With Claude, a steer is read at the next step, and subagents the turn is waiting on
move to the background so it can be read sooner. If Claude does not read a steer at all,
the turn still ends and you get a notice; send the message again as a new message.

The conversation stays where it is when a Steer arrives: running work keeps its place, and
the message appears below it. At the end of the chat you keep following the reply; if you
scrolled up, your view does not move.

For shared queues, the project's Host can send the next message when a desktop
window stops making progress and the Host verifies the conversation is ready.
If the window is catching up on Host history, the Host can take over once it
verifies it already has the window's saved history. Conflicting histories and
unconfirmed deliveries wait for your review. On a held queue row, **Send again**
replaces **Steer**. Check the conversation before retrying. Use the row's trash
button to remove the saved copy, or leave it queued. Retry stays disabled while
the provider can still answer.

When the previous run is still closing, the queue shows that wait beside the
message and retries an active queue when it can. If the Host needs you to check
the conversation before it can resume safely, the queue keeps the message and
shows that next step beside **Resume**.

When the AI asks a question with a free-text answer, use the **Attach files** icon at the start of the card's action row, paste copied files or images, or drop files onto the question card. Attached items appear directly above that row, separate from the delivery status and navigation; remove an item before sending if needed. The card is as tall as its content and never scrolls on its own (the chat scrolls); an open question shows no "waiting" line, only delivery, error and continuation messages. You can send files without adding text. Unfinished attachments stay with that question when you leave and return, and failed delivery keeps them for retry.

Question attachments are saved as files on the computer running the conversation. The AI receives file references and reads them with its tools. Structured forms that require exact typed values do not accept attachments in those fields.

Sending a follow-up while the agent is working keeps the current execution's
subagents and background commands in **Working**. The rows continue to reflect
provider updates, and a new execution starts its own list.

The lead agent finishing its reply does not finish the session while its subagents
are still running. **Working** keeps their rows and current statuses visible.
You can send another message to the same conversation or use
**Stop all**. A child is finished only when its provider reports a terminal outcome;
an interrupted or failed child is not shown as successfully completed.

In **Working**, commands, subagents and advisors use the same status icons and
labels. A terminal icon identifies a command. A provider icon identifies a
subagent or advisor. Select a row to open its details, including subagent timing
and failed steps where available. Use the square beside a running item to request
a stop. If the request fails, the row shows the failure and the same control
retries it. **Stop all** asks for a second press before sending the request.

## Earlier conversation after a provider or model change

Claude advisor menus in chat and provider Settings show compatible versions from
the enabled model catalog, such as **Opus 5.5** and **Fable 5.1**. Moving aliases
use their catalog-reported target version. Saved advisor choices remain visible
when unavailable; changing the main model does not silently replace them.

With decorative motion enabled, selecting a provider or model briefly shows its
provider icon beside “Ready to work together”. Reduced motion hides this acknowledgment.

Changing providers in the composer keeps the conversation title and history
together. When the switch needs a handoff, bycoda saves the earlier messages on
the conversation's owning computer. It includes as much history and recap as the
target model's context budget allows, followed by a reference to the saved history.

If even the reference cannot fit, your message still sends. An information row
explains that the earlier conversation was not transferred and shows the saved
history path. The current message is preserved in full; the provider may still
reject a request that exceeds its actual limit. Native reasoning and tool state
are not transferred.

Previous attachment names, file references and owning computers are retained in the saved history, including messages containing only an attachment. A pasted item without a saved file reference is identified as retained in the conversation; the archive does not silently reload its bytes or grant another computer file access. Recovered conversation context is saved with the archive rather than replayed twice.

If a provider switch fails or is cancelled, its divider shows that result instead of remaining on Preparing. You can select another provider and use Retry with the preserved request and attachments. A retry still waits for the original provider to close safely; an unresolved cleanup error does not send a duplicate request to the new provider.

If **Message not sent** appears before a new turn starts, its input remains in
the composer or paused queue. Retry is hidden for that admission error so it
cannot resend an earlier conversation message. Recover the retained input after
the Host connection and ownership transfer are confirmed.

You can also retry a turn that contains text an agent wrote. The retry never
counts as your words, so commands and references in it do not act as yours, even
in the parts you wrote. If the Host is too old for this, the failure notice says
why Retry is not available. **Edit from here** still rewinds to an agent's
message, but does not return its text to the composer.

The composer shows the short model name beside the provider icon. If there are
multiple accounts, the account number appears on the icon and the account name
appears in the tooltip. In a narrow chat pane, the model, access, mode and Add
controls sit close together beside the send controls when there is room.

When a usage limit stops a conversation, use **Switch account**, **Switch model**
or the reset controls in its usage-limit notice. Repeated weekly-limit failures
with the same reset time show the latest notice. The generic failed-turn Retry
stays hidden while this notice is active. Repeated reports of the same Claude
failure within one submitted attempt appear once; separate attempts keep their
own errors in the conversation history.

HTTP failures and structured provider responses show a short message in the
conversation. Open **Technical details** to read or copy the complete original
response, including its status, request identity and diagnostics. Queue notices
with diagnostics use **Details**. The copy button at the top of either panel
copies the full text, including any lines you need to scroll to read. Plain
errors keep their original explanation.

## Documents, tables, and media

Pasted and selected attachments show their filename, type and size in a bordered
card. Cards and inline references use your selected accent color with a subtle
background and border in both light and dark themes. Images include a thumbnail;
audio, video, PDF, Markdown and other files use
their own icons. Reference labels connect each card to the highlighted reference
in your draft and message. Removing a card retains the existing reference-removal
behavior. In the composer and queue editor, caret movement and selections treat a
resolved reference as a whole. A missing or unavailable preview never removes the
attachment.

Click a draft link to open it in your browser. Tab moves from the desktop message
field to its reference actions. Enter opens the focused reference. With a link
focused, F2 shows its full address for editing.

In the desktop composer, attachment references and file cards show the complete
filename. Attachment cards appear above the draft, and inline references stay
where they were inserted. Image cards show the file size below the thumbnail.
Click a card or an inline reference to open the preview. Right-click the card or
the open preview for copy and save actions. Hover over or focus a card to show
its Remove button. You can also remove the attachment from the card's menu or
focus its inline reference and press Delete.
A long filename wraps when the composer is narrow. Click a skill
for its description, or a skill group to see its members. Skill icons replace the
invocation prefix in the display. The draft keeps the original invocation.

Click a chat attachment or a generated file link to open it. PDF, Word, Excel, CSV, and TSV use document/table viewers. Video and audio open with their own playback controls. Codec support depends on the operating system; the default-app action is available when a file path can be opened on this computer.

Video and audio files on this computer play inline in the conversation: an assistant reply that links, embeds or names one as a code path shows a player above it, and a video or audio file you attach shows a player above its card in your sent message. Attachments read from a connected machine keep their card and open in the media dialog.

An inline audio file shows a compact card with play/pause, a waveform, the time, **Open** and **Download**. Click the waveform to seek, or focus it and use the arrow keys to move 5 seconds, Page Up and Page Down to move 50 seconds, and Home and End to jump to the start or end. An inline video has quiet controls of its own: play/pause, a seek bar, the time, mute and volume, and fullscreen. Only one player plays at a time; starting one pauses the other.

A complete JSON code block in a reply opens as a tree with a **Tree** and **Raw** switch. JSON that is invalid, still arriving or very large stays raw. A Mermaid block has a **Diagram** and **Source** switch and draws the diagram once the block is complete.

On desktop, use **Download** on a file attachment card to choose where to save a copy. The action also works with formats such as ZIP that the conversation does not preview. Attachment copies are limited to 20 MiB.

CSV and TSV file tabs offer **Preview** and **Source**. You can return to **Preview** while the editor loads. Switching views retains source edits. The preview displays the saved file; unsaved changes remain in Source. Delimited values are displayed as text, without evaluating formulas.

Document previews are limited to 25 MiB. Connected project files are checked before downloading. Large media uses a local authorized file or an on-demand disk copy instead of keeping the whole video in JavaScript memory. The owning Host serves session attachment previews up to 20 MiB through the session's authorized reader.

On your phone, a project file or a file the conversation names opens up to 1 GiB, an image up to 100 MiB. The file streams to the phone's private storage while the reader shows how much has arrived. A file above 100 MiB asks before it downloads, and above 4 MiB while **Data saver** is active. The question warns you when the phone is on mobile data. A download you approved on Wi-Fi stops and asks again if the phone moves to mobile data. Keep the app open until the download finishes.

## Files on another computer

Every connected path retains its owning machine. Windows drive paths, macOS/Linux paths, and network paths are never interpreted as a local path merely because they have the same spelling.

- **Open local copy** downloads a snapshot and opens it on this computer. Changes to that copy do not sync to the connected machine. Copies are cached for reuse; when the cache is full the least recently used ones are removed automatically, and copies unused for 30 days are removed at startup. A copy you edited, or one opened within the last hour, is kept.
- Existing shared or mounted folders can be configured under **Shared folder settings**. The mapping is local to the viewing computer and applies to subfolders. Opening a mapped file accesses that shared original.
- **Open live folder (read-only)** uses the saved bycoda connection to expose a temporary folder to this computer's file manager. It supports browsing and opening; writes are rejected. The OS must provide its WebDAV client. An unavailable OS client produces an actionable error and leaves the shared-folder and copy alternatives available.

Only folders and files inside projects/worktrees already authorized on the owning host can be read through bycoda. Browsing metadata outside those roots does not grant file access. Temporary native-folder access is private to loopback, expires, and does not publish a share or change OS services.

One exception serves what a conversation already shows: on your phone, an image, document or file link outside the project opens when that conversation names its absolute path as a whole (a screenshot, a report, a generated page). The computer checks the transcript on every read. A folder, a path the conversation never names, or part of a longer named path is refused. Files attached on the computer are read from where the desktop app saved them. Relative images and styles inside such a page do not load.

If another Git client moves a linked worktree or replaces it with a separate repository, the Host checks its current Git registration before opening or saving files at the old path.

Local downloads are limited to 1 GiB per file and four simultaneous transfers. The cache is bounded to 4 GiB. Unchanged cached snapshots can be reused; edited copies are preserved. A file changing during transfer causes a retryable failure rather than opening inconsistent bytes.

## Open a remote development website

Desktop chat labels private development links with the computer's saved name, for example **Office PC · localhost:3000/patients**.

A link to a server on the conversation's computer opens on the device you are holding, with no setup. This covers `localhost` and the other loopback names, that computer's own network addresses and names, and its Tailscale name. Any program listening on that computer can be reached this way, not only servers this project started. The computer decides whether a link names itself; a link to another private device opens normally. A project on this computer opens its links directly, as before.

On desktop, click the link in a user or assistant message, or use **Open in this computer's browser** in Development servers. The page opens in your system browser at a `localhost` address that travels over the paired connection, for both HTTP and HTTPS. No public tunnel is created. An HTTPS server keeps its own certificate, so your browser may warn about a self-signed one. The project's other running servers are forwarded on their own ports when possible, so a page can reach its API.

Right-click such a link for **Open**, **Copy link** and **Create public link…**. Creating a link for other people stays a separate, explicit step in the sharing dialog with its approval.

If nothing is listening on the port, bycoda says so and names the computer. When the computer runs an older Host, server links are turned off there, or the connection cannot start, the link opens in that computer's Host Browser instead.

On a phone, tap a link to such a server in the conversation or its composer. When the computer and the phone support it (iOS 17 or later, or an Android WebView with proxy support and document start scripts), the page opens on the phone in a private in-app browser. The address bar shows the link's own host and port. Otherwise the conversation's Host Browser opens with that address; use its control action and **Go** to load the page.

**Data saver** (Settings, default **Auto**: on over mobile data) loads chat images only on tap and asks before a file above 4 MiB downloads. It streams the Host Browser at lower quality and blocks images and media in the phone browser.

Limits:

- The computer running the server must be on and reachable.
- Server links work on paired devices only. Use **Create public link…** for other people.
- If the same port is already in use on your desktop, bycoda picks another one, and a page with a hard-coded address for the original port cannot reach its server.
- On a phone, pages do not count as a secure context on every platform.
- Custom private DNS names with dots are not recognized; use a `localhost` link instead.

Opening a file or server never silently falls back to a different machine.

## Notes with question choices

For ordinary questions that accept custom text, select a suggested answer and add an optional note below the choices. The note stays separate from the selected option, survives navigation and remounts with the question draft, and is sent with the answer. Notes do not answer an unselected question. Typed forms and providers that require exact option values keep their original inputs. Answered question actions appear below the answer so Copy and other actions do not cover another question.

## Reference email in chat

Type `@mail:` or `@email:` in the desktop composer. Search by sender,
subject, mailbox or preview and select a thread. Sending shares the latest
plain text with the session's AI provider. Each message can include up to
three threads, with up to six recent messages and 12,000 characters per thread.
Code samples and quoted references do not fetch mail.

The desktop that owns the mailbox must be open and unlocked. After reconnecting
or editing the account, select the thread again. The reference contains no
password, subject or message body.

## Reference tracker work items

Type `@alias:ref` in a chat message to include a connected tracker item as reference
context. See "Composer mentions" for what the agent gets. Tokens stay plain text while
editing and receive emphasis in the draft and sent message. Select a sent token to open
the tracker item in an editor tab beside the conversation.

Supported aliases and examples:

- Jira: `@jira:PROJ-123`, `@jr:PROJ-123`, `@j:PROJ-1`.
- GitHub: `@gh:142`, `@github:owner/repo#142`.
- Linear: `@linear:ENG-42`, `@lin:ENG-42`, `@ln:ENG-42`.
- GitLab: `@gl:group/proj!57`, `@gitlab:group/proj#57`.
- Azure DevOps: `@ado:12`, `@azure:12`, `@az:12`.

The picker searches connected trackers as you type, across all assignees including
unassigned items. Cached matches stay visible during the 225 ms search delay and
provider reads. Each row shows assignee, state and repository or team. Both scoped
and unscoped suggestions show at most ten rows; crew suggestions still precede
tracker rows and file suggestions follow them. Open items come first. Identifiers
match without case sensitivity: exact identifiers precede shorter numeric prefixes,
then title-word matches. For example, `@jira:proj-9` prefers `PROJ-9`, then `PROJ-90`
through `PROJ-99`, before `PROJ-900`. `@jira:9` searches the number across projects.

Searches are bounded rather than an exhaustive download: Jira, GitHub and GitLab
probe up to 100 closest numeric key candidates. GitHub, GitLab and Azure DevOps use
the current repository unless the reference names another one. Jira and Linear
search their connected account. Azure DevOps PR title matches use the first 100
active PRs; Boards title search runs on the provider. Exact GitHub, Jira and Azure
DevOps PR reads can also return closed items, after open matches. Provider failures
leave cached and file suggestions available.

Connect the tracker in Settings first. Short numeric references use the project's
repository context; use a qualified reference when needed. Sending resolves up to five
unique references. Unavailable items leave the message intact, and native slash
commands retain their literal arguments. Text saved inside a chat citation is not
expanded as a tracker reference.
