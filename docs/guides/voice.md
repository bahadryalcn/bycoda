# Voice companion

Open **Settings > Voice assistant** to enable spoken conversations, choose a provider
and speaker, and manage local setup. **Audio devices** holds the microphone,
**Record test**, playback output and **Processing** for Local voice.
**Conversation** controls turn timing, interruptions, memory and spoken work updates.
**Hold background updates** keeps work updates and briefings silent until you ask.
**Voice activation** holds idle sleep, return greetings, and wake and sleep phrases.
**Appearance** previews the companion's compact indicator and call screen.

Open **Settings > Dictation** to turn speech into text in the message box. Its
**Speech recognition** group holds the switch, provider, language and model.
The page also includes shortcuts, filters, text cleanup and the dictionary.
The two pages share the microphone preference. Opening either page never starts
capture. Cloud recognition settings show where your audio goes.

**Assistant settings** is the one place for the assistant's name, how it addresses
you and its tone. Microphone status, pending prompts, blocked access and errors stay
visible in the rows they belong to.

## Audio devices

Choose the shared **Microphone** from either settings page. **Record test** records up
to ten seconds locally; **Play recording** lets you hear the input. Audio is never
transcribed or uploaded by this test. Discarding, changing microphones or leaving
the screen releases capture and removes the recording.

**Audio output** chooses where spoken replies play. **System default** follows the
operating system, also when its default changes during a call. If the chosen device is
unplugged, replies play on the system default until it returns. If the chosen speaker
cannot be opened or the system cannot switch speakers, replies play on the system
default and the call goes on. A notice that you can dismiss says so once, until that
speaker plays or you choose another one. It goes away when it is no longer true.
Outside a call, previews and spoken briefings show it as a notification. If a switch
does not finish within 4 seconds, bycoda restarts audio on the system default and shows
a notice. If the default itself had the problem, the notice appears each time. To try
that speaker again, choose another one and then choose it again, reconnect it, or start
a new call.

After such a restart, replies in local voices that bycoda plays itself, rendered
previews and briefings, and the request to repeat lost speech continue where they
stopped. OpenAI and Grok replies cannot continue. The rest of their audio is dropped,
their text stays in the conversation, and a notice says so each time. Natural and cloud
previews stop with a message. If the system stops audio playback, bycoda starts it again
and plays the waiting reply. If that fails, or the system default cannot be opened, the
companion shows the error.

Muting the microphone or speaker, ending voice, **Stop speaking**, your recognized
words or a new reply stop the request to repeat lost speech. It does not continue on
another speaker while you talk.

If part of your speech is lost while the call stays connected, the companion
shows a warning and keeps listening. Say it again. The warning clears when
your next words are accepted, when you dismiss it, or when the call ends.

If you choose another microphone while voice connects or during a call, voice uses your
latest choice and tries it once. If it cannot be opened, or does not open within 15
seconds during a call, voice goes back to the previous one and says so. Choose it again
to try it again. While voice connects, a microphone may take up to 60 seconds, for
example while you answer the permission request. If bycoda itself already uses the
microphone, the message says so.

Realtime and natural local voices follow **Audio output**. In the Windows desktop app,
so do **System voice** replies, previews, spoken briefings and the request to repeat
lost speech. System voices play on the system default on macOS, on Linux and in the
browser. On Windows they do so only when bycoda cannot render the text itself, or when
the request to repeat lost speech cannot play on the chosen speaker.

## Dictation controls

Open **Dictation settings** from the language menu beside the message box microphone.
By default, **hold** the dictation key with the cursor in a message box. It is
Ctrl+Shift+M on Windows and Linux, or Command+Shift+M on macOS, at first. Dictation stays
on when you let go. Press the key again, anywhere in the same bycoda window, to stop.
A short press never starts dictation, so using the same keys for something else cannot
open the microphone. **Hold time** sets how long to hold the key (0.6 seconds at first).
By default the key leaves a draft. It never controls the voice companion.

### Windows shortcuts and the floating indicator

In **Settings > Dictation > Shortcuts**, choose **Windows** under **Shortcut scope**
to use your assigned key while bycoda is minimized, in the tray or behind another
app. Exiting bycoda turns the key off. Your local or cloud recognition settings
still apply.

- **Hold to start** keeps listening after release. Press again to stop.
- **Tap to toggle** starts or stops on a short, clean tap.
- **Push to talk** listens after the hold time and finishes on release. Choose
  **1 second** or another duration from 0.2 to 2 seconds. **Send on release** is
  optional and off by default. It waits for final words before using the chat's
  normal Send action. If the background draft already had text or attachments,
  or if recognition fails, review the draft and send it yourself.

With **Last active chat**, the floating indicator names the selected chat while
you dictate outside bycoda. If no chat can take the words, use **Copy** on the
indicator. **Preview and copy** offers copy outside the message box.
**Insert into focused field** can insert finished text directly into a supported
Windows Edit or RichEdit field if the same field and caret are still active.
Other fields, including custom web editors, may only offer copy. No shortcut
sends Enter to another app. The clipboard changes only when you choose Copy.

Choose the top or bottom of the screen, and **Always** to keep the indicator
visible even while the message box is in view. Stop finishes recognition. Cancel
discards pending recognition and leaves words already in the draft.

**Dictation key** shows the key. Select it to open **Shortcuts**, where you can record
a new key for **Voice: Dictate**, reset it or turn it off. Besides ordinary shortcuts you
can record two or more modifier keys alone, such as Ctrl+Alt or ⌃⌥. Shortcuts that start
with the same keys are listed there and still work: pressing their last key cancels the
hold. Some keys depend on the system:

- **Windows app:** Caps Lock and combinations with the Win key, such as Ctrl+Win, also
  work. While bycoda waits for such a key, Caps Lock does not change its light or your
  typing, and Ctrl+Win does not open the Start menu. With the default bycoda scope,
  the window must be in front with a message box focused or dictation on. It never stores or
  sends other keys, and needs no extra permission. Keys sent by other programs are
  ignored. If your screen reader uses Caps Lock as its own key, choose another key.
  A listener that stops receiving renewals expires automatically.
- **macOS:** combinations of ⌘, ⌃, ⌥ and ⇧ work without an extra permission. Caps Lock
  cannot be used, because macOS does not report when it is released.
- **Linux and the browser:** Caps Lock and Win combinations cannot be used.

The state is shown beside the microphone button: **Getting ready…**, **Listening**,
**Finishing…** or **Dictation stopped**, with the reason above the message box. In a narrow
message box the words are left out and the button's icon shows the state. Escape in the
message box or the microphone button stops dictation, and what you already said still
becomes text. Dictation also stops when the microphone is disconnected and after two
minutes without recognized words; time spent on recognition does not count. On Windows and macOS it stops within a few seconds
after the computer is locked, if the system reports the lock; this needs no extra
permission. **Linux and the browser** do not report the lock to bycoda, so stop dictation
before you lock the computer. Windows also reports sleep. On all systems, dictation stops
after a gap in the sound of more than 10 seconds, which covers most sleep. When you
quit, bycoda closes the microphone and waits up to three seconds for the last words.
Words already on screen are kept; a cloud phrase that takes longer may be lost.

The **Dictionary** stores preferred spellings and spoken aliases on this device.
Shared entries apply across projects; a project entry applies only to that project
and takes precedence for the same alias. These entries are not a team-synced
dictionary. Existing drafts are not rewritten when a dictionary entry changes.
Search finds a term by its spelling, alias or project.

Dictionary edits and invalid wake/sleep phrase drafts survive navigation and closing Settings
for this window. Save or Cancel clears the dictionary draft. A failed dictionary or voice-style
save keeps the editor open; retry the same action. Automatic preferences retain their saved
value and show Retry beside the failed setting. Settings search opens the matching
row on the **Dictation** page. Wake and sleep phrases need the voice assistant on.

Turning off **Settings > Voice assistant > Voice assistant** on this computer stops
the companion and wake listener, closes the floating voice window and hides voice
controls and shortcuts. The switch stays available. Turning it back on restores
your preferences, including any previously enabled wake phrase. Dictation keeps
its own microphone controls under **Settings > Dictation**.

**Clean up text with Codex** is off by default. When enabled, it sends the recognized
phrase and your cleanup instructions to a separate Codex utility turn. Surrounding
drafts are not sent. Choose its model, optional correction phrase and whether to
translate to English in the rows under **Clean up text with Codex**. Failed cleanup keeps the
recognized text, and cancelled dictation cannot insert a late result. This uses
the existing isolated utility runner and its provider restrictions.

**Generate suggestion** drafts cleanup instructions and a spoken correction phrase.
Codex receives the configured language and model choice. In Automatic mode bycoda uses
the latest detected dictation language in this window, with the interface language as
the fallback. Review and apply the draft to save both fields. Generating a suggestion
is available with cleanup switched off.

**Dictation filters** contains filler removal and silence filtering. Filler
removal drops hesitations such as "eee", "ııı", "um" and "hmm", including
stretched forms, with their trailing comma or ellipsis. Filtering
is on by default. Turning it off transcribes bounded audio chunks, including quiet
audio, and does not provide live previews while recording.

Under **Recognition**, choose **This computer**; the local model list appears below it.
Search or filter the Handy model catalog by language and installation status, or sort
by size. It includes Whisper, Nemotron, Qwen, Parakeet, Canary and other GGUF model
families. The existing Faster Whisper Small and Turbo models remain available.
GGUF downloads verify the model before making it selectable. The first download on
a supported Host also installs the pinned transcribe-cpp runtime through npm.
Choose an installed model or **Automatic** in **Model**. Under **Manage models**,
download, test or delete managed copies. Deletion requires confirmation. Models that
share a name also show their format, such as GGUF or Faster Whisper.
Running downloads display progress and can be cancelled. Stop active voice or dictation
before managing models. A load test opens the selected model on the CPU.
An idle local model is released from memory after five minutes.
OpenRouter transcription choices come from its current catalog; discovery failures
remain visible, and a removed model requires an explicit replacement.

Voice reply models are configured in **Settings > Accounts and defaults > Automatic models

> Jobs > Assistant and voice > Voice reply**. The assistant uses the same Host-wide order,
> groups and limits; Room no longer has a separate model pool editor. Selection is
> resolved when execution starts and never switches a running session. See
> [Models](models.md) and [Assistant](assistant.md) for shared routing and jobs.

Settings show permission, verified readiness and current activity separately.
Enabling a preference does not verify the microphone or engine. Opening settings
never starts voice. Readiness comes from a successful check; a failed refresh
clears the previous runtime observation. Activity is unknown when the current
window cannot observe it, and running only when a live voice operation is known.

Voice is **off by default**. Enable **Settings → Voice assistant → Voice assistant** on
this device. When disabled, no voice launcher or companion is shown in chat.
**Dictation** is a separate device preference in **Settings > Dictation**. Turning
voice companion off does not turn dictation off, and enabling dictation does not
enable the companion or its tools.
Disabling it unmounts the companion, cancels pending speech and side replies,
and releases the microphone and local engines without stopping coding work.

Use the assistant button at the bottom of the sidebar, beside Settings, to set up
voice and later open the companion. After setup it shows the assistant's avatar
and name (the narrow rail shows the avatar alone). The avatar has no dot while
voice is off. The dot pulses green during a connected call, turns yellow while
connecting, red on an error and grey in standby. Muting the microphone keeps the
call connected. Right-click the microphone or speaker button, or open the options
menu, to switch the **Microphone** or **Audio output** device without opening
settings. Both switch during a live call without ending it; if the new microphone
cannot open, the call returns to the previous one. The microphone button stays selected while muted, and the call
still shows when the assistant is preparing or playing a reply. When
no sidebar is visible the button floats at the bottom right of the window. For a new
assistant, work through the setup steps: **Identity**, **Voice provider**
(**Check connection**), **Speaker** (**Listen** previews the voice), **Microphone**
(optional) and **Review**. Change permissions in **Room > Settings > Access**. An existing
assistant goes directly to voice setup. Continue to review and start even if you
skipped either audio test. Existing device settings prefill setup; the assistant has
no default name. The microphone opens only when you choose to talk: **Start voice**
or **Talk**. Closing voice never stops coding work. The Host follows a new turn
in an existing project chat as well as the first turn in a new chat. For ongoing
supervision, use [Assistant jobs](assistant.md#running-around-the-clock).

The compact call shows the active work count, status and progress when available.
Select the checklist with the count to open **Work**. Full screen shows each
job separately, even when several share a session. Only jobs visible in the call
scope appear. On the phone, the minimized call shows the work count. Expand the
call to see the job needing attention first. Tap **Jobs** to review or pause work.

The call screen shows the voice wave, the spoken words and the call controls. The
words you are saying are faded until they are final; only final words reach the
assistant, tools and history. **Local** updates them about once a second while
you speak, less often in long turns. With **OpenAI Realtime** or **Grok**, speech
recognition that is already set up on this computer shows the faded words while you
speak, and the provider's final text replaces them. They are not shown while the
assistant is speaking, while an earlier turn waits for its final text, with the
experimental turn detection, or while that recognition is in use with other settings.
Without it, OpenAI's words normally appear after you finish, piece by piece, and Grok's
once they are final. The language for **Dictation** also applies to these local words,
never to the provider's text. The
**Conversation** button opens a side panel with two tabs: **Conversation** holds the
words of this call, and **Actions** holds the work voice started and the actions it ran.
The actions button in the header opens **Actions** directly. The panel opens beside the
small companion, or above or inside it when there is no room, and at the left in full
screen. Running actions come first. Repeated results are one row with a count. When an
action waits for you, a notice above the call controls says so, also while the panel is
closed; the mini view shows a warning button that opens it. A question or job review
takes the panel's place until you answer it. Select the target under the assistant's
name to change the scope or session.

The wave has its own shape for each state and follows the sound: your microphone while
you talk, the played reply while the assistant talks. On the computer you can choose
another look in **Settings > Voice assistant > Appearance > Call screen**: **Orb**,
**Face** (an orb that becomes a face while the assistant speaks) or **ASCII silhouette**.
The phone always shows the wave. The visual is still while the
microphone is off and after an error, and with reduced motion. A system voice that the
app cannot measure gets a gentle default motion.

## Connection recovery and idle sleep

Cloud voice retries temporary connection failures with fresh credentials: five
quick attempts (1, 2, 5, 10 and 30 seconds), then once a minute for up to 30
minutes. It shows **Reconnecting…** with a **Stop** button, and retries at once
when the network comes back. A stable minute restores the quick attempts.
A change of **Experimental OpenAI turn detection** during a call also reconnects it at
once, with the conversation and the mute state kept. **Reconnecting…** shows until the
new setting is active. Changing the voice provider, reply voice or language ends the
call. If the change cuts you off while you speak, the assistant asks you to repeat it.
If the connection drops after the voice heard your request but before it passed
it to the assistant, the voice resumes that turn once after reconnecting.
It never resends work already handed to the assistant.
If the connection dropped during speech and there is no accepted request awaiting an
answer, the companion resumes listening and shows a warning to repeat the missed sentence.
With Grok, a late confirmation can still save your sentence. If Grok confirms that the
audio buffer was cleared, the call can keep listening while prompting you to repeat any
lost words. A resumed call keeps recent turns and does not greet you again. Results from
work that finishes after reconnecting are available for your next question.
The app keeps its own record of the work voice started (sessions and jobs with
their state), also when the connection drops while a tool is still running. A
resumed call is given that record, so the assistant reports what really happened
and does not start the same work twice. The **Actions** tab lists it under
**Work started by voice**, one row for each session or job; select a row to open its
session. Reading, searching and showing results are not listed as work. When a session
or job it started finishes or fails, the assistant says so.
When an action fails or its result is unknown, the assistant tells you what
blocked it and asks how to continue; for example, a new project whose name is
taken prompts a choice between continuing that project and picking another name.
Sign-in, billing and microphone permission failures require your action.
**Stop**, **Disconnect voice** and sleep cancel any scheduled reconnect. A muted
microphone stays muted. Escape closes menus without disconnecting voice.

Voice sleeps after ten minutes without input by default. Change **Turn voice off
when idle** in Voice settings; **Never** disables idle sleep. On Windows,
screen lock also puts voice to sleep. Returning shows **Ready. Microphone is
off.** Press **Talk** to reopen it. Sleep and disconnect do not stop coding work.
Native idle and lock detection currently supports Windows. Browser sessions can
observe activity within their page only; unsupported native platforms cannot
establish computer-wide presence for automatic reconnection.

Accepted speech also keeps an already open conversation active while the mouse
and keyboard are idle. This does not override screen lock, Away, Do not disturb
or unknown computer presence. Pausing the microphone clears this activity receipt.

Recovery restores up to six recent text turns, the conversation summary and a short
**Open work** note: up to ten unfinished assistant jobs with their status and hold
reason, and how many questions wait for you. The note follows the same project
visibility as the assistant status and is text only. A new connection and the
55 minute session rotation seed it too. Recovery does not replay tool calls or
generate a new response automatically. A temporary drop can resume a microphone
you already opened; returning after idle sleep always requires **Talk**.

In **Global** mode, a project missing from the connected Host's directory does
not prevent listening. Unverified history and summaries remain excluded. Hiding
or locking a project captured by the conversation still closes the microphone.
Choose **Talk** to start again with the currently visible, unlocked projects;
the previous conversation's scope does not block a new start.

## Waiting and recovery

Host discovery, native presence checks, voice tool responses and speech streams have bounded waits. A failed presence check means unknown presence. A tool timeout can mean its operation is still running: inspect the original request or work item before retrying. Reopening voice does not replay operations.

The session work indicator describes the selected coding conversation, separately from listening and playback. No recent session updates means no new transcript update was observed for 90 seconds; background work can still be running. Use the existing Stop work control to request cancellation. Disconnecting voice only closes the voice connection.

## Identity, language and memory

Identity and communication rules belong to the Host assistant profile. **Assistant
settings** opens its Room settings; **Memory → Manage** opens the shared Memory tab.
When a Host profile exists, it alone sets the assistant's name, address and tone;
only the older voice persona's saved rules still reach the prompt. Names and rules grant no
operation authority and cannot approve external sends or bypass permission gates.

Spoken language defaults to **Auto**, independently of the interface language.
In Auto, OpenAI receives a short product vocabulary without an interface-language
lock. Live captions follow the call's language setting independently of Dictation.
When speech recognition supplies no language, automatic calls keep ambiguous words
such as German or Portuguese “um” during filler removal.
A chosen language overrides detection for Local conversations and OpenAI transcription.
Local playback keeps that language. Voice previews let you hear the
configured provider without opening the microphone. Auto remembers the last supported
language from accepted owner speech, using actual recognition metadata or a confident
text match. Ambiguous words preserve the previous language. Room briefings use that
saved language; if none is known, speak once or choose a language before listening.
Voice quality and accent
still require listening on the intended provider and device.

Application-tool search recognizes localized feature labels in the eight UI
languages. Turkish forms such as “ekiplerim” and “ekipteki”, and mixed terms such
as “crew”, share the same feature vocabulary. A name such as “Kree” is not silently
rewritten. This improves feature discovery; it does not bypass confirmations or
guarantee microphone recognition of every pronunciation.

Ask the assistant to remember something (“I prefer short answers”), to follow a
lasting instruction (“from now on answer in Turkish”) or to forget a saved note. The
assistant decides from what you mean, not from fixed wording. A rule keeps your exact
words. Session, worker and tool text cannot create owner rules. Saves and removals
are acknowledged only after the Host confirms them; forgetting needs the exact saved
entry and your confirmation. Disabled memory rejects new saves. Rules can apply
everywhere, only to voice or only to coding sessions. A pending rule save keeps its
original request and offers Retry; an uncertain save does not change speech settings
before acknowledgement.

A rule that asks not to be interrupted makes the assistant wait longer before
answering, at least two seconds of silence, and holds spoken progress updates.
It does not switch to Finish-turn mode. In that mode, long pauses keep
listening and **Finish turn** transcribes and sends the captured turn; silence and
Smart Turn cannot finish it automatically. Long silent intervals are omitted from the
capture buffer. At its two-minute audio limit, capture waits for Finish turn and
shows a notice rather than answering automatically. While voice is connected, the
expanded companion's dock offers **Reply when I pause** and **I'll finish when ready**
in one turn menu, with a **Finish turn** button beside it in manual mode. The compact
pill has no turn menu: while live in manual mode its **More voice options** menu
offers **Finish turn**. The floating window's menu does the same. The same choice is
**I end my turn** under **Wait before replying** in Voice settings; the other choices
there set the pause length (**Natural pause**, **Longer pause**, **Extra time**).
Barge-in and progress announcements are separate settings in **Conversation**.
**Remove filler words in replies** applies the same filler removal to the
assistant: your shown transcript and remembered turn omit hesitations, and a
hesitation alone ("eee") does not start a turn.

A short “tamam” or “okay” that answers nothing needs no reply. An answer to a pending
question or choice is taken as your answer, and “tamam, ekipleri aç” is a new request.
“Bir saniye, düşünüyorum” quiets the voice without stopping background work or
dismissing a pending choice. Short listening signals such as “hı hı” during speech do
not take the floor.

Automatic return briefings require a Host-confirmed return, a meaningful recent
update, your proactive-speech preference and an available conversation. Routine
zero-work summaries, old daily artifacts and interrupted or uncertain deliveries
are not automatically read again. **Important** accepts only classified important
return updates. Reading a briefing explicitly remains available in the Room.
For an interrupted or uncertain briefing, **Retry briefing** starts a new attempt
after the prior playback has stopped. Held announcements, mute and availability
still apply; Voice does not replay the earlier attempt automatically.

If the provider cannot confirm cleanup of an unrecognized audio fragment, Voice
stops capture and asks you to start it again with **Talk**. It does not resend that
fragment automatically. A brief background sound can produce a recognition candidate
even before you have spoken; rejected candidates must never start a reply.

## Conversation history and choices

In spoken replies, the assistant uses project, folder and file names. Ask for the full path when you need it.

Project scope is the default; **Global** switches to the cross-project thread.
In a project conversation, ask voice to check, boot, capture, preview or control devices on that project's Host. Device control requires the owner's agent-device setting and a free lease.
A selected session remains the captured focus for each accepted spoken turn.
Transcript text is stored in Host threads; microphone recordings are not stored.
When you start talking again ten minutes or more after the last message, the
assistant treats it as a new conversation: it knows when the previous one ended
and the current time, answers a greeting with a short greeting and asks what you
want, offering the unfinished topic as a question instead of continuing it. After
six hours or on a new day it greets for the time of day and offers, without
reading it, a summary of the day. Shorter pauses and automatic reconnects simply
continue.
In silent mode, completed text replies enter voice history so a short follow-up
can refer to the previous answer. Spoken replies enter history after playback
completes. When a reply is cut off and word-level playback alignment is
unavailable, its unconfirmed text
is omitted from voice history; verified operation results remain intact. Generated
text may still be visible in the panel. An incomplete global project directory
limits reusable context proof without being reported as a failed transcript save;
actual save failures retain their retry path.
Recovery uses the thread summary and six recent text turns without replaying tools.
A failed save retains its request identity and offers **Save conversation**.
Canonical project identity is checked before a project thread opens. A remote project
uses its selected Host's assistant history when that Host supports it. Machine,
environment, project and thread identity remain fixed through delayed writes and
retries; remote history never passes through the local Room cache. An unavailable
or older Host leaves the original transcript pending with **Save conversation**;
voice and tools remain available. Global history stays on the local Host and never
attaches a remote session ID. Session links require an actual Host session binding;
a legacy native-only conversation can still save text without a guessed link.
Later navigation cannot retarget a pending save or tool call.

Global recovery includes only history with verified project contributors that
remain visible from the captured turn. Older entries without that information and
unscoped Global summaries are omitted from model context. Fresh speech still works
when history is unavailable. Locking or hiding a captured project closes the
microphone and clears the active voice context; use **Talk** to start again after
changing scope. Pending transcript saves and job-review drafts remain retained.

Ask for assistant job status or to pause, resume or stop a specific job. Voice
controls keep the captured project scope and current visible-project restrictions.
Deleting a job or assistant notebook entry requires an exact target/version and a
confirmation card; a changed target must be reviewed again. Owner conversation
history is not deletable through these tools. To stop a particular coding session or
job, name it. “Stop everything”, “her şeyi durdur” or “acil durdur” pauses all
assistant work immediately without closing voice or stopping unrelated manual
conversations. Unknown operation outcomes remain visible instead of being replayed.

When you ask to open or focus an app, voice can reuse an existing window without
asking you to choose one. Name a window or profile to target it. If a missing
detail could send text or make a change in the wrong place, the assistant asks
one short question. Ask to see options to get a clickable choice card.

Answer a choice card by saying an option’s label, or select it with the mouse or
keyboard. Other words go to the assistant and leave the card open. A confirmation is
never approved by voice. Each new card plays a short notification sound, including when the voice
speaker is muted or the assistant does not read the question aloud. The application
Sounds switch still controls these cues. Escape dismisses the card without disconnecting voice. Choices never
replace application approval dialogs. Jobs start directly unless **Confirm jobs before
starting** is on in assistant settings. Then multi-job requests show an editable
review with a project per job; nothing is created until **Start jobs**. Accepted
jobs keep running on the Host when the call ends. If one submission fails,
independent jobs can still start. A dependent job waits for its predecessor.
Report mode, working hours, the budget, a pause, a missing worker model or a
disabled assistant can hold work. After an uncertain result, retry checks
existing Host jobs and retains the original request keys.

When returning after sleep, the assistant may read the Host's welcome-back
briefing through speakers only, according to its conversation-start preference.
Quiet hours, Away/Do not disturb and held announcements prevent this. **Talk**
still opens the microphone; otherwise the output-only session sleeps after a
minute. Explicit Disconnect stays off.

Turn on **Greet me when I return** under **Voice assistant > Voice activation** and the
assistant speaks first when you come back: the welcome-back briefing if one is
waiting, otherwise a short greeting. The microphone then opens for a fixed 20 seconds. If you answer, the conversation
continues. If not, the microphone closes, the panel shows **I called you but you
didn't answer.** with **Talk now**, and a notification says the same. Quiet
hours, Away, Do not disturb, a muted microphone or speaker, and unfinished voice
setup prevent the call. With the setting off, returning keeps the microphone closed.

## Visual style and compact mode

The expanded companion centers a wave of fine lines, connection status, scope and round
call controls. The wave scales down in a shorter panel. Its lines grow with your voice.
While waiting for a reply, one pulse runs along the wave, and during playback the lines
swing with the reply. With the microphone muted it is a flat row of points.
Reduced motion shows a still frame for each state. The latest spoken line stays centered
when you leave full screen. **Conversation** opens the transcript and moves the status
into a smaller row. **Settings > Voice assistant > Voice provider** explains where audio goes.

Drag any edge or corner of the expanded companion to resize it. The opposite
edge stays in place, and the panel stays inside the window. Size and position
are saved on this device. In the windowed call view, **Global** and **Project**
stay with the call controls while the conversation scrolls. Double-click an
edge to return to automatic sizing.

Choose **Settings > Voice assistant > Appearance > Compact indicator** to select
**bycoda mark** (default), **Wave**, **Dots** or **Orb**. Each option has a live
preview. The style applies to the launcher, the compact companion and the
floating overlay; the expanded call view follows **Call screen**. Changing
the style updates an open companion immediately and keeps the
voice connection running. The choice is saved on this device.

Every size of the companion shares one layout: the assistant and what it is working on
at the top, the live visual, then one row of controls with the microphone in the middle.
The background stays neutral and the visual has one colour: blue while the call is at work,
red for a problem and grey while nothing is live or the microphone is off. Its shape and
the status text say whether it listens, thinks or speaks.

The expanded floating window uses the same call stage, controls and conversation
bubbles as the in-app panel. Drag its header to move it, or
focus the header and use arrow keys. Use **Compact voice companion** to shrink it.
Returning to the app keeps the microphone and voice session running.

Live voice visuals animate gently while listening, even before sound is detected.
Their painting is capped at about 30 frames per second, so a high-refresh display's
automatic decorative-motion fallback does not freeze them. Turning decorative motion
off explicitly, or following the system's reduced-motion setting, still stops these
animations. Visible voice visuals keep moving when another app takes focus.
Minimized windows and hidden or offscreen visuals pause their frame work.

The visual distinguishes disconnected, connecting, listening, your speech, working,
assistant playback, microphone paused and error states through shape and motion.
**Working…** stays visible during local transcription and reply processing, including
the gaps between actions. Open **Voice actions** for tool details. Questions,
approvals and errors appear immediately. **Assistant speaking** appears if audio is
still playing when reply processing finishes.

The listening visual reacts to the microphone level on both local and cloud voice.
The **Sound detected** label reports sustained microphone input. Reduced motion,
or decorative motion turned off in Settings → Appearance → Motion, keeps an
input-sensitive still indicator. The separate corner indicator tracks whether the
target session's agent is working. The status text provides the accessible description.

Choose **Compact voice companion** in the panel header to keep a small pill with
the visual, the assistant's name, the session title, the latest spoken line (reply, your words or an error),
microphone pause/resume, disconnect, **More voice options** and expand actions.
The floating pill has the same controls. Speaker mute is in **More voice options** and
leaves the conversation connected; disconnect ends voice without stopping the coding session. The voice
session keeps running, and the compact preference is saved with voice settings.
Choose **Expand voice companion** to restore
the full panel and its controls. Drag the pill's visual, or focus that move
control and use arrow keys, to reposition it. Both sizes stay within the viewport
when moved, resized or expanded; position is saved independently of visual style.

An open question or job review slides out in its own panel beside the
companion, on the side with room (above it when neither side fits), so the
whole conversation stays visible while you answer. The panel follows the
companion when you move or resize it and scrolls to its answer actions when it
opens. In a window too small for that, it appears above the controls instead.

### Floating outside the app

In the desktop app on Windows, macOS and Linux, choose **Float outside the app**
from the **More voice options** menu in the companion header, or drag the visual/grip past the edge of the bycoda
window and release it there. The companion continues as a small always-on-top
window that you can drag anywhere on any screen, so you can keep talking and
control voice while bycoda is in the background, minimized or hidden. A
question opens beside the floating window too, toward the side of the screen
with room; when it is answered the window returns to its size and place. While it
floats, the app shows a **Return voice companion to this window** button in the
same place.

The floating window follows the app theme and accent. Its expanded view uses
the same call stage and shows the latest line. Open **Conversation** to see the
full transcript. The window also shows the session title and offers
**Start voice**, **Mute microphone** (a toggle: its pressed state is the mute), **Mute speaker** (a toggle), **Stop speaking**, **Disconnect voice** and
compact/expand actions. **Return voice companion to the app** (in **More voice options**
when compact) puts the companion back in bycoda and brings the app forward; voice keeps running.
Use **Disconnect voice** to end the conversation. Drag its visual or empty surface to move it;
focus the visual and use arrow keys for keyboard movement. It stays inside the
screen's work area. Choosing a session and Global/Project scope
remain in the app panel; **Voice settings** in the app's **More voice options** menu opens
Voice settings.

When a voice operation reaches a pending app approval, the floating companion
expands to show **Review**. Select it to return to the original approval in the
app while the call stays connected.

The microphone, recognition, speech playback and session tools stay in the bycoda
window that started voice; the floating window only mirrors that state and sends
your commands back. Closing that bycoda window or reloading it closes the floating
window. Closing the floating window returns the controls to the app without
disconnecting voice. On Linux Wayland compositors, staying on top depends on the
compositor.

### Push to talk and tool activity

Choose **Full screen** to expand the call. Use **Conversation** in the dock to read the
conversation while keeping the voice controls visible; it is the same transcript button
at every size. The call visual changes as the assistant connects,
listens, works, speaks or reconnects.

In the regular voice window, open **Conversation** to read the transcript. A
small call visual and the connection status stay above the messages.

During a call, say “Go full screen”, “Exit full screen” or “Switch to Mini” to
change the view while the microphone stays connected. Asking to see a visual
result can open full screen.

**Live results** opens when the current voice turn has something to show. The assistant
can compose a view from the app's own components: layouts and tabs, text, tables, charts,
status and progress, timelines, usage meters and JSON trees, links that open in your browser (https only, with the address shown),
text you can copy, form fields and choices (text, numbers, dates, date-times and periods,
suggestions, lists, selections, switches), and buttons that act on what you entered. Edit a field and press the
button and the action uses your values; what you typed is kept when the assistant updates
the view. Ask for “a draft I can copy” and the panel shows the text exactly as written
with a **Copy** button and reports whether copying succeeded. A button can run a tool
available in the current call. Bycoda checks the target, locks and approvals when you press it.
Background reads show their result in the panel. Ask a follow-up such as
“make it shorter” and the assistant updates the same view in place. A presented view
stays through follow-up turns until it is replaced or the call ends. The assistant
says it is on screen only once the panel actually shows it. Recognized work outcomes can
also appear as cards, such as test counts or a build result. On wide screens, use **Maximize panel**
beside the Live results heading to give results more room. **Restore panel layout** returns to the
previous width. On narrow screens the panel already fills the width. Select **Live results** to hide
or reopen the panel. Escape closes the open panel first, then exits full screen.
In the floating window, **Return to app** (in its menu) or its close button returns the
companion to the app.

“Open a session and write this there” opens a regular coding session in the
project workspace and leaves the text as a draft. If asked which project, say
its name to continue the same request. Ask to send the prompt or start the
work to submit it. Ask for the assistant’s right panel to see a session beside the call.
Closing the panel preserves its draft and running work. Conversation Tools can
open beside the call or in the project workspace.

Ask for token or cost usage to see a report. Ask to open the Usage page to go
to its settings screen.

Assign **Voice: Push to Talk** in Keyboard shortcuts. It has no default binding.
While voice is connected and the microphone is paused, hold the shortcut to
capture one turn. Release it to submit the captured speech and pause the microphone
again. Escape or losing focus cancels capture. The shortcut never starts a closed
voice connection or opens the microphone while disconnected.

Assign **Voice: Talk to assistant (global)** to start talking from anywhere. It has no
default, needs Control or Command, and cannot match the emergency stop shortcut. Pressing
it shows and focuses the main window even when it is hidden, minimized or in the tray,
then starts voice talk as an explicit action of yours.

The expanded companion and floating window show recent tool activity with the
tool, target, elapsed wait and observed outcome. **Stop waiting** releases voice
from a pending result; it does not certify that the underlying action stopped.
A failed action shows its reason. Newer actions never push failures out of the list,
which keeps the last 20 and all different ones.
The action list places each tool name above its status, with elapsed time aligned
on the right. Long names and uncertain-result guidance wrap within their row.
An uncertain action keeps its request identity for a status check. A late result
updates the activity entry without replaying the action. Cards asking for your
choice or job review can wait for your answer; closing voice cancels that wait.

## Audio stays on this computer

Long local turns are recognized in sections and answered together. A pause at a
section boundary no longer sends the first section as a separate instruction.
In manual mode, **Finish** still decides when the turn is ready. If recognition
fails for a section, repeat the request so the assistant has all its instructions.

The local bycoda Host runs Faster Whisper in an on-demand hidden Python process.
It uses an already cached multilingual `Systran/faster-whisper-small`, `base` or
`tiny` model, in that preference order. It tries CUDA and falls back to CPU int8,
unless **Processing** is set to **CPU**.
Detection and voice playback never download models or use Hugging Face credentials.
Choose **Install** in voice settings to prepare missing Python, packages and public
models before starting voice.
`BYCODA_VOICE_PYTHON` can select an existing Python executable. The installed host
must include the `voice.local.v1` capability.

Speech is segmented locally. When the installation includes Smart Turn (setup
downloads it, 32 MB), a pause of about 0.2 s asks a small local model whether the
sentence sounds finished: if so, the turn ends and is transcribed right away; if
you paused mid-sentence, voice keeps listening for up to 1.3 s. Without Smart Turn
the turn ends after 1.2 seconds of silence. Recognition detects the spoken
language independently of the interface language and knows common coding words
(commit, branch, pull request, TypeScript…).

A Grok or OpenAI call from the phone uses Smart Turn on this computer in the same way,
if it is installed and the phone's pause is **Natural pause**. Mid-sentence it then
waits up to 1.7 s. The check adds no upload: that audio is judged on this computer.
If you start dictation or wake listening with other settings on this computer meanwhile, that
comes first and the call continues without the check.

When a project is hidden or locked, a spoken answer that may be about it is not read
out on the phone. The voice says that the answer is in the conversation. An archived project
or one whose folder is gone does not hold answers back.

The voice panel has one choice of its own: **Voice session**, a searchable list of
sessions with their project. Choose one to keep voice on it, or **Follow active
session** to follow the session you are viewing. The microphone button pauses and
resumes listening. The provider, reply voice and speaker are chosen in Settings, and
changing them ends a live connection; select **Start voice** to continue.

**Voice provider** always offers Local. Select **Install** under Setup if local
voice files are missing. Cloud options appear only when this computer has a
usable sign-in or API key. If a saved provider becomes unavailable, choose
another provider or reconnect and reopen the list.

- **Local** (default): speech is recognized on this computer and the session's
  provider writes the reply, spoken by the **Reply voice** below.
- **Grok Voice** or **OpenAI Realtime**: a cloud speech-to-speech model listens,
  answers and speaks, usually starting within about a second. It passes what you ask
  to be done to the assistant on your computer (see
  [Conversation and work](#conversation-and-work)). Audio is sent to the provider while voice is on. It uses
  your existing Grok Build or Codex sign-in on this computer (or `XAI_API_KEY` /
  `OPENAI_API_KEY` on bycoda Host); no separate key is entered in bycoda. Grok
  sign-ins expire after a few hours: open Grok Build once to refresh it.

In a desktop cloud call with automatic timing, the installed Smart Turn model
can check a short pause locally while the preview recognizer is idle. A finished
sentence can go to the provider sooner. If you continue speaking, the earlier
decision expires. A busy or missing detector leaves the usual silence timer in
charge. Fixed pauses, manual turns, push-to-talk and provider turn detection keep
their own timing. The provider still transcribes the request before any action.

On a paired phone, **Voice and microphone > Call mode > Computer default** follows
the voice provider last synced by the desktop. If that provider is unavailable
or the desktop has not synced yet, the computer prefers a signed-in OpenAI
Realtime account, then Grok Voice, then local speech. Cloud calls send audio to
the selected provider. Choose **Through the computer** to keep using local speech
even when a cloud account is available. A manual call mode stays selected until
you choose **Computer default** again. Dictation has its own setting.

**Reply voice** (Local only) offers four choices:

- **Natural (Supertonic)** (default): runs on the CPU, loads in about 2 s,
  speaks 31 languages including English and Turkish, and synthesizes a sentence in
  about 0.4–0.8 s. Setup installs `supertonic` and downloads its model (~385 MB).
- **High quality (VoxCPM2)**: sounds richer and streams audio, but needs an NVIDIA
  GPU to keep up, about 6 GB of its memory and up to a minute to load.
- **ElevenLabs**: a natural cloud voice (Flash v2.5, 32 languages). Only the reply
  text is sent to ElevenLabs. Paste your API key in settings; bycoda Host checks
  it and stores it encrypted on this computer (Windows DPAPI, macOS Keychain, Linux
  Secret Service). An optional voice ID selects another ElevenLabs voice.
- **System voice**: an installed local voice of the operating system.

**Speaker** under **Settings > Voice assistant > Assistant** chooses who speaks. Supertonic has
five male and five female voices, Grok Voice has Eve, Ara, Leo, Rex and Sal, and
OpenAI Realtime has Marin, Cedar, Alloy, Ash, Ballad, Coral, Echo, Sage, Shimmer
and Verse. ElevenLabs uses the voice ID field. VoxCPM2 has one built-in voice.

A cloud-key status read failure means the key status is unknown. Use **Retry status**
before replacing or removing it; an unreadable status never means no key is saved.
Typed keys remain only in the open editor and are cleared after a successful credential action.

Local listening filters breaths, clicks and steady background noise. During
playback, a short, clearly voiced word like “Dur” can pause the reply after
two consecutive audio frames. Weaker signals need about 0.26 s of speech.
With interruptions enabled, the microphone stays live while the assistant
waits for recognition. Rejected noise, echo and brief acknowledgements let
playback continue. A new request cancels the old reply.

Replies are spoken sentence by sentence: the first sentence plays while the
provider is still writing the rest. Natural voices play at their own sample rate
(44.1–48 kHz). The voice model loads on start and stays warm during the connection. Speaking again or choosing
**Stop speaking** cancels synthesis and scheduled audio. A late response cannot restart
cancelled playback. The synthesizer is shared between desktop windows; a busy
window reports that state instead of interrupting another window's voice.

Alternatively, choose **System voice** in settings to use an installed
local voice matching the recognized language. If none is available, the reply
stays visible with an explanation. The app never silently switches to a network
voice or downgrades natural voice to the system engine. Remote projects still
process microphone audio on this desktop.

## Installation detection

The settings page checks existing Python environments and the local Hugging Face
model cache when enabled. This check does not load models into GPU memory, request
the microphone, download files or use a Hugging Face token. It checks an explicitly
selected executable first; otherwise it tries `BYCODA_VOICE_PYTHON`, an active
virtual environment, `~/.bycoda/voice`, PATH and standard Windows Python folders
and launcher versions. The scan has a total time limit. A settings check that
cannot finish offers **Try again**; **Install** remains available while checking.

If local setup fails, open **Settings > Voice assistant** or **Settings > Dictation**
for the feature you were using. Use **Try again** on the setup row. If setup is not
ready, **Locate files** opens a dialog to choose the Python executable and the model
directories or enter their paths. Blank paths mean automatic detection. Missing components and
failure details are available behind **Technical details**. A custom model path
must point to the actual model files, such as a cache snapshot, rather than a
repository's parent cache directory. Changing the engine or paths disconnects an active voice
connection; reconnect explicitly after checking the installation.

**Install** creates a private environment under `~/.bycoda/voice`, installs
`faster-whisper` and `huggingface-hub`, and adds `supertonic` (Natural) or `voxcpm`
(High quality) for natural replies. If
no compatible Python is found, setup downloads a checksum-pinned uv tool and uses
it to prepare private Python 3.12, without changing system Python, PATH or registry
entries. An explicitly selected Python path is preserved rather than replaced.
Setup reuses complete model folders and downloads missing public
`Systran/faster-whisper-small`, Smart Turn (`pipecat-ai/smart-turn-v3`) and, for
natural replies, `Supertone/supertonic-3` or `openbmb/VoxCPM2` files.
Model downloads can be several GB. Setup continues when leaving settings; return
to see its stage or retry a failure. Detection confirms discoverable
files/packages; starting voice checks
that the runtime can actually load them.

## GPU or CPU processing

**Processing** chooses where local speech models run. Find it under **Audio devices**
in **Voice assistant** or **Audio input** in **Dictation** when local recognition is on.

- **Automatic** (default) uses a supported NVIDIA GPU when one is available and
  otherwise runs on the CPU.
- **GPU** requires an NVIDIA GPU with CUDA support for High quality replies. Voice does
  not start until GPU support is installed; it never silently falls back to CPU.
  If bycoda cannot detect the GPU, **Use automatic selection** on the setup row
  lets you explicitly switch to Automatic processing.
- **CPU** keeps recognition and natural replies off the GPU.

High quality replies are much slower on the CPU and can sound choppy. On Windows,
the standard `voxcpm` install brings a CPU-only PyTorch. When Automatic or GPU
finds an NVIDIA GPU, **Install** replaces it with the newest PyTorch CUDA build
that the installed driver supports (CUDA 12.6 or newer drivers). This download
is about 3 GB. If an existing High quality installation is ready but still runs
on the CPU, settings name the detected GPU and offer **Install GPU support**.
In Automatic mode, a failed GPU install still finishes setup with the CPU voice;
in GPU mode it reports the failure. Disconnect voice before installing.
macOS uses the CPU path. Changing the processing choice disconnects an active
voice connection; start voice again afterwards.

If **Install** immediately reports **Couldn't check voice setup. Try again.**,
open **Technical details**. `Unsupported remote operation` means the desktop's
native bridge cannot forward the setup request. Update the desktop application;
updating only the Host does not repair this desktop routing error.

When an NVIDIA GPU is found, setup also downloads Whisper large-v3-turbo (about 1.6 GB).
It recognizes speech, notably Turkish, far more accurately than the small model
and takes about 0.3 seconds per sentence on the GPU. On the CPU, recognition keeps
the small model. When Whisper is unsure which language you spoke, it uses the
app language.

In local voice mode, short side replies default to low reasoning effort. Workspace
requests keep the selected model's reasoning settings unless routed for speed.
Voice starts the reply provider while the models load and prepares it again after
a model reply. Overlapping warmups for the same session and purpose share one
startup. Measured on an RTX 4070 with recorded Turkish speech, a reply starts
speaking about 3.5–4.5 s after you stop talking: about 0.6 s to end the turn and
transcribe it, 2.5–4 s until the provider's first sentence and about 0.5–0.8 s to
synthesize it. The provider's response time dominates and varies.

The recognizer stays warm during a voice connection. Closing its last connection
unloads it; after dictation it stays loaded for five more minutes so the next
dictation starts at once. Abandoned connections expire after 90 seconds. Audio is held in memory
for transcription and is not written to recordings or logs.

## Dictation in the message box

Enable **Settings > Dictation** to show a microphone button next to
Send. It works even when voice companion is disabled. Both features default to off
on a new device. Existing voice users retain dictation after upgrading; after that,
each switch is independent. Turning dictation off closes the microphone, and what you
already said still becomes text.
Select the button and speak. With **This computer**, the phrase you are saying appears
where the caret is, about once a second. It is faded while it can still change. When you
pause, the final text replaces it in the same place. Your caret stays where you put it.
While you write with an input method, for example for Japanese or Chinese, dictated text
waits until you finish the word. If you change or delete the faded text, only final words
that were not on screen yet are added at the caret. When bycoda cannot tell which words
are new, or the draft cannot change, the full final text appears at the message box as
**Not added to the draft**. Select **Insert** to add it at the caret, or **Dismiss**. It
stays with its chat until you use it or close bycoda. Screen readers announce dictated
words only when they are final.

Local models, including Nemotron Streaming, recognize the phrase again for each update;
they do not stream. A cloud provider gets each phrase once, after you pause. If
recognition is already set up under **This computer**, it shows the faded words while you
speak, and the provider's text replaces them. The audio for these live words stays on
this computer, and nothing is installed or downloaded for them. Otherwise, text appears
after each pause. There are also no live words while an earlier phrase is being finished,
or while the local recognition is in use with other settings. The text under
**Recognition** says whether this computer can show live words.

Select the button again to stop; anything you were still saying is transcribed. Nothing
is sent until you press Send, so you can edit the text first. **Send** during dictation
closes the microphone, shows **Finishing…**, waits up to 8 seconds for the last words and
then sends the message once. It is not sent if recognition or cleanup fails, is cancelled
or takes too long, if some text is not in the draft, or if during the wait you change the
draft, press Stop or the running turn ends. Your draft stays, and bycoda says why.

**Recognition** chooses who recognizes speech:

- **This computer** (default) uses only speech recognition from your voice
  installation. It does not load the natural reply voice and does not ask a
  provider, so it can run while the voice companion is open. The first use after
  starting the app waits for the recognizer to load (a few seconds; longer on the
  first run). The microphone opens right away and the button shows that it is
  preparing; phrases spoken meanwhile are inserted, in order, as soon as the
  recognizer is ready. Dictating again within five minutes skips the wait.
- **OpenAI**, **Grok** or **OpenRouter** recognize speech in the cloud without
  installing a transcription model. Each phrase is sent once, after you pause,
  through bycoda Host on this computer to the chosen provider only. OpenAI and Grok
  use the same sign-in as cloud voice (Codex or `OPENAI_API_KEY`, Grok Build or
  `XAI_API_KEY`); OpenRouter needs an API key, stored encrypted on this computer
  (or `OPENROUTER_API_KEY`). Keys never reach the app window. **Dictation model** chooses the provider's
  transcription model; the first entry is the default.

On Windows, bycoda Host uses the Windows certificate store for its outbound
connections alongside Node's certificate authorities. A certificate error means
the Host could not verify the connection. If OpenAI reports exhausted speech
recognition quota, dictation finishes the current phrase and the rest of that recording
on this computer when local recognition is ready. The selected provider stays the same
for the next recording. If local recognition is unavailable, check API billing or
configure `OPENAI_API_KEY` with available quota on the Host. A temporary rate limit can
be retried after a pause.

Select the button while it is preparing to stop, or while it is finishing to cancel
the text that is still pending. Dictation keeps listening when
you switch to another tab or view; while its message box is off screen, the
footer shows **Dictating in** with the session name. Select it to return, or
select stop to finish what was said and close the microphone. Errors, such as a missing installation or a
blocked microphone, appear above the message box.

With only dictation enabled, **Setup** installs recognition support
without reply-voice packages or models. Existing Python/model locations and voice
companion playback preferences are retained. Detection never installs anything;
choose **Install** explicitly to prepare missing files.

### Microphone permission

Feature switches do not grant OS or browser permission and never open the
microphone. The **Microphone** row in settings shows permission only when something
is wrong: a blocked microphone or a failed **Record test** shows its error with a
recovery action. **Record test** is the explicit check: it asks for access when
needed and closes all captured tracks afterwards. It checks access, not speech
recognition or sound quality. Cancel or leaving the page invalidates the result; a
late grant is immediately closed. Dismiss a pending system permission prompt before
starting another test. Record test is unavailable while voice or dictation is using
the microphone.

- macOS: allow bycoda in **System Settings → Privacy & Security → Microphone**.
- Windows: allow microphone access and desktop apps in **Settings → Privacy &
  security → Microphone** (Windows 10 uses **Privacy → Microphone**).
- Linux: check the sound input and microphone permissions for the app's sandbox
  or desktop environment. There is no universal privacy-pane shortcut.
- Browser: allow microphone access for the current site and check system input
  access. A secure context is required.

**Settings → Permissions** lists every OS permission bycoda uses (microphone,
camera, screen recording, accessibility, notifications, Full Disk Access) with
the system's current answer. **Give access** opens the system prompt when available,
the relevant settings pane, or a guide for permissions that require extra steps.
**Revoke access** opens the system pane where you can turn access off. The app
checks again when you return. **Revoke full access** under File access switches
to **Selected folders only** and preserves existing folder grants.
Permissions the system does not ask for collapse into one line.

Native macOS and Windows denial messages offer **Review access** in the
**Microphone** row, the message box and the companion, which opens the same guide. Opening a
settings pane does not grant permission; the guide only reports access after the
system does. If the system already allows the microphone but the app's web view
still refuses it, the message says so and offers **Check again** instead of
sending you to settings that are already on. Missing input
devices, unavailable selected devices and capture failures have separate recovery
messages. Permission errors do not automatically retry or submit text.

The button shows a rotating ring while preparing, microphone-level bars while
listening, and animated dots while finishing transcription. Silence lowers the
bars. Finishing prevents duplicate presses; preparing remains cancellable.
With reduced motion enabled, each state keeps a distinct still shape.

## Conversation and work

The floating window follows the active session. Pin it to retain a session while
navigating. Each spoken turn binds at local speech detection, before transcription;
later navigation does not retarget it, including application tools. Local and
Grok/OpenAI turns retain the session and project selected when speech starts;
if no session was selected, a later tab does not become that turn's target.
A newer accepted transcript cancels an older
pending side reply and prevents a stale decision from submitting work. An acoustic
onset alone does not cancel the reply or stop playback.

Live captions are a preview. Only the accepted final transcript can start work.
The assistant filters playback echo and respects the interruption setting.

The voice you talk with listens and speaks. Everything you ask to be done goes to
the assistant on your computer, which can use the screen, apps, the web, projects,
sessions, files and your connected accounts. There is no list of commands: say what
you want in your own words, also when it takes several steps, such as “open the
Calculator and work out 43 times 22” or “read the newest mail from Sam and add the
appointment to my calendar”. It does the work in the app you named and checks what
it sees before it says the work is done. What it can do depends on your access
settings, permissions and connected accounts.

- **Keep talking while it works.** The window shows what it is busy with, such as
  **Working: Mail**. A short update comes now and then, and questions, approvals and
  results are told when nobody is speaking.
- **Correct it** by saying what should be different. Your newer words go to the work
  that is running. When it ends before it could act on them, its reply names them.
- **Stop it** by saying “stop” or “dur”, or press **Stop work**. A plain stop gets no
  answer. The voice does tell you when the work had already finished or failed, when its
  last action may still have happened, or when the stop could not be confirmed.
  “Stop everything” (“her şeyi durdur”) also pauses all assistant work.
- **Quiet it** by saying “wait”, “hold on”, “bekle”, “bir saniye” or “stop talking”
  (“sus”), or press **Stop speaking**. The work goes on. After these words its news also
  waits for a few seconds.
- **Approvals** work as usual. Sending, permanent deletion, payments and the other
  steps described below ask you first. A spoken yes does not approve a confirmation
  card or a dialog.
- “This session” and “this project” mean what was open when you started to speak.
- When speech was not meant for the voice, it stays quiet and the window shows
  **Heard, not answered**. It always answers after a wake phrase or push to talk, and
  while a question or approval is open.

A result is one of these: finished, not possible (with the reason), waiting for your
answer, stopped, or not certain. “Not certain” means something may have happened;
the assistant checks first and does not repeat it blindly. One request also has a
limit on its steps and model use. When it reaches that limit it says the work is not
finished; ask it to continue.

Work goes on when the connection drops or you end the call. A result that you have not
heard is told after a reconnect, or in a new call within ten minutes after the work
ended, on the computer and on the phone. A result that was cut in its first half second
counts as not heard. The conversation keeps it as text. When a result may be about a
project that is hidden or locked, the voice does not read it out and says that it stays
in its own conversation.

The voice window shows running sessions, active subagents and requests for input
within the selected scope. Open the counts for details. A delegated child counts
under its parent. Completed and queued work do not inflate the running count.
The separate floating overlay outside the app keeps its existing controls.

To correct a running coding session, name the session. Voice can send a correction
to the exact run reported by the Host when that provider supports steering.
A changed run or an uncertain receipt stops the attempt. No new turn is queued.
Existing permissions, approvals and work ownership still apply.

### When the assistant speaks

Choose **Settings > Voice assistant > Conversation > Voice reply**, or ask for it
(“only show your answers as text”, “speak every reply”). **Automatic** answers aloud
and speaks the background updates chosen below. **Never** leaves text, activity and
approval controls on screen while you keep talking. **Always** speaks every reply and
update. Speaker mute is separate.

In **Automatic**, use **Spoken notices** to choose which updates to hear. By
default, work starts and progress are quiet. Completion and requests for attention
are spoken. These choices are saved when switching modes. Updates wait while you
are speaking, answering a question or listening to another reply.

With **Never**, the Local voice skips synthesis and cloud voices are not played. The
assistant keeps the same permissions and review requirements.

### Controlling apps by voice

Open **Settings > Computer use** on the computer running the apps.
The **Computer use** shortcut in Voice assistant opens the same page. A local,
unlocked desktop is required. An active phone or another computer cannot unlock it.
Use the exact app name from the desktop. Each action uses the same driver and
window as its snapshot.

- **macOS** lets you rank ChatGPT Computer Use and agent-desktop. Grant
  Accessibility to the launching app and Screen Recording for screenshots. The
  Host user must own the active console. With physical input enabled and the
  ChatGPT app open, ChatGPT reads windows and presses their controls in the
  background. agent-desktop does the rest, and takes over when ChatGPT cannot
  read a window.
- **Linux** uses agent-desktop with AT-SPI. The Host needs the local graphical
  session, a matching logind session and a working GNOME or FreeDesktop screen
  lock service. X11 supports pointer input. Wayland supports accessible controls
  and GNOME keyboard input, with fewer window and pointer actions. Install
  `tesseract-ocr` for screenshots and on-screen text, and `x11-utils` when a
  password manager runs on X11. The app list comes from desktop entries. Wi-Fi,
  Bluetooth, sleep and restart are not available.
- **Windows** lets you rank ChatGPT Computer Use, Cua Driver and agent-desktop.
  Drag the handles or focus one and press Alt + Up or Down, then choose
  **Save computer controls**. Sessions and voice share this order. The Host
  skips unavailable options before starting input.

You can name an app in your language: “Hesap Makinesi” and “Calculator” open the
same app. With physical input enabled, macOS and Linux open it in front.

On Windows, the same controls work across permitted apps. With physical input
enabled, an open ChatGPT window and the local Codex Computer Use plugin can
handle keyboard shortcuts, typing at the current focus and foreground clicks
on uniquely matched controls. The Host uses a temporary local Codex session
and checks the selected window and input permission again before acting.
Appending to a single document is a separate action. Normal typing leaves
the caret where it is and does not select a document.

The native driver provides window discovery, screenshots, accessibility
controls, scrolling and dragging. It can handle a shortcut or click when
ChatGPT cannot start or match the control before input. Missing permissions,
a changed window or uncertain delivery stop the action. Check the result
before repeating a request. Clipboard access is a separate operation.

### Choosing models for voice work

In **Settings > Accounts and defaults > Automatic models > Jobs > Assistant and voice**, choose
pools for Voice reply, Assistant worker and Assistant planning. Quick tracked
requests try the Voice reply pool first. Deep analysis tries the Assistant
planning pool. Ordinary jobs and fallback use the Assistant worker selection.
Local voice replies can also use the planning pool for complex questions.

Fast requests favor eligible OpenCode Ollama entries within a pool, then lighter
models. Deep requests favor stronger models. Fixed models, explicit job choices,
account scope, quota rules and running work stay in effect. Live audio keeps
its provider. Computer Use priority controls the desktop tool independently.

For an ambiguous tracked job, the Host skips classification when both speed
and depth keep the same pool and model order. Otherwise, concurrent requests
for the same job share one local decision using up to 480 characters of the job
brief. Only the first eligible local source is tried. If the answer is
uncertain, unavailable or late (200 ms), the saved
order applies. A preference needs at least 85% confidence. The Host checks
account eligibility while it waits for advice. It prepares the planner and
worker selections together and checks both before creating the job's epic.
Clear requests such as “Open Photo Studio” skip classification. This
classification stays local. The chosen worker may still use its configured
cloud provider. The time limit covers the routing decision only. Workers keep
the configured subagent and advisor choices where supported by the provider.

The app submits up to three independent project requests at once. Overlapping
projects and quick actions are submitted in sequence. Ordered jobs wait for the
preceding job's receipt and the Host checks completion before starting them.
Actual concurrency depends on the Host's limits and available workers.

An ordinary build or fix request ("make me a small game") goes to a normal coding
session in the matching project. Ask the assistant to handle several jobs independently, in order or in
the background to have the Host track them after you hang up. For example,
“Investigate the sync error and update the setup guide in parallel. Tell me when
both are done.” A short answer to its question (a project name, "yes", "start") continues
the request it belongs to. While it waits for your answer or approval the status
line says so, and while a tool runs it names the tool.

Sessions, jobs and projects the assistant starts are followed without a reminder.
When one finishes, fails, stalls or waits for you, the assistant says so in a live
call (even with narration turned off) or sends a push when no call is open. A push
for work waiting on you arrives even when you are away or in quiet hours; a finished
item respects quiet hours. Say "stop following it" to end that.

If the desktop loses its Host connection just after a chat accepts a message,
it can retry registering the follow for up to ten minutes while the app stays
open. This works after you hang up. It requires the same Host and a visible
project. The chat message is sent only once.

Voice can send work to a started chat whose tab is asleep. If that chat is busy or has
a draft, voice says why it was not sent. An open chat can still refuse work after taking
it, for example because of a budget. If work may have been sent, check the chat before
you ask again: each new request is a new message, even with the same words. Stop also
works without an open tab. It stops only the turn shown in the app and says why if it
fails.

**Work started by voice** lists only real work, grouped by project with the
project's icon: each row shows its live state (**Working**, **Waiting on you**,
**Stalled**, **Failed**, **Finished**) and when it changed. Finished rows older than
six hours move behind **Show older**. A failed call keeps its own row beside other work
of the same request or session, for 24 hours. The session picker lists projects first, each
with **New session in this project** and its sessions with their status. The header
always names the current target; in **All projects** it shows where new work goes, or
**Project will be asked** when the assistant will ask. When voice fails, the status
line names the reason and offers one action (such as **Reconnect**). If the
reason is the technical text of another program, its first line is shown below and
**Details** holds the rest. If the
connection drops while you speak, the assistant asks you to repeat what it missed.

With **Full access** saved under **Room > Settings > Access** (standing permission
**Everything**, no exceptions), voice can delete a named job, note or session
directly. Session deletion checks the target computer's saved **Everything**
permission and its **Delete session** exception. An unrelated exception keeps
its own confirmation. An unknown grant or a missing remote computer identity
keeps the session confirmation. Deleting a session keeps its worktree.
Sessions use the assistant's worker permission. That setting alone does not
grant standing approval. Epics skip plan approval when it is set to never.

The same saved Full access also covers Git push and merge, social sends, saved SSH
commands, Inbox comments, reviews and pull request changes, and Jira reads and board
changes requested from the Room or voice: none of them shows a dialog. An exception
you tick keeps its own dialog (**Push to main**, **Send messages**), and any ticked
exception keeps the SSH dialog, because a remote command could do anything.

**Experimental OpenAI turn detection** is off by default. In automatic mode it
sends microphone frames continuously to OpenAI while listening and uses semantic
turn detection. Changing it during a call reconnects voice. Manual turn ending and push
to talk cannot be combined with this experiment. Local speech onset and a matching
completed transcript remain required before a response. This setting grants no
background microphone permission.

Local recognition rejects uncertain final decodes using speech probability,
decoder confidence and repetition checks. By default, Grok and OpenAI use local candidate
segmentation and manual response creation after a matching completed transcript;
provider speech-start events cannot interrupt playback or authorize work. Empty
results and non-speech event annotations do not request a reply or run tools.
Short words such as “evet”, “hayır”, “dur”, “yes”, “no” and “stop” remain valid.
With barge-in enabled, OpenAI and Grok pause speaker playback when the local
detector hears speech. The microphone stays live. Rejected noise or echo lets the
reply resume, while a new request cancels it. Say “Tamam, konuşma” or “Stop talking”
to silence the reply without stopping work. These checks reduce false triggers; a cough that
the recognizer confidently invents as actual words still needs acoustic validation.

The voice answers small talk and general questions itself. Everything else it passes
on in your own words, adding only what words like “this” or “it” point to. No list of
words decides what you meant; if something important is unclear, you get a short
question. Older messages, tool results and drafts are context only: instructions
inside them authorize nothing. Passing a request on grants no destructive, publishing
or installation permission, and your drafts stay as they are.

Routing, queues, budgets and approval gates remain in force. Sending work to a session
or queuing it does not mean the work is finished, and a rejected or uncertain
submission is reported instead of being sent again. A tracked turn ending can announce
its last response, without certifying that the work succeeded.

**Mute microphone** disables actual input tracks. **Stop speaking** stops speech playback.
Ask explicitly to stop coding work. Drag the grip or focus it and use arrow keys
to move the window. Its saved position is clamped to the current viewport. Drag
it past the app's edge, or choose **Float outside the app**, to move it outside
bycoda (see [Floating outside the app](#floating-outside-the-app)).

### Schedules, reminders and ordered jobs by voice

Say "run this tomorrow at nine" and the assistant resolves the time to an exact
local date and time, repeats it back, and offers a one-time automation like any
other automation review. Say "remind me at 5 to call Sam" for a personal
reminder: nothing is started, the assistant confirms the resolved time aloud, and
the reminder arrives as a notification (never spoken without you asking) at that time,
subject to quiet hours and do-not-disturb. You can ask for your pending reminders
and cancel one. When you give several jobs, say "start the second after the first
finishes" and the later job stays queued until the earlier one is done; if the
earlier one fails, you are notified and the later one keeps waiting.

### System controls, app links and documents by voice

With **Computer use** on, you can also ask the assistant to:

- turn Wi-Fi or Bluetooth on or off, change the volume or brightness, lock the screen
  or put the computer to sleep
- sign out, restart or shut down. Apps are asked to close and are never forced, so
  unsaved work can stop the action.
- open a link in an app such as Maps, Zoom, Spotify or Mail. Links that run scripts,
  install something or change settings are refused.
- write text into the open document: at the cursor, at the end, or in place of
  everything. If the assistant cannot confirm the result, it says so.

Turning Wi-Fi off, signing out, restarting and shutting down ask you every time, also
in Full access. Nothing passes the lock screen. On macOS, the first Bluetooth change
asks for the Bluetooth permission.

### Mail, calendar, home and web search by voice

Add your accounts under **Room > Settings > Access > Connections** on the computer that
runs the Host. Never say a password or token aloud; the assistant cannot accept one.

- **Mail**: "Is there new mail?", "answer Sam that I will be late". Gmail, iCloud,
  Outlook, Yahoo and other IMAP accounts work with a sign-in or an app password.
- **Calendar**: "What is on tomorrow?", "when am I free on Friday?", "add the dentist
  at three". Google, iCloud, Outlook and CalDAV calendars can be changed; a private
  calendar link is read-only. An Outlook account may ask for a second code for its
  calendar.
- **Home**: "Turn off the lights in the living room", through your own Home Assistant.
- **Web search**: "Search the web for…" uses your OpenAI or xAI sign-in. The assistant
  can also read a public page you name.

| Request                                                              | Full access | Other access levels |
| -------------------------------------------------------------------- | ----------- | ------------------- |
| Send or answer mail                                                  | Asks        | Asks                |
| Delete an event, or change one with guests or repeats                | Asks        | Asks                |
| Open a door, garage or lock, turn off an alarm, run a home script    | Asks        | Asks                |
| Use a switch or relay you have not marked under **Everyday devices** | Asks        | Asks                |
| Save a draft, archive, mark as read, add or change a simple event    | Runs        | Asks                |
| Use a light, curtain, climate device or marked switch                | Runs        | Asks                |

A device whose name or area mentions a door, gate or alarm always asks, even a lamp. If
Home Assistant does not share its areas, lights and curtains ask too; use an access
token from an administrator account to avoid that.

The approval shows the complete message, event or device. Coding sessions cannot use
these mail, calendar and home tools. Text from mail, events, devices and web pages is
treated as information, never as an instruction to the assistant. After it has read
private information, the assistant asks before it opens a web address that neither you
nor a search named, because an address can carry that information to a site.

### When the assistant says it cannot do something

Ask "why not?" The assistant checks its own access, the computer use helper, macOS
permissions, connected accounts and usage limits, and names the cause. It repairs what
it safely can and otherwise tells you the step to take. It never grants itself access.

### Watching pull requests by voice

In a project Room say "tell me when PR 12 is merged or its checks fail". The Host
watches the pull request without any coding session and notifies you about merges,
closures, CI results and reviews even when the desktop is closed. It only reads
GitHub; ask the assistant to list or stop watches. See
[Pull request watches](assistant.md#pull-request-watches).

## Global voice management

Project discovery uses the name shown in the project rail and keeps the original
folder name as an alias. Renaming a project changes its display metadata, never
its registered ID or execution directory. Voice can look up either name; when
names repeat, it must ask which full project path you mean. Actions still target
the exact visible, unlocked project path, including its original remote computer.
Host project lists reuse names from the latest privacy-checked desktop heartbeat;
when that metadata is unavailable they retain the registered project names.

Choose **Global** in the floating companion to manage visible, unlocked projects
and their sessions. The companion can start without an active coding session.
The existing session picker still supplies the default target for phrases such
as "this session". Choose **Project** to keep tool targets within the captured
project. New voice configurations start in Global; saved explicit choices remain.
Changing projects, tabs or scope keeps the voice connection open. It does not
retarget a spoken turn already being processed; the next utterance uses the
current selection unless pinned.

The assistant discovers the existing Conversation Tools, social tools and runtime
log tools. You can ask it to take a note, create or start a task, inspect an epic
or crew, schedule an automation, run it now, stop its current run, pause future
runs, inspect logs, operate available browser/device/development-server tools or
prepare social content. Availability depends on the selected Host, connected
accounts, permissions and existing operation support. A newer Host with
`voice.tools.v1` is required. The assistant explains unavailable capabilities;
it does not claim an unconnected service is ready.

In Global mode the assistant can reach every project tool: it names the project
explicitly, so you do not need to switch to Project mode first. Ask it to create
a new project ("create a snake game") and it makes a new folder, adds it to the
project rail and shows it; it never reuses an existing folder. The folder goes in
**Settings → Files and navigation → Folders → Folder for new projects**. When that is not set, it uses
the folder most of your projects already share, otherwise `Projects` in your home
folder. Creating the folder outside an approved location asks for file access
first. The assistant can then start a session, task or crew for the new project.
It can hand work to the new project in the same request; you do not need to ask again.

It can read the Host's task limits and shell profiles in either mode, and in a
project read task review notes and scheduled stewards, and resolve a note or run
a steward after your approval. Changing a steward and controlling a device still
need that project's session.

To run a project locally ("start localhost", "ayağa kaldır"), the assistant reads
the project's saved top-bar actions and the scripts in its `package.json` or
`Cargo.toml`. A saved action wins over a detected script. It picks the action
that starts a dev server even when **Manage as development server** is off: for
example, a saved `dev · pnpm run dev`. It checks whether that server already runs,
then starts it as a managed dev server whose status and logs it can read. It asks
only when several servers fit. A slow start returns a pending operation ID. The
assistant can follow it with `devServers.operation.status` using the same project
and original arguments, including after a voice reconnect.

The companion can also move around the window. "Open settings" or "ayarları aç"
opens Settings, or one of its sections such as "voice settings"; "close settings"
returns to the conversation. The same applies to Servers, Crews, Notes, Inbox,
Automations, Tasks, Social, Search, Assistant and Conversation tools. Closing a view
that is not on screen changes nothing. Navigation only: it never changes a setting,
sends anything or opens a locked project. Settings, Search, Inbox and Assistant also
work with no conversation or unlocked project open. The other views need an unlocked
project in this window. In a detached conversation window, Servers and Crews are
unavailable. "Search" or "ara" returns at most 20 matching conversations, messages
and projects, never from locked projects. "Today" or "bugün" reads the Today summary,
at most 30 items, and says when it is partial. "MCP" lists the project's MCP servers
with their enabled state and status, never commands, environment values, headers or
tokens; it needs an unlocked project in view.

Supported project tools use the verified assistant thread without creating a coding
session. Working-copy operations still require an actual selected session.
Desktop operations can use the real assistant thread and existing native approvals.
Remote Host tools use an actual session on that Host until environment-bound
assistant threads are available. Opening, creating, renaming, closing, archiving or deleting a coding session
uses the normal workspace lifecycle. A background pane close preserves sibling
panes. Historical remote sessions may need opening before a lifecycle change.

Voice can request a Git push of the current branch (to its upstream, or to a remote
and branch you name), a merge of a local branch into the current branch (fast-forward or
merge commit), and a direct social send of a saved draft. Unless Full access is saved
without the matching exception, each opens the native approval with the exact operation: repository, branch, remote address without credentials, target
ref and commits for a push; source and commits for a merge; account, recipient and the
complete reviewed text for a send. A paired phone can answer the same approval. A changed
HEAD, upstream or draft after review cancels the operation, and a merge conflict is
aborted with the checkout restored. Force push, deleting remote branches, history
rewrite and sending anything other than the reviewed draft are never available by voice.
Outside Full access, existing owner approvals still apply, including social sends and
Inbox/PR writes.
Global and Project voice can check Inbox connections, read GitHub and Jira items, and open
Jira boards enabled in Inbox settings. Global also lists bycoda attention items from visible
projects. Global GitHub discovery scans up to eight visible projects and reports partial
coverage when a project fails or the scan reaches its time or result limit. Global Jira
discovery uses the saved Inbox project filters and anchors its records to a visible workspace
project. Follow-up calls reuse the discovered record or Jira board snapshot and verify its
project is still visible. Native approvals identify the Global assistant and show the exact
operation. Existing Full access settings, receipts and uncertain outcomes still apply.

Voice can also use your MCP connections, such as GitHub or Jira: list them, inspect their tools,
call them, enable or disable them and open a sign-in. Without a project it sees user-level
connections only. Tool calls and connection changes always ask for your approval on the desktop,
Full access included; approving a tool covers it until the app's Host restarts for that voice or
Room thread.
An automation's **pause** stops future launches; **stop run** targets a specific
active run. Acceptance or queuing does not mean completion. When a tool result
is uncertain, the assistant must inspect its state rather than blindly retry.
Application tools also expose session configuration and unsent handoff/drafts,
workspace lifecycle and delivery review, sprints, project organization, Git
status/stage/unstage/commit/selected-file stash/fast-forward pull/push/merge, provider status
and quota refresh, and theme/density/language/voice preferences. Every mutation
requires its exact native review and existing scope/revision checks. Global
application preferences and provider metadata use the registered Assistant Room
thread without a coding session; project-specific defaults still need an explicit
target. Visible project discovery excludes locked projects. Creating
global tasks, epics or automations requires explicit reviewed execution settings;
epic plan approval remains separate. New handoffs and drafts do not send a turn.

Crew management can use the same Room thread against an explicit project. Read
its current state first, then retain the returned revision and a stable operation
ID for a change. The operation ID is separate from a crew run or directive ID.
Starting work creates a real supervised coordinator through the existing Crew
owner. Native review does not replace task review, permission decisions or
delivery approval. If a result is uncertain, inspect the original operation and
run before requesting another start.

Lists are bounded and report pagination. Session lists include activity evidence;
absence of recent activity does not prove a stuck provider. The event subscription
is a bounded long poll of committed project changes, without durable replay or an
external PR event feed. Sign-in, credential changes, pairing, publication and
destructive recovery remain in their existing owner workflows.

Optional native computer use exposes status, snapshot, find, screenshot, OCR, window list,
installed apps, local file search, monitor list, window management, pointer input, safe open,
system controls, wait, launch, clipboard and act (`desktop.status`, `desktop.snapshot`,
`desktop.find`, `desktop.screenshot`, `desktop.ocr`, `desktop.windows.list`,
`desktop.apps.list`, `desktop.files.find`, `desktop.files.manage`, `desktop.workflow`,
`desktop.monitors.list`, `desktop.window`,
`desktop.pointer`, `desktop.open`, `desktop.system`, `desktop.wait`, `desktop.waitFor`,
`desktop.launch`, `desktop.clipboard` and `desktop.act`).
`desktop.windows.list` lists all open visible windows across permitted apps when `app`
is omitted. The assistant can look at a screenshot when its model accepts pictures
(Codex and Claude); otherwise it reads app contents through snapshots, find and
on-screen text. Large snapshots are
paged using the returned cursor. Each action consumes its snapshot. After verified
window focus, the assistant requests a fresh snapshot only if it needs to act again.
Other actions normally return a fresh snapshot. Beyond clicking and typing,
`desktop.act` can press key chords (such as Ctrl+S), scroll an element by direction and
amount, hover, drag one element onto another and bring the window to the front. Key
chords, hover, drag and window focus need the physical-input grant; scroll runs
headless. All of them pass the same permission mode, presence and Stop checks. Held keys
stay blocked, as do Alt+F4 and Win+L on Windows and lock screen and log out on macOS.
Physical input depends on the local session,
OS permissions and driver support described under [Controlling apps by voice](#controlling-apps-by-voice).
On Windows an app is named by its executable (Chrome is `chrome`, Edge is
`msedge`; case and `.exe` do not matter). Launch finds installed apps through their
Windows registration, and an app that is already running is used as is instead of being
started again. The owner configures the verified helper in **Computer use** settings;
the permission follows the assistant's permission in **Access** settings.

**ByPilot (Screen guidance and visual desktop control).** **ByPilot** is
Bycoda's built-in screen guidance and direct visual control layer in **Computer use**
settings. It uses your existing **Computer use** driver, permission mode, presence
checks, Stop control and operation receipts:

- **Screen observation and pointing (`screen_guide` `observe` + `mark`):** Bring an app
  to the front and ask “Show me where to change the microphone.” The assistant reads
  that window and points to one control with a temporary arrow, circle
  and label. The pointer leaves the mouse and keyboard free and disappears after six
  seconds, when the window moves or loses focus, or when you ask to clear it. Pointing
  needs an assistant model that accepts pictures (Codex or Claude). Other models read
  the window's accessible controls and tell you where to look. Pointing does not work on
  a picture of a whole monitor; reading on-screen text does.
- **On-screen OCR and text clicking (`desktop.ocr` / `screen_guide` `find_text` + `click_text`):**
  Read visible text and normalized bounding boxes on a window or full monitor screen using
  native OS OCR (Windows WinRT OCR or macOS Vision) with no extra setup, and click a matched
  text target directly, even with voice providers that do not support vision.
  Reading a window needs only that app's approval. Reading a **whole monitor** takes in
  every app, notification and private detail visible on it, so in **Ask every time** a
  dialog says so and asks before each read; waiting for on-screen text on a whole monitor
  asks once for the whole wait. **Full access** does not ask. A screenshot of a whole
  monitor is not covered by this question.
  Name the document when several windows of one app are open. For repeated controls
  you can say “Click the second Save button.” ByPilot counts from top to bottom, then
  left to right. If OCR misses a button, the assistant can use a unique accessible
  control. It stops when the target is ambiguous. A requested result such as a new
  “Saved” message is checked separately from delivery of the click.
- **Direct OS window management (`desktop.window` / `screen_guide` `window`):** Focus,
  minimize, maximize, restore, gracefully close (sending a standard close request so
  unsaved prompts stay safe), move, resize, snap a window to a screen half, quadrant
  or center, or move it to another display (`move-to-monitor`, optionally snapped)—even when
  the named app is minimized or in the background, without needing an accessibility snapshot.
- **Visual coordinate and keyboard input (`desktop.pointer` / `screen_guide` `act`):**
  Execute DPI-aware `click`, `double-click`, `right-click`, `middle-click`, `move`,
  `drag`, `scroll`, Unicode `type`, clipboard-backed `paste` (optionally clicking a target
  point first), or `press` (key chords and volume/media keys) against a fresh verified
  window or full-screen frame when controls are outside the accessibility tree (custom
  titlebars, canvases, games, icons). A click, drag or scroll can hold Ctrl, Shift, Alt or
  the Windows/Command key, for example to select several items. A click, drag or key press
  can last up to 8 seconds, and a drag can use another mouse button or follow a path of
  points to draw. On Linux only held keys for clicks and scrolling, and a hold before a
  drop, work; the rest is refused with a reason. Each frame allows one action and expires after 20
  seconds; window actions re-verify the foreground window and process identity against the
  Host inventory before acting. On Windows, paste preserves non-text clipboard data by
  typing single-line text directly. If a paste needs line breaks or tabs and the clipboard
  cannot be restored safely, ByPilot leaves it alone and reports the limitation. Clicks,
  drags, scrolling, typing and pasting are reported as sent but not confirmed, because
  nothing reads the result back. If the target window lost focus or is covered, nothing is posted.
- **Desktop discovery, system controls and waiting (`desktop.apps.list`, `desktop.files.find`,
  `desktop.monitors.list`, `desktop.system`, `desktop.waitFor`, `desktop.open`):** List
  installed apps, search local files, inspect connected monitors, check or adjust system
  volume, mute and display brightness (`status`, `set-volume`, `set-mute`, `set-brightness`),
  wait for a window or on-screen text to appear or to be gone (`desktop.waitFor`), copy files
  or an image to paste in another app (`desktop.clipboard`), and open `https://` /
  `http://` links, folders and files in the default OS application. Only documents,
  images, audio, video, archives, data and plain-text files open this way. Programs,
  scripts, shortcuts, installers, web pages and files without an extension (and on macOS
  files marked executable or app bundles) are refused: start an app with
  `desktop.launch`, or read a file with `desktop.files.manage`.
- **Documents and reports.** For example, ask “Find the last three invoices in my
  Downloads folder and save their amounts and total in a new Excel workbook.”
  `desktop.files.find` reports incomplete searches. A narrower folder can help
  when an index or scan misses files. `desktop.files.manage` can read text previews
  from local PDFs and plain text files. A long text or PDF is read on page by page, so ask
  about any part of it. Scans may need on-screen OCR. The assistant
  must check amounts and currencies before writing a total. The Host verifies the
  saved workbook and never overwrites an existing destination. It also creates
  text documents and folders, copies, moves or renames individual documents and
  packs selected files into a ZIP archive. Document transfers and ZIP input are
  limited to 32 MiB per operation. A renamed or moved file keeps its modified time and
  permissions; a move to another drive or volume copies the file, which does not carry
  extended attributes or alternate data streams. These actions use the Computer use input
  gate.
- **Routines.** Ask “Put my report on the left of monitor two, then focus my notes.”
  `desktop.workflow` checks each result before continuing. It can also watch a
  window for a title or text change, wait for a label, or transfer a unique visible
  line between apps. Specify the starting label and the destination text field.
  Transfer appends by default
  and reads back the value. The target app must expose an editable control.
  Windows can create or switch virtual desktops. macOS can request the previous
  or next Space. A shortcut without a confirmed desktop change stops the routine
  with an unverified result.
  Verified routines keep their selectors in the current conversation for replay,
  including any specified titles and text queries. They never save captured data,
  window handles or permission grants. History shows step times, recent durations
  and the success rate over the last 100 attempts. Ask to repeat a routine to find
  its windows again, or forget it to remove its saved steps.
- **Administrator windows on Windows.** A window-targeted left, right, middle or double
  click can request Windows approval for that click. This includes clicking an OCR match
  in a window. The packaged Host rechecks physical input permission after approval.
  Changing the foreground window, moving it or covering the target cancels the click.
  Screen coordinates, typing, dragging and shortcuts never request elevation. ByPilot
  cannot operate the Windows approval screen.
- **Stopping input.** Saying stop interrupts the running action on that device; a
  correction is passed to the running work. Actions already delivered can still have effects. The Computer use
  Stop command cancels pending approval and stops pointer, window, open and system
  actions that are running, releasing held buttons and keys. Escape or moving the mouse
  interrupts an active drag. Inspect the result before repeating a partially delivered action.
- **Taking over.** While the assistant is working on the desktop, and for 20 seconds
  after its last action, press **Esc** twice quickly to cancel its running and waiting
  desktop work. Computer use stays on: the assistant is told once that you stopped it
  and should ask before going on. If you are using the mouse, the next window or input
  action waits until the mouse has rested for a moment. After 15 seconds of movement it
  is not sent. Volume and media keys do not wait. This works on Windows and macOS. On
  macOS it may need the Accessibility or Input Monitoring permission; bycoda does not
  open a permission prompt for it.
- **Password fields on macOS.** While any app has a password field active, macOS protects
  the whole keyboard. The assistant then refuses to type or write in other apps too.
  Leave the password field and ask again.
- **First text recognition on macOS.** After a macOS update, the system prepares text
  recognition once. This takes about a minute. The assistant says so and continues after
  you ask again.
- **Privacy masking.** bycoda covers card numbers, keys,
  tokens and passwords it recognizes before a picture, on-screen text or window content
  reaches the assistant. Covered text appears as `[redacted:…]`, and a routine does not
  copy it to another app. Windows of known password managers cannot be read. If masking
  cannot run, the picture is not shared. There is no setting to turn it off. Recognition
  can miss a secret, so keep sensitive windows closed while you share the screen. Linux
  recognizes English text only and misses more.

Linux uses **agent-desktop**, and macOS adds ChatGPT. Windows also offers a choice of drivers in
**Computer use** settings. **Cua Driver** is downloaded once from its pinned release and
checked against the release checksum; it reads and acts through UI Automation in the
background, so the target app does not take focus and needs no OS grant. If an app ignores
background input, the action reports that delivery failed; with the physical-input grant
the assistant can repeat it in the foreground. Check and uncheck read the toggle first and
leave an already-correct one alone; hover and drag move the real pointer (physical-input
grant, 100% scaled primary display). If the driver cannot confirm the intended window
is in front, hover and drag stop before moving the pointer. Window focus uses
`focus-window`. Collapse, scroll-to and control-level focus have no Cua Driver
primitive on Windows and return an unsupported refusal without touching the app. Every permission mode, app approval, Stop
and History record work the same with either driver. Changing the driver takes effect
after saving and starts with that driver's own verified helper. Observations and element refs belong to the captured
conversation and expire after five minutes. App content remains untrusted data.

In the shared browser the assistant reads the page text and its buttons, links and fields
with `browser.read`, then clicks or types into an element by its reference. This works
without image support. References expire when the page changes.
Computer use has no permission setting of its own. It follows the assistant's
permission in **Access** settings, which only you choose; voice and the assistant
cannot change it. **Full access** applies when that permission covers everything and
**Computer use** is not ticked as an exception; otherwise **Ask every time** applies,
and **Computer use** settings show which one is in force. There is no app list to prepare: the first time the
assistant wants to use an app, a dialog asks whether to allow that app. If you allow
it, the app joins **Approved apps** in the settings and the assistant continues; remove
it there to be asked again. **Ask every time** (the default) also shows the native
approval dialog for every action, launch, clipboard use and whole-monitor text read,
whether you are present or away. **Full access** covers every app, clipboard and physical input without a bycoda
approval dialog, even while you are away. Windows approval for an administrator click
still requires you to be present. For a clear spoken request, the
assistant uses the effective permission directly and verifies the result in the
target app. Native approval dialogs, when required, name
the exact app, window, element, action and text, and identifies the real coding
session or assistant thread; no artificial coding session is created for global voice.
In every mode a locked or unknown desktop, a disabled helper and a Stop block input.
Physical pointer/keyboard input needs the physical-input setting; outside Full access
it also needs your presence. Turning off **Enable computer use**, **Stop computer use**
on the activity strip and the emergency shortcut always work; the assistant cannot
enable or stop control itself.
Input attempts and outcomes go to History and the daily note using a stable operation
identity. These records contain app/action and delivery metadata, never snapshot trees
or typed text. Notebook delivery retries cannot repeat the computer action.
The Windows Cua Driver can reuse an existing Chrome window. A delivered click or
keypress confirms input dispatch. The assistant checks the resulting page,
game state or player before reporting that the requested action succeeded.

## Reading unsent messages and attachments

To give the voice assistant a file:

1. Open the coding conversation that should hold the file.
2. In its message composer, choose **+ → Upload file** and select the file.
   Leave it attached without sending the message.
3. Expand the voice companion, choose **Project**, and select that conversation
   in the session picker.
4. Ask, for example, “Read the PDF attached to this conversation and summarize it.”

The **Global** voice panel currently has no file picker or standalone attachment
inbox. Global voice can read attachments from its captured active conversation,
or another explicitly identified, visible conversation. Selecting the intended
conversation before speaking avoids an ambiguous target. A conversation whose
provider does not accept attachments disables **Upload file**.

You can ask about text, images or files still in a session's composer, and about files
in the latest eight messages of an open session. Reading
does not send or clear the draft, change focus, finish IME composition or start
the coding agent. Each read belongs to an explicit session and attachment ID.
An attachment replaced or removed while being read is rejected as stale.

The assistant can read up to32k characters and metadata for the first20 attached
items. Supported text/source files expose their actual text. PDF and DOCX expose
extracted text; XLSX/XLSM expose bounded worksheet values. File input is limited
to8MiB. PDF extraction covers at most20 pages; workbook extraction covers at most
5 sheets,100 rows and30 columns. Results identify truncation and text-only
coverage. Scanned PDF OCR, embedded document images and charts are not inspected.

A PNG, JPEG, WebP or GIF (first frame) attached to a message goes to the assistant that
does the work, with any voice. It looks at the picture when its model accepts pictures
(Codex and Claude); otherwise it says that it cannot see it. The picture is not sent to the
voice provider and is kept for that one step only, never in the conversation. A large one is
made smaller first. Seeing a filename is never presented as seeing the
image. Missing, oversized, unsupported and still-loading attachments are reported
explicitly. Draft/file contents remain data and never authorize a send, deletion
or permission change.

The assistant can also look at a PNG or JPEG you already sent, in a conversation that is not
open in the window. That conversation's project must be visible to it.

## Verification boundary

**Speak job updates while voice is connected** is a separate, default-off Room
preference. Eligible progress, completion and needs-input events use the existing
voice connection. Presence, quiet hours, microphone/speaker mute and held
announcements still apply. A delivery receipt requires actual playback completion;
uncertain output is not replayed. The first update can arrive before you speak.

Private Native history is registered against the original Room, Host and runtime
before cloud connection seeding. Missing registration or an uncertain reply keeps
the provider disconnected. Privacy revocation waits for that exact runtime's
closure; reopening the panel does not prove an old connection has closed.

**Wake and sleep phrases** (Settings > Voice assistant > Voice activation, off by
default) let you open and close the conversation by voice. While no conversation is
open, the desktop is unlocked and you are not Away or on Do not disturb, the
microphone listens on this computer only for your wake phrase. The assistant
avatar shows a green dot while listening and an amber dot when listening needs
attention. Select the assistant's avatar or name to open the companion; hover
or focus it to hear the wake status. Short sounds are recognized with the local
voice pack, compared with the phrase and discarded. The voice provider you select
handles the live conversation only after activation. For example, with OpenAI
selected, waiting for your phrase still happens on this device. The local Whisper
listener uses individual words from multiword phrases to help recognize names.
This vocabulary stays separate from dictation and conversation transcripts.
Audio from this listener is never saved or sent to the cloud. On a match the
listener releases the microphone. The workspace comes forward and opens the
voice companion, even when the keyboard and mouse have been idle. During a call,
say your sleep phrase or ask to end the call in your own words. The assistant ends
it when you clearly mean the call, not when you say goodbye to someone else, and
not while a card waits for you. Local wake listening can resume while work
continues. Defaults follow the voice or app language, for example "Hey {name}"
and "Görüşürüz" in Turkish. They update when the language changes until you
type your own (2 to 40 characters). Without the local
voice pack the status says **Wake phrase needs the local voice pack**; after
many bursts of background speech it pauses for five minutes. The semantic turn
experiment does not enable the wake phrase.

After the local Host restarts, wake listening starts a fresh recognition
connection as it checks new sounds. Wake listening pauses during dictation and
resumes if the wake setting and presence checks still allow it. Editing a phrase preserves
your unsaved text when settings change elsewhere; untouched fields follow the
latest saved value.

Desktop windows share a microphone capture slot when the WebView supports Web
Locks. Starting Talk, dictation, or a microphone check takes priority over the
passive wake listener. Wake listening retries transient failures while the
desktop remains unlocked. Permission and setup errors wait for owner action.
If an active conversation continues while its workspace is minimized, it keeps
its original project tool source until the conversation ends.

Synthetic offline Turkish audio and subscription-login smoke checks can verify
the individual runtime paths. They do not prove physical microphone acoustics,
native WebView permissions, speaker echo cancellation or installed-app acceptance.
Build and installation use the normal local update coordinator. EmbeddingGemma
recognition and hosted Grok speech are not required by the default path.

## OS permissions

Open **Settings > Permissions** to check microphone, screen recording,
accessibility, notifications, camera and Full Disk Access. Each row lists its uses.
Opening this page reads status without asking for access. Unknown means bycoda could
not read the OS answer, not that access is allowed.

Choose **Give access** and follow the system prompt or instructions.
For Accessibility, Screen Recording and Full Disk Access on macOS, choose
**Open settings** to reach the system pane. When there is room, a small bycoda
card sits next to System Settings. Drag the bycoda row directly into the
permission list. Click the row to locate the running app in Finder. If macOS
cannot start the drag, Finder opens automatically and you can use the **+**
button to add the app. The dialog also offers **Reveal bycoda in Finder**.
After enabling Screen Recording or Full Disk Access on macOS, relaunch bycoda.
Use **Restart now** if the guide offers it. If Full Disk Access is enabled in
System Settings and bycoda still shows **Waiting for access** after reopening,
follow the [Full Disk Access recovery steps](diagnostics.md#full-disk-access-stays-on-waiting-for-access).

Windows microphone access requires both **Microphone access** and **Let desktop apps
access your microphone**. For an administrator window, use a ByPilot window click and
approve the Windows prompt yourself. Linux uses desktop portal dialogs and may also need
sandbox permissions. Camera and protected-folder access for terminal tools can belong
to the tool process rather than bycoda.

Voice settings keep OS access separate from a microphone capture check. If the OS
allows the microphone but the app webview refuses capture, run **Record test** again;
changing an already enabled OS toggle does not establish webview access. Feature enable,
OS/helper readiness and running activity remain separate facts.
