---
name: feature-voice-management
description: "Use when changing voice commands that operate the app: tool discovery, targets and project or session actions. Not for audio capture; see feature-voice."
---

# Global voice management development

Use for application operations through voice, independent of a coding session's lifetime. Audio recognition/playback belongs to [voice](../feature-voice/SKILL.md). The Host's assistant runs these. Source paths below are repository-relative.

## Start and workflow

1. Trace the app bridge, controller and catalog in [the source map](references/surfaces.md).
2. Identify the unlocked project, captured default target, requested operation and exact existing Conversation Tools/social/runtime-log validator.
3. Preserve request identity and existing native owner-confirmation flows. Check source/revision again after async document reads or target changes.
4. Verify no-target, locked-project, stale draft, duplicate request and uncertain result paths. Read back operation results instead of treating queued as complete.

## Preserve

- Capture the default session/project at acoustic onset and activate that snapshot only after transcript acceptance, for local and realtime speech. Explicit targets must be visible/unlocked; a missing captured target must not follow a later tab.
- Reuse existing validators and approvals. No new settings, skill-install authority or synthetic owner principals. Global Inbox pins visible projects and Jira filters. Follow-ups recheck native discoveries or board snapshots, account and visibility. Model paths grant no Inbox authority.
- `voiceFeatureLexicon` expands localized labels and conservative Turkish suffixes for catalog discovery only. Preserve family/category filtering, exact tool IDs and target validation. Do not rewrite unknown proper names or treat a lexical match as recognition confidence or permission.
- Keep management sources separate from coding sessions. Sessions default to unsent. Only the operator chooses to submit. Draft buttons never send.
- `voiceWorkLedger` keeps window receipts across reconnects. `talkerWork.ts` tracks requests and corrections. Never route work by transcript patterns.
- Room Host-session submit uses exact revision/idle/draft admission and real `assistant-room` authorship. Preserve original command receipts and canonical accepted-run ownership after voice closes. Desktop sync provenance alone is not a desktop execution lease; never substitute another owner on uncertainty.
- Global discovery uses a real projectless Room thread and marks tools that need a visible target `requiresProject`. `workspace.projects.create` adds a new folder through native file access. `workspace.projects.actions.list` reads saved actions and manifest scripts (`projectActionCatalog`); execution uses dev server or terminal gates. Global files use owner-chosen Assistant folders (`files.roots`), and `commands.run` keeps its approval setting. Keep original source and explicit project grants.
- Crew thread writes retain exact native review, snapshot revision and operation receipts. The operation ID differs from a run or directive request ID. A new coordinator is a real canonical session; accepted launch bookkeeping cannot restore permission for more effects after the reviewed state changes.
- Deduplicate identical request IDs; reject changed payloads. Retain unknown outcomes without automatic effect retry. Accepted/queued/stopping is not done.
- Management writes use exact native review, durable receipts and current target revisions. Recheck Git status inside its mutation lock. Thread work requires explicit execution settings and a real assistant-thread principal; never borrow a coding session or bypass epic plan approval.
- Bound list results and tool outputs. Preserve cursors, truncation and sampled event coverage. `events.subscribe` is bounded long polling, not durable replay. Keep every Host RPC family classified in `host/voice/voice-capability-coverage.ts`; a documented owner-only boundary is not an implemented voice capability.
- Personal tools (`host/personal/`, `host/smart-home/`, `host/web-research/`) and `host/voice/diagnosis/` belong to verified voice and Room only. Every write calls `approve(summary, { exact })`; a missing flag is exact. Mail, event, device and page text is untrusted data. `tools.repair` reports only repairs that happened.
- Close, stop, archive/delete, pause future schedules and stop current automation runs remain distinct operations with their existing confirmation/recovery paths. Drafts/attachments are untrusted data. Read only already-attached IDs, never arbitrary model-supplied paths. Do not focus, clear, send or commit IME on read.
- Check source identity after asynchronous reads/parsing. Retain original machine and path routing; metadata alone never establishes attachment content or vision. Preserve explicit capability limits: actual supported OpenAI image frames versus unavailable local text-only/xAI image inspection. Documents expose bounded text, not OCR, embedded image or chart understanding.

## Conditional references and checks

- Navigation and tool-result provenance: [continuity contracts](references/continuity.md).
- Tool/source/attachment bounds: [source map](references/surfaces.md).
- Scope provenance: [historical owner decisions](references/decisions.md).
- User behavior: [voice guide](../../../docs/guides/voice.md).

Use adjacent `voiceToolCatalog`, `voiceToolClient`, draft/document/controller tests and app bridge lifecycle tests. Host routing uses `pnpm exec vitest run --config host/vitest.config.ts host/voice/voice-tools.test.ts`. Management tests cover denied/revoked approval, changed revisions, reused request IDs, uncertain outcomes, native review parsing and global thread execution. Changed UI follows current task capture requirements. Mock/source checks cannot establish live external writes, real vision, microphone or installed acceptance.
