import type {
  StudioSurfaceCatalogEntry,
  StudioSurfaceId,
  StudioTier,
} from "../../../src/shared/model/host-contracts/studio";

/** Exact HTTPS hosts allowed for Google AI Ultra browser automation and controlled downloads. */
export const GOOGLE_ULTRA_ALLOWED_HOSTS = [
  "flow.google.com",
  "gemini.google.com",
  "notebook.google.com",
  "notebooklm.google.com",
  "labs.google",
  "aistudio.google.com",
] as const;

/** Host-level operational rules surfaced to every agent before planning media/research tasks. */
export const GOOGLE_ULTRA_OPERATIONAL_RULES: readonly string[] = [
  "Always call studio.capabilities before choosing a model, resolution, duration, or surface.",
  "Gemini Web Deep Think and heavy reasoning consume dynamic 5-hour compute; always open a fresh chat (freshChat: true) so prior conversation history is not reprocessed.",
  "Google Flow Omni Flash bills per second: 360p is 1 credit/s (2/s for 11-15s) and 720p is 3 credits/s (6/s for 11-15s). Use 360p for fast drafts when iterating, then render final clips at 720p/1080p/4K.",
  "On Google AI Ultra, Veo 3.1 Lite receives a 50% discount (5 credits per 4/6/8s clip instead of 10).",
  "Google Flow native lip-sync works from quoted dialogue in the prompt; do not assume external audio files can be lip-synced directly inside Flow without composition.",
  "All Google generative outputs include invisible SynthID watermarks; respect platform synthetic-media disclosures when publishing via Social.",
  "Studio browser runs in background integrated Chromium (desktop/computer-use stays OFF by default). If login, 2FA, or CAPTCHA appears, stop and wait for owner NEEDS_HUMAN resolution.",
  "Media production tools never grant social publishing authority; hand final assets to Social drafts/campaigns under the account's autonomy policy.",
];

export function tierSummaryFor(tier: StudioTier) {
  switch (tier) {
    case "google_ai_ultra":
      return {
        dailyFlowCredits: 50,
        monthlyFlowCredits: "10,000-25,000",
        contextWindow: "1M tokens",
        usageRefreshHours: 5,
        fourKUpscale: true,
        veoLiteDiscountPercent: 50,
      };
    case "google_ai_pro":
      return {
        dailyFlowCredits: 50,
        monthlyFlowCredits: "1,000",
        contextWindow: "1M tokens",
        usageRefreshHours: 5,
        fourKUpscale: false,
        veoLiteDiscountPercent: 0,
      };
    case "google_ai_plus":
      return {
        dailyFlowCredits: 50,
        monthlyFlowCredits: "200",
        contextWindow: "128K tokens",
        usageRefreshHours: 5,
        fourKUpscale: false,
        veoLiteDiscountPercent: 0,
      };
    case "free":
      return {
        dailyFlowCredits: 50,
        monthlyFlowCredits: "0",
        contextWindow: "32K tokens",
        usageRefreshHours: 5,
        fourKUpscale: false,
        veoLiteDiscountPercent: 0,
      };
  }
}

/** Complete 2026 Google AI Ultra + local FFmpeg capability catalog. */
export const GOOGLE_ULTRA_CATALOG: readonly StudioSurfaceCatalogEntry[] = [
  {
    id: "google.gemini.web",
    name: "Gemini Web (Deep Think, Deep Research, Canvas)",
    transport: "web",
    url: "https://gemini.google.com/app",
    allowedHosts: ["gemini.google.com"],
    summary:
      "Frontier reasoning, Deep Think, multi-source Deep Research, Canvas interactive outputs, and Gemini usage inspection via the owner's Google AI Ultra session.",
    models: [
      {
        id: "gemini-4-carbon",
        name: "Gemini 4 Carbon (Frontier / Deep Think)",
        modes: ["chat", "deep_think", "deep_research", "canvas"],
        creditRule: "Dynamic 5-hour rolling compute quota + weekly cap (Ultra 5x-20x Pro).",
        ultraNotes: [
          "Deep Think enables parallel hypothesis generation and extended verification.",
          "Always start a fresh chat for Deep Think to avoid re-reading long history.",
        ],
      },
      {
        id: "gemini-4-neon",
        name: "Gemini 4 Neon (Fast Frontier)",
        modes: ["chat", "deep_research", "canvas", "quick_image", "quick_video", "quick_music"],
        creditRule: "Dynamic 5-hour rolling compute quota.",
        ultraNotes: [
          "1M token context window on Pro/Ultra.",
          "Supports Workspace extensions (Drive, Docs, Gmail, YouTube) when enabled in Gemini.",
        ],
      },
    ],
    settingsSchemaSummary: {
      mode: "chat | deep_think | deep_research | canvas",
      model: "auto | carbon | neon | pro | flash",
      freshChat: "boolean (default true for deep_think and deep_research)",
      includeWorkspace: "boolean (optional for deep_research)",
      attachments: "workspace-relative file paths",
    },
    operationalRules: [
      "Check gemini.google.com/usage if compute throttling or Flash-Lite fallback appears.",
      "Prefer freshChat: true for every Deep Think or Deep Research run.",
    ],
  },
  {
    id: "google.flow.video",
    name: "Google Flow Video (Omni Flash 1.2 & Veo 3.1 Lite)",
    transport: "web",
    url: "https://flow.google.com",
    allowedHosts: ["flow.google.com", "labs.google"],
    summary:
      "Cinematic video studio supporting Text-to-Video, Frames-to-Video (first/last), Ingredients-to-Video (@ references), Video-to-Video edits, Omni Extend, SceneBuilder, native audio/dialogue, and Ultra 4K upscaling.",
    models: [
      {
        id: "omni_flash_1_2",
        name: "Gemini Omni Flash 1.2",
        modes: [
          "text_to_video",
          "frames_to_video",
          "ingredients_to_video",
          "video_to_video",
          "extend",
          "scene_builder",
        ],
        aspectRatios: ["16:9", "9:16"],
        durationsSec: { min: 3, max: 15 },
        resolutions: ["360p", "720p", "1080p", "4k"],
        formats: ["mp4", "mov"],
        creditRule:
          "360p: 1 credit/s (11-15s: 2/s); 720p: 3 credits/s (11-15s: 6/s); Extend 3-10s: 1/s (360p) or 3/s (720p); 4K upscale on Ultra.",
        ultraNotes: [
          "11-15s clips and 1080p/4K upscale require paid tiers (4K is Ultra).",
          "Supports up to 5 reference images (Ingredients) for character/product consistency.",
          "Generates synchronized ambient audio and quoted dialogue natively.",
        ],
      },
      {
        id: "veo_3_1_lite",
        name: "Veo 3.1 Lite",
        modes: ["text_to_video", "frames_to_video", "ingredients_to_video", "extend"],
        aspectRatios: ["16:9", "9:16"],
        durationsSec: { min: 4, max: 8, fixed: [4, 6, 8] },
        resolutions: ["720p", "1080p", "4k"],
        formats: ["mp4"],
        creditRule: "10 credits/clip standard; 5 credits/clip on Google AI Ultra (50% discount).",
        ultraNotes: [
          "Cost-effective option on Ultra for quick 4/6/8s cinematic clips with native audio.",
        ],
      },
    ],
    settingsSchemaSummary: {
      engine: "omni_flash_1_2 | veo_3_1_lite",
      mode: "text_to_video | frames_to_video | ingredients_to_video | video_to_video | extend",
      aspectRatio: "16:9 | 9:16",
      durationSec: "3..15 (Omni) | 4, 6, 8 (Veo Lite) | 3..10 (Extend)",
      resolution: "360p | 720p | 1080p | 4k",
      ingredients: "array of { label, path } workspace images",
      firstFramePath: "workspace image path (frames_to_video)",
      lastFramePath: "optional workspace image path (frames_to_video)",
      cameraMotion: "pan | tilt | zoom | tracking | push_in | close_up | aerial | custom",
      nativeAudio: "boolean (default true)",
    },
    operationalRules: [
      "Use 9:16 for Reels, TikTok, and YouTube Shorts; 16:9 for standard YouTube.",
      "Always verify downloaded MP4 with ffprobe when local.ffmpeg is available.",
    ],
  },
  {
    id: "google.flow.image",
    name: "Google Flow Image (Nano Banana & Whisk Remix)",
    transport: "web",
    url: "https://flow.google.com",
    allowedHosts: ["flow.google.com", "labs.google"],
    summary:
      "High-resolution image creation, Whisk three-input remixing (Subject + Scene + Style), Ingredients generation, transparent PNGs, and up to 8K web upscaling.",
    models: [
      {
        id: "nano_banana_3",
        name: "Nano Banana 3 (Flow Image)",
        modes: ["text_to_image", "whisk_remix", "ingredient_create", "upscale"],
        aspectRatios: ["1:1", "16:9", "9:16", "4:5", "3:2"],
        resolutions: ["1k", "2k", "8k_upscale"],
        formats: ["png", "jpg", "webp"],
        creditRule: "Low credit draw from the Flow credit pool (estimated 2 credits).",
        ultraNotes: [
          "Supports transparent PNG output and up to 8K web upscaling.",
          "Ideal for generating consistent character/product Ingredients before video clips.",
        ],
      },
    ],
    settingsSchemaSummary: {
      mode: "text_to_image | whisk_remix | ingredient_create | upscale",
      aspectRatio: "1:1 | 16:9 | 9:16 | 4:5 | 3:2",
      resolution: "1k | 2k | 8k_upscale",
      format: "png | jpg | webp",
      transparent: "boolean",
      subjectPath: "optional subject image (whisk_remix)",
      scenePath: "optional scene image (whisk_remix)",
      stylePath: "optional style image (whisk_remix)",
    },
    operationalRules: [
      "Create clean character/product Ingredients first, then pass them to studio.flow.video.",
    ],
  },
  {
    id: "google.flow.music",
    name: "Google Flow Music (Lyria 4 Co-Production)",
    transport: "web",
    url: "https://flow.google.com",
    allowedHosts: ["flow.google.com", "labs.google"],
    summary:
      "Plan-first studio music generation and editing powered by Lyria 4: 48 kHz stereo up to 5 minutes, timestamped song plans, section inpainting, single-stem swaps, genre flips, audio/hum references, and multilingual vocal translation.",
    models: [
      {
        id: "lyria_4",
        name: "Lyria 4 (Flow Music)",
        modes: [
          "plan_only",
          "plan_and_generate",
          "generate_from_plan",
          "inpaint_section",
          "swap_stem",
          "genre_flip",
          "translate_lyrics",
          "audio_reference",
        ],
        durationsSec: { min: 45, max: 300 },
        formats: ["wav", "mp3"],
        creditRule: "Included in Flow / Ultra plan credit pool (estimated 5-15 credits by length).",
        ultraNotes: [
          "48 kHz stereo WAV/MP3 with embedded SynthID audio watermark.",
          "Edit individual sections or stems conversationally instead of regenerating from scratch.",
        ],
      },
      {
        id: "lyria_3_5",
        name: "Lyria 3.5 / Lyria 3 Clip",
        modes: ["plan_and_generate", "audio_reference"],
        durationsSec: { min: 30, max: 180 },
        formats: ["mp3", "wav"],
        creditRule: "Lightweight short hook/clip generation (30s-3m).",
        ultraNotes: ["Fast option for 30s social loops and Reels background tracks."],
      },
    ],
    settingsSchemaSummary: {
      engine: "lyria_4 | lyria_3_5 | lyria_3_clip",
      mode: "plan_only | plan_and_generate | generate_from_plan | inpaint_section | swap_stem | genre_flip | translate_lyrics | audio_reference",
      durationSec: "30..300",
      vocalMode: "vocals | instrumental",
      genre: "string",
      mood: "string",
      bpm: "number (40..220)",
      key: "string (e.g. C minor, F# major)",
      lyrics: "optional timestamped or sectioned lyrics",
      negativePrompt: "elements to omit",
      seed: "optional integer for reproducibility",
      referenceAudioPath: "optional 5-20s audio/hum reference",
      targetSection: "intro | verse | pre-chorus | chorus | bridge | outro",
      targetStem: "drums | bass | vocals | synth | guitar | other",
      targetLanguage: "target language for lyric translation",
      format: "wav | mp3",
    },
    operationalRules: [
      "Use vocalMode: 'instrumental' for background beds under voiceover/TTS narration.",
      "Use inpaint_section or swap_stem for targeted fixes rather than full regeneration.",
    ],
  },
  {
    id: "google.musicfx.dj",
    name: "MusicFX DJ (Lyria RealTime)",
    transport: "web",
    url: "https://labs.google/fx/tools/music-fx-dj",
    allowedHosts: ["labs.google"],
    summary:
      "Real-time streaming instrumental music mixer with multi-prompt blending and live BPM, Key, Density, and Brightness controls.",
    models: [
      {
        id: "lyria_realtime",
        name: "Lyria RealTime",
        modes: ["dj_capture"],
        durationsSec: { min: 10, max: 180 },
        formats: ["wav", "mp3"],
        creditRule: "Google Labs experimental access.",
        ultraNotes: ["Great for continuous ambient/loop background beds."],
      },
    ],
    settingsSchemaSummary: {
      prompts: "array of { text, weight (0.1..2.0) }",
      bpm: "number (60..200)",
      key: "string",
      density: "number (0..1)",
      brightness: "number (0..1)",
      recordDurationSec: "10..180",
    },
    operationalRules: [
      "Use for quick instrumental loop beds when full song structure is unnecessary.",
    ],
  },
  {
    id: "google.notebook",
    name: "Gemini Notebook (Audio Overviews & Research)",
    transport: "web",
    url: "https://notebook.google.com",
    allowedHosts: ["notebook.google.com", "notebooklm.google.com"],
    summary:
      "Source-grounded workspace turning documents and URLs into Audio Overviews / Immersive Audio Overviews (Deep Dive, Brief, Critique, Debate), briefing docs, and slide outlines.",
    models: [
      {
        id: "gemini-notebook-audio",
        name: "Gemini Notebook Audio Overview",
        modes: ["audio_overview", "study_brief"],
        formats: ["wav", "mp3"],
        creditRule: "Dynamic 5-hour compute budget (Ultra maximum source/notebook limits).",
        ultraNotes: [
          "Immersive Audio Overviews include multi-voice hosts, background music, and sound effects.",
        ],
      },
    ],
    settingsSchemaSummary: {
      sources: "array of { type: 'url' | 'text' | 'file', value }",
      audioFormat: "deep_dive | brief | critique | debate",
      immersive: "boolean",
      language: "string (e.g. tr, en)",
      customInstructions: "optional steering prompt",
    },
    operationalRules: ["Ideal for podcast-style explainers and multi-host narrated clips."],
  },
  {
    id: "google.api.tts",
    name: "Gemini TTS API (v1beta)",
    transport: "api",
    url: "https://generativelanguage.googleapis.com/v1beta",
    summary:
      "Fast, browserless single- and multi-speaker text-to-speech in 24+ languages (including Turkish) with inline performance tags like [laugh], [positive], [panicked].",
    models: [
      {
        id: "gemini-3.8-flash-tts",
        name: "Gemini 3.8 Flash TTS",
        modes: ["tts_single", "tts_multi_speaker"],
        formats: ["wav", "mp3"],
        creditRule:
          "Billed to GEMINI_API_KEY (eligible for Ultra Developer Program monthly API credits).",
        ultraNotes: [
          "Supports inline expression tags ([laugh], [positive], [panicked], [whisper]).",
          "Supports multi-speaker scripted dialogue with per-speaker voice assignments.",
        ],
      },
      {
        id: "gemini-2.5-flash-tts",
        name: "Gemini 2.5 Flash TTS",
        modes: ["tts_single", "tts_multi_speaker"],
        formats: ["wav", "mp3"],
        creditRule: "Billed to GEMINI_API_KEY.",
        ultraNotes: ["Stable fallback TTS model."],
      },
    ],
    settingsSchemaSummary: {
      model: "gemini-3.8-flash-tts | gemini-2.5-flash-tts",
      script: "text or speaker-labeled dialogue with optional inline [emotion] tags",
      language: "BCP-47 or language name (e.g. tr-TR, en-US)",
      speakers: "array of { name, voice }",
      format: "wav | mp3",
    },
    operationalRules: ["Prefer this API for clean voiceovers when GEMINI_API_KEY is configured."],
  },
  {
    id: "google.api.media",
    name: "Gemini Media API (Lyria 4 & Omni Flash v1beta)",
    transport: "api",
    url: "https://generativelanguage.googleapis.com/v1beta",
    summary:
      "Direct v1beta API access for Lyria 4/3.5 music generation (with multi-turn previous_interaction_id) and Gemini Omni Flash video clips when GEMINI_API_KEY is configured.",
    models: [
      {
        id: "lyria-4",
        name: "Lyria 4 API",
        modes: ["plan_and_generate", "edit_turn"],
        durationsSec: { min: 45, max: 300 },
        formats: ["wav", "mp3"],
        creditRule: "Paid API tier (v1beta required, 300s HTTP timeout recommended).",
        ultraNotes: ["Supports previous_interaction_id for multi-turn stem/section edits."],
      },
      {
        id: "gemini-omni-1.2-flash",
        name: "Gemini Omni 1.2 Flash API",
        modes: ["text_to_video", "ingredients_to_video"],
        aspectRatios: ["16:9", "9:16"],
        durationsSec: { min: 3, max: 15 },
        formats: ["mp4"],
        creditRule: "Paid API tier (v1beta).",
        ultraNotes: [
          "Browserless fallback when web session is unavailable and API billing is opted in.",
        ],
      },
    ],
    settingsSchemaSummary: {
      model: "lyria-4 | lyria-3.5 | lyria-3-clip-preview | gemini-omni-1.2-flash",
      previousInteractionId: "optional multi-turn edit cursor",
      negativePrompt: "optional exclusion list",
      seed: "optional integer",
    },
    operationalRules: [
      "Always pin to v1beta endpoint; allow up to 300s timeout for full Lyria 4 tracks.",
    ],
  },
  {
    id: "local.ffmpeg",
    name: "Local FFmpeg Composition Engine",
    transport: "local",
    summary:
      "Local zero-credit video/audio assembly: concatenate clips, mix music + voiceover with automatic audio ducking, burn SRT/ASS subtitles, extract poster frames, and encode social-ready 9:16 or 16:9 MP4s.",
    models: [
      {
        id: "ffmpeg",
        name: "FFmpeg / FFprobe",
        modes: [
          "probe",
          "concat_clips",
          "mix_audio",
          "burn_subtitles",
          "format_social",
          "extract_frame",
        ],
        aspectRatios: ["9:16", "16:9", "1:1", "4:5"],
        formats: ["mp4", "wav", "mp3", "png", "jpg"],
        creditRule: "Local CPU/GPU — 0 cloud credits.",
        ultraNotes: [
          "Standardizes H.264 + AAC + faststart MP4s compatible with Instagram Reels, TikTok, YouTube Shorts, YouTube, X, and LinkedIn.",
        ],
      },
    ],
    settingsSchemaSummary: {
      operation:
        "probe | concat_clips | mix_audio | burn_subtitles | format_social | extract_frame",
      preset: "reels_9_16 | shorts_9_16 | tiktok_9_16 | youtube_16_9 | square_1_1 | feed_4_5",
      duckMusicDb: "optional music attenuation during voiceover (default -14 dB)",
    },
    operationalRules: [
      "Run format_social as the final step before handing an MP4 to Social publishing.",
    ],
  },
];

export function catalogEntryById(id: StudioSurfaceId): StudioSurfaceCatalogEntry | undefined {
  return GOOGLE_ULTRA_CATALOG.find((entry) => entry.id === id);
}

export type FlowCreditEstimateInput = {
  surface: "google.flow.video" | "google.flow.image" | "google.flow.music";
  tier: StudioTier;
  engine?: string;
  mode?: string;
  durationSec?: number;
  resolution?: string;
};

/**
 * Computes conservative Flow credit estimate matching Google Flow's 2026 pricing rules:
 * - Veo 3.1 Lite: 10 credits (5 on Google AI Ultra)
 * - Omni Flash 1.2: 360p = 1/s (2/s for sec 11-15); 720p+ = 3/s (6/s for sec 11-15); +10 for 4K upscale
 * - Flow Image (Nano Banana): 2 credits (4 for 8K upscale)
 * - Flow Music (Lyria): 5 credits for <=60s, 10 for <=180s, 15 for >180s
 */
export function estimateFlowCredits(input: FlowCreditEstimateInput): number {
  if (input.surface === "google.flow.image") {
    return input.resolution === "8k_upscale" ? 4 : 2;
  }
  if (input.surface === "google.flow.music") {
    if (input.mode === "plan_only") return 1;
    const sec = Math.max(30, Math.min(300, Math.round(input.durationSec ?? 90)));
    if (sec <= 60) return 5;
    if (sec <= 180) return 10;
    return 15;
  }
  // google.flow.video
  if (input.engine === "veo_3_1_lite") {
    const base = input.tier === "google_ai_ultra" ? 5 : 10;
    return input.resolution === "4k" ? base + 10 : base;
  }
  // Omni Flash 1.2 (default)
  const is360p = input.resolution === "360p";
  const baseRate = is360p ? 1 : 3;
  if (input.mode === "extend") {
    const sec = Math.max(3, Math.min(10, Math.round(input.durationSec ?? 5)));
    return sec * baseRate;
  }
  const sec = Math.max(3, Math.min(15, Math.round(input.durationSec ?? 8)));
  const firstTen = Math.min(sec, 10) * baseRate;
  const extended = Math.max(0, sec - 10) * (baseRate * 2);
  const upscaleBonus = input.resolution === "4k" ? 10 : input.resolution === "1080p" ? 5 : 0;
  return firstTen + extended + upscaleBonus;
}

/** Validates tier restrictions (e.g., 4K upscale requires Ultra; 11-15s clips require Plus+). */
export function validateFlowTierRequest(input: {
  tier: StudioTier;
  engine?: string;
  durationSec?: number;
  resolution?: string;
}): string | null {
  if (input.resolution === "4k" && input.tier !== "google_ai_ultra") {
    return "4K video upscaling in Google Flow requires Google AI Ultra.";
  }
  if (
    input.engine !== "veo_3_1_lite" &&
    input.durationSec !== undefined &&
    input.durationSec > 10 &&
    input.tier === "free"
  ) {
    return "Extended 11-15s Omni Flash clips require Google AI Plus, Pro, or Ultra.";
  }
  return null;
}
