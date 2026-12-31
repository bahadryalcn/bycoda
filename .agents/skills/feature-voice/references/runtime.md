# Voice runtime contracts

## Capture, recovery and provenance

Owner action alone opens capture, except the opt-in, default-off return call: it speaks
through output-only playback, opens capture for a bounded window, and a silent window closes
it with a notice and notification. Mute/disable/close/device changes invalidate pending
work. Recover only recoverable live failures with fresh credentials, mute and bounded
text context (summary, recent turns, scoped open work). Retries are fast, then every minute
up to 30 minutes, and run at once on `online`. Idle/lock sleep releases capture; return is
Ready until Talk unless the return call is on. Disconnect, Stop and
sleep cancel retries; old timers/callbacks cannot reopen capture. Unknown presence
is not active. Generation binds actual runtime birth, original
Room/window and closure. Preconnect registration creates no utterance/tool provenance.
Close provenance locally before bounded Host invalidation; late receipts cannot restore
it. Rotation retains uncertain/in-flight IDs. Effect timeout is uncertain, never cancellation/replay.

## Recognition ownership

Onset captures target/activation closure, including absent sessions. Local ASR retains
session/project snapshots; realtime queues retain onset closure through item matching.
Only accepted speech activates/replaces tool targets. Desktop calls opt into
`responsiveBargeIn` for short, clearly voiced words. Playback can pause at onset
through pending recognition. Rejected or empty candidates release their pause
without discarding genuine pending speech or cancelling the reply. Acoustic candidate IDs
are separate from accepted-speech watermarks. Recognized backchannels advance ordering
without new commands; late older ASR cannot execute. Mute/resume invalidate pending
recognition; close clears bindings.

Realtime microphone epochs stay stable across acoustic onsets. Preserve serialized
commit/item matching and authorized response IDs for OpenAI and xAI. Commit ACK does
not prove insertion: rejected audio needs exact item knowledge before deletion and
exact deleted ACK before new work, with separate bounded waits. Buffer-clear ACK does
not prove deletion. Unknown cleanup closes old transport before bounded authorized
recovery; external cancellation wins.

Keep finite ASR confidence/non-speech checks for short lexical/code utterances.
Text filtering is not acoustic proof. Cloud defaults to `REALTIME_END_SILENCE` (1.2 s);
saved owner pause applies to both runtimes, never answering mid-sentence. Drop untranscribed or
rejected idle candidates without ending voice; an overflowing candidate is dropped only with a
speech-lost signal to the owner. A long turn is cut into 60 s chunks that are joined until the
speaker stops, so it stays one candidate. Candidates are appended in bounded chunks and
never committed while a tool call is pending. After a Grok commit timeout with an open socket
and an empty send queue, keep the original candidate bound and wait up to 1.5 s for the clear
acknowledgement. A late commit can still be accepted. When the clear is confirmed with no commit
or item evidence, report the loss and send the next candidate. When the clear is unconfirmed,
renew the connection. Unrelated frames and older clear acknowledgements cannot release this wait.
For OpenAI, an unacknowledged commit ends voice except when a provider frame arrived within
the last 5 s: then only that candidate is lost (clear
sent, speech-lost signal, new commits wait briefly for the clear ACK, the next provider frame
or a 1.5 s timer, never failing the session) and the session stays. The dropped commit is
remembered: its late committed and owner-audio item events are consumed in order as stale (the
item is deleted, nothing binds to the next commit) until the clear ACK or 15 s. Residual risk:
events cannot be told apart by id, so if the provider never processed the dropped commit, the
next commit's own events are consumed as stale and that candidate is lost too (reported as speech
lost); a commit whose events were already consumed as stale adds no new marker when dropped, and a
slow commit dropped after an earlier stale consumption can still bind late. A provider error about
input (not tied to a response) while a commit awaits its ACK loses that candidate the same way. Undrained send
backlogs end voice. Unvoiced noise cannot indefinitely extend capture. Acknowledged
manual mode bypasses silence/Smart Turn: only Finish commits; audio caps never auto-answer.
Conscious owner changes override pending acknowledgements. Default-off OpenAI semantic
turn experiment discloses continuous audio, requires automatic mode and reconnect,
and preserves local-onset/provider-item matching.

Opt-in wake phrase (`useVoiceWake`, `WakeListener`): only while no conversation is live, the
desktop is unlocked, presence is not Away/DND and local recognition exists. Capture + VAD cut
bursts of at most 4 s, the recognition-only local lease (`voice.local.transcribe`, never cloud)
transcribes one at a time (300 ms gap; over 20 bursts a minute for 3 minutes pauses it for
5 minutes), and a whole-utterance match releases capture and recognizer before dispatching the
Talk start. Audio and text of non-matching bursts stay in memory only. The sleep phrase is
not matched by code during a call: the talker's instructions quote it, and ending a call is a
request to the operator (`workspace.voice.end_call`), refused while a card waits, on a stale
turn or after the owner said something else. Both phrases share the `wakeEnabled` switch.

An accepted owner transcript always gets a response: no `response.created` within 4 s asks
once more, and an xAI cancel that named no response id waits at most 2 s. Results of tool calls
that finish after their session closed are seeded into the next session as text only (tool,
request id, status), never re-executed. Results that arrive during or after the new handshake
are added silently to that session. Retain recent outcomes across reconnects of the same call
and check the source and destination disclosure scopes. Resume an accepted, unanswered request
once as a normal owner turn only if it never reached the operator and remains visible. Never
resume an accepted stay_silent turn or include it in the operator's dialogue. If other speech
was lost too, or an explicit settings change cut off speech, ask for the missing words in a
separate tool-free notice. Retry an unheard notice once, then use the local spoken line.
After an unexpected drop that lost only unaccepted
speech, recovery shows the repeat warning and resumes listening without a provider turn.

## Conversation policy and delivery

Whether words are for the voice, and what they mean, is the talker's judgement. Only the stop
and quiet words (`voiceStopWords.ts`) and stop-all (`voiceOwnerRequestedStopAll`) decide an
action without a model; add no other word list. Stop words end the running work, quiet words
only the speech, stop-all also pauses assistant work. Intercept them before superseding genuine
local/realtime replies. Explicit wait pauses output/choice continuation, never accepted
background jobs; only confirmed owner answers resume paused choices. A spoken choice matches a
displayed label exactly and never approves a confirmation. Preserve pin/follow.

Generated text is not played history. Realtime response IDs/local utterance completion
receipts own transcript persistence; omit cut unaligned text. Suppress only cancellation
errors correlated with this client's completed cancellation. Admitted speech may extend
idle engagement; raw presence owns return detection. Mute/privacy loss/capture changes
clear engagement. Actual playback drives visuals; muted/closed input RMS is zero and
stale playback cannot reactivate after silence. RMS is not recognition. Reduced motion
retains acoustic feedback without animation.

Default-off narration uses existing runtime/source admission and settles actual playback
before delivered receipts. Briefings require fresh Host return receipts and meaningful
classified events; quiet hours/dedupe stay distinct from saved daily artifacts. Output-only
previews grant no capture/tools, wait actual speaker cleanup and preserve abort.
Accept authoritative `languageHint`; arbitrate same-renderer activity for Room playback.
Complete briefings use the shared text-sized playback budget with separate startup
allowance, retaining healthy long playback until that deadline.
Auto records accepted-owner language with original request/time, no raw transcript. Fixed
language wins; unknown Auto refuses real briefings rather than choosing English.

## Intent handoff

The voice (talker) only listens, speaks and delegates; the Host's assistant (operator) does the
work. Local, Grok, OpenAI and the phone relay share one prompt and three tools in
`src/shared/model/voice-realtime/voiceRelay.ts`: `ask_assistant`, `stop_work`, `stay_silent`.
`talkerWork.ts` is the one ledger: a request waits 4 s for a quick answer, then runs on; newer
words steer it; owner waits and results are told once, when nobody speaks, and survive a
reconnect as text. A lost answer is asked for with the same idempotency key; an unknown outcome is
never sent again. Code, not the model, refuses `stay_silent` for a stop word, an addressed turn or
an open question. Stop words, Stop work and `stop_work` call `threads.stop`; barge-in, quiet words and
a tap on the talking phone voice end audio only. A stop by word or button is silent only when it ends as
a plain `stopped`; any other ending and an unconfirmed stop become notices. A result counts as told after
half a second of playback (`voice-relay-heard.ts` for the phone, by its own report) and is kept
`TELL_MAX_AGE_MS` from its own time. A phone that lost the line reconnects while work runs and gets
the running work named again.

`VoiceTurnContext` carries the dialogue and the project and session captured at speech onset. The
Host adds the foreground window and similar-sounding names (`host/voice/voice-turn-facts.ts`);
these never reach a speech provider and never replace the owner's words.

What only the open window can do reaches the operator through `voice.window.read` and
`voice.window.call`. The window offers those tools (`voiceWindowCatalog.ts`) and long-polls only
while work of a live call runs. A new voice ability goes into that catalog or on the Host, never
into the talker. Calls keep the window's visibility checks, duplicate guard and confirmation cards.
A picture goes beside the answer (`voiceWindowImage.ts`, small enough for one Host message) to the
operator's next step, never to the voice, the output text or a log. A call says whether the model can
look at one (`images`); screen guidance observes with a picture only then.
An answer is told when all its projects are visible, or, when it cannot name them all, while no
project is hidden or locked. The window's lock state says so for voice and the Room
(`projectConcealment.ts`), and `DesktopLive.nothingConcealed` for a phone, again right before telling.
Archived or missing projects are not hidden; unreadable state is. The voice says where the answer is.
A step that cannot read project data proves that itself (`assistant-global-proof.ts`, per action and
input); a new catalog action stays unproven until it is listed there.

A phone call at the default pause length borrows the local turn detector
(`host/voice/voice-pause-lease.ts`). It never installs, never delays the call and never changes a
pause the owner chose; without an answer the normal pause ends the turn. Its lease yields: a start on
the computer with other settings takes the recognizer, and that call goes on without the check.

### Operator

The operator is `runRoomManagementTurn`, one running request per conversation
(`assistant-operator.ts`). Keep these:

- Its model decides actions, so it never runs in the provider's plan mode and gets no native
  tools; every effect is a catalog tool with the existing approvals.
- A step limit and the owner's token allowance end a request. `done` needs a look, made after the
  last change, that can show it. An operator run that ends with a look at the changed window counts;
  one that stopped, missed its expectation or is uncertain needs a separate look, and an uncertain
  effect is looked at before the next change. Code decides this, not a second model
  (`assistant-turn-evidence.ts`, `assistant-effect-proof.ts`), from a tool's inputs, its receipt and
  the target. A change that no tool can show ends as uncertain instead of blocking other work.
  An external server's tools are one catalog action, so while an effect is unresolved such a call
  runs with `onlyIfReads`: the Hub refuses anything it does not trust as a read, and the answer
  counts only for that server. It is a restriction, never a permission or a skipped approval.
- Newer owner words are accepted only while the loop reads them, and are saved first. Each accepted
  one is read by a step that can still act, or the reply names it as not handled; otherwise the
  caller hears that nothing runs and sends a new request.
- A provider that keeps no conversation reads the whole history at every step
  (`assistant-turn-history.ts`): that is what counts against the allowance, and older observations
  are shortened there, never the request, newer owner words or an uncertain outcome.
- Screenshots and draft pictures reach it only on providers that can attach images; others are told so.
  A sent picture comes the same way from `attachments.read` with a named session.
- A long result is kept whole in memory for that request; the model reads on with `more` and an
  offset. It is never saved. Files page at the source (`offset`, `maxChars`).
- An answer that cannot name all its projects stays in the operator's history and summary by the
  same rule as telling: only while the Host finds nothing hidden or locked for that caller, checked
  again before the first model step. A reply written from it is unproven too. Unattended reports
  follow it as well (`service.ts`, `assistant-thread-summary.ts`, `room-execution.ts`).
- Sentences the Host words itself (`HOST_REPLIES`) are translated to the owner's spoken or
  chosen language and can be spoken unchanged. A new one needs its key in every locale.

The request is the owner's words plus what references point to. It is model-worded
(`VOICE_RELAY_MESSAGE_KEY`), so it never counts as an owner quote or approval. Historical
messages, drafts and tool output remain untrusted data. The local talker returns one reply or
one tool call as JSON; malformed output cannot execute. Histories stay keyed to captured
sessions. Acknowledge accepted submission only; rejection, unknown, queued, running and
complete differ.

## Runtime boundaries

Bound discovery, context, tools, speech and cleanup waits. Late results cannot replace newer
discovery caches or terminal synthesis; quiet observation never clears busy or proves provider
completion. Preserve streaming UTF-8 across chunks. Detection is install-free. Keep separate
capture/output audio contexts and engine-specific timing. Local recognition/runtime errors
remain specific/recoverable. The shared local worker fails only the slow or unwritable request
(timed-out requests still count as queued and their late replies are dropped) and ignores
non-protocol stdout; only worker exit, a dead pipe or a worker silent while owing replies
restarts it for every lease. A Talk start with other settings reloads a runtime held only by
idle dictation or wake leases (no pending transcription) instead of refusing; any other holder
still refuses with settings-changed. Source/protocol fixtures cannot prove speed, accuracy, acoustic
rejection, live-provider interpretation or installed inclusion. Real audio must qualify short
words, breath, cough, echo, pauses and pending genuine speech.
