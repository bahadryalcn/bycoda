import { IS_MAC } from "../../../platform/tauri/platform";
import { t } from "../../../shared/i18n/core";
import type { SettingsEntry } from "./settings";
import { FILE_REF_KINDS, type FileRefKind } from "../../../shared/lib/fileReferenceKind";

/** Names of the file kinds whose reference color the Chat appearance tab sets. */
export const FILE_KIND_LABELS: Record<FileRefKind, () => string> = {
  code: () => t("Code"),
  markup: () => t("Web and markup"),
  docs: () => t("Documents"),
  data: () => t("Data and config"),
  media: () => t("Media"),
  archive: () => t("Archives"),
  folder: () => t("Folders"),
  other: () => t("Other files"),
};

/** Searchable appearance and transcript controls, indexed by their current Settings page. */
export const APPEARANCE_SETTINGS_INDEX: SettingsEntry[] = [
  ...(
    [
      [
        "transcript-preset",
        () => t("Reading look"),
        "transcript preset glass plain contrast reading look",
      ],
      [
        "transcript-surface",
        () => t("Reading surface"),
        "transcript reading surface reply column off okuma yüzeyi",
      ],
      [
        "transcript-surface-opacity",
        () => t("Surface opacity"),
        "transcript reply surface fill transparency yanıt yüzey saydamlık",
      ],
      [
        "transcript-surface-blur",
        () => t("Surface blur"),
        "transcript surface backdrop blur bulanıklık",
      ],
      [
        "chat-message-color",
        () => t("Surface color"),
        "chat bubble neutral theme tint sohbet mesaj renk",
      ],
      [
        "user-message-opacity",
        () => t("Your message opacity"),
        "chat bubble glass transparency sohbet mesaj saydamlık",
      ],
      [
        "transcript-body-ink",
        () => t("Reply text"),
        "transcript reply text brightness ink metin parlaklık",
      ],
      [
        "transcript-letter-spacing",
        () => t("Letter spacing"),
        "typography chat reply character tracking harf karakter aralığı",
      ],
      [
        "transcript-line-spacing",
        () => t("Line spacing"),
        "typography chat reply line height leading satır aralığı satır boşluğu",
      ],
      [
        "transcript-chrome-ink",
        () => t("Tool and action text"),
        "transcript tool command action text brightness ink araç komut metin",
      ],
      [
        "transcript-cards",
        () => t("Cards and code"),
        "transcript card code table inset outline solid kart kod tablo",
      ],
      [
        "transcript-actions",
        () => t("Message actions"),
        "transcript copy actions hover always eylem kopyala",
      ],
      [
        "transcript-file-refs",
        () => t("File references"),
        "transcript file folder reference icon color dosya klasör referans simge",
      ],
    ] as const
  ).map(([id, label, keywords]) => ({
    id,
    section: "appearance" as const,
    get label() {
      return label();
    },
    keywords,
  })),
  ...FILE_REF_KINDS.map((kind) => ({
    id: `file-tone-${kind}`,
    section: "appearance" as const,
    get label() {
      return FILE_KIND_LABELS[kind]();
    },
    keywords: `file reference color tone ${kind} dosya renk`,
  })),
  {
    id: "tab-animations",
    section: "appearance",
    get label() {
      return t("Tab animations");
    },
    keywords: "motion open close resize transition",
  },
  {
    id: "theme",
    section: "appearance",
    get label() {
      return t("Color scheme");
    },
    keywords: "dark light system appearance mode",
  },
  {
    id: "interface-contrast",
    section: "appearance",
    get label() {
      return t("Contrast");
    },
    keywords: "borders secondary text softer stronger",
  },
  {
    id: "passive-text",
    section: "appearance",
    get label() {
      return t("Inactive menu text");
    },
    keywords: "passive sidebar project brightness navigation pasif metin parlaklık proje menü",
  },
  {
    id: "surface-contrast",
    section: "appearance",
    get label() {
      return t("Surface contrast");
    },
    keywords:
      "advanced tone card cards layer layers elevation depth black field dialog surface lift canvas",
  },
  {
    id: "accent-readability",
    section: "appearance",
    get label() {
      return t("Accent readability");
    },
    keywords: "accent color contrast text selection readable auto strong buttons",
  },
  {
    id: "canvas-background",
    section: "appearance",
    get label() {
      return t("Background tone");
    },
    keywords:
      "advanced tone pure true black white oled amoled canvas tinted tint dark light theme saf siyah beyaz arka plan",
  },
  {
    id: "interface-font",
    section: "appearance",
    get label() {
      return t("Interface font");
    },
    keywords: "typography typeface font family installed system Segoe Arial Verdana",
  },
  {
    id: "interface-text-size",
    section: "appearance",
    get label() {
      return t("Text size");
    },
    keywords: "typography font size px interface bigger smaller metin boyutu yazı boyutu",
  },
  {
    id: "interface-text-color",
    section: "appearance",
    get label() {
      return t("Text color");
    },
    keywords: "typography font color ink contrast theme neutral custom yazı rengi metin rengi",
  },
  {
    id: "code-ligatures",
    section: "appearance",
    get label() {
      return t("Ligatures");
    },
    keywords: "code font programming ligatures arrows => != typography Fira JetBrains",
  },
  {
    id: "follow-system-motion",
    section: "appearance",
    get label() {
      return t("Follow system setting");
    },
    keywords: "motion reduced system os accessibility animations decorative tab",
  },
  {
    id: "monospace-font",
    section: "appearance",
    get label() {
      return t("Monospace font");
    },
    keywords:
      "code terminal font size mono monospace JetBrains Geist Fira Consolas Menlo typography",
  },
  {
    id: "decorative-motion",
    section: "appearance",
    get label() {
      return t("Decorative animations");
    },
    keywords: "motion reduced accessibility mascot particles welcome effects",
  },
  {
    id: "pause-backgrounds-unfocused",
    section: "appearance",
    get label() {
      return t("Pause backgrounds when unfocused");
    },
    keywords:
      "background scene video live focus unfocused pause performance arka plan odak duraklat",
  },
  {
    id: "glass-blur",
    section: "appearance",
    get label() {
      return t("Panel and menu blur");
    },
    keywords:
      "blur glass frosted menu popover dialog tooltip panel performance bulanıklık cam menü",
  },
  {
    id: "glass-opacity",
    section: "appearance",
    get label() {
      return t("Panel and menu opacity");
    },
    keywords:
      "opacity translucency transparency glass frosted solid menu popover dialog panel performance opaklık saydamlık cam katı",
  },
  {
    id: "accent-color",
    section: "appearance",
    get label() {
      return t("Accent color");
    },
    keywords: "highlight bubble send button tint",
  },
  {
    id: "interaction-tint",
    section: "appearance",
    get label() {
      return t("Interaction color");
    },
    keywords:
      "advanced tone hover selected selection pressed row button gray grey tint color strength seçim üzerine gelme gri renk",
  },
  {
    id: "interaction-strength",
    section: "appearance",
    get label() {
      return t("Interaction strength");
    },
    keywords: "advanced tone hover selected pressed state intensity gray grey tint",
  },
  {
    id: "scrollbar-color",
    section: "appearance",
    get label() {
      return t("Scrollbar color");
    },
    keywords: "scrollbar scroll bar thumb color accent theme kaydırma çubuğu renk",
  },
  ...(!IS_MAC
    ? ([
        {
          id: "scrollbar-size",
          section: "appearance",
          get label() {
            return t("Scrollbar size");
          },
          keywords: "scrollbar scroll bar width thickness thin wide kaydırma çubuğu kalınlık",
        },
        {
          id: "scrollbar-visibility",
          section: "appearance",
          get label() {
            return t("Show scrollbars");
          },
          keywords: "scrollbar scroll bar always visible hover hide kaydırma çubuğu göster",
        },
      ] satisfies SettingsEntry[])
    : []),
  {
    id: "scrollbar-strength",
    section: "appearance",
    get label() {
      return t("Scrollbar strength");
    },
    keywords: "scrollbar scroll bar opacity contrast intensity kaydırma çubuğu yoğunluk",
  },
  {
    id: "working-indicator-color",
    section: "appearance",
    get label() {
      return t("Working color");
    },
    keywords:
      "working busy running agent project row pulse glow animation color çalışıyor proje animasyon renk",
  },
  {
    id: "working-animation-enabled",
    section: "appearance",
    get label() {
      return t("Working animation");
    },
    keywords: "working busy running project row pulse steady off motion çalışıyor animasyon",
  },
  {
    id: "working-indicator-style",
    section: "appearance",
    get label() {
      return t("Animation style");
    },
    keywords:
      "working busy running project row pulse sweep glow ripple beacon steady animasyon stil",
  },
  {
    id: "working-indicator-strength",
    section: "appearance",
    get label() {
      return t("Working strength");
    },
    keywords: "working busy running project row pulse intensity tint çalışıyor yoğunluk",
  },
  {
    id: "working-mascot",
    section: "appearance",
    get label() {
      return t("Working mascot");
    },
    keywords:
      "working mascot walker pacing uncle gollum droid agent off follow crew çalışıyor maskot",
  },
  {
    id: "diff-colors",
    section: "appearance",
    get label() {
      return t("Diff colors");
    },
    keywords:
      "colorblind color blind accessibility added removed red green blue orange high contrast changes",
  },
  {
    id: "hue",
    section: "appearance",
    get label() {
      return t("Hue");
    },
    keywords: "advanced tone tint color chrome",
  },
  {
    id: "saturation",
    section: "appearance",
    get label() {
      return t("Saturation");
    },
    keywords: "advanced tone tint color neutral grey gray",
  },
  {
    id: "dark-lightness",
    section: "appearance",
    get label() {
      return t("Dark-mode lightness");
    },
    keywords: "advanced tone black brightness contrast background",
  },
  {
    id: "sidebar-opacity",
    section: "appearance",
    get label() {
      return t("Sidebar opacity");
    },
    keywords: "glass translucent transparency vibrancy rail",
  },
  {
    id: "blur",
    section: "appearance",
    get label() {
      return t("Blur radius");
    },
    keywords: "glass translucent vibrancy backdrop",
  },
  {
    id: "main-pane-glass",
    section: "appearance",
    get label() {
      return t("Main pane glass");
    },
    keywords: "translucent transparency body window",
  },
  {
    id: "main-pane-opacity",
    section: "appearance",
    get label() {
      return t("Main pane opacity");
    },
    keywords: "glass translucent transparency body window",
  },
  {
    id: "interface-scale",
    section: "appearance",
    get label() {
      return t("Interface scale");
    },
    keywords: "zoom font size bigger smaller ui",
  },
  {
    id: "wheel-zoom",
    section: "appearance",
    get label() {
      return t("Zoom with Ctrl+wheel");
    },
    keywords: "zoom mouse wheel scroll ctrl interface scale tekerlek yakınlaştır",
  },
  {
    id: "control-density",
    section: "appearance",
    get label() {
      return t("Control density");
    },
    keywords: "compact comfortable touch controls target size spacing density",
  },
  {
    id: "collapsed-project-rail",
    section: "appearance",
    get label() {
      return t("Collapsed project rail");
    },
    keywords: "sidebar compact icons hidden navigation layout",
  },
  {
    id: "session-list",
    section: "appearance",
    get label() {
      return t("Session list");
    },
    keywords: "sidebar sessions rows density compact detailed model branch",
  },
  {
    id: "session-list-providers",
    section: "appearance",
    get label() {
      return t("Show provider and model");
    },
    keywords: "sidebar sessions provider icon model claude codex gemini sağlayıcı",
  },
  {
    id: "community-import",
    section: "appearance",
    get label() {
      return t("Import from link or code");
    },
    keywords: "community import link code share theme appearance topluluk içe aktar bağlantı",
  },
  {
    id: "community-gallery",
    section: "appearance",
    get label() {
      return t("Community gallery");
    },
    keywords: "community store gallery share publish theme appearance topluluk galeri paylaş",
  },
  {
    id: "workspace-background",
    section: "appearance",
    get label() {
      return t("Workspace background");
    },
    keywords:
      "gradient gradyan geçiş colors presets linear radial mesh soft blend angle strength background",
  },
  {
    id: "workspace-gradient-style",
    section: "appearance",
    get label() {
      return t("Gradient style");
    },
    keywords: "gradient gradyan geçiş linear radial mesh soft blend",
  },
  {
    id: "workspace-gradient-colors",
    section: "appearance",
    get label() {
      return t("Gradient colors");
    },
    keywords: "gradient gradyan geçiş colors colours renk",
  },
  {
    id: "workspace-gradient-angle",
    section: "appearance",
    get label() {
      return t("Gradient angle");
    },
    keywords: "gradient gradyan geçiş angle açı direction",
  },
  {
    id: "workspace-gradient-strength",
    section: "appearance",
    get label() {
      return t("Background strength");
    },
    keywords: "gradient gradyan geçiş strength intensity opacity yoğunluk",
  },
  {
    id: "chat-background",
    section: "appearance",
    get label() {
      return t("Chat background");
    },
    keywords:
      "wallpaper image picture opacity backdrop blur layer katman veil overlay readability unveiled",
  },
  {
    id: "live-background",
    section: "appearance",
    get label() {
      return t("Live background");
    },
    keywords:
      "animated wallpaper ascii ai neural tree latent face thought weaver ascii mask calm motion backdrop sinir ağacı gizil yüz düşünce dokuyucu ascii maske sakin arka plan",
  },
  {
    id: "crew-scene",
    section: "appearance",
    get label() {
      return t("Agent crew");
    },
    keywords:
      "crew ekip agents ajanlar coffeehouse kahvehane tea çay amcalar bebek baby context grow büyüme ambient scene",
  },
  {
    id: "crew-theme",
    section: "appearance",
    get label() {
      return t("Crew theme");
    },
    keywords:
      "crew theme ekip tema classic star wars starwars yoda obi wan vader luke leia r2 d2 lord of the rings lotr yüzüklerin efendisi gandalf sauron nazgul elf legolas orc ork dwarf cüce hobbit matrix neo morpheus agent smith zion",
  },
  {
    id: "crew-growth",
    section: "appearance",
    get label() {
      return t("Grow with context");
    },
    keywords:
      "crew ekip age yaş baby bebek child çocuk adult yetişkin uncle amca context window compact büyüme color renk doluluk battery şarj",
  },
  {
    id: "alternating-row-stripes",
    section: "appearance",
    get label() {
      return t("Alternating row stripes");
    },
    keywords:
      "zebra checkerboard stripe alternating rows shade sidebar rail dama şerit satır renkli renksiz",
  },
  {
    id: "row-stripe-projects",
    section: "appearance",
    get label() {
      return t("Projects");
    },
    keywords: "zebra stripe alternating project crew rail dama şerit proje ekip",
  },
  {
    id: "row-stripe-groups",
    section: "appearance",
    get label() {
      return t("Groups");
    },
    keywords: "zebra stripe alternating project group rail dama şerit grup",
  },
  {
    id: "row-stripe-sessions",
    section: "appearance",
    get label() {
      return t("Sessions");
    },
    keywords: "zebra stripe alternating session sidebar dama şerit oturum",
  },
  {
    id: "row-stripe-session-folders",
    section: "appearance",
    get label() {
      return t("Session folders");
    },
    keywords: "zebra stripe alternating session folder sidebar dama şerit oturum klasör",
  },
  {
    id: "row-stripe-tone",
    section: "appearance",
    get label() {
      return t("Stripe tone");
    },
    keywords:
      "zebra stripe tone strength subtle strong accent tint dama şerit ton hafif belirgin vurgu",
  },
];
