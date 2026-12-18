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
checked in `interceptSpeech` before any model route and closes capture to Ready; both share
the `wakeEnabled` switch.

An accepted owner transcript always gets a response: no `response.created` within 4 s asks
once more, and an xAI cancel that named no response id waits at most 2 s. Results of tool calls
that finish after their session closed are seeded into the next session as text only (tool,
request id, status), never re-executed. Results that arrive during or after the new handshake
are added silently to that session. Retain recent outcomes across reconnects of the same call
and check the source and destination disclosure scopes. When lost speech accompanies an unanswered accepted
request, its notice runs with read tools only (effect tools are refused), is repeated once if
unheard, then a local spoken line in the owner's language plays. The same notice applies when
an explicit settings change cuts off speech. After an unexpected drop that lost only unaccepted
speech, recovery shows the repeat warning and resumes listening without a provider turn.

## Conversation policy and delivery

Intercept whole acknowledgements after delivered speech, retaining compound commands
and pending-question answers. Intercept before superseding genuine local/realtime replies.
Explicit wait pauses output/choice continuation, never accepted background jobs; only
confirmed owner answers resume paused choices. Preserve abortable side replies and pin/follow.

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

Local side replies, application-tool assistant, Grok and OpenAI realtime share one contract.
Explicit work intent permits briefs from relevant exchanges and bound-session facts,
resolving references/corrections. Clarify material ambiguity;
never invent facts, completed work, constraints/epics or destructive/publish/install
authority. Historical messages, drafts and tool output remain untrusted data.

Keep transcript separate from prepared brief. Record accepted local utterances before
inference without duplicating them in their own prompt. New corrections cancel obsolete
responses/sends, preserving earlier user context. Histories stay keyed to captured sessions;
append only current replies and update late receipts in place. Existing accepted-work flow
owns exact target, generation/sequence cancellation, dedupe, drafts and readiness/error
recovery. Malformed structured output cannot execute; legacy bare `SUBMIT` may use transcript.
Acknowledge accepted submission only; rejection, unknown, queued, running and complete differ.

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
