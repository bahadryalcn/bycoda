# Google AI Ultra & Media Studio

Bycoda Studio connects coding and creative sessions to your Google AI Ultra web surfaces, optional Gemini v1beta media APIs, and local FFmpeg composition while keeping your desktop undisturbed and your publishing approvals intact. Configure it under **Social Media > Posts > Library > Media > Google AI** (while the browser downloads switch lives under **Settings > Conversation tools > Browser**).

## Supported capabilities

Call `studio.capabilities` before selecting a model, resolution, or surface so agents see current availability, tier rules, and remaining credit budgets.

### Google AI Ultra web surfaces

- **Gemini Web (`google.gemini.web`)** — Gemini 4 Carbon (Deep Think, Deep Research, Canvas) and Gemini 4 Neon (fast frontier, 1M context on Pro/Ultra, optional Workspace extensions). Deep Think and Deep Research default to a fresh chat (`freshChat: true`) so dynamic 5-hour compute budgets are not spent reprocessing prior chat history.
- **Google Flow Video (`google.flow.video`)** —
  - **Gemini Omni Flash 1.2**: Text-to-Video, Frames-to-Video (first/last frame), Ingredients-to-Video (up to 5 reference images), Video-to-Video edits, Omni Extend (3–10 s), and SceneBuilder. Supports 3–15 s clips in `16:9` or `9:16`, resolutions `360p`, `720p`, `1080p`, and `4k` upscale (Ultra), with native ambient audio and quoted-dialogue lip-sync.
  - **Veo 3.1 Lite**: Fixed 4, 6, or 8 s cinematic clips with native audio (`720p`/`1080p`/`4k`). Google AI Ultra receives a 50% discount (5 credits/clip instead of 10).
- **Google Flow Image (`google.flow.image`)** — Nano Banana 3 image generation, Whisk three-input remixing (Subject + Scene + Style), reusable character/product Ingredients, transparent PNG output, and up to 8K web upscaling.
- **Google Flow Music (`google.flow.music`)** — Lyria 4 plan-first studio co-production (48 kHz stereo WAV/MP3, 45–300 s) with timestamped song plans, section inpainting (`inpaint_section`), single-stem swaps (`swap_stem`), genre flips, 5–20 s audio/hum references, and multilingual lyric translation. Lyria 3.5 / Lyria 3 Clip handles shorter 30–180 s hooks and background loops.
- **MusicFX DJ (`google.musicfx.dj`)** — Lyria RealTime streaming instrumental mixer with weighted multi-prompt blending and live BPM, key, density, and brightness controls (10–180 s captures).
- **Gemini Notebook (`google.notebook`)** — Source-grounded notebooks turning URLs, documents, and text into Audio Overviews and Immersive Audio Overviews (Deep Dive, Brief, Critique, Debate) plus briefing docs.

### Direct Gemini v1beta API (browserless)

When `GEMINI_API_KEY` is configured on the Host, Bycoda can call pinned `generativelanguage.googleapis.com/v1beta` endpoints directly without opening a browser:

- **Gemini TTS API (`google.api.tts`)** — Single- and multi-speaker text-to-speech (`gemini-3.8-flash-tts`, fallback `gemini-2.5-flash-tts`) across 24+ languages with inline performance tags such as `[laugh]`, `[positive]`, `[panicked]`, and `[whisper]`. Raw PCM responses are wrapped into standard RIFF WAV files automatically. Preferred for voiceovers by default (`api.preferApiForTts: true`).
- **Gemini Media API (`google.api.media`)** — Direct Lyria 4 / 3.5 music generation (supporting `previous_interaction_id` for multi-turn edits, 300 s timeout) and Gemini Omni 1.2 Flash video generation (`api.preferApiForMedia` defaults to `false` so Flow subscription credits are used first).

### Local FFmpeg composition (`local.ffmpeg`)

Local assembly uses zero cloud credits and enforces workspace-root containment on every input and output path:

- `probe` — inspect duration, dimensions, streams, and file size via `ffprobe`.
- `concat_clips` — trim and stitch multiple clips into an H.264/AAC faststart MP4.
- `mix_audio` — combine video, background music, and voiceover with automatic sidechain ducking (default `-14 dB`).
- `burn_subtitles` — render SRT/ASS subtitles onto video.
- `extract_frame` — export a poster/thumbnail frame at a timestamp.
- `format_social` — standardize H.264 + AAC + `+faststart` MP4s for `reels_9_16`, `shorts_9_16`, `tiktok_9_16`, `youtube_16_9`, `square_1_1`, and `feed_4_5`.

## Clips

**Social Media > Posts > Library > Clips** cuts short, optionally captioned clips from a long video and puts
them in the Social media library. The source is MP4 or WebM, 10 seconds to 2 hours and at most
4 GiB. FFmpeg must be installed on the computer that makes the clips and be on its PATH. See
[Clips from long videos](social-media.md#clips-from-long-videos).

## Add to Social library

On a finished Studio job with images or videos, **Add to Social library** copies them into the
Social media library; the project files stay where they are. It is offered for jobs on this
computer. Videos can be at most 4 GiB and images 64 MiB. A WebP image, or one over 5 MiB, is
converted to JPEG, which needs FFmpeg.

## Background browser, persistent profiles and `NEEDS_HUMAN`

Studio web surfaces run inside Bycoda's background integrated Chromium session (`visibility: "hidden"` and `browserMode: "persistent"` by default; `"snapshot"` and `"existing-chrome"` are also supported).

- **No desktop takeover by default**: `allowDesktop` (computer-use desktop control) stays **Off** by default so your mouse, keyboard, and active windows remain untouched while Studio generates media.
- **Persistent profile sign-in**: Create or refresh a persistent Google browser profile from Bycoda on this computer. Interactive sign-in windows require this computer's desktop app and are blocked from remote connections (`BROWSER_SIGN_IN_DESKTOP_REQUIRED`).
- **`NEEDS_HUMAN` pause flow**: Before and during web automation, Bycoda probes for Google sign-in screens, 2-Step Verification / Passkey prompts, CAPTCHA / security challenges, quota walls, or unexpected host redirects. Automation never attempts to click through or solve these gates. Instead, the job stops immediately with status `needs_human` (`STUDIO_NEEDS_HUMAN`), saves a diagnostic screenshot, and waits for you to complete verification in the visible profile on this computer before retrying.

## Browser downloads setting

Browser downloads are controlled by an owner toggle under **Settings > Conversation tools > Browser** (advertised by capable Hosts via `browser.downloads.v1`).

- **Default: ON** so Studio web surfaces and integrated browser actions can save generated MP4, WAV, MP3, PNG, and WEBP outputs directly into the workspace or conversation folder.
- **Safety guardrails**: Downloaded filenames are sanitized, dangerous executable and script extensions (`.exe`, `.msi`, `.bat`, `.cmd`, `.ps1`, `.scr`, `.vbs`, `.com`, `.dll`, `.pif`, `.hta`, `.jar`, `.sh`) are blocked, file sizes are bounded (default 512 MiB to accommodate 4K video and 48 kHz WAV), transfers stream to temporary `.part` files with explicit timeouts, and published files receive unique non-clobbering names.
- **Turning downloads OFF**: Disabling the toggle immediately blocks browser-triggered captures (`STUDIO_DOWNLOADS_DISABLED`). Local FFmpeg composition and direct Gemini API calls continue to work.

## Credit guardrails and Social autonomy boundaries

### Credit budgets

Host storage tracks Studio job estimates and daily usage per UTC day (`studio-settings.json` + SQLite `studio_jobs`):

- **Per-job cap (`budget.maxCreditsPerJob`)**: Defaults to `150` credits (`0` = unlimited). Jobs estimated above the cap are refused before launching.
- **Daily cap (`budget.maxCreditsPerDay`)**: Defaults to `2,000` credits (`0` = unlimited).
- **Draft-first workflow (`budget.draftFirst360p`)**: Optional setting recommending 360p Omni Flash drafts (1 credit/s, 2/s for 11–15 s) before rendering final 720p/1080p/4K clips (3 credits/s, 6/s for 11–15 s).
- **Tier enforcement**: 4K upscaling requires `google_ai_ultra`; 11–15 s Omni Flash clips require a paid Google AI tier (`google_ai_plus` or higher). Failed or cancelled jobs without recorded actual usage do not consume daily budget.

### Social publishing authority and SynthID

- **Production only**: Studio tools create and compose media files inside your workspace; they never publish, schedule, or modify Social accounts. Hand final assets to Social drafts or campaigns, where what AI may do with the account (**Only prepares**, **Asks me** or **By itself**), suppression lists, and owner approvals remain enforced.
- **Synthetic media disclosures**: Google generative video, image, and audio outputs carry invisible SynthID watermarks. Respect each platform's synthetic-media disclosure rules when publishing through Social.

### Remote Host compatibility

Remote clients inspect `studio.v1` and `browser.downloads.v1` capabilities before requesting Studio status, updating Studio settings, or cancelling active jobs. Older Hosts without these capabilities degrade cleanly without errors, and local persistent browser sign-in remains restricted to this computer's desktop app.
