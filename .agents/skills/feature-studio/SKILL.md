---
name: feature-studio
description: Use when changing Google AI Ultra surfaces, Gemini media APIs, FFmpeg composition, Studio budgets and browser downloads. Not for Social publishing; see feature-social-media.
---

# Google AI Ultra & Media Studio

Own Studio media generation, Gemini Web research/canvas automation, direct Gemini v1beta TTS/media APIs, local FFmpeg composition, Studio credit budgets, job lifecycle and controlled browser downloads across `src/features/studio/`, `host/studio/`, `host/conversation/conversation-studio-tools.ts`, `host/server/rpc-studio.ts`, `src/shared/model/host-contracts/studio.ts` and `mobile/src/features/tools/studio-status.ts`. Social publishing and account autonomy remain owned by `feature-social-media`; shared browser sessions and profile storage remain owned by `feature-conversation-tools`.

## Source starts

- Shared contract: `src/shared/model/host-contracts/studio.ts` (`STUDIO_CAPABILITY`, `BROWSER_DOWNLOADS_CAPABILITY`, Zod settings/patch schemas, status/job/capability types).
- Host service and RPCs: `host/studio/service.ts`, `host/server/rpc-studio.ts`, and `host/conversation/conversation-studio-tools.ts`.
- Host engines and storage: `host/studio/` (`catalog/`, `browser/`, `google-ultra/`, `api/`, `compose/`, `store/`) and controlled downloads in `host/browser/browser-downloads.ts`.
- Desktop UI: `src/features/studio/` (`model/` and `ui/`), mounted in Social via `src/features/social/ui/studio/StudioScreen.tsx`.
- Mobile parity: `mobile/src/features/tools/studio-status.ts`, `mobile/src/remote/request-policy.ts`, and pure-contract allowlist in `mobile/scripts/check-runtime.mjs`.

## Workflow

1. Check `src/shared/model/host-contracts/studio.ts` first when changing settings, capabilities, job fields, or RPC params so Host, Desktop, and Mobile stay aligned.
2. Trace the change through `host/studio/` (`service.ts`), `host/server/rpc-studio.ts`, and `host/conversation/conversation-studio-tools.ts`, keeping surface drivers deterministic and bounded by explicit timeouts.
3. Verify browser download policy in `host/browser/browser-downloads.ts` and `host/server/rpc-browser.ts` whenever capture paths, extensions, or persistent sign-in gates change.
4. Update Desktop (`src/features/studio/`) and Mobile (`mobile/src/features/tools/studio-status.ts`, `mobile/src/remote/request-policy.ts`) together while preserving graceful degradation on older Hosts.
5. Update `docs/guides/studio.md` for user-visible behavior changes, then run focused Host, Desktop, Mobile, and skill checks.

## Preserve

- Background browser default: Studio web surfaces run in Bycoda's integrated Chromium (`visibility: "hidden"`, `browserMode: "persistent"` by default); computer-use desktop control (`allowDesktop`) stays OFF by default so the owner's desktop remains undisturbed.
- `NEEDS_HUMAN` boundary: Google sign-in, 2-Step Verification / Passkey prompts, CAPTCHA / bot checks, quota walls, and unexpected hosts stop immediately with `STUDIO_NEEDS_HUMAN` and a diagnostic screenshot; drivers never click through or solve auth or CAPTCHA gates.
- Desktop-only sign-in: persistent Google profile sign-in actions (`startPersistentSignIn`, `finishPersistentSignIn`, `cancelPersistentSignIn`) remain restricted to this computer's desktop app (`BROWSER_SIGN_IN_DESKTOP_REQUIRED`), never allowed remotely from mobile.
- Controlled browser downloads: owner toggle under Settings > Conversation tools > Browser (`browser.downloads.v1`) defaults ON, sanitizes filenames, blocks executable/script extensions, bounds size/timeouts, and refuses captures when off (`STUDIO_DOWNLOADS_DISABLED`).
- Credit budgets and tier limits: check `maxCreditsPerJob` and UTC `maxCreditsPerDay` in `StudioStore`, preserve `draftFirst360p` and tier rules (4K Ultra upscale, Veo 3.1 Lite 50% discount), and never charge failed or cancelled jobs without actual usage.
- Surface and API safety: Gemini Web Deep Think and Deep Research default to `freshChat: true`; direct Gemini TTS/media calls stay pinned to `v1beta` with bounded deadlines and trusted HTTPS Google download hosts.
- Local FFmpeg safety: enforce workspace-root and symlink containment on every path, `shell: false`, bounded lossy stderr decoding, and explicit process deadlines.
- No Social authority escalation: Studio creates and composes workspace media files only; it never publishes, schedules, or modifies Social accounts—hand finished assets to Social drafts or campaigns under existing autonomy and suppression rules.
- Mobile backward compatibility: gate mobile RPCs on `studio.v1` and `browser.downloads.v1`, keep `parseStudioStatus` defensive against partial or forward-versioned payloads, keep `src/shared/model/host-contracts/studio.ts` free of desktop runtime imports, and never mark Studio mutations or sign-in actions as retryable reads.

## Focused checks

A listed command is not a passing result.

- Host unit suites: `pnpm exec vp test run --config host/vitest.config.ts host/studio host/browser/browser-downloads.test.ts`
- Desktop Studio suites: `pnpm exec vp test run src/features/studio`
- Mobile parity (inside `mobile/`): `pnpm typecheck:fast` and `pnpm exec vitest run --config vitest.config.ts src/remote/request-policy.test.ts src/features/tools/studio-status.test.ts`
- Skill pointers: `node scripts/checks/check-feature-skills.mjs`

## References

- [Studio user guide](../../../docs/guides/studio.md): supported Google AI Ultra surfaces, persistent profiles, browser downloads, budgets and Social boundaries.
- [Host runtime](../../../docs/reference/host-runtime.md): shared RPC transport, storage invariants and capability negotiation.
- [Agent tools](../../../docs/reference/agent-tools.md): conversation tool discovery and exposure rules.
- [Verification order](../../../docs/reference/testing.md#order-of-verification): fast typecheck and suite order before handoff.
