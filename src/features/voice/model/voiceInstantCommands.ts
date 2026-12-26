import { directWindowFocus, voiceAppKey } from "./voiceWindowFocus";

// Only names from this vocabulary can become an app argument. The Host inventory
// must still identify the installed app or its window before an effect.
const apps = {
  Calendar: ["Takvim"],
  Calculator: ["calc", "Hesap Makinesi"],
  Chrome: ["Google Chrome"],
  Edge: ["msedge", "Microsoft Edge"],
  Firefox: ["Mozilla Firefox"],
  Safari: [],
  Notepad: ["Not Defteri"],
  Notes: ["Notlar"],
  Mail: ["Posta"],
  Outlook: ["Microsoft Outlook"],
  Spotify: [],
  Slack: [],
  Teams: ["Microsoft Teams"],
  Discord: [],
  Steam: [],
  Figma: [],
  Obsidian: [],
  Notion: [],
  "Brave Browser": ["Brave"],
  "System Settings": ["Sistem Ayarları"],
  Zoom: [],
  Word: ["winword", "Microsoft Word"],
  Excel: ["Microsoft Excel"],
  PowerPoint: ["powerpnt", "Microsoft PowerPoint"],
  "Visual Studio Code": ["Code", "VS Code"],
  Finder: [],
  "File Explorer": ["explorer", "Dosya Gezgini"],
  // A bare "terminal" can mean the one inside bycoda, so only the full name counts.
  "Windows Terminal": [],
  Maps: ["Haritalar"],
  Photos: ["Fotoğraflar"],
  Music: ["Müzik"],
  WhatsApp: [],
  Telegram: [],
} as const;

type App = keyof typeof apps;
export type VoiceAppCommand = { kind: "open" | "focus"; app: App };
type WindowAction = "minimize" | "maximize" | "restore";
type MediaKey = "volume_up" | "volume_down" | "media_play_pause" | "media_next" | "media_prev";
export type VoiceInstantCommand =
  | VoiceAppCommand
  | { kind: "window"; action: WindowAction }
  | { kind: "scroll"; direction: "up" | "down" | "left" | "right" }
  | { kind: "volume"; level: number }
  | { kind: "mute" }
  | { kind: "key"; keys: MediaKey };

const normalize = (text: string) =>
  text
    .normalize("NFC")
    .replace(/İ/g, "i")
    .toLowerCase()
    .replace(/’/g, "'")
    .trim()
    .replace(/\s+/gu, " ");
const names = new Map<string, App>();
for (const app of Object.keys(apps) as App[])
  for (const name of [app, ...apps[app]]) names.set(normalize(name), app);

export function instantApp(name: string) {
  return names.get(normalize(voiceAppKey(name)));
}

type Language = {
  open: RegExp;
  focus: RegExp;
  suffix?: { open: RegExp; focus: RegExp };
  boundary: RegExp;
  volume: RegExp;
  phrases: [RegExp, VoiceInstantCommand][];
};
const languages: Language[] = [
  {
    open: /^(?:open|launch) (.+)$/,
    focus: /^(?:focus(?: on)?|switch to) (.+)$/,
    boundary: /,? (?:and|then)(?: |$)/,
    volume: /^(?:set (?:the )?)?volume (?:to )?(100|[1-9]?\d)(?: ?%| percent)?$/,
    phrases: [
      [/^minimize(?: (?:the |this )?window)?$/, { kind: "window", action: "minimize" }],
      [/^maximize(?: (?:the |this )?window)?$/, { kind: "window", action: "maximize" }],
      [/^restore (?:the |this )?window$/, { kind: "window", action: "restore" }],
      [/^scroll up$/, { kind: "scroll", direction: "up" }],
      [/^scroll down$/, { kind: "scroll", direction: "down" }],
      [/^scroll left$/, { kind: "scroll", direction: "left" }],
      [/^scroll right$/, { kind: "scroll", direction: "right" }],
      [
        /^(?:volume up|turn (?:the )?volume up|turn up (?:the )?volume)$/,
        { kind: "key", keys: "volume_up" },
      ],
      [
        /^(?:volume down|turn (?:the )?volume down|turn down (?:the )?volume)$/,
        { kind: "key", keys: "volume_down" },
      ],
      [/^mute(?: (?:the )?(?:sound|volume|audio))?$/, { kind: "mute" }],
      [
        /^(?:play|pause)(?: (?:the )?(?:music|media|playback))?$/,
        { kind: "key", keys: "media_play_pause" },
      ],
      [/^next (?:track|song)$/, { kind: "key", keys: "media_next" }],
      [/^previous (?:track|song)$/, { kind: "key", keys: "media_prev" }],
    ],
  },
  {
    open: /^(.+?)(?: uygulamasını)? aç$/,
    focus: /^(.+?)(?: uygulamasına)? (?:geç|odaklan)$/,
    suffix: { open: /'?[yn]?[ıiüu]$/u, focus: /'?[yn]?[ae]$/u },
    boundary: /,? (?:ve|sonra|ardından)(?: |$)/,
    volume: /^ses(?:i| seviyesini) (?:yüzde |% ?)?(100|[1-9]?\d)(?:'?y?[ae])? (?:yap|ayarla)$/,
    phrases: [
      [
        /^(?:bu )?pencereyi (?:küçült|simge durumuna küçült)$/,
        { kind: "window", action: "minimize" },
      ],
      [/^(?:bu )?pencereyi (?:büyüt|ekranı kapla)$/, { kind: "window", action: "maximize" }],
      [
        /^(?:bu )?pencereyi (?:geri yükle|eski haline getir)$/,
        { kind: "window", action: "restore" },
      ],
      [/^yukarı kaydır$/, { kind: "scroll", direction: "up" }],
      [/^aşağı kaydır$/, { kind: "scroll", direction: "down" }],
      [/^sola kaydır$/, { kind: "scroll", direction: "left" }],
      [/^sağa kaydır$/, { kind: "scroll", direction: "right" }],
      [/^sesi (?:aç|yükselt|art[ıi]r|arttır)$/, { kind: "key", keys: "volume_up" }],
      [/^sesi (?:kıs|azalt|düşür)$/, { kind: "key", keys: "volume_down" }],
      [/^sesi (?:kapat|sustur)$/, { kind: "mute" }],
      [/^(?:müziği |medyayı )?(?:oynat|duraklat|çal)$/, { kind: "key", keys: "media_play_pause" }],
      [/^sonraki (?:parça|şarkı)(?:ya geç)?$/, { kind: "key", keys: "media_next" }],
      [/^önceki (?:parça|şarkı)(?:ya geç)?$/, { kind: "key", keys: "media_prev" }],
    ],
  },
];

function appCommand(words: string, language: Language): VoiceAppCommand | undefined {
  const open = language.open.exec(words);
  const target = (open ?? language.focus.exec(words))?.[1];
  if (target) {
    const suffix = open ? language.suffix?.open : language.suffix?.focus;
    const app = names.get(target) ?? (suffix && names.get(target.replace(suffix, "")));
    if (app) return { kind: open ? "open" : "focus", app };
  }
  const focus = directWindowFocus(words)?.app;
  const app = focus && (names.get(focus) ?? names.get(focus.replace(/[yn]?[ıiüu]$/u, "")));
  if (app) return { kind: "focus", app };
}

export function parseVoiceInstantCommand(text: string): VoiceInstantCommand | undefined {
  const words = normalize(text).replace(/[.!]$/, "");
  if (!words || words.length > 100 || /[?？]/u.test(words)) return;
  for (const language of languages) {
    for (const [pattern, command] of language.phrases) if (pattern.test(words)) return command;
    const volume = language.volume.exec(words);
    if (volume) return { kind: "volume", level: Number(volume[1]) };
    const app = appCommand(words, language);
    if (app) return app;
  }
}

export function parseVoiceEarlyStart(text: string): VoiceAppCommand | undefined {
  const words = normalize(text);
  // \b does not see Turkish letters as part of a word.
  if (
    /[?？]|(?<!\p{L})(?:not|don't|never|instead|cancel|wait|actually|sorry|vazgeç|hayır|değil|açma|dur|yok|pardon)(?!\p{L})/u.test(
      words,
    )
  )
    return;
  for (const language of languages) {
    const boundary = words.search(language.boundary);
    if (boundary <= 0 || boundary > 100) continue;
    const command = appCommand(words.slice(0, boundary), language);
    if (command) return command;
  }
}
