# Voice decision provenance

These are historical owner inputs, not current install/operation authorization.
Source references identify the original card's provenance; they are not acceptance.

- 2026-12-12, Windows dictation (translated)

  > Show which session we are speaking in when minimized. Offer send on release for push to talk. Ctrl+Win is only an example. Use the user's assigned key and an adjustable delay.

  Keep global scope and release sending separate opt-ins. The floating indicator
  identifies the receiving session while the workspace owns capture and sending.

- 2026-10-27, voice visual styles brief, owner session `d0872f7e`, source
  `temp/local/voice-visual-styles/BRIEF.md`:

  > these are nice; at least let the user choose among them, let us do this and have users make the integration and choices appropriately (translated)

  Consequence: preserve user-selectable visuals, not literal prototype colors.

- 2026-10-31, owner chat during "Local voice could not start" investigation:

  > okay, let us do it; let the user choose by themselves too (translated)

  Recorded context: processing-device choice and GPU setup. Preserve the choice;
  this quote does not authorize installing packages in a later task.

- 2026-11-01, task `voice-cough-filter-20261101`:

  > Even if I cough, in the voice companion you respond as if I had said something new. (translated)

  Consequence: preserve speech admission/rejected-candidate recovery. Historical
  recordings, benchmark results and test totals do not prove current acoustic behavior.

- 2026-11-02, assistant planning thread
  `<thread://v2/15734b99-a80b-45f4-a843-7d4a6394daf7/aa57a631-84d9-4a94-aeb7-4e1c00709b07>`,
  approved implementation plan sections F0/F1a:

  > only the user turns on the microphone anyway (translated)

  Consequence: returning from sleep is ready with capture closed. Reconnecting
  an existing explicitly opened microphone is separate from opening a new one.

  > the voice assistant should not be usable without configuring certain key settings (translated)

  Consequence: mandatory Host identity and voice verification supersede the
  earlier first-launch persona Skip flow. Preserve legacy keys as migration
  backups; a persona reset does not clear completed Host identity.

  > let (the assistant) be able to start the conversation if wanted, and let us make this configurable in settings too (translated)

  Consequence: allowed proactive speech uses output only, respects quiet hours,
  presence and owner interruption rules, and never opens microphone capture.

- 2026-11-10, owner chat during the voice operator program (translated):

  > add it as a setting. When I come back it should call out to me; if I do not answer, the microphone must close after a while, show a warning on screen and send a notification, like "I called you but you didn't hear"

  Consequence: an opt-in, default-off "call me when I return" setting may open
  capture on return for a bounded window after speaking. No reply within the
  window closes capture, shows an on-screen notice and sends a notification.
  This setting supersedes the 2026-11-02 "return keeps the microphone closed"
  rule only while it is on; with it off, return stays Ready with capture closed.

- 2026-11-10, owner chat during the voice operator program (translated):

  > let's do only wake and sleep, like "görüşürüz"; everyone can set their own; set the defaults by language

  Consequence: an opt-in, default-off "Wake and sleep phrases" setting runs a local
  listener that may open capture after the owner's chosen wake phrase, and a sleep phrase
  closes the conversation to Ready with capture closed. Audio never leaves the machine
  before a match (local recognition only, held in memory). No other spoken mic or speaker
  commands. Phrase defaults follow the language until the owner types their own.

- 2026-11-13, owner chat (translated):

  > These should have been animated. None of them have any animation.

  Consequence: live voice visuals include gentle listening motion even without
  detected input. Their capped audio feedback does not inherit the automatic
  high-refresh display fallback for unbounded decoration. Explicit motion-off,
  reduced-motion and visibility choices remain authoritative.

- 2026-11-23, owner chat (translated):

  > We did Tasks. Let's also do Crews and simplify them, Automation and the voice assistant too. You need to edit every setting, every dialog, settings etc. I do not want anything unnecessary.

  Consequence: Voice settings and the live surfaces each own their controls once:
  provider, reply voice and speaker live in Settings; the live
  panel keeps session choice, mute, Stop speaking, turn ending and Disconnect. Assistant
  settings is the single owner of the assistant's name, address and tone, so the old
  voice persona no longer shapes the prompt when a Host profile exists (only its name
  and legacy rules remain). Consent, mute, Stop work and Disconnect stay on every surface.

- 2026-11-28, owner chat on the voice assistant autonomy plan (translated), decision D4:

  > start fixing all of them

  Recorded context: the owner approved the recommended option for a slow realtime commit
  acknowledgement. Consequence: when the commit ACK deadline expires but the provider sent
  a frame within the last 5 s, the runtime sends `input_audio_buffer.clear`, keeps the
  session and rejects only that candidate with a speech-lost signal; with no recent frame
  the session still fails and recovers. Do not widen this to transcript timeouts.

- 2026-12-01, owner note for release 0.7.41 (translated):

  > I want as simple as possible, an Apple-style, professional design. The same things keep repeating in the section below, fix it. This section should not be on the main screen, it should open only on request. I don't think the "Voice settings changed" section is needed, remove it. The actions could be shown in a panel. Make the ball's animations much better. It can even take the shape of a face while speaking.

  Consequence: the call screen holds the orb, the live words and the call controls,
  including turn ending. Conversation and actions share one details panel that opens on
  request, beside the small companion or at the left of the full screen. Scope and session
  open from the header target. A waiting action always shows a notice on the call screen.
  Started work has one row per session or job. A setting the open connection cannot take
  reconnects the call instead of ending it. The orb follows measured sound, its face has a
  switch (on by default), and muted and failed calls are still.

- 2026-12-01, owner note for release 0.7.41 (translated):

  > Dictation should start by holding a key, by default. I should also be able to assign keys such as Caps Lock or Ctrl+Win. I should not have to keep holding it: it stays on when I let go and stops when I press again. In dictation and the voice assistant, my words appear live, faded until final. A note taker may come later; do not build it now, but do not block it.

  Consequence: a short press never starts dictation. The key works only in bycoda; the
  Windows hook is limited to Caps Lock and Win combinations while needed. Partial text has
  its own utterance id and never reaches tools, history or accepted speech. Utterances have
  an audio source and an open speaker field.
  Review consequence: dictated words are never dropped or repeated unseen. Final text is
  matched by grapheme with what was shown, and kept for Insert or Dismiss when that is not
  safe. Nothing changes during IME input. Send stops dictation, waits a limited time and
  sends once, or keeps the draft and says why. Beside a cloud provider, only an installed
  local recognizer may make live words; the provider's text stays final, with no second
  bill and no download. The Windows hook thread alone owns the key, under a short lease
  that its window renews.

- 2026-12-02, owner report about recurring disconnects (translated):

  > It keeps disconnecting and saying the same things on its own.

  Consequence: when an unexpected drop loses only unaccepted speech, reconnecting
  shows a warning to repeat it and resumes listening. After an unexpected drop,
  spoken recovery requires an accepted request that still needs an answer.

- 2026-12-02, owner request after reviewing the voice failures (translated):

  > Okay, fix them all.

  Consequence: for Grok, a drained commit timeout waits for confirmed input cleanup
  before releasing the next utterance. This replaces the recent-frame heuristic for
  Grok in D4. Late tool outcomes follow the same call across reconnects as context
  and never cause speech or another tool call by themselves.

- 2026-12-24, owner request for every voice companion size (translated):

  > Look at all the voice assistant screens, small, large, in the window and on top of
  > the app, and bring them to one shared design. Give them a nicer, modern, stylish look.

  Consequence: panel, full screen, compact pill and floating window share one header,
  visual, control order and state colour. Change a shared part once in `ui/companion/`,
  never in one size only.

- 2026-12-24, owner request for the mobile call (translated):

  > Fix the mobile side completely too, it looks entirely different there. It has to be
  > fast and needs a better UI. I need to switch between earpiece and loudspeaker, and I
  > want to keep talking when I put the app in the background.

  Consequence: the mobile call follows the desktop's order (state in words, orb, one bar
  of controls) and state colours. A started call keeps running in the background and
  behind the app lock, and reconnects there. The voice level never renders React.

- 2026-12-24, owner note on both redesigns (translated):

  > It could look more professional and corporate, yet impressive, on both mobile and desktop.

  Consequence: the call visual is one wave of fine lines instead of a particle orb, on a
  neutral background. One blue covers every working state, red a failure and grey a quiet
  call; shape and words tell listening, thinking and speaking apart. This replaces the
  green reply colour and the coloured stage light. Only the open microphone is a filled
  button; ending the call is a quiet red. `ui/companion/voiceWave.ts` and the mobile
  `assistant-voice-wave.ts` keep the same shapes.

- 2026-12-24, owner choice after seeing the wave (translated):

  > Make this the default as an option. On the phone it is the only option; on desktop the
  > previous ones can stay.

  Consequence: `callVisual` picks the desktop call visual: wave (default), orb, face or
  silhouette. The phone has the wave only and no setting. Every visual shares the state
  colours and `ui/companion/voiceCallMotion.ts`.

- 2026-12-31, owner, voice agent rework (translated):

  > The voice assistant must be able to do anything I say. It must build context. Do not develop for my examples.

  Consequence: build general ability, never a feature for one example, app or phrasing.
  Failures found by the evaluation are fixed at their general cause.

  The same rework settled these contracts:

  - The voice only talks and delegates; one operator acts; code verifies. No router or
    verifier model.
  - No word list decides intent. Stop, quiet, stop-all and wake words and privacy/secret
    detection are the exceptions.
  - A spoken answer is withheld only while a project is really hidden or locked (or that
    state cannot be read). Archived or missing projects do not count.
  - A model that decides actions never runs in the provider's plan mode and gets no native
    tools.
