import { isTauri } from "@tauri-apps/api/core";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { loadAgentDefault, saveAgentDefault, subscribeAgentDefaults } from "./agentDefaultsStore";
import type { StreamingTextMode } from "../../tasks/public/agentDefaults";
import { modelsSettingsEntries } from "./modelsSettingsEntries";
import {
  BROWSER_PROFILE_SETTINGS_INDEX,
  TOOL_SETTINGS_INDEX,
  TOOL_SETTINGS_SECTIONS,
} from "./toolSettingsSections";
import { toolSettingsAnchorForSection, toolSettingsTabForSection } from "./toolSettingsSections";
import type { ToolSettingsTab } from "./toolSettingsSections";
import {
  createStoredSetting,
  storedFlag,
  subscribePreferenceChanges,
} from "../../../shared/lib/storedSetting";
import { ACCOUNT_SECTION } from "./accountSection";
import { SECRETS_SECTION } from "./secretsSection";
import { SETTINGS_GROUPS, SETTINGS_SECTION_ORDER, type SettingsGroupId } from "./settingsGroups";
import { t, sourceMessages } from "../../../shared/i18n/core";
import { keybindingActionLabel } from "./keybindingLabel";
import { PRODUCT_IDENTITY } from "../../../shared/lib/productIdentity";
import { HARNESSES, HARNESS_TITLE } from "../../../shared/model/harnessIdentity";
import {
  ALT,
  FULLSCREEN_SHORTCUT,
  IS_LINUX,
  IS_MAC,
  IS_WIN,
  MOD,
  SHIFT,
} from "../../../platform/tauri/platform";
import {
  canonicalShortcut,
  isGlobalShortcut,
  QUICK_COMPOSER_DEFAULT_SHORTCUT,
  quickComposerShortcutLabel,
  shortcutFromKeyEvent,
  shortcutTokens,
} from "../../quick-composer/model/quickComposerShortcut";
import { readFlag, writeFlag } from "./storageFlags";
import {
  acceptsHoldKey,
  canonicalHoldKey,
  commandsSharingHoldKey,
  holdKeyLabel,
  holdKeyProblem,
} from "./holdKeybinding";
import { keybindingCommandLabel, keybindingWhenLabel } from "./keybindingLabels";
import { DESKTOP_STOP_COMMAND, DESKTOP_TALK_ROW, requireGlobal } from "./desktopStopKeybinding";
import { APPEARANCE_SETTINGS_INDEX } from "./appearanceSettingsIndex";
import { PRIVACY_SETTINGS_INDEX } from "./privacySettingsIndex";
import { GENERAL_SETTINGS_INDEX } from "./generalSettingsIndex";
import { TERMINAL_SETTINGS_INDEX } from "./terminalSettingsIndex";
import {
  enabledExperimentalIntegrationSettingsEntries,
  integrationsControlLabels,
  INTEGRATIONS_SETTINGS_INDEX,
} from "./integrationsSettingsIndex";
import { EXPERIMENTAL_SETTINGS_INDEX } from "./experimentalSettingsIndex";
import {
  experimentalFeatureForInboxProvider,
  experimentalFeatureForMessagingProvider,
  experimentalSettingId,
  isExperimentalFeatureEnabled,
  isSocialExperimentalEnabled,
} from "./experimentalFeatures";
const SECTION_KEY = "bycoda.settingsSection";
export type { StreamingTextMode };
export const loadStreamingTextMode = () => loadAgentDefault("streamingTextMode");
export const subscribeStreamingTextMode = subscribeAgentDefaults;
export function saveStreamingTextMode(value: StreamingTextMode) {
  return saveAgentDefault("streamingTextMode", value);
}

export type SettingsSectionId =
  | "tools"
  | "computerUse"
  | ToolSettingsTab // a Tools tab opens the Tools page on that tab
  | "permissions"
  | "notifications"
  | "workspace"
  | "general"
  | "policies"
  | "connections"
  | "appearance"
  | "keybindings"
  | "terminal"
  | "chat"
  | "voice"
  | "dictation"
  | "providers"
  | "decisionModels"
  | "usage"
  | "models"
  | "work"
  | "mcp"
  | "skills"
  | "integrations"
  | "account"
  | "secrets"
  /** Retired home of the Inbox credential cards; opening it lands on Integrations. */
  | "inbox"
  | "worktrees"
  | "groupLock"
  | "archive"
  | "experimental";

export type { SettingsGroupId };

export type SettingsSection = {
  id: SettingsSectionId;
  group: SettingsGroupId;
  label: string;
  description: string;
  /** Extra words search matches the section on, beyond its label. */
  keywords?: string;
};

export const SETTINGS_SECTIONS: SettingsSection[] = [
  ...TOOL_SETTINGS_SECTIONS,
  ACCOUNT_SECTION,
  {
    id: "general",
    group: "app",
    get label() {
      return t("General");
    },
    get description() {
      return t("Language, application behavior and updates.");
    },
    keywords: "version update language setup sleep tray",
  },
  {
    id: "appearance",
    group: "app",
    get label() {
      return t("Appearance");
    },
    get description() {
      return t("Theme, tint, translucency, workspace layout, and conversation backgrounds.");
    },
    keywords: "theme dark light color accent glass blur zoom scale wallpaper rail sidebar",
  },
  {
    id: "notifications",
    group: "conversation",
    get label() {
      return t("Notifications");
    },
    get description() {
      return t("Sounds, desktop alerts and notification preferences for each project.");
    },
    keywords: "sound alert notification summary reminder project",
  },
  {
    id: "permissions",
    group: "privacy",
    get label() {
      return t("Permissions");
    },
    get description() {
      return t("System access for bycoda features.");
    },
    keywords: "privacy microphone screen recording accessibility camera access TCC izin",
  },
  {
    id: "keybindings",
    group: "app",
    get label() {
      return t("Shortcuts");
    },
    get description() {
      return t("Application shortcuts and the global quick composer shortcut.");
    },
    keywords: "shortcut hotkey keyboard binding",
  },
  {
    id: "groupLock",
    group: "privacy",
    get label() {
      return t("Privacy and security");
    },
    get description() {
      return t(
        "File access, startup privacy and project group protection. Hidden projects stay on disk.",
      );
    },
    keywords:
      "email file access password privacy hide hidden restore private protect secure passcode gizli gizle geri getir görünür",
  },
  {
    id: "workspace",
    group: "workspace",
    get label() {
      return t("Files and navigation");
    },
    get description() {
      return t("Workspace tools, file tabs and editing.");
    },
    keywords: "files and folders notes agents rail editor files format save explorer",
  },
  {
    id: "terminal",
    group: "workspace",
    get label() {
      return t("Terminal");
    },
    get description() {
      return t("Default shells for this computer, synced sessions and remote hosts.");
    },
    keywords: "shell profile bash git bash powershell pwsh cmd command prompt wsl zsh fish default",
  },
  {
    id: "connections",
    group: "connections",
    get label() {
      return t("Devices & sharing");
    },
    get description() {
      return t("Manage connected computers, phones, routes, and shared links.");
    },
    keywords:
      "devices cihazlar sharing paylaşım computers bilgisayarlar network ağ mesh ssh remote host machine server environment phone device tunnel tailscale lan always on server links localhost sunucu bağlantıları",
  },
  {
    id: "worktrees",
    group: "workspace",
    get label() {
      return t("Source Control");
    },
    get description() {
      return t("Commit and pull request generation, code review and project worktrees.");
    },
    keywords:
      "git branch worktree working copy project create delete commit pull request generation diff review retention pin cleanup disk budget storage kaynak kontrolü",
  },
  {
    id: "integrations",
    group: "connections",
    get label() {
      return t("Services");
    },
    get description() {
      return t("Connect the services {p0} reads from and replies through.", {
        p0: PRODUCT_IDENTITY.displayName,
      });
    },
    keywords:
      "inbox github gitlab azure devops jira atlassian linear slack discord teams email gmail outlook hotmail yahoo icloud imap smtp connect token integrations",
  },
  {
    id: "archive",
    group: "app",
    get label() {
      return t("Archive settings");
    },
    get description() {
      return t("Projects and conversations you have archived.");
    },
    keywords: "archived archive restore unarchive delete hidden projects conversations",
  },
  {
    id: "experimental",
    group: "app",
    get label() {
      return t("Experimental features");
    },
    get description() {
      return t(
        "Try early features and additional Inbox connections. Disabled features stay hidden from the interface.",
      );
    },
    keywords:
      "experimental experimentals beta labs preview social media gitlab azure devops linear email slack discord teams deneysel",
  },
  {
    id: "chat",
    group: "conversation",
    get label() {
      return t("Chat");
    },
    get description() {
      return t("Conversation layout, text display, translation, follow-ups and prompt templates.");
    },
    keywords: "transcript composer prompt message layout template snippet trigger queue",
  },
  {
    id: "voice",
    group: "conversation",
    get label() {
      return t("Voice assistant");
    },
    get description() {
      return t("Talk with your assistant and hear spoken replies.");
    },
    keywords: "voice speech microphone companion speaker realtime grok openai ses mikrofon",
  },
  {
    id: "dictation",
    group: "conversation",
    get label() {
      return t("Dictation");
    },
    get description() {
      return t("Turn speech into text in the message box.");
    },
    keywords: "speech to text dictate whisper transcription microphone dikte yazdır mikrofon",
  },
  {
    id: "providers",
    group: "models",
    get label() {
      return t("Accounts and defaults");
    },
    get description() {
      return t(
        "Which models chats, subagents and background work use, and the provider accounts behind them.",
      );
    },
    keywords:
      "providers account sign in login model harness claude codex cli default hooks background work order groups pools assignments roles limits subagents delegation",
  },
  {
    id: "decisionModels",
    group: "models",
    get label() {
      return t("Decision support");
    },
    get description() {
      return t(
        "Local and connected models that decide small things for the app, such as routing and privacy scans.",
      );
    },
    keywords:
      "decision models local model ollama gguf clef classifier routing threshold scan privacy",
  },
  {
    id: "usage",
    group: "models",
    get label() {
      return t("Usage & limits");
    },
    get description() {
      return t("Provider usage");
    },
    keywords: "usage tokens cost spend billing quota budget limits account",
  },
  {
    id: "mcp",
    group: "tools",
    get label() {
      return t("MCP");
    },
    get description() {
      return t("Find MCP servers across providers and manage their connections.");
    },
    keywords: "tools servers connections oauth authenticate login claude codex cursor opencode",
  },
  {
    id: "skills",
    group: "tools",
    get label() {
      return t("Skills");
    },
    get description() {
      return t("Discover and manage skills on this computer and connected machines.");
    },
    keywords: "skill instructions prompt",
  },
  SECRETS_SECTION,
  {
    id: "policies",
    group: "help",
    get label() {
      return t("Help and About");
    },
    get description() {
      return t("Privacy, terms of use, third-party services and software license.");
    },
    keywords:
      "help about guide feedback setup diagnostics privacy policy policies terms legal license data deletion tracking gizlilik politika koşullar lisans veri silme takip",
  },
];

export function settingsSectionsByGroup(): {
  id: SettingsGroupId;
  label: string;
  sections: SettingsSection[];
}[] {
  return SETTINGS_GROUPS.map((group) => ({
    ...group,
    sections: SETTINGS_SECTIONS.filter((section) => section.group === group.id).sort(
      (a, b) => SETTINGS_SECTION_ORDER.indexOf(a.id) - SETTINGS_SECTION_ORDER.indexOf(b.id),
    ),
  })).filter((group) => group.sections.length > 0);
}

/**
 * One searchable control. `id` is the row's `data-setting-id` in SettingsView,
 * which is also what Settings scrolls to when it opens on an anchor.
 */
export type SettingsEntry = {
  id: string;
  section: SettingsSectionId;
  label: string;
  keywords?: string;
};

const isWindowsDesktop = () => IS_WIN && typeof isTauri === "function" && isTauri();

const WINDOWS_DICTATION_SETTINGS_INDEX: SettingsEntry[] = [
  {
    id: "dictation-global",
    section: "dictation",
    get label() {
      return t("Shortcut scope");
    },
    keywords:
      "dictation global windows anywhere outside app shortcut scope dikte genel windows her yerde uygulama dışı",
  },
  {
    id: "dictation-mode",
    section: "dictation",
    get label() {
      return t("Shortcut mode");
    },
    keywords:
      "dictation mode hold tap toggle push to talk ptt shortcut dikte modu basılı tut dokun bas konuş",
  },
  {
    id: "dictation-send-on-second-press",
    section: "dictation",
    get label() {
      return t("Send on second press");
    },
    keywords:
      "dictation send second press hold tap toggle dikte tekrar basınca gönder ikinci basış",
  },
  {
    id: "dictation-send-on-release",
    section: "dictation",
    get label() {
      return t("Send on release");
    },
    keywords:
      "dictation push to talk send on release auto submit draft chat dikte bırakınca gönder bas konuş taslak",
  },
  {
    id: "dictation-destination",
    section: "dictation",
    get label() {
      return t("When outside bycoda");
    },
    keywords:
      "dictation destination outside app last active chat session copy insert clipboard field dikte hedef uygulama dışı son sohbet kopyala yapıştır ekle",
  },
  {
    id: "dictation-island",
    section: "dictation",
    get label() {
      return t("Show floating indicator");
    },
    keywords:
      "dictation floating indicator island overlay auto always windows dikte yüzen gösterge ada otomatik her zaman",
  },
  {
    id: "dictation-island-position",
    section: "dictation",
    get label() {
      return t("Position");
    },
    keywords:
      "dictation floating indicator island position top bottom edge screen dikte yüzen gösterge konum üst alt",
  },
];

const WINDOWS_DICTATION_SETTING_IDS = new Set(
  WINDOWS_DICTATION_SETTINGS_INDEX.map((entry) => entry.id),
);

export const SETTINGS_INDEX: SettingsEntry[] = [
  ...TOOL_SETTINGS_INDEX,
  ...BROWSER_PROFILE_SETTINGS_INDEX,
  {
    id: "browser-downloads",
    section: "tools",
    get label() {
      return t("Allow browser downloads");
    },
    keywords: "browser downloads media files save block allow tarayıcı indirme",
  },
  ...GENERAL_SETTINGS_INDEX,
  {
    id: "privacy-policy",
    section: "policies",
    get label() {
      return t("Privacy policy");
    },
    keywords: "privacy tracking data collection gizlilik politika takip veri toplama",
  },
  {
    id: "terms-of-use",
    section: "policies",
    get label() {
      return t("Terms of use");
    },
    keywords: "terms liability warranty legal kullanım koşulları sorumluluk garanti",
  },
  {
    id: "third-party-data",
    section: "policies",
    get label() {
      return t("Third-party services and data controls");
    },
    keywords:
      "provider retention revoke delete data third party üçüncü taraf veri silme saklama youtube google",
  },
  {
    id: "software-license",
    section: "policies",
    get label() {
      return t("Software license (MIT)");
    },
    keywords: "mit license open source copyright lisans açık kaynak",
  },
  {
    id: "file-access",
    section: "permissions",
    get label() {
      return t("Files, projects and skills");
    },
    keywords:
      "files folders projects skills permission access dosya klasör proje skill izin erişim",
  },
  {
    id: "diagnostic-logs",
    section: "groupLock",
    get label() {
      return t("Share diagnostic logs");
    },
    keywords: "diagnostics crash logs report privacy tanı günlük hata raporu",
  },
  {
    id: "prompt-templates",
    section: "chat",
    get label() {
      return t("Prompt templates");
    },
    keywords: "template snippet trigger prompt şablon istem",
  },
  {
    id: "daily-summary",
    section: "notifications",
    get label() {
      return t("Daily summary");
    },
    keywords: "daily summary time background tasks epics günlük özet",
  },
  {
    id: "start-in-privacy-mode",
    section: "groupLock",
    get label() {
      return t("Start in privacy mode");
    },
    keywords: "startup launch privacy screen gizlilik modu başlat açılış",
  },
  {
    id: "interface-language",
    section: "general",
    get label() {
      return t("Application language");
    },
    keywords:
      "language locale translation system türkçe dil çeviri english deutsch français español português 中文 日本語",
  },
  {
    id: "git-language",
    section: "general",
    get label() {
      return t("Git interface language");
    },
    keywords: "git language english dil ingilizce commit branch diff",
  },
  {
    id: "technical-language",
    section: "general",
    get label() {
      return t("Technical interface language");
    },
    keywords: "technical language terminal developer file editor teknik dil geliştirici",
  },
  {
    id: "remote-media",
    section: "chat",
    get label() {
      return t("Remote media");
    },
    keywords:
      "video audio stream play download data saver connected machine remote file uzak medya izle indir veri tasarrufu",
  },
  {
    id: "hidden-project-groups",
    section: "groupLock",
    get label() {
      return t("Hidden groups");
    },
    keywords:
      "hide hidden restore recover show visible temporary privacy personal gizli gizle geri getir görünür kişisel",
  },
  {
    id: "group-lock-password",
    section: "groupLock",
    get label() {
      return t("Lock password");
    },
    keywords: "set change remove forgot reset passcode group rail protect",
  },
  {
    id: "group-lock-options",
    section: "groupLock",
    get label() {
      return t("Automatic locking");
    },
    keywords: "auto lock inactivity timeout minutes launch startup unlock all",
  },
  {
    id: "group-lock-groups",
    section: "groupLock",
    get label() {
      return t("Lockable groups");
    },
    keywords: "group rail project password lock now",
  },
  {
    id: "remote-machines",
    section: "connections",
    get label() {
      return t("Connections");
    },
    keywords: "ssh remote connect host server environment",
  },
  {
    id: "remote-auto-reconnect",
    section: "connections",
    get label() {
      return t("Reconnect automatically");
    },
    keywords: "automatically reconnect ssh remote retry drop offline background",
  },
  {
    id: "connections-phone",
    section: "connections",
    get label() {
      return t("Allow my phones to connect");
    },
    keywords: "phone mobile pairing qr code wifi tailscale telefon mobil eşleştirme",
  },
  {
    id: "connections-sharing",
    section: "connections",
    get label() {
      return t("Share a link");
    },
    keywords: "sharing tunnel tunnels cloudflare ngrok public url port paylaşım tünel",
  },
  {
    id: "external-mcp-access",
    section: "mcp",
    get label() {
      return t("External MCP access");
    },
    keywords: "mcp external token bearer scopes read write revoke dış erişim yetki iptal",
  },
  {
    id: "remote-mcp-access",
    section: "mcp",
    get label() {
      return t("Remote MCP access");
    },
    keywords: "oauth public tunnel remote",
  },
  {
    id: "mcp-servers",
    section: "mcp",
    get label() {
      return t("MCP servers");
    },
    keywords:
      "claude tools connections oauth authenticate login add remove edit config json file sign-in plugin düzenle dosya giriş eklenti",
  },
  {
    id: "mcp-loading",
    section: "mcp",
    get label() {
      return t("Start MCP servers");
    },
    keywords:
      "session startup on demand session start context load yükleme isteğe bağlı oturum başında startup start every session when needed başlangıç",
  },
  {
    id: "workspace-policy",
    section: "worktrees",
    get label() {
      return t("Workspace policy");
    },
    keywords: "default workspace mode current checkout worktree host project policy",
  },
  {
    id: "default-workspace-mode",
    section: "worktrees",
    get label() {
      return t("Default workspace");
    },
    keywords: "current checkout worktree new session default mode",
  },
  {
    id: "workspace-pinning",
    section: "worktrees",
    get label() {
      return t("Pin workspaces");
    },
    keywords: "pin new workspaces retention automatic cleanup keep never",
  },
  {
    id: "workspace-retention",
    section: "worktrees",
    get label() {
      return t("Automatic cleanup");
    },
    keywords: "directory retention cleanup lifecycle active idle finished merged closed never days",
  },
  {
    id: "workspace-disk-policy",
    section: "worktrees",
    get label() {
      return t("Storage limits");
    },
    keywords: "disk budget warning free space gib directories cleanup",
  },
  {
    id: "workspace-storage-status",
    section: "worktrees",
    get label() {
      return t("Workspace storage");
    },
    keywords: "disk usage cache recovery blocked paused free space",
  },
  {
    id: "project-worktrees",
    section: "worktrees",
    get label() {
      return t("Project worktrees");
    },
    keywords: "git branch working copy create delete manage",
  },
  {
    id: "update",
    section: "general",
    get label() {
      return t("Version");
    },
    keywords: "update upgrade release what's new build changelog",
  },
  {
    id: "update-channel",
    section: "general",
    get label() {
      return t("Preview updates");
    },
    keywords: "update channel preview beta early insider stable feed",
  },
  {
    id: "import-history",
    section: "chat",
    get label() {
      return t("Import history");
    },
    keywords:
      "history conversations terminal resume migrate existing claude codex cursor grok opencode pi omp hermes antigravity openclaw",
  },
  {
    id: "sounds",
    section: "notifications",
    get label() {
      return t("Sounds");
    },
    keywords: "audio cue chime mute volume",
  },
  {
    id: "notifications",
    section: "notifications",
    get label() {
      return t("Notifications");
    },
    keywords: "notify alert toast permission reminder background",
  },
  {
    id: "notes",
    section: "workspace",
    get label() {
      return t("Notes");
    },
    keywords: "notebook markdown rail scratchpad",
  },
  ...[
    {
      id: "workspace-tasks",
      label: () => t("Workflows"),
      keywords:
        "work tasks automations repeats sprints workspace navigation show hide iş akışları görev otomasyon",
    },
    {
      id: "workspace-inbox",
      label: () => t("Inbox"),
      keywords: "inbox workspace navigation show hide gelen kutusu",
    },
  ].map((item) => ({
    id: item.id,
    section: "workspace" as const,
    get label() {
      return item.label();
    },
    keywords: item.keywords,
  })),
  ...(IS_MAC || IS_WIN
    ? [
        {
          id: "quick-composer",
          section: "keybindings" as const,
          get label() {
            return t("Quick composer");
          },
          keywords: "spotlight global shortcut hotkey floating prompt anywhere",
        },
      ]
    : []),
  {
    id: "usage-guide",
    section: "policies",
    get label() {
      return t("Usage guide");
    },
    keywords: "help tour onboarding shortcuts chat queue stop learn",
  },
  {
    id: "send-feedback",
    section: "policies",
    get label() {
      return t("Send feedback");
    },
    keywords: "feedback report bug problem suggestion idea contact support help geri bildirim",
  },
  {
    id: "star-github",
    section: "policies",
    get label() {
      return t("Star on GitHub");
    },
    keywords: "github star repository open source contribute project support yıldız",
  },
  {
    id: "contribute",
    section: "policies",
    get label() {
      return t("Contribute to bycoda");
    },
    keywords: "open source clone repository github contribution about",
  },
  {
    id: "working-agents",
    section: "workspace",
    get label() {
      return t("Working agents");
    },
    keywords: "live running sessions rail card",
  },
  {
    id: "exact-git-rewind",
    section: "worktrees",
    get label() {
      return t("Exact Git rewind");
    },
    keywords: "exact git rewind snapshot managed worktree host capture turn",
  },
  {
    id: "file-tabs",
    section: "workspace",
    get label() {
      return t("File tabs");
    },
    keywords: "editor open top workspace normal session pane beside chat",
  },
  {
    id: "subagent-view",
    section: "workspace",
    get label() {
      return t("Subagent view");
    },
    keywords: "subagent agent open tab sheet panel beside chat top bar workspace file",
  },
  {
    id: "streaming-text-mode",
    section: "appearance",
    get label() {
      return t("Streaming text animation");
    },
    keywords: "stream text animation paced adaptive fade cadence immediate",
  },
  {
    id: "keep-awake",
    section: "general",
    get label() {
      return t("Prevent sleep while agents work");
    },
    keywords:
      "sleep awake idle running agents windows linux macos duration 15 30 hour forever hold after",
  },
  {
    id: "keep-awake-screen",
    section: "general",
    get label() {
      return t("Keep the screen on");
    },
    keywords: "sleep display screen blank dim lock awake",
  },
  ...(IS_WIN
    ? [
        {
          id: "minimize-to-tray",
          section: "general" as const,
          get label() {
            return t("Minimize to tray");
          },
          keywords: "minimize close tray background quit exit window taskbar windows",
        },
      ]
    : []),
  {
    id: "chat-width",
    section: "appearance",
    get label() {
      return t("Chat width");
    },
    keywords: "comfortable wide full messages composer",
  },
  {
    id: "code-word-wrap",
    section: "appearance",
    get label() {
      return t("Word wrap");
    },
    keywords: "code long lines wrapping",
  },
  // Linux has no window glass row; its main pane glass covers translucency.
  ...(IS_LINUX
    ? []
    : [
        {
          id: "window-glass",
          section: "appearance" as const,
          get label() {
            return t("Window glass");
          },
          keywords: "acrylic mica vibrancy transparent opaque performance gpu",
        },
      ]),
  {
    id: "show-excluded-files",
    section: "workspace",
    get label() {
      return t("Show excluded files");
    },
    keywords: "explorer gitignore ignored hidden files tree",
  },
  {
    id: "message-suggestions",
    section: "chat",
    get label() {
      return t("Message suggestions");
    },
    keywords:
      "tab prompt suggestion ghost text autocomplete helper mesaj önerileri otomatik tamamlama",
  },
  {
    id: "auto-settle",
    section: "chat",
    get label() {
      return t("Auto-settle after");
    },
    keywords: "settled shelf idle sessions days automatic otomatik rafa kaldırma raf oturum",
  },
  {
    id: "helper-models",
    section: "chat",
    get label() {
      return t("Helper models");
    },
    keywords:
      "helper default translation translate reprompt rewrite title conversation model provider çeviri başlık yeniden yaz varsayılan",
  },
  {
    id: "git-generation-default",
    section: "worktrees",
    get label() {
      return t("Commit and pull request model");
    },
    keywords: "git commit and pull request generation model provider default varsayılan mesaj",
  },
  {
    id: "tool-visibility",
    section: "appearance",
    get label() {
      return t("Tool calls");
    },
    keywords: "chat transcript commands tools activity zen komut araç çağrıları özet",
  },
  {
    id: "transcript-layout",
    section: "appearance",
    get label() {
      return t("Transcript layout");
    },
    keywords: "full width chat bubble message",
  },
  {
    id: "dictation-enabled",
    section: "dictation",
    get label() {
      return t("Dictation");
    },
    keywords: "dictate dictation speech to text microphone diktate dikte yazdır mikrofon",
  },
  {
    id: "voice-microphone-input",
    section: "voice",
    get label() {
      return t("Microphone");
    },
    keywords:
      "input device usb default permission privacy test record playback listen mikrofon cihaz giriş izin kayıt dinle",
  },
  {
    id: "dictation-key",
    section: "dictation",
    get label() {
      return t("Dictation key");
    },
    keywords:
      "dictation hold key caps lock ctrl win modifier keyboard shortcut dikte basılı tut tuş kısayol",
  },
  {
    id: "dictation-hold-time",
    section: "dictation",
    get label() {
      return t("Hold time");
    },
    keywords: "dictation hold time delay press dikte basılı tutma süresi",
  },
  ...(isWindowsDesktop() ? WINDOWS_DICTATION_SETTINGS_INDEX : []),
  {
    id: "dictation-dictionary",
    section: "dictation",
    get label() {
      return t("Dictionary");
    },
    keywords: "dictation dictionary spelling aliases project shared sözlük terim yazım proje",
  },
  {
    id: "dictation-cleanup",
    section: "dictation",
    get label() {
      return t("Clean up text with Codex");
    },
    keywords:
      "dictation cleanup punctuation model translate correction dikte düzelt noktalama çeviri",
  },
  {
    id: "dictation-local-models",
    section: "dictation",
    get label() {
      return t("Manage models");
    },
    keywords: "dictation whisper model download delete test local dikte model indir sil yerel",
  },
  {
    id: "dictation-engine",
    section: "dictation",
    get label() {
      return t("Recognition");
    },
    keywords:
      "dictation transcription provider model whisper openai openrouter grok dikte tanıma sağlayıcı",
  },
  {
    id: "dictation-language",
    section: "dictation",
    get label() {
      return t("Language");
    },
    keywords: "dictation language transcription dikte dili algılama",
  },
  {
    id: "voice-companion",
    section: "voice",
    get label() {
      return t("Voice assistant");
    },
    keywords:
      "voice speech microphone whisper voxcpm python models ses konuşma mikrofon sesli model kurulum",
  },
  {
    id: "voice-hold-announcements",
    section: "voice",
    get label() {
      return t("Hold background updates");
    },
    keywords: "hold spoken progress updates",
  },
  {
    id: "voice-visual-style",
    section: "voice",
    get label() {
      return t("Compact indicator");
    },
    keywords: "visual style",
  },
  {
    id: "voice-call-visual",
    section: "voice",
    get label() {
      return t("Call screen");
    },
    keywords: "call appearance",
  },
  {
    id: "voice-wake",
    section: "voice",
    get label() {
      return t("Wake and sleep phrases");
    },
    keywords: "wake up wake word wake phrase voice activation uyandırma komutu uyandırma sözcüğü",
  },
  {
    id: "anchor-prompts",
    section: "chat",
    get label() {
      return t("Anchor prompts to top");
    },
    keywords: "scroll position sticky message",
  },
  {
    id: "composer-spelling",
    section: "chat",
    get label() {
      return t("Spelling and autocorrect");
    },
    keywords:
      "spellcheck spelling autocorrect correction yazım düzeltme queue steer interrupt send while running",
  },
  {
    id: "resume-at-reset",
    section: "chat",
    get label() {
      return t("Continue when the limit resets");
    },
    keywords: "resume at reset usage limit rate limit continue automatically wait",
  },
  {
    id: "usage-limit-failover",
    section: "chat",
    get label() {
      return t("At usage limit, continue on");
    },
    keywords:
      "usage limit rate limit failover switch account model order pool fallback limit dolunca hesap değiştir",
  },
  {
    id: "auto-continue-interrupted",
    section: "chat",
    get label() {
      return t("Automatically continue interrupted turns");
    },
    keywords: "restart quit resume continue where you left off cut off crash",
  },
  {
    id: "model-controls",
    section: "chat",
    get label() {
      return t("Show active extras in the message box");
    },
    keywords:
      "extras summary advisor subagent effort thinking reasoning fast service tier model picker composer",
  },
  {
    id: "auto-save",
    section: "workspace",
    get label() {
      return t("Autosave");
    },
    keywords: "autosave auto save automatic saving editor file files unsaved otomatik kaydet",
  },
  {
    id: "format-on-save",
    section: "workspace",
    get label() {
      return t("Format on save");
    },
    keywords: "oxfmt biome prettier formatter quotes editor save format",
  },
  {
    id: "diff-view",
    section: "worktrees",
    get label() {
      return t("Diff view");
    },
    keywords: "unified editor review changes working tree",
  },
  ...modelsSettingsEntries,
  {
    id: "agent-clis",
    section: "providers",
    get label() {
      return t("Chat defaults");
    },
    get keywords() {
      return `codex opencode cursor grok pi omp fx hermes antigravity google default model effort reasoning permissions fast compact ${t("Default provider")} ${t("Default model")}`;
    },
  },
  {
    id: "enabled-models",
    section: "providers",
    get label() {
      return t("Catalog");
    },
    keywords: "model enable disable hide turn off sonnet opus haiku gpt default",
  },
  {
    id: "harness-updates",
    section: "providers",
    get label() {
      return t("CLI updates");
    },
    keywords:
      "update upgrade version outdated latest release claude codex cursor grok opencode pi omp fx",
  },
  {
    id: "decision-models",
    section: "decisionModels",
    get label() {
      return t("Decision models");
    },
    keywords: "local model ollama classifier routing threshold scan privacy decision source",
  },
  {
    id: "antigravity-account",
    section: "providers",
    get label() {
      return t("Antigravity CLI account");
    },
    keywords:
      "google gemini antigravity agy install migration sign in login oauth account authentication api key",
  },
  {
    id: "provider-accounts",
    section: "providers",
    get label() {
      return t("Provider accounts");
    },
    keywords:
      "account sign in login rename remove delete credentials profile color colour orange pink",
  },
  {
    id: "show-remaining-usage",
    section: "usage",
    get label() {
      return t("Show remaining usage");
    },
    keywords: "usage limit meter bar left used quota percent",
  },
  {
    id: "provider-usage",
    section: "usage",
    get label() {
      return t("Projects");
    },
    keywords: "provider usage tokens cost spend billing cache model project account",
  },
  {
    id: "claude-hooks",
    section: "providers",
    get label() {
      return t("Claude Code hooks");
    },
    keywords: "pretooluse settings.json block command notification",
  },
  {
    id: "project-notifications",
    section: "notifications",
    get label() {
      return t("Project notifications");
    },
    keywords: "mute resume sounds banners reminders categories",
  },
  ...[
    {
      id: "file-access-permissions",
      section: "permissions",
      label: () => t("Advanced: file access and agent permissions"),
      keywords: "file access permission approval rules native consent dosya erişim izin onay",
    },
    {
      id: "worktree-location",
      section: "worktrees",
      label: () => t("Advanced: worktree location and deletion"),
      keywords: "worktree folder path location delete root konum klasör yol silme",
    },
    {
      id: "archived-projects",
      section: "archive",
      label: () => t("Archived projects"),
      keywords: "restore delete archived project geri yükle sil arşiv proje",
    },
    {
      id: "archived-conversations",
      section: "archive",
      label: () => t("Archived conversations"),
      keywords: "restore delete archived conversation session geri yükle sil arşiv sohbet oturum",
    },
    {
      id: "keep-awake-duration",
      section: "general",
      label: () => t("Stay awake after agents finish"),
      keywords: "after agents finish sleep awake duration hold minutes uyku süre",
    },
    {
      id: "policy-language",
      section: "policies",
      label: () => t("Policy language"),
      keywords: "documents language offline english turkish politika belge dil",
    },
    {
      id: "theme-palettes",
      section: "appearance",
      label: () => t("Theme palettes"),
      keywords: "theme palette colors preset tint lightness accent tema palet renk hazır",
    },
    {
      id: "saved-themes",
      section: "appearance",
      label: () => t("Saved themes"),
      keywords: "save look appearance preset custom theme name restore tema kaydet görünüm",
    },
    {
      id: "background-library",
      section: "appearance",
      label: () => t("Background image library"),
      keywords: "images generated history gallery wallpaper saved again kütüphane görsel arka plan",
    },
    {
      id: "getting-started",
      section: "policies",
      label: () => t("Getting started"),
      keywords: "setup onboarding guide help kurulum başlangıç",
    },
    {
      id: "group-lock-startup",
      section: "groupLock",
      label: () => t("Lock on startup"),
      keywords: "privacy password launch gizlilik parola başlangıç",
    },
    {
      id: "group-lock-idle",
      section: "groupLock",
      label: () => t("Lock when idle"),
      keywords: "inactivity timeout password boşta süre parola",
    },
    {
      id: "group-unlock-together",
      section: "groupLock",
      label: () => t("Unlock groups together"),
      keywords: "unlock all password gruplar kilit birlikte",
    },
    {
      id: "acp-agents",
      section: "providers",
      label: () => t("ACP agents"),
      keywords: "generic executable command agent id name acp ajan çalıştırılabilir",
    },
    {
      id: "acp-advanced",
      section: "providers",
      label: () => t("ACP arguments, environment and model context"),
      keywords:
        "json arguments environment authentication context tokens argüman ortam kimlik bağlam",
    },
    {
      id: "acp-registry",
      section: "providers",
      label: () => t("Browse ACP Registry"),
      keywords: "registry install discover acp katalog keşfet kur",
    },
    {
      id: "ollama-models",
      section: "providers",
      label: () => t("Local models (Ollama)"),
      keywords: "ollama local model opencode offline download pull yerel model indir",
    },
    {
      id: "ollama-port",
      section: "providers",
      label: () => t("Ollama port"),
      keywords: "ollama port address host OLLAMA_HOST 11434 adres",
    },
    {
      id: "account-limits",
      section: "usage",
      label: () => t("Provider account limits"),
      keywords:
        "provider account limit quota weekly session reset account limits kota hafta oturum hesap sınır",
    },
    {
      id: "usage-budgets",
      section: "usage",
      label: () => t("Usage budgets"),
      keywords: "budget spending cost limits",
    },
    {
      id: "cost-overview",
      section: "usage",
      label: () => t("Overview"),
      keywords:
        "cost by project and day range cost tokens input output cache api estimates dates project model provider maliyet gün tarih aralık tahmin token",
    },
    {
      id: "terminal-account-profiles",
      section: "providers",
      label: () => t("Add existing account"),
      keywords:
        "existing import discover connect directory folder cli sign in profile terminal mevcut hesap profil klasör keşfet",
    },
    {
      id: "code-theme",
      section: "appearance",
      label: () => t("Code theme"),
      keywords: "syntax highlighting github dark dracula code theme kod tema renk",
    },
    {
      id: "code-font-size",
      section: "appearance",
      label: () => t("Code font size"),
      keywords: "code text size px kod yazı boyut",
    },
    {
      id: "terminal-font",
      section: "appearance",
      label: () => t("Terminal font"),
      keywords:
        "terminal font family typeface yazı tipi monospace cascadia jetbrains same as code font",
    },
    {
      id: "terminal-font-size",
      section: "appearance",
      label: () => t("Terminal font size"),
      keywords: "terminal zoom ctrl wheel size büyüt küçült tekerlek boyut",
    },
    {
      id: "terminal-font-weight",
      section: "appearance",
      label: () => t("Terminal font weight"),
      keywords: "terminal weight bold regular medium kalınlık stil",
    },
    {
      id: "terminal-line-height",
      section: "appearance",
      label: () => t("Terminal line spacing"),
      keywords: "terminal line height spacing satır aralık",
    },
    {
      id: "skill-folders",
      section: "skills",
      label: () => t("Advanced: catalog visibility and skill folders"),
      keywords: "skills personal project folders hidden catalog beceri kişisel proje klasör gizli",
    },
  ].map((item) => ({
    id: item.id,
    section: item.section as SettingsSectionId,
    get label() {
      return item.label();
    },
    keywords: item.keywords,
  })),
  {
    id: "terminal-account-profiles-codex",
    section: "providers",
    get label() {
      return `Codex, ${t("Add existing account")}`;
    },
    keywords:
      "codex existing import discover connect directory folder cli sign in profile terminal mevcut hesap profil klasör keşfet",
  },
  ...HARNESSES.map((harness) => ({
    id: `cli-path-${harness}`,
    section: "providers" as const,
    get label() {
      return t("{p0} CLI path and installation", { p0: HARNESS_TITLE[harness] });
    },
    keywords: `${harness} ${HARNESS_TITLE[harness]} executable binary path install cli yol kurulum`,
  })),
  ...[
    {
      id: "finished",
      label: () => t("Agent finished"),
      keywords: "finished complete done ajan tamamlandı",
    },
    {
      id: "input",
      label: () => t("Needs your input"),
      keywords: "approval question input onay soru",
    },
    {
      id: "failed",
      label: () => t("Failed or usage limit"),
      keywords: "failure error quota limit hata sınır",
    },
    {
      id: "taskbar",
      label: () => t("Taskbar badge and flash"),
      keywords: "windows badge flash taskbar rozet görev çubuğu",
    },
  ].map((item) => ({
    id: `notification-event-${item.id}`,
    section: "notifications" as const,
    get label() {
      return item.label();
    },
    keywords: item.keywords,
  })),
  ...APPEARANCE_SETTINGS_INDEX,
  ...PRIVACY_SETTINGS_INDEX,
  ...TERMINAL_SETTINGS_INDEX,
  ...INTEGRATIONS_SETTINGS_INDEX,
  ...EXPERIMENTAL_SETTINGS_INDEX,
];

export type SettingsSearchResult = {
  section: SettingsSectionId;
  sectionLabel: string;
  /** Row to scroll to, or `null` when the whole section matched. */
  settingId: string | null;
  label: string;
};

/** Normalizes retired section ids and tool tabs without reading storage. */
export function normalizeSettingsSection(
  section: SettingsSectionId | undefined,
): SettingsSectionId | undefined {
  return section === "models" || section === "work" || section === "bykit"
    ? "providers"
    : section === "inbox"
      ? "integrations"
      : toolSettingsTabForSection(section)
        ? "tools"
        : section;
}

/** A stable setting anchor follows its current category, including older callers. */
export function settingsSectionForAnchor(
  section: SettingsSectionId | undefined,
  anchor?: string | null,
): SettingsSectionId | undefined {
  if (anchor?.startsWith("keybinding-")) return "keybindings";
  if (anchor === "terminal-available-shells") return "terminal";
  if (anchor === "workspace-social") {
    return isSocialExperimentalEnabled() ? "workspace" : "experimental";
  }
  const experimentalProviderFeature =
    (anchor &&
      (experimentalFeatureForInboxProvider(anchor) ??
        experimentalFeatureForMessagingProvider(anchor))) ||
    null;
  if (experimentalProviderFeature) {
    return isExperimentalFeatureEnabled(experimentalProviderFeature)
      ? "integrations"
      : "experimental";
  }
  const target =
    (anchor &&
      (SETTINGS_INDEX.find((entry) => entry.id === anchor)?.section ??
        (isWindowsDesktop()
          ? WINDOWS_DICTATION_SETTINGS_INDEX.find((entry) => entry.id === anchor)?.section
          : undefined))) ||
    section;
  return normalizeSettingsSection(target);
}

/** Default anchor for historical section-only links. */
export function settingsAnchorForSection(section: SettingsSectionId | undefined): string | null {
  if (section === "models") return "models-chat";
  if (section === "work") return "models-order";
  return toolSettingsAnchorForSection(section);
}

/** Shared with shortcut rows so search uses the same stable anchor. */
export const keybindingSettingId = (command: string) => `keybinding-${encodeURIComponent(command)}`;

/** Retain the reveal target when a setting is consolidated into an existing row. */
export function settingsRevealAnchor(anchor: string | null): string | null {
  if (anchor === "terminal-available-shells") return "terminal-default-profile";
  if (anchor === "quick-composer") return keybindingSettingId("App: Quick Composer");
  if (anchor === "show-archived") return "archived-conversations";
  if (anchor === "workspace-social" && !isSocialExperimentalEnabled()) {
    return experimentalSettingId("social");
  }
  if (anchor) {
    const experimentalProviderFeature =
      experimentalFeatureForInboxProvider(anchor) ??
      experimentalFeatureForMessagingProvider(anchor);
    if (experimentalProviderFeature && !isExperimentalFeatureEnabled(experimentalProviderFeature)) {
      return experimentalSettingId(experimentalProviderFeature);
    }
  }
  return anchor;
}

/** Labels of controls inside a group target, searched in both UI and source language. */
function settingsControlLabels(): Record<string, readonly string[]> {
  return {
    "git-generation-default": [t("Default generation model")],
    theme: [t("Theme and colors"), t("System"), t("Light"), t("Dark")],
    "theme-palettes": [t("Blue"), t("Violet"), t("Pink"), t("Red"), t("Orange"), t("Green")],
    "canvas-background": [t("Pure"), t("Tinted")],
    "file-access": [t("File access"), t("Change file access")],
    "file-access-permissions": [t("File access")],
    "import-history": [t("Import sessions from other coding agents")],
    "file-tabs": [t("Beside chat"), t("Top bar")],
    "subagent-view": [t("Beside chat"), t("Top bar"), t("Sheet")],
    "collapsed-project-rail": [t("Icon rail"), t("Hidden")],
    "session-list": [
      t("Row density"),
      t("Compact"),
      t("Standard"),
      t("Detailed"),
      t("Show model"),
      t("Show branch"),
      t("Drag delay to group sessions"),
    ],
    "diff-colors": [t("Red & green"), t("Blue & orange"), t("Blue & orange, stronger")],
    "chat-width": [t("Comfortable"), t("Wide"), t("Full width")],
    "interface-font": [t("System default")],
    "transcript-layout": [t("Transcript"), t("Chat")],
    "tool-visibility": [t("Show all"), t("Hide successful"), t("Hide all"), t("Summary only")],
    "composer-spelling": [t("Queue"), t("Steer")],
    "model-controls": [t("Advanced conversation settings"), t("Continuation and model options")],
    "streaming-text-mode": [t("Paced (default)"), t("Immediate with adaptive fade")],
    "crew-growth": [t("Color with context"), t("Grow with context")],
    "chat-background": [t("Empty only"), t("All sessions")],
    "live-background": [t("Neural tree"), t("Silhouette"), t("Thought weaver"), t("AI core")],
    "format-on-save": [t("Editor"), t("Advanced editor settings")],
    "diff-view": [t("Editor"), t("Unified"), t("Code review")],
    "models-delegation": [
      t("Subagents"),
      t("Advisor"),
      t("Subagent max effort"),
      t("Image models"),
    ],
    "agent-clis": [
      t("Agent CLIs"),
      t("Model"),
      t("Default provider"),
      t("Default model"),
      t("Effort"),
      t("Permissions"),
      t("Default extras"),
      t("Show in picker"),
      t("Apply defaults to"),
      t("Global"),
    ],
    "provider-accounts": [
      t("Accounts"),
      t("Default account"),
      t("Provider CLI profile"),
      t("Shared CLI profile"),
      t("Isolated profile"),
    ],
    "acp-agents": [t("Agent id"), t("Name"), t("Executable path")],
    "acp-advanced": [
      t("Arguments (JSON array)"),
      t("Environment (JSON object; blank preserves stored values)"),
      t("ACP authentication method id (optional)"),
      t("Context window tokens (optional)"),
    ],
    "prompt-templates": [t("Template name"), t("Template trigger"), t("Template text")],
    "cost-overview": [t("Cost range"), t("Estimated cost"), t("Input"), t("Output"), t("Cache")],
    "daily-summary": [t("Daily summary time")],
    "terminal-default-profile": [t("Available shells")],
    "mcp-loading": [t("Session startup")],
    "servers-auto-refresh": [t("Development servers")],
    "group-lock-options": [t("Advanced: automatic locking")],
    "claude-hooks": [t("Advanced provider options")],
    "archived-projects": [t("Restore"), t("Delete")],
    "archived-conversations": [t("Restore"), t("Delete")],
    "project-notifications": [
      t("Mute"),
      t("Reminders"),
      t("Pull requests / Merge requests"),
      t("Issues and Linear tasks"),
      t("Agent approvals and questions"),
      t("Agent failures and usage limits"),
    ],
    ...integrationsControlLabels(),
    "dictation-global": [t("bycoda"), t("Windows")],
    "dictation-mode": [t("Hold to start"), t("Tap to toggle"), t("Push to talk")],
    "dictation-destination": [
      t("Last active chat"),
      t("Preview and copy"),
      t("Insert into focused field"),
    ],
    "dictation-island": [t("Floating indicator"), t("Automatic"), t("Always")],
    "dictation-island-position": [t("Floating indicator"), t("Top"), t("Bottom")],
    "group-lock-password": [
      t("Change password…"),
      t("Remove password…"),
      t("Forgot password…"),
      t("Set lock password…"),
    ],
  };
}

// Unicode lowercasing of Turkish İ adds a combining dot that plain keyboard input lacks.
const searchText = (text: string) => text.toLowerCase().replace(/i\u0307/g, "i");

/** Ranks a label/keyword pair against a lowercased needle; `null` means no match. */
function matchScore(needle: string, label: string, keywords?: string): number | null {
  const labels = [label, ...sourceMessages(label)].map(searchText);
  if (labels.some((value) => value === needle)) return 0;
  if (labels.some((value) => value.startsWith(needle))) return 1;
  if (labels.some((value) => value.includes(needle))) return 2;
  const hay = keywords ? `${labels.join(" ")} ${keywords.toLowerCase()}` : labels.join(" ");
  if (keywords?.toLowerCase().includes(needle)) return 3;
  const tokens = needle.split(/\s+/).filter(Boolean);
  if (tokens.length > 1 && tokens.every((token) => hay.includes(token))) return 4;
  return null;
}

/**
 * Upper bound on search results. The search panel scrolls, so every match up to this cap stays
 * reachable; a short query such as "e" can match hundreds of rows, which keeps work bounded.
 */
export const SETTINGS_SEARCH_LIMIT = 50;

/** Individual settings first, then whole sections, so a row wins its own name. */
export function searchSettings(
  query: string,
  limit = SETTINGS_SEARCH_LIMIT,
  voiceEnabled = true,
  { silent, browserSignIn }: { silent?: boolean; browserSignIn?: boolean } = {},
): SettingsSearchResult[] {
  const needle = searchText(query.trim());
  if (!needle) return [];
  const scored: { score: number; result: SettingsSearchResult }[] = [];

  const includeWindowsDictation = isWindowsDesktop();
  const desktop = typeof isTauri === "function" && isTauri();
  const baseEntries = SETTINGS_INDEX.filter(
    (entry) => !WINDOWS_DICTATION_SETTING_IDS.has(entry.id) || includeWindowsDictation,
  );
  const entries: SettingsEntry[] = [
    ...baseEntries,
    ...(includeWindowsDictation &&
    !baseEntries.some((entry) => WINDOWS_DICTATION_SETTING_IDS.has(entry.id))
      ? WINDOWS_DICTATION_SETTINGS_INDEX
      : []),
    ...enabledExperimentalIntegrationSettingsEntries(),
    ...(isSocialExperimentalEnabled()
      ? [
          {
            id: "workspace-social",
            section: "workspace" as const,
            get label() {
              return t("Social Media");
            },
            keywords: "social media workspace navigation show hide sosyal medya",
          },
        ]
      : []),
    ...currentKeybindings()
      .filter((row) => voiceEnabled || !isCompanionShortcut(row.command))
      .map((row) => ({
        id: keybindingSettingId(row.command),
        section: "keybindings" as const,
        label: keybindingCommandLabel(row.command),
        keywords: `${row.command} ${row.keys ?? ""} ${keybindingWhenLabel(row.when)} ${row.when}`,
      })),
  ];
  const controlLabels = settingsControlLabels();
  for (const entry of entries) {
    if (!desktop && BROWSER_PROFILE_SETTINGS_INDEX.includes(entry)) continue;
    if (entry.id === "browser-profile-sign-in" && !browserSignIn) continue;
    if (entry.id === "voice-hold-announcements" && silent) continue;
    if (
      !voiceEnabled &&
      entry.section === "voice" &&
      entry.id !== "voice-companion" &&
      entry.id !== "voice-microphone-input"
    )
      continue;
    const section =
      !voiceEnabled && entry.id === "voice-microphone-input" ? "dictation" : entry.section;
    const controls = entry.id.startsWith("cli-path-")
      ? [t("CLI path and installation"), t("Executable path"), t("Installation help")]
      : (controlLabels[entry.id] ?? []);
    const scores = [
      matchScore(needle, entry.label, entry.keywords),
      ...controls.map((label) => matchScore(needle, label)),
    ].filter((score): score is number => score != null);
    if (scores.length === 0) continue;
    const score = Math.min(...scores);
    scored.push({
      score,
      result: {
        section,
        sectionLabel: settingsSectionLabel(section),
        settingId: entry.id,
        label: entry.label,
      },
    });
  }

  for (const section of SETTINGS_SECTIONS) {
    // A matching row already takes the user to this page; avoid duplicate labels.
    if (
      scored.some(({ result }) => result.section === section.id && result.label === section.label)
    )
      continue;
    const score = matchScore(
      needle,
      section.label,
      `${section.description} ${sourceMessages(section.description).join(" ")} ${section.keywords ?? ""}`,
    );
    if (score == null) continue;
    scored.push({
      score: score + 0.5,
      result: {
        section: section.id,
        sectionLabel: section.label,
        settingId: null,
        label: section.label,
      },
    });
  }

  const hasDirectMatch = scored.some((item) => item.score < 4);
  const filtered = hasDirectMatch ? scored.filter((item) => item.score < 4) : scored;
  const seen = new Set<string>();
  return filtered
    .sort((a, b) => a.score - b.score || a.result.label.localeCompare(b.result.label))
    .filter(({ result }) => {
      const target = `${result.section}:${result.settingId ?? "*"}`;
      if (seen.has(target)) return false;
      seen.add(target);
      return true;
    })
    .slice(0, limit)
    .map((item) => item.result);
}

export const SETTINGS_SECTION_DEFAULT: SettingsSectionId = "general";

export function isSettingsSectionId(value: unknown): value is SettingsSectionId {
  return (
    value === "models" ||
    value === "work" ||
    value === "inbox" ||
    !!toolSettingsTabForSection(value) ||
    SETTINGS_SECTIONS.some((section) => section.id === value)
  );
}

export function settingsSectionLabel(id: SettingsSectionId): string {
  return (
    SETTINGS_SECTIONS.find((section) => section.id === settingsSectionForAnchor(id))?.label ??
    "General"
  );
}

export function settingsSectionDescription(id: SettingsSectionId): string {
  return (
    SETTINGS_SECTIONS.find((section) => section.id === settingsSectionForAnchor(id))?.description ??
    ""
  );
}

export { AUTOMATIC_SAVE_SECTIONS } from "./settingsPageMetadata";

export function loadSettingsSection(): SettingsSectionId {
  try {
    const raw = localStorage.getItem(SECTION_KEY);
    if (raw === "inbox") return "integrations";
    return isSettingsSectionId(raw) ? settingsSectionForAnchor(raw)! : SETTINGS_SECTION_DEFAULT;
  } catch {
    return SETTINGS_SECTION_DEFAULT;
  }
}

export function saveSettingsSection(id: SettingsSectionId) {
  try {
    localStorage.setItem(SECTION_KEY, settingsSectionForAnchor(id) ?? id);
  } catch {
    // private mode / quota
  }
}

/** Carry a retired section's destination while its saved category migrates. */
export function loadSettingsAliasAnchor(): string | null {
  try {
    const saved = localStorage.getItem(SECTION_KEY);
    return saved === "models"
      ? "models-chat"
      : saved === "work"
        ? "models-order"
        : toolSettingsAnchorForSection(saved);
  } catch {
    return null;
  }
}

const COMPOSER_EFFORT_VISIBLE_KEY = "bycoda.composerEffortVisible";

const MODEL_CONTROLS_KEY = "bycoda.modelControls";

const FILE_TAB_MODE_KEY = "bycoda.fileTabMode";
const FILE_TAB_MODE_CHANGE_EVENT = "bycoda:file-tab-mode-change";

const SUBAGENT_VIEW_MODE_KEY = "bycoda.subagentViewMode";
const SUBAGENT_VIEW_MODE_CHANGE_EVENT = "bycoda:subagent-view-mode-change";

const TAB_ANIMATIONS_ENABLED_KEY = "bycoda.tabAnimationsEnabled";

const COLLAPSED_PROJECT_RAIL_MODE_KEY = "bycoda.collapsedProjectRailMode";

export type FollowUpBehavior = "steer" | "queue";

export type FileTabMode = "pane" | "workspace";

export const FILE_TAB_MODE_DEFAULT: FileTabMode = "pane";

/** Choose whether an ordinary file joins the active pane or gets a top tab. */
export function loadFileTabMode(): FileTabMode {
  try {
    const raw = localStorage.getItem(FILE_TAB_MODE_KEY);
    return raw === "pane" || raw === "workspace" ? raw : FILE_TAB_MODE_DEFAULT;
  } catch {
    return FILE_TAB_MODE_DEFAULT;
  }
}

export function saveFileTabMode(value: FileTabMode) {
  try {
    localStorage.setItem(FILE_TAB_MODE_KEY, value);
  } catch {
    // private mode / quota
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(FILE_TAB_MODE_CHANGE_EVENT));
  }
}

export const subscribeFileTabMode = (onChange: () => void) =>
  subscribePreferenceChanges([FILE_TAB_MODE_KEY], FILE_TAB_MODE_CHANGE_EVENT, onChange);

export type SubagentViewMode = "pane" | "workspace" | "sheet";

export const SUBAGENT_VIEW_MODE_DEFAULT: SubagentViewMode = "pane";

/** Choose how subagents open: beside chat as a tab, in the top bar, or in the classic sheet. */
export function loadSubagentViewMode(): SubagentViewMode {
  try {
    const raw = localStorage.getItem(SUBAGENT_VIEW_MODE_KEY);
    return raw === "pane" || raw === "workspace" || raw === "sheet"
      ? raw
      : SUBAGENT_VIEW_MODE_DEFAULT;
  } catch {
    return SUBAGENT_VIEW_MODE_DEFAULT;
  }
}

export function saveSubagentViewMode(value: SubagentViewMode) {
  try {
    localStorage.setItem(SUBAGENT_VIEW_MODE_KEY, value);
  } catch {
    // private mode / quota
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(SUBAGENT_VIEW_MODE_CHANGE_EVENT));
  }
}

export const subscribeSubagentViewMode = (onChange: () => void) =>
  subscribePreferenceChanges([SUBAGENT_VIEW_MODE_KEY], SUBAGENT_VIEW_MODE_CHANGE_EVENT, onChange);

export const TAB_ANIMATIONS_ENABLED_DEFAULT = false;

export function loadTabAnimationsEnabled(): boolean {
  return readFlag(TAB_ANIMATIONS_ENABLED_KEY) ?? TAB_ANIMATIONS_ENABLED_DEFAULT;
}

export function saveTabAnimationsEnabled(value: boolean) {
  writeFlag(TAB_ANIMATIONS_ENABLED_KEY, value);
  if (typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent("bycoda:tab-animations-change"));
}

export const subscribeTabAnimationsEnabled = (onChange: () => void) =>
  subscribePreferenceChanges(
    [TAB_ANIMATIONS_ENABLED_KEY],
    "bycoda:tab-animations-change",
    onChange,
  );

export type CollapsedProjectRailMode = "compact" | "hidden";

export const COLLAPSED_PROJECT_RAIL_MODE_DEFAULT: CollapsedProjectRailMode = "compact";

export const COLLAPSED_PROJECT_RAIL_MODE_CHANGE_EVENT = "bycoda:collapsed-project-rail-mode-change";

const collapsedProjectRailModeSetting = createStoredSetting<CollapsedProjectRailMode>({
  key: COLLAPSED_PROJECT_RAIL_MODE_KEY,
  fallback: COLLAPSED_PROJECT_RAIL_MODE_DEFAULT,
  parse: (raw) =>
    raw === "compact" || raw === "hidden" ? raw : COLLAPSED_PROJECT_RAIL_MODE_DEFAULT,
  serialize: String,
  event: COLLAPSED_PROJECT_RAIL_MODE_CHANGE_EVENT,
  storageEvents: true,
});
export const loadCollapsedProjectRailMode = collapsedProjectRailModeSetting.load;
export const saveCollapsedProjectRailMode = collapsedProjectRailModeSetting.save;
export const subscribeCollapsedProjectRailMode = collapsedProjectRailModeSetting.subscribe;

export type ModelControls = "menu" | "beside";

export const MODEL_CONTROLS_DEFAULT: ModelControls = "menu";

/** Fired on `window` when the composer model controls setting flips. */
export const MODEL_CONTROLS_CHANGE_EVENT = "bycoda:model-controls-change";

export function loadModelControls(): ModelControls {
  try {
    const raw = localStorage.getItem(MODEL_CONTROLS_KEY);
    if (raw === "menu" || raw === "beside") return raw;
    if (raw == null) {
      // Migrate the previous effort-control toggle: on means beside the picker.
      const legacy = localStorage.getItem(COMPOSER_EFFORT_VISIBLE_KEY);
      if (legacy === "1" || legacy === "true") return "beside";
    }
  } catch {
    // private mode / quota
  }
  return MODEL_CONTROLS_DEFAULT;
}

export function saveModelControls(value: ModelControls) {
  try {
    localStorage.setItem(MODEL_CONTROLS_KEY, value);
  } catch {
    // private mode / quota
  }
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<ModelControls>(MODEL_CONTROLS_CHANGE_EVENT, {
      detail: value,
    }),
  );
}

export function subscribeModelControls(onStoreChange: () => void) {
  return subscribePreferenceChanges(
    [MODEL_CONTROLS_KEY, COMPOSER_EFFORT_VISIBLE_KEY],
    MODEL_CONTROLS_CHANGE_EVENT,
    onStoreChange,
  );
}

const NOTES_ENABLED_KEY = "bycoda.notesEnabled";

export const NOTES_ENABLED_DEFAULT = true;

/** Fired on `window` when the Notes UI setting flips. */
export const NOTES_ENABLED_CHANGE_EVENT = "bycoda:notes-enabled-change";

const notesEnabledSetting = storedFlag(
  NOTES_ENABLED_KEY,
  NOTES_ENABLED_DEFAULT,
  NOTES_ENABLED_CHANGE_EVENT,
  true,
);

export function loadNotesEnabled(): boolean {
  return notesEnabledSetting.load() ?? NOTES_ENABLED_DEFAULT;
}

export function saveNotesEnabled(value: boolean) {
  notesEnabledSetting.save(value);
}

export const subscribeNotesEnabled = notesEnabledSetting.subscribe;

const QUICK_COMPOSER_ENABLED_KEY = "bycoda.quickComposerEnabled";
const QUICK_COMPOSER_SHORTCUT_KEY = "bycoda.quickComposerShortcut";

export const QUICK_COMPOSER_ENABLED_DEFAULT = false;

const quickComposerEnabledSetting = storedFlag(
  QUICK_COMPOSER_ENABLED_KEY,
  QUICK_COMPOSER_ENABLED_DEFAULT,
  "bycoda:quick-composer-enabled-change",
  true,
);

export function loadQuickComposerEnabled(): boolean {
  return quickComposerEnabledSetting.load() ?? QUICK_COMPOSER_ENABLED_DEFAULT;
}

export function saveQuickComposerEnabled(value: boolean): boolean {
  try {
    localStorage.setItem(QUICK_COMPOSER_ENABLED_KEY, value ? "1" : "0");
    if (localStorage.getItem(QUICK_COMPOSER_ENABLED_KEY) !== (value ? "1" : "0")) return false;
  } catch {
    return false;
  }
  if (typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent("bycoda:quick-composer-enabled-change"));
  return true;
}

export const subscribeQuickComposerEnabled = quickComposerEnabledSetting.subscribe;

export function loadQuickComposerShortcut(): string {
  try {
    const value = localStorage.getItem(QUICK_COMPOSER_SHORTCUT_KEY);
    if (!value || !isGlobalShortcut(value)) return QUICK_COMPOSER_DEFAULT_SHORTCUT;
    return canonicalShortcut(value)!;
  } catch {
    return QUICK_COMPOSER_DEFAULT_SHORTCUT;
  }
}

export const QUICK_COMPOSER_SHORTCUT_CHANGE_EVENT = "bycoda:quick-composer-shortcut-change";
export const subscribeQuickComposerShortcut = (onChange: () => void) =>
  subscribePreferenceChanges(
    [QUICK_COMPOSER_SHORTCUT_KEY],
    QUICK_COMPOSER_SHORTCUT_CHANGE_EVENT,
    onChange,
  );

export function saveQuickComposerShortcut(value: string): boolean {
  if (!isGlobalShortcut(value)) return false;
  // Same conflict rules as every other row, so the separately stored Quick
  // Composer chord cannot claim a combination another command already owns.
  const shortcut = validateKeybindingShortcut(QUICK_COMPOSER_COMMAND, value);
  try {
    localStorage.setItem(QUICK_COMPOSER_SHORTCUT_KEY, shortcut);
    if (localStorage.getItem(QUICK_COMPOSER_SHORTCUT_KEY) !== shortcut) return false;
  } catch {
    return false;
  }
  if (typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent(QUICK_COMPOSER_SHORTCUT_CHANGE_EVENT));
  return true;
}

const LIVE_AGENTS_ENABLED_KEY = "bycoda.liveAgentsEnabled";

export const LIVE_AGENTS_ENABLED_DEFAULT = true;

/** Fired on `window` when the working-agents rail card setting flips. */
export const LIVE_AGENTS_ENABLED_CHANGE_EVENT = "bycoda:live-agents-enabled-change";

const liveAgentsEnabledSetting = storedFlag(
  LIVE_AGENTS_ENABLED_KEY,
  LIVE_AGENTS_ENABLED_DEFAULT,
  LIVE_AGENTS_ENABLED_CHANGE_EVENT,
  true,
);

export function loadLiveAgentsEnabled(): boolean {
  return liveAgentsEnabledSetting.load() ?? LIVE_AGENTS_ENABLED_DEFAULT;
}

export function saveLiveAgentsEnabled(value: boolean) {
  liveAgentsEnabledSetting.save(value);
}

export const subscribeLiveAgentsEnabled = liveAgentsEnabledSetting.subscribe;

const MINIMIZE_TO_TRAY_KEY = "bycoda.minimizeToTray";

export const KEEP_AWAKE_DEFAULT = true;
export const KEEP_AWAKE_CHANGE_EVENT = "bycoda:keep-awake-change";

export function loadKeepAwakeEnabled(): boolean {
  return loadAgentDefault("keepAwakeWhileAgentsWork");
}

export function saveKeepAwakeEnabled(value: boolean) {
  return saveAgentDefault("keepAwakeWhileAgentsWork", value);
}

export const subscribeKeepAwakeEnabled = subscribeAgentDefaults;

export const KEEP_AWAKE_HOLD_AFTER = [
  {
    value: "0",
    get label() {
      return t("No extra time");
    },
  },
  {
    value: "15m",
    get label() {
      return t("15 minutes");
    },
  },
  {
    value: "30m",
    get label() {
      return t("30 minutes");
    },
  },
  {
    value: "1h",
    get label() {
      return t("1 hour");
    },
  },
  {
    value: "4h",
    get label() {
      return t("4 hours");
    },
  },
  {
    value: "forever",
    get label() {
      return t("Forever");
    },
  },
] as const;

export type KeepAwakeHoldAfter = (typeof KEEP_AWAKE_HOLD_AFTER)[number]["value"];

export const KEEP_AWAKE_HOLD_AFTER_DEFAULT: KeepAwakeHoldAfter = "0";
export const KEEP_AWAKE_HOLD_AFTER_CHANGE_EVENT = "bycoda:keep-awake-hold-after-change";

export function isKeepAwakeHoldAfter(value: unknown): value is KeepAwakeHoldAfter {
  return KEEP_AWAKE_HOLD_AFTER.some((option) => option.value === value);
}

export function keepAwakeHoldAfterMs(value: KeepAwakeHoldAfter): number {
  switch (value) {
    case "0":
      return 0;
    case "15m":
      return 15 * 60 * 1000;
    case "30m":
      return 30 * 60 * 1000;
    case "1h":
      return 60 * 60 * 1000;
    case "4h":
      return 4 * 60 * 60 * 1000;
    case "forever":
      return Number.POSITIVE_INFINITY;
  }
}

export function loadKeepAwakeHoldAfter(): KeepAwakeHoldAfter {
  return loadAgentDefault("keepAwakeHoldAfter");
}

export function saveKeepAwakeHoldAfter(value: KeepAwakeHoldAfter): void {
  saveAgentDefault("keepAwakeHoldAfter", value);
}

const REMOTE_AUTO_RECONNECT_KEY = "bycoda.remoteAutoReconnect";
export const REMOTE_AUTO_RECONNECT_DEFAULT = true;
export const REMOTE_AUTO_RECONNECT_CHANGE_EVENT = "bycoda:remote-auto-reconnect-change";

/** Whether dropped remote machines are retried in the background. */
const remoteAutoReconnectSetting = storedFlag(
  REMOTE_AUTO_RECONNECT_KEY,
  REMOTE_AUTO_RECONNECT_DEFAULT,
  REMOTE_AUTO_RECONNECT_CHANGE_EVENT,
  true,
);

export function loadRemoteAutoReconnect(): boolean {
  return remoteAutoReconnectSetting.load() ?? REMOTE_AUTO_RECONNECT_DEFAULT;
}

export function saveRemoteAutoReconnect(value: boolean) {
  remoteAutoReconnectSetting.save(value);
}

export const subscribeRemoteAutoReconnect = remoteAutoReconnectSetting.subscribe;

const KEEP_AWAKE_SCREEN_KEY = "bycoda.keepAwakeScreen";
export const KEEP_AWAKE_SCREEN_DEFAULT = false;
export const KEEP_AWAKE_SCREEN_CHANGE_EVENT = "bycoda:keep-awake-screen-change";

const keepAwakeScreenSetting = storedFlag(
  KEEP_AWAKE_SCREEN_KEY,
  KEEP_AWAKE_SCREEN_DEFAULT,
  KEEP_AWAKE_SCREEN_CHANGE_EVENT,
  true,
);

export function loadKeepAwakeScreen(): boolean {
  return keepAwakeScreenSetting.load() ?? KEEP_AWAKE_SCREEN_DEFAULT;
}

export function saveKeepAwakeScreen(value: boolean) {
  keepAwakeScreenSetting.save(value);
}

export const subscribeKeepAwakeScreen = keepAwakeScreenSetting.subscribe;

export function subscribeKeepAwakeHoldAfter(onChange: () => void): () => void {
  return subscribeAgentDefaults(onChange);
}

export const MINIMIZE_TO_TRAY_DEFAULT = false;

export function loadMinimizeToTray(): boolean {
  // This preference controls the Windows workbench's minimize button.
  if (!IS_WIN) return false;
  return readFlag(MINIMIZE_TO_TRAY_KEY) ?? MINIMIZE_TO_TRAY_DEFAULT;
}

export function saveMinimizeToTray(value: boolean) {
  writeFlag(MINIMIZE_TO_TRAY_KEY, value);
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event("bycoda:minimize-to-tray-change"));
}
export const subscribeMinimizeToTray = (onChange: () => void) =>
  subscribePreferenceChanges([MINIMIZE_TO_TRAY_KEY], "bycoda:minimize-to-tray-change", onChange);

const CREW_SCENE_ENABLED_KEY = "bycoda.crewSceneEnabled";

export const CREW_SCENE_ENABLED_DEFAULT = false;

/** Fired on `window` when the crew scene setting flips. */
export const CREW_SCENE_ENABLED_CHANGE_EVENT = "bycoda:crew-scene-enabled-change";

/** The setting's key before the scene was renamed from "coffeehouse" to "crew". */
const LEGACY_CREW_SCENE_ENABLED_KEY = "bycoda.coffeehouseSceneEnabled";

export function loadCrewSceneEnabled(): boolean {
  return (
    readFlag(CREW_SCENE_ENABLED_KEY) ??
    readFlag(LEGACY_CREW_SCENE_ENABLED_KEY) ??
    CREW_SCENE_ENABLED_DEFAULT
  );
}

export function saveCrewSceneEnabled(value: boolean) {
  writeFlag(CREW_SCENE_ENABLED_KEY, value);
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<boolean>(CREW_SCENE_ENABLED_CHANGE_EVENT, {
      detail: value,
    }),
  );
}

export function subscribeCrewSceneEnabled(onStoreChange: () => void) {
  return subscribePreferenceChanges(
    [CREW_SCENE_ENABLED_KEY, LEGACY_CREW_SCENE_ENABLED_KEY],
    CREW_SCENE_ENABLED_CHANGE_EVENT,
    onStoreChange,
  );
}

const CREW_GROWTH_ENABLED_KEY = "bycoda.crewGrowthEnabled";

export type CrewTheme = "classic" | "star-wars" | "lotr" | "matrix";
const parseCrewTheme = (value: unknown): CrewTheme =>
  value === "star-wars" || value === "lotr" || value === "matrix" ? value : "classic";
const crewThemeSetting = createStoredSetting<CrewTheme>({
  key: "bycoda.crewTheme",
  fallback: "classic",
  event: "bycoda:crew-theme-change",
  storageEvents: true,
  parse: parseCrewTheme,
  serialize: String,
});
export const loadCrewTheme = crewThemeSetting.load;
export const subscribeCrewTheme = crewThemeSetting.subscribe;
export function saveCrewTheme(value: CrewTheme) {
  crewThemeSetting.save(parseCrewTheme(value));
}

export type WorkingMascot = "follow-crew" | "off" | CrewTheme;
export const WORKING_MASCOT_DEFAULT: WorkingMascot = "follow-crew";
const parseWorkingMascot = (value: unknown): WorkingMascot =>
  value === "off" ||
  value === "classic" ||
  value === "star-wars" ||
  value === "lotr" ||
  value === "matrix"
    ? value
    : WORKING_MASCOT_DEFAULT;
const workingMascotSetting = createStoredSetting<WorkingMascot>({
  key: "bycoda.workingMascot",
  fallback: WORKING_MASCOT_DEFAULT,
  event: "bycoda:working-mascot-change",
  storageEvents: true,
  parse: parseWorkingMascot,
  serialize: String,
});
export const loadWorkingMascot = workingMascotSetting.load;
export const subscribeWorkingMascot = workingMascotSetting.subscribe;
export function saveWorkingMascot(value: WorkingMascot) {
  workingMascotSetting.save(parseWorkingMascot(value));
}

export const CREW_GROWTH_ENABLED_DEFAULT = true;

/** Fired on `window` when crew members start or stop ageing with their context. */
export const CREW_GROWTH_ENABLED_CHANGE_EVENT = "bycoda:crew-growth-enabled-change";

export function loadCrewGrowthEnabled(): boolean {
  return readFlag(CREW_GROWTH_ENABLED_KEY) ?? CREW_GROWTH_ENABLED_DEFAULT;
}

export function saveCrewGrowthEnabled(value: boolean) {
  writeFlag(CREW_GROWTH_ENABLED_KEY, value);
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<boolean>(CREW_GROWTH_ENABLED_CHANGE_EVENT, {
      detail: value,
    }),
  );
}

export function subscribeCrewGrowthEnabled(onStoreChange: () => void) {
  return subscribePreferenceChanges(
    [CREW_GROWTH_ENABLED_KEY],
    CREW_GROWTH_ENABLED_CHANGE_EVENT,
    onStoreChange,
  );
}

const DIFF_VIEWER_KEY = "bycoda.diffViewer";

export type DiffViewer = "editor" | "unified";

export const DIFF_VIEWER_DEFAULT: DiffViewer = "editor";

/** Fired on `window` when the working-tree diff layout flips. */
export const DIFF_VIEWER_CHANGE_EVENT = "bycoda:diff-viewer-change";

function isDiffViewer(value: unknown): value is DiffViewer {
  return value === "editor" || value === "unified";
}

const diffViewerSetting = createStoredSetting<DiffViewer>({
  key: DIFF_VIEWER_KEY,
  fallback: DIFF_VIEWER_DEFAULT,
  event: DIFF_VIEWER_CHANGE_EVENT,
  storageEvents: true,
  parse: (raw) => (isDiffViewer(raw) ? raw : DIFF_VIEWER_DEFAULT),
  serialize: String,
});

export const loadDiffViewer = diffViewerSetting.load;

export function saveDiffViewer(value: DiffViewer) {
  diffViewerSetting.save(isDiffViewer(value) ? value : DIFF_VIEWER_DEFAULT);
}

export const subscribeDiffViewer = diffViewerSetting.subscribe;

const DIFF_LAYOUT_KEY = "bycoda.diffLayout";

/** How a single file's changes are drawn: one column, or before | after. */
export type DiffLayout = "auto" | "inline" | "split";

export const DIFF_LAYOUT_DEFAULT: DiffLayout = "auto";

/** Fired on `window` when the single-file diff layout flips. */
export const DIFF_LAYOUT_CHANGE_EVENT = "bycoda:diff-layout-change";

function isDiffLayout(value: unknown): value is DiffLayout {
  return value === "auto" || value === "inline" || value === "split";
}

const diffLayoutSetting = createStoredSetting<DiffLayout>({
  key: DIFF_LAYOUT_KEY,
  fallback: DIFF_LAYOUT_DEFAULT,
  event: DIFF_LAYOUT_CHANGE_EVENT,
  parse: (raw) => (isDiffLayout(raw) ? raw : DIFF_LAYOUT_DEFAULT),
  serialize: String,
});

export const loadDiffLayout = diffLayoutSetting.load;

export function saveDiffLayout(value: DiffLayout) {
  diffLayoutSetting.save(isDiffLayout(value) ? value : DIFF_LAYOUT_DEFAULT);
}

export const subscribeDiffLayout = diffLayoutSetting.subscribe;

export const RESUME_AT_RESET_DEFAULT = true;

/** Whether a usage limit notice starts armed to continue at the reset. */
export const subscribeResumeAtReset = subscribeAgentDefaults;

export function loadResumeAtReset(): boolean {
  return loadAgentDefault("resumeAtReset");
}

export function saveResumeAtReset(value: boolean) {
  return saveAgentDefault("resumeAtReset", value);
}

/** Where a chat continues when its provider stops it at a usage limit; `off` keeps waiting. */
export const loadUsageLimitFailover = () => loadAgentDefault("usageLimitFailover");
export const subscribeUsageLimitFailover = subscribeAgentDefaults;

const FORMAT_ON_SAVE_KEY = "bycoda.formatOnSave";
const FORMAT_ON_SAVE_CHANGE_EVENT = "bycoda:format-on-save-change";

export const FORMAT_ON_SAVE_DEFAULT = true;

const formatOnSaveSetting = storedFlag(
  FORMAT_ON_SAVE_KEY,
  FORMAT_ON_SAVE_DEFAULT,
  FORMAT_ON_SAVE_CHANGE_EVENT,
  true,
);

export function loadFormatOnSave(): boolean {
  return formatOnSaveSetting.load() ?? FORMAT_ON_SAVE_DEFAULT;
}

export function saveFormatOnSave(value: boolean) {
  formatOnSaveSetting.save(value);
}

export const subscribeFormatOnSave = formatOnSaveSetting.subscribe;

const AUTOSAVE_KEY = "bycoda.autosave";
const AUTOSAVE_CHANGE_EVENT = "bycoda:autosave-change";

export const AUTOSAVE_DEFAULT = false;

export function loadAutosave(): boolean {
  return readFlag(AUTOSAVE_KEY) ?? AUTOSAVE_DEFAULT;
}

export function saveAutosave(value: boolean): boolean {
  writeFlag(AUTOSAVE_KEY, value);
  const saved = loadAutosave();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(AUTOSAVE_CHANGE_EVENT));
  }
  return saved;
}

export function subscribeAutosave(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === AUTOSAVE_KEY) onStoreChange();
  };
  window.addEventListener(AUTOSAVE_CHANGE_EVENT, onStoreChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(AUTOSAVE_CHANGE_EVENT, onStoreChange);
    window.removeEventListener("storage", onStorage);
  };
}

export {
  CLAUDE_HOOKS_DEFAULT,
  loadClaudeHooks,
  saveClaudeHooks,
  subscribeClaudeHooks,
} from "./claudeHooksSetting";

const CTRL = IS_MAC ? "⌃" : "Ctrl+";

export type KeybindingRow = {
  command: string;
  keys: string;
  when: string;
};

/**
 * Mirrors the bindings we handle: native menu accelerators (`src-tauri/src/menu.rs`), `tabCommand`,
 * the window key handler in App and focused surface handlers such as the draft composer toggle.
 */
export const KEYBINDINGS: KeybindingRow[] = [
  { command: "Voice: Dictate", keys: `${MOD}${SHIFT}M`, when: "Message composer focused" },
  { command: "Voice: Push to Talk", keys: "", when: "Voice connected and microphone paused" },
  { command: "Voice: Open Companion", keys: `${MOD}${SHIFT}K`, when: "Voice companion closed" },
  DESKTOP_TALK_ROW,
  { command: DESKTOP_STOP_COMMAND, keys: `${CTRL}${IS_MAC ? "⌥" : "Alt+"}Esc`, when: "Anywhere" },
  { command: "App: Settings", keys: `${MOD},`, when: "Always" },
  { command: "App: Search", keys: `${MOD}K`, when: "Always" },
  { command: "App: Go to File", keys: `${MOD}P`, when: "Always" },
  { command: "App: Command Palette", keys: `${MOD}${SHIFT}P`, when: "Always" },
  { command: "App: Find in Files", keys: `${MOD}${SHIFT}F`, when: "Always" },
  { command: "App: Open Project", keys: `${MOD}O`, when: "Always" },
  { command: "App: New Window", keys: `${MOD}${SHIFT}N`, when: "Always" },
  { command: "App: Open Inbox", keys: `${MOD}${SHIFT}I`, when: "Always" },
  { command: "App: Open Notes", keys: `${MOD}${SHIFT}L`, when: "Always" },
  { command: "App: Open Tasks", keys: `${MOD}${SHIFT}Y`, when: "Always" },
  { command: "App: Open Automations", keys: `${MOD}${SHIFT}U`, when: "Always" },
  { command: "App: Open Crews", keys: `${MOD}${SHIFT}E`, when: "Always" },
  { command: "App: Focus Approval Requests", keys: `${MOD}${SHIFT}J`, when: "Always" },
  ...(IS_MAC || IS_WIN
    ? [
        {
          command: "App: Quick Composer",
          keys: `${MOD}${SHIFT}Space`,
          when: "Anywhere",
        },
      ]
    : []),
  { command: "App: Toggle Sidebar", keys: `${MOD}B`, when: "Always" },
  {
    command: "App: Toggle Session Sidebar",
    keys: `${MOD}${SHIFT}B`,
    when: "Always",
  },
  { command: "App: Switch Model", keys: `${MOD}${SHIFT}.`, when: "Always" },
  {
    command: "Composer: Toggle Workspace",
    keys: `${MOD}${SHIFT}G`,
    when: "Draft session composer",
  },
  {
    command: "Composer: Queue Message",
    keys: `${SHIFT}Tab`,
    when: "textFocus && turnRunning && !popup",
  },
  {
    command: "Session: Stop Turn",
    keys: "Esc",
    when: "textFocus && turnRunning && !popup",
  },
  { command: "View: Reload", keys: `${MOD}${SHIFT}R`, when: "Always" },
  { command: "View: Zoom In", keys: `${MOD}+`, when: "Always" },
  { command: "View: Zoom Out", keys: `${MOD}-`, when: "Always" },
  { command: "View: Reset Zoom", keys: `${MOD}0`, when: "Always" },
  { command: "Tab: New", keys: `${MOD}T`, when: "Always" },
  { command: "Session: New", keys: `${MOD}N`, when: "Always" },
  { command: "Tab: Close Others", keys: `${MOD}${ALT}T`, when: "Always" },
  { command: "Tab: Close All", keys: `${MOD}${SHIFT}W`, when: "Always" },
  { command: "Tab: Next", keys: `${MOD}${SHIFT}]`, when: "Always" },
  { command: "Tab: Previous", keys: `${MOD}${SHIFT}[`, when: "Always" },
  { command: "Tab: Cycle Next", keys: `${CTRL}Tab`, when: "Always" },
  {
    command: "Tab: Cycle Previous",
    keys: `${CTRL}${SHIFT}Tab`,
    when: "Always",
  },
  { command: "Tab: Back", keys: `${MOD}[`, when: "Always" },
  { command: "Tab: Forward", keys: `${MOD}]`, when: "Always" },
  { command: "Tab: Activate 1–8", keys: `${MOD}1 … ${MOD}8`, when: "Always" },
  { command: "Tab: Activate Last", keys: `${MOD}9`, when: "Always" },
  {
    command: "Session: Archive",
    keys: `${MOD}${SHIFT}A`,
    when: "sessionFocus && !overlay",
  },
  {
    command: "Session: Toggle Notes Panel",
    keys: `${MOD}${ALT}N`,
    when: "sessionFocus && !overlay",
  },
  {
    command: "Session: Previous",
    keys: `${MOD}${SHIFT}↑`,
    when: "!overlay && (!textFocus || emptyComposer)",
  },
  {
    command: "Session: Next",
    keys: `${MOD}${SHIFT}↓`,
    when: "!overlay && (!textFocus || emptyComposer)",
  },
  {
    command: "Session: Previous in Current Tab",
    keys: `${MOD}↑`,
    when: "!overlay && (!textFocus || emptyComposer)",
  },
  {
    command: "Session: Next in Current Tab",
    keys: `${MOD}↓`,
    when: "!overlay && (!textFocus || emptyComposer)",
  },
  {
    command: "Project: Previous",
    keys: `${MOD}${SHIFT}←`,
    when: "!overlay && (!textFocus || emptyComposer)",
  },
  {
    command: "Project: Next",
    keys: `${MOD}${SHIFT}→`,
    when: "!overlay && (!textFocus || emptyComposer)",
  },
  { command: "Pane: Close", keys: `${MOD}W`, when: "Always" },
  { command: "Pane: Arrange Columns", keys: "", when: "workspaceFocus" },
  { command: "Pane: Arrange Rows", keys: "", when: "workspaceFocus" },
  { command: "Pane: Arrange Grid", keys: "", when: "workspaceFocus" },
  { command: "Pane: Arrange Main Left", keys: "", when: "workspaceFocus" },
  { command: "Pane: Arrange Main Top", keys: "", when: "workspaceFocus" },
  { command: "Pane: Equalize Sizes", keys: "", when: "workspaceFocus" },
  { command: "Pane: Split Right", keys: `${MOD}D`, when: "!editorFocus" },
  { command: "Pane: Toggle Maximized", keys: `${MOD}${SHIFT}Enter`, when: "workspaceFocus" },
  { command: "App: Toggle Full Screen", keys: FULLSCREEN_SHORTCUT, when: "Always" },
  {
    command: "Pane: Split Down",
    keys: `${MOD}${SHIFT}D`,
    when: "!editorFocus",
  },
  { command: "Pane: Focus Left", keys: `${MOD}${ALT}←`, when: "Always" },
  { command: "Pane: Focus Right", keys: `${MOD}${ALT}→`, when: "Always" },
  { command: "Pane: Focus Up", keys: `${MOD}${ALT}↑`, when: "Always" },
  { command: "Pane: Focus Down", keys: `${MOD}${ALT}↓`, when: "Always" },
  { command: "Pane: Move Left", keys: `${MOD}${ALT}${SHIFT}←`, when: "workspaceFocus" },
  { command: "Pane: Move Right", keys: `${MOD}${ALT}${SHIFT}→`, when: "workspaceFocus" },
  { command: "Pane: Move Up", keys: `${MOD}${ALT}${SHIFT}↑`, when: "workspaceFocus" },
  { command: "Pane: Move Down", keys: `${MOD}${ALT}${SHIFT}↓`, when: "workspaceFocus" },
  { command: "Terminal: New", keys: `${MOD}\``, when: "Always" },
  { command: "Terminal: New Tab", keys: `${MOD}${SHIFT}\``, when: "Always" },
  { command: "Terminal: Toggle Dock", keys: `${MOD}J`, when: "Always" },
  { command: "Editor: Find", keys: `${MOD}F`, when: "editorFocus" },
  { command: "Editor: Replace", keys: IS_MAC ? `${MOD}${ALT}F` : "Ctrl+H", when: "editorFocus" },
  ...[
    "General",
    "Providers",
    "Connections",
    "Appearance",
    "Workspace",
    "Terminal",
    "Keybindings",
    "Notifications",
    "Inbox",
  ].map((section) => ({ command: `Settings: ${section}`, keys: "", when: "Always" })),
];

const KEYBINDING_OVERRIDES_KEY = "bycoda.keybindingOverrides";
const KEYBINDINGS_CHANGE_EVENT = "bycoda:keybindings-change";

export type KeybindingOverride = {
  disabled?: boolean;
  shortcut?: string;
};

export type KeybindingOverrides = Record<string, KeybindingOverride>;

const VALID_COMMANDS = new Set(KEYBINDINGS.map((row) => row.command));

const KEY_CODES: Record<string, string> = {
  Esc: "Escape",
  " ": "Space",
  Enter: "Enter",
  Space: "Space",
  Tab: "Tab",
  "`": "Backquote",
  "[": "BracketLeft",
  "]": "BracketRight",
  ",": "Comma",
  ".": "Period",
  "+": "Equal",
  "-": "Minus",
  "\\": "Backslash",
  "↑": "ArrowUp",
  "↓": "ArrowDown",
  "←": "ArrowLeft",
  "→": "ArrowRight",
};

const DISPLAY_MODIFIERS: [string, string][] = IS_MAC
  ? [
      ["⌘", "Command"],
      ["⌃", "Control"],
      ["⌥", "Option"],
      ["⇧", "Shift"],
    ]
  : [
      ["Ctrl+", "Control"],
      ["Alt+", "Option"],
      ["Shift+", "Shift"],
    ];

const QUICK_COMPOSER_COMMAND = "App: Quick Composer";
const ACTIVATE_RANGE_COMMAND = "Tab: Activate 1–8";

/**
 * Every chord a stored shortcut stands for. A rebind of the range row records one digit with
 * its modifiers, and those modifiers apply to every digit 1–8, like the default row.
 */
function overrideChords(command: string, shortcut: string): string[] {
  if (command !== ACTIVATE_RANGE_COMMAND || !/Digit[1-8]$/.test(shortcut)) return [shortcut];
  return [1, 2, 3, 4, 5, 6, 7, 8].map((digit) => shortcut.replace(/Digit[1-8]$/, `Digit${digit}`));
}

/** The label of a stored shortcut, as a `<mods>1 … <mods>8` range for the range row. */
function overrideLabel(command: string, shortcut: string): string {
  const chords = overrideChords(command, shortcut);
  return chords.length > 1
    ? `${storedShortcutLabel(chords[0]!)} … ${storedShortcutLabel(chords[chords.length - 1]!)}`
    : storedShortcutLabel(shortcut);
}

/**
 * Every chord a command owns by default, in stored form. Grouped rows expand
 * to one chord per key so a rebind can never shadow a working shortcut.
 */
function defaultShortcutsFor(command: string): string[] {
  const row = KEYBINDINGS.find((entry) => entry.command === command);
  if (!row) return [];
  let rest = row.keys;
  const modifiers: string[] = [];
  // Strip in any order: macOS writes Full Screen as "⌃⌘F", Control before Command.
  for (let found = true; found;) {
    found = false;
    for (const [display, modifier] of DISPLAY_MODIFIERS) {
      if (rest.startsWith(display)) {
        modifiers.push(modifier);
        rest = rest.slice(display.length);
        found = true;
      }
    }
  }
  const chords = (code: string) => {
    const value = canonicalShortcut(modifiers.length ? [...modifiers, code].join("+") : code);
    return value ? [value] : [];
  };
  if (row.keys.includes("…")) {
    return [1, 2, 3, 4, 5, 6, 7, 8].flatMap((digit) => chords(`Digit${digit}`));
  }
  if (/^[A-Za-z]$/.test(rest)) return chords(`Key${rest.toUpperCase()}`);
  if (/^[0-9]$/.test(rest)) return chords(`Digit${rest}`);
  if (KEY_CODES[rest]) return chords(KEY_CODES[rest]);
  if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(rest)) return chords(rest);
  return [];
}

/** Chord to owning command, covering defaults, live overrides and Quick Composer. */
function shortcutOwners(): Map<string, string> {
  const owners = new Map<string, string>();
  for (const row of KEYBINDINGS) {
    // The Quick Composer chord is stored separately from the table.
    const chords =
      row.command === QUICK_COMPOSER_COMMAND
        ? [loadQuickComposerShortcut()]
        : defaultShortcutsFor(row.command);
    for (const chord of chords) owners.set(chord, row.command);
  }
  for (const [command, override] of Object.entries(loadKeybindingOverrides(true))) {
    if (override.shortcut)
      for (const chord of overrideChords(command, override.shortcut)) owners.set(chord, command);
  }
  return owners;
}

function validateShortcut(command: string, shortcut: string): string {
  const holdKey = acceptsHoldKey(command) ? canonicalHoldKey(shortcut) : null;
  if (holdKey) {
    const problem = holdKeyProblem(holdKey);
    if (problem) throw new Error(problem);
    return holdKey;
  }
  const canonical = canonicalShortcut(shortcut);
  if (!canonical) throw new Error(t("That combination is not a valid shortcut"));
  requireGlobal(command, isGlobalShortcut(canonical));
  if (command === ACTIVATE_RANGE_COMMAND && !/Digit[1-8]$/.test(canonical)) {
    throw new Error(
      t("{p0} needs a number key from 1 to 8", { p0: keybindingActionLabel(command) }),
    );
  }
  return canonical;
}

/** Shared by both save paths so no chord can be claimed twice. */
export function validateKeybindingShortcut(command: string, shortcut: string): string {
  const canonical = validateShortcut(command, shortcut);
  const owners = shortcutOwners();
  for (const chord of overrideChords(command, canonical)) {
    const owner = owners.get(chord);
    if (owner && owner !== command) {
      throw new Error(t("Already used by {p0}", { p0: keybindingActionLabel(owner) }));
    }
  }
  return canonical;
}

/** Commands that use the saved hold key's modifiers with another key. */
export function keybindingsSharingHoldKey(command: string): string[] {
  const shortcut = readKeybindingIndex().overrides[command]?.shortcut;
  return acceptsHoldKey(command) && shortcut
    ? commandsSharingHoldKey(shortcut, shortcutOwners())
    : [];
}

/** The shortcut a command uses now, in stored form; null when it is off or unset. */
export function storedKeybinding(command: string): string | null {
  const override = readKeybindingIndex().overrides[command];
  if (override?.disabled) return null;
  return override?.shortcut ?? defaultShortcutsFor(command)[0] ?? null;
}

function storedShortcutLabel(shortcut: string): string {
  return holdKeyLabel(shortcut) ?? quickComposerShortcutLabel(shortcut);
}

type KeybindingIndex = {
  readonly overrides: Readonly<KeybindingOverrides>;
  readonly byChord: ReadonlyMap<string, string>;
  readonly chordsByCommand: ReadonlyMap<string, ReadonlySet<string>>;
};

const EMPTY_KEYBINDING_INDEX: KeybindingIndex = {
  overrides: {},
  byChord: new Map(),
  chordsByCommand: new Map(),
};

let cacheStorage: Storage | null = null;
let cacheRaw: string | null = null;
let cacheIndex: KeybindingIndex = EMPTY_KEYBINDING_INDEX;

function buildKeybindingIndex(overrides: KeybindingOverrides): KeybindingIndex {
  const byChord = new Map<string, string>();
  const chordsByCommand = new Map<string, Set<string>>();
  for (const [command, override] of Object.entries(overrides)) {
    if (!override.shortcut) continue;
    const chords = overrideChords(command, override.shortcut);
    chordsByCommand.set(command, new Set(chords));
    for (const chord of chords) {
      if (!byChord.has(chord)) byChord.set(chord, command);
    }
  }
  return { overrides, byChord, chordsByCommand };
}

function readKeybindingIndex(strict = false): KeybindingIndex {
  try {
    const storage = localStorage;
    const raw = storage.getItem(KEYBINDING_OVERRIDES_KEY);
    if (cacheStorage === storage && cacheRaw === raw) return cacheIndex;
    const next = buildKeybindingIndex(parseKeybindingOverrides(raw));
    cacheStorage = storage;
    cacheRaw = raw;
    cacheIndex = next;
    return next;
  } catch (error) {
    if (strict) throw error;
    return EMPTY_KEYBINDING_INDEX;
  }
}

function parseKeybindingOverrides(raw: string | null): KeybindingOverrides {
  const value = JSON.parse(raw ?? "{}");
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Could not read shortcuts");
  const next: KeybindingOverrides = {};
  for (const [command, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!VALID_COMMANDS.has(command) || !entry || typeof entry !== "object") continue;
    const override = entry as { disabled?: unknown; shortcut?: unknown };
    const disabled = override.disabled === true;
    const shortcut =
      typeof override.shortcut === "string"
        ? (canonicalShortcut(override.shortcut) ??
          (acceptsHoldKey(command) ? canonicalHoldKey(override.shortcut) : null) ??
          undefined)
        : undefined;
    if (shortcut) next[command] = { shortcut };
    else if (disabled) next[command] = { disabled: true };
  }
  return next;
}

/** Cached per raw value. Strict reads prevent mutations from replacing unreadable data. Returns a fresh object. */
export function loadKeybindingOverrides(strict = false): KeybindingOverrides {
  return { ...readKeybindingIndex(strict).overrides };
}

export function prepareKeybindingOverride(
  command: string,
  override: KeybindingOverride,
): KeybindingOverrides {
  const next = loadKeybindingOverrides(true);
  if (override.disabled) next[command] = { disabled: true };
  else if (override.shortcut) {
    const shortcut = validateKeybindingShortcut(command, override.shortcut);
    next[command] = { shortcut };
  } else delete next[command];
  return next;
}

export function saveKeybindingOverride(
  command: string,
  override: KeybindingOverride,
): KeybindingOverrides {
  const next = prepareKeybindingOverride(command, override);
  try {
    if (Object.keys(next).length) {
      localStorage.setItem(KEYBINDING_OVERRIDES_KEY, JSON.stringify(next));
    } else {
      localStorage.removeItem(KEYBINDING_OVERRIDES_KEY);
    }
  } catch {
    throw new Error(t("Could not save shortcut."));
  }
  activeKeybindingDispatch = null;
  keybindingDispatchGeneration += 1;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(KEYBINDINGS_CHANGE_EVENT));
  }
  return next;
}

export type ShortcutEvent = Pick<KeyboardEvent, "code"> &
  Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey"> &
  Partial<Pick<KeyboardEvent, "isComposing" | "keyCode">> & {
    readonly nativeEvent?: ShortcutEvent;
  };

export type KeybindingSnapshot = {
  readonly overrides: Readonly<KeybindingOverrides>;
  readonly customCommand: string | null;
};

type ActiveKeybindingDispatch = {
  event: object;
  index: KeybindingIndex;
  eventChord: string | null;
  customCommand: string | null;
};

let activeKeybindingDispatch: ActiveKeybindingDispatch | null = null;
let keybindingDispatchGeneration = 0;
const keybindingDispatches = new WeakMap<
  object,
  { generation: number; dispatch: ActiveKeybindingDispatch }
>();

function eventDispatchKey(event: ShortcutEvent): object {
  return event.nativeEvent ?? event;
}

function eventHasChordModifier(event: ShortcutEvent): boolean {
  return event.metaKey || event.ctrlKey || event.altKey;
}

function eventShortcutChord(event: ShortcutEvent): string | null {
  if (isImeComposition(event) || !eventHasChordModifier(event)) return null;
  // Copy the fields: real keyboard events expose modifiers as prototype
  // accessors, so spreading the event would silently drop all of them.
  return shortcutFromKeyEvent({
    code: event.code,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    shiftKey: event.shiftKey,
  });
}

function resolveKeybindingDispatch(event: ShortcutEvent): ActiveKeybindingDispatch {
  const key = eventDispatchKey(event);
  if (activeKeybindingDispatch && activeKeybindingDispatch.event === key) {
    return activeKeybindingDispatch;
  }
  const cached = keybindingDispatches.get(key);
  if (cached && cached.generation === keybindingDispatchGeneration) {
    return cached.dispatch;
  }
  const index = readKeybindingIndex();
  const eventChord = index.byChord.size > 0 ? eventShortcutChord(event) : null;
  const customCommand = eventChord ? (index.byChord.get(eventChord) ?? null) : null;
  const dispatch: ActiveKeybindingDispatch = { event: key, index, eventChord, customCommand };
  keybindingDispatches.set(key, { generation: keybindingDispatchGeneration, dispatch });
  return dispatch;
}

/**
 * Shares one keybinding storage read and custom chord lookup across every
 * shortcut check run during a single synchronous keyboard event dispatch.
 */
export function withKeybindingSnapshot<T>(
  event: ShortcutEvent,
  fn: (snapshot: KeybindingSnapshot) => T,
): T {
  const key = eventDispatchKey(event);
  if (activeKeybindingDispatch && activeKeybindingDispatch.event === key) {
    return fn({
      overrides: activeKeybindingDispatch.index.overrides,
      customCommand: activeKeybindingDispatch.customCommand,
    });
  }
  const previous = activeKeybindingDispatch;
  const next = resolveKeybindingDispatch(event);
  activeKeybindingDispatch = next;
  try {
    return fn({ overrides: next.index.overrides, customCommand: next.customCommand });
  } finally {
    if (activeKeybindingDispatch === next) activeKeybindingDispatch = previous;
  }
}

export function shortcutMatches(shortcut: string, event: ShortcutEvent): boolean {
  return eventShortcutChord(event) === shortcut;
}

export function matchCustomKeybinding(event: ShortcutEvent): string | null {
  if (isImeComposition(event) || !eventHasChordModifier(event)) return null;
  return resolveKeybindingDispatch(event).customCommand;
}

export function keybindingPressed(
  command: string,
  event: ShortcutEvent,
  defaultMatch: boolean,
): boolean {
  if (isImeComposition(event)) return false;
  // Custom shortcuts always require Command, Control or Option, so an unmodified
  // non-default press can never match an override and needs no storage lookup.
  if (!defaultMatch && !eventHasChordModifier(event)) return false;
  const dispatch = resolveKeybindingDispatch(event);
  const override = dispatch.index.overrides[command];
  if (override?.disabled) return false;
  if (override?.shortcut) {
    return (
      dispatch.eventChord !== null &&
      (dispatch.index.chordsByCommand.get(command)?.has(dispatch.eventChord) ?? false)
    );
  }
  return defaultMatch;
}

export function keybindingShortcutLabel(command: string, fallback: string): string | null {
  const override = readKeybindingIndex().overrides[command];
  if (override?.disabled) return null;
  return override?.shortcut ? overrideLabel(command, override.shortcut) : fallback;
}

export function keybindingShortcutTokens(command: string, fallback: string): string | null {
  const override = readKeybindingIndex().overrides[command];
  if (override?.disabled) return null;
  return override?.shortcut ? shortcutTokens(override.shortcut) : fallback;
}

export function subscribeKeybindings(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEYBINDING_OVERRIDES_KEY || event.key === null) onStoreChange();
  };
  window.addEventListener(KEYBINDINGS_CHANGE_EVENT, onStoreChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(KEYBINDINGS_CHANGE_EVENT, onStoreChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function isCompanionShortcut(command: string) {
  return command.startsWith("Voice: ") && command !== "Voice: Dictate";
}

export function currentKeybindings(): KeybindingRow[] {
  const overrides = loadKeybindingOverrides();
  return KEYBINDINGS.map((row) => {
    if (row.command === "App: Quick Composer") {
      return {
        ...row,
        keys: loadQuickComposerEnabled()
          ? quickComposerShortcutLabel(loadQuickComposerShortcut())
          : "Disabled",
      };
    }
    const override = overrides[row.command];
    return {
      ...row,
      keys: override?.disabled
        ? "Disabled"
        : override?.shortcut
          ? overrideLabel(row.command, override.shortcut)
          : row.command === "Terminal: Toggle Dock"
            ? `${row.keys} / Ctrl+"`
            : row.keys,
    };
  });
}

export function filterKeybindings(rows: KeybindingRow[], query: string): KeybindingRow[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter(
    (row) =>
      row.command.toLowerCase().includes(needle) ||
      keybindingCommandLabel(row.command).toLowerCase().includes(needle) ||
      row.keys.toLowerCase().includes(needle) ||
      row.when.toLowerCase().includes(needle) ||
      keybindingWhenLabel(row.when).toLowerCase().includes(needle),
  );
}

const INLINE_BLAME_KEY = "bycoda.inlineBlame";

export const INLINE_BLAME_DEFAULT = false;

/** Fired on `window` when the editor's inline blame gutter is switched. */
export const INLINE_BLAME_CHANGE_EVENT = "bycoda:inline-blame-change";

/** Whether editors show the per-line blame gutter. */
const inlineBlameSetting = storedFlag(
  INLINE_BLAME_KEY,
  INLINE_BLAME_DEFAULT,
  INLINE_BLAME_CHANGE_EVENT,
  false,
);

export function loadInlineBlame(): boolean {
  return inlineBlameSetting.load() ?? INLINE_BLAME_DEFAULT;
}

export function saveInlineBlame(value: boolean) {
  inlineBlameSetting.save(value);
}

export const subscribeInlineBlame = inlineBlameSetting.subscribe;

export const AUTO_CONTINUE_INTERRUPTED_DEFAULT = true;

/**
 * Whether a turn that was cut off when Bycoda quit is continued on its own at
 * the next launch. Off leaves an "Interrupted - Continue" action on the chat.
 */
export function loadAutoContinueInterrupted(): boolean {
  return loadAgentDefault("autoContinueInterrupted");
}

export function saveAutoContinueInterrupted(value: boolean) {
  return saveAgentDefault("autoContinueInterrupted", value);
}

export const subscribeAutoContinueInterrupted = subscribeAgentDefaults;
