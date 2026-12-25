---
name: feature-remote-connection-feedback
description: "Use when changing remote outage notices and load feedback. Not for transport recovery; see feature-host-runtime."
---

# Remote connection feedback

Use for presentation of a remote machine's connection across mounted workspace
panes. Host runtime owns transport, identity and reconnect authority; domain
features own their mutations, retained data, drafts and uncertain outcomes.

## Source starts

- `src/features/connections/ui/RemoteConnectionFeedback.tsx`: workspace provider,
  per-environment registrations and the session's `RemoteConnectionNotice`.
- `src/features/connections/ui/RemoteLoadError.tsx`: standalone fallback and coordinated feedback.
- `src/features/connections/model/machineFocus.ts`: which machines the user works in; it
  orders redials and makes a focused machine's next attempt immediate.
- `src/features/connections/model/reconnectAttempts.ts` and
  `src/features/connections/model/passiveReads.ts`: joinable reconnects and passive reads.
- `src/features/connections/model/machineAvailability.ts` and
  `src/features/connections/ui/MachineUnavailable.tsx`: whether a project's machine
  may be read (not added, pairing refused, sign-in, off, offline) and the one notice
  panes show instead of loading; reads resume through the shared recovery event. Panes
  mount through `MachineGate` with their own "has data" answer: an offline machine keeps
  loaded data (dimmed, with `RemoteLoadError`), every other reason always shows the notice.
- `src/features/connections/ui/RemoteDataStatus.tsx`: per-data freshness and
  independent read errors.
- `src/features/connections/model/remoteHealth.ts`, `src/features/connections/model/remoteReconnect.ts` and
  `src/features/connections/model/remoteConnection.ts`: actual health and recovery; display grace grants no
  execution authority.
- `src/features/sessions/model/remoteActivityNotice.ts` and
  `host/desktop/remoteActivity.ts`: remote activity notices and the Host
  feed carried on the desktop heartbeat as `activity`.
- `src/app/App.tsx`, `src/app/shell/Sidebar.tsx`,
  `src/features/crews/ui/CrewSessions.tsx`: common owner and direct consumers.

## Workflow

1. Trace the exact machine/environment and affected read versus operation.
2. Register mounted environments with the workspace provider. Release on unmount or
   route change. A notice cannot register itself or appear without an open session.
3. Escalate sustained outages once per environment, timing from the first failed read.
4. Test with and without the provider, cached and absent data, independent service
   errors, identity/auth refusal and explicit recovery.

## Preserve

- Raw connection status, send gates, reconnect settings, trust decisions and
  command identity are independent of notification timing. No mutation replay.
- Never suppress authentication, identity, schema, outdated-Host or uncertain
  operation recovery as a short network interruption.
- Suppress duplicate connection load notices only while that machine's session
  notice is mounted. Keep independent service/data/operation failures and their
  Retry controls.
- Every down machine that is on is redialed, in view or not and with the window hidden
  or not, at most 60 s apart; network change, wake and focus dial at once. Off,
  paused, sign-in and changed identity or host key are not dialed.
- The owner-activity report (`model/ownerActivity.ts`) reaches only connected, enabled
  machines; it never dials a down or off one and is sent again on the next tick after reconnect.
- `RPC_WS_RESULT` (a refused Host result) fails one request: no outage, block or route
  close. `RPC_WS_SCHEMA` is the closed lane.
- `RPC_WS_OVERLOAD` means temporary, not sent. Read retries use `model/transientFailure.ts`.
  A cached model error needs live confirmation. Stale previews and unclassified background
  failures enter notices and history after read grace. Delaying display never retries a write.
- Every remote-device action that changes what another machine's screen shows
  records remote activity, but only failed actions are shown: paired devices are the
  owner's, so a completed one is the owner's own change and the list just follows it.
  The Host resolves the requesting device name from the paired-device list; a device's
  own actions never notify itself. Decision: [decisions](references/decisions.md).
- Any failed shared-queue read is retried quietly and shown only after
  `REMOTE_QUEUE_READ_GRACE_MS`; a new conversation's queue is often read before its
  Host record exists.
- Remote activity notices are informational: they never gate sends, replay
  mutations or stand in for connection recovery.
- A failed user-started action or read shows `describeRemoteError(reason).message` and keeps
  `.details` behind Details (`RemoteActionError`, or `InlineError details`); never `String(reason)`.
- Retain loaded content and drafts. Never-loaded content is waiting/unknown,
  not verified empty. Missing log/build evidence is unknown, not healthy.
- The machine notice is an inline row above the session's composer, never a toast:
  title, Reconnect and `ErrorDetails`. Raw transport text and the secondary actions
  (edit address, connection settings) live in that popover.
- While a session notice is up the owner installs `src/shared/ui/connectionErrorGate.ts`;
  `InlineError` and `FailureState` then render nothing for connection failures. Other
  surfaces showing a raw remote error gate it with `useConnectionErrorShownCentrally`.

## Focused checks

Use adjacent feedback/status tests, connection health/reconnect suites, and the
isolated `tests/browser/app-shell/remote-connection-feedback.html` fixture. Apply current
tier theme/width/keyboard checks; fixture evidence is not installed acceptance.

## References

Read [Host runtime](../feature-host-runtime/SKILL.md),
[workbench design](../feature-workbench-design/SKILL.md), and
[workbench guide](../../../docs/guides/workbench.md).
