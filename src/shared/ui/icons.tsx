/** Lucide glyphs behind bycoda's existing action and accessibility contracts. */
import { forwardRef, useId, type ReactNode } from "react";
import { textAttributes, type TextTone } from "./Text";
import {
  AlertCircle as LucideAlertCircle,
  Accessibility as LucideAccessibility,
  Apple as LucideApple,
  AppWindow as LucideAppWindow,
  Archive as LucideArchive,
  ArrowDown as LucideArrowDown,
  ArrowDownCircle as LucideArrowDownCircle,
  ArrowLeft as LucideArrowLeft,
  ArrowLeftRight as LucideArrowLeftRight,
  ArrowRight as LucideArrowRight,
  ArrowUp as LucideArrowUp,
  Quote as LucideBlockQuote,
  Bold as LucideBold,
  Bot as LucideBot,
  BookOpen as LucideBookOpen,
  Briefcase as LucideBriefcase,
  Brain as LucideBrain,
  ListChecks as LucideCheckList,
  SquareCode as LucideCodeBlock,
  Heading as LucideHeading,
  Italic as LucideItalic,
  Link as LucideLink,
  Link2 as LucideLink2,
  ListOrdered as LucideListNumbered,
  Lightbulb as LucideAiIdea,
  Moon as LucideMoon,
  Sun as LucideSun,
  Underline as LucideUnderline,
  CaseSensitive as LucideCaseSensitive,
  MessageSquareText as LucideChatting,
  Check as LucideCheck,
  CheckCheck as LucideCheckCheck,
  CheckCircle as LucideCheckCircle,
  ChevronDown as LucideChevronDown,
  ChevronLeft as LucideChevronLeft,
  ChevronRight as LucideChevronRight,
  CornerDownRight as LucideCornerDownRight,
  ChevronUp as LucideChevronUp,
  ChevronsDownUp as LucideChevronsDownUp,
  ChevronsUpDown as LucideChevronsUpDown,
  CircleAlert as LucideCircleAlert,
  CircleDashed as LucideCircleDashed,
  CircleDot as LucideCircleDot,
  CircleHelp as LucideCircleHelp,
  Info as LucideInfo,
  CircleX as LucideCircleX,
  CloudUpload as LucideCloudUpload,
  Calendar as LucideCalendar,
  CalendarDays as LucideCalendarDays,
  ImageOff as LucideImageOff,
  TriangleAlert as LucideTriangleAlert,
  Clock as LucideClock,
  Copy as LucideCopy,
  MousePointer2 as LucideCursorMagicSelection,
  LayoutDashboard as LucideDashboardSquare,
  ExternalLink as LucideExternalLink,
  File as LucideFile,
  FileDiff as LucideFileDiff,
  FilePlus as LucideFilePlus,
  FilePlusCorner as LucideFilePlusCorner,
  FileCode as LucideFileScript,
  FoldVertical as LucideFoldVertical,
  Folder as LucideFolder,
  FolderGit2 as LucideFolderGit2,
  FolderOpen as LucideFolderOpen,
  Eye as LucideEye,
  EyeOff as LucideEyeOff,
  FolderPlus as LucideFolderPlus,
  FolderTree as LucideFolderTree,
  Gauge as LucideGauge,
  ChartNoAxesCombined as LucideChartBreakoutSquare,
  GitBranch as LucideGitBranch,
  GitCommitVertical as LucideGitCommitVertical,
  GitCompare as LucideGitCompare,
  GitGraph as LucideGitGraph,
  GitMerge as LucideGitMerge,
  GitPullRequest as LucideGitPullRequest,
  GitPullRequestClosed as LucideGitPullRequestClosed,
  GitPullRequestDraft as LucideGitPullRequestDraft,
  GripVertical as LucideGripVertical,
  Globe as LucideGlobe,
  Globe as LucideInternet,
  ImagePlus as LucideImagePlus,
  Home as LucideHome,
  Inbox as LucideInbox,
  Bell as LucideBell,
  BellOff as LucideBellOff,
  Keyboard as LucideKeyboard,
  List as LucideListBullet,
  SquareKanban as LucideSquareKanban,
  LayoutGrid as LucideLayoutGrid,
  ListEnd as LucideListEnd,
  ListFilter as LucideListFilter,
  ListTree as LucideListTree,
  Loader as LucideLoader,
  KeyRound as LucideKeyRound,
  Lock as LucideLock,
  LockOpen as LucideLockOpen,
  Maximize2 as LucideMaximize2,
  Menu as LucideMenu,
  Minimize2 as LucideMinimize2,
  MessagesSquare as LucideMessageMultiple,
  MessageSquare as LucideMessageSquare,
  Mic as LucideMic,
  MicOff as LucideMicOff,
  Laptop as LucideLaptop,
  AudioLines as LucideAudioLines,
  Languages as LucideLanguages,
  VolumeX as LucideVolumeX,
  Volume2 as LucideVolume2,
  MessageSquarePlus as LucideMessageSquarePlus,
  Minus as LucideMinus,
  Strikethrough as LucideStrikethrough,
  Table as LucideTable,
  MoreHorizontal as LucideMoreHorizontal,
  Palette as LucidePalette,
  Pause as LucidePause,
  PanelBottom as LucidePanelBottom,
  PanelBottomClose as LucidePanelBottomClose,
  PanelLeft as LucidePanelLeft,
  PanelLeftClose as LucidePanelLeftClose,
  PanelRight as LucidePanelRight,
  PanelRightClose as LucidePanelRightClose,
  PanelTop as LucidePanelTop,
  PanelTopClose as LucidePanelTopClose,
  PenLine as LucidePenLine,
  Pencil as LucidePencil,
  Pin as LucidePin,
  PinOff as LucidePinOff,
  Play as LucidePlay,
  Pipette as LucidePipette,
  Plus as LucidePlus,
  RefreshCw as LucideRefreshCw,
  Regex as LucideRegex,
  Replace as LucideReplace,
  Rocket as LucideRocket,
  Footprints as LucideFootprints,
  RotateCcw as LucideRotateCcw,
  Save as LucideSave,
  Search as LucideSearch,
  Settings as LucideSettings,
  UserRound as LucideUserRound,
  Share as LucideShare,
  Shield as LucideShield,
  ShieldCheck as LucideShieldCheck,
  ShieldOff as LucideShieldOff,
  SlidersHorizontal as LucideSlidersHorizontal,
  Smartphone as LucideSmartphone,
  MonitorSmartphone as LucideMonitorSmartphone,
  Dices as LucideDices,
  Sparkles as LucideSparkles,
  Hand as LucideHand,
  PhoneOff as LucidePhoneOff,
  Square as LucideSquare,
  Columns2 as LucideSplitSquare,
  SquarePlus as LucideSquarePlus,
  Star as LucideStar,
  StickyNote as LucideStickyNote,
  Terminal as LucideTerminal,
  Server as LucideServer,
  Trash2 as LucideTrash2,
  Undo2 as LucideUndo2,
  UnfoldVertical as LucideUnfoldVertical,
  Ungroup as LucideUngroup,
  WandSparkles as LucideWandSparkles,
  WholeWord as LucideWholeWord,
  WrapText as LucideWrapText,
  Crosshair as LucideCrosshair,
  Download as LucideDownload,
  Wrench as LucideWrench,
  FlaskConical as LucideFlaskConical,
  X as LucideX,
  Zap as LucideZap,
  Turtle as LucideTurtle,
  UsersRound as LucideUsersRound,
  type LucideIcon,
  type LucideProps,
} from "lucide-react";

/**
 * Shared glyph props, including Text ink roles without an extra wrapper.
 * @group icons
 * @use Apply `tone` to a glyph that needs a shared ink; omit it to inherit.
 * @avoid Feature-specific ink with no matching Text tone.
 * @example <Check className="icon-sm" tone="success" />
 */
export type IconProps = LucideProps & {
  title?: string;
  /** Shared text ink role; unset preserves the inherited icon colour. */
  tone?: TextTone;
};
export type IconComponent = ReturnType<typeof wrap>;

/**
 * Defaults are a contract, not an accident. `size = 24` is the lucide grid: Button, SearchableSelect and other CSS size icons through
 * `svg[viewBox="0 0 24 24"]` or `.icon > svg` rules, and a bare icon with no size, class or CSS keeps its natural size.
 * `strokeWidth = 1.5` mirrors the `--ui-icon-stroke` theme token. It stays a presentation attribute on purpose: an inline
 * `style="stroke-width: var(--ui-icon-stroke)"` would outrank every stylesheet override, and attributes cannot hold `var()`.
 * Pass `size`/`strokeWidth` (or style the glyph from CSS) to change either; the icon scale tokens are `--ui-icon-xs..lg`.
 */
function wrap(Icon: LucideIcon, name: string) {
  const Component = forwardRef<SVGSVGElement, IconProps>(function BycodaIcon(
    { size = 24, strokeWidth = 1.5, title, tone, className, children, ...props },
    ref,
  ) {
    const id = useId();
    const labeled = Boolean(title || props["aria-label"] || props["aria-labelledby"]);
    return (
      <Icon
        ref={ref}
        size={size}
        strokeWidth={strokeWidth}
        role={labeled ? "img" : undefined}
        aria-hidden={labeled ? undefined : true}
        aria-labelledby={title && !props["aria-label"] ? id : undefined}
        {...props}
        {...(tone ? textAttributes({ tone }, className) : { className })}
      >
        {title ? <title id={id}>{title}</title> : null}
        {children}
      </Icon>
    );
  });
  Component.displayName = name;
  return Component;
}

/**
 * Bycoda-drawn glyphs follow the same contract as the lucide wrapper above: a forwarded SVG ref, `size`
 * (default 24, overridden by `className` such as `icon-sm`), `strokeWidth`, `color`, native SVG props, and the
 * `title`/aria labelling rules. The `viewBox="0 0 24 24" fill="none" stroke="currentColor"` frame matches lucide so
 * the shared Button icon sizing selectors apply to these glyphs too.
 */
function custom(name: string, glyph: ReactNode) {
  const Component = forwardRef<SVGSVGElement, IconProps>(function BycodaCustomIcon(
    {
      size = 24,
      strokeWidth = 1.5,
      absoluteStrokeWidth,
      color = "currentColor",
      title,
      tone,
      className,
      children,
      ...props
    },
    ref,
  ) {
    const id = useId();
    const labeled = Boolean(title || props["aria-label"] || props["aria-labelledby"]);
    void absoluteStrokeWidth;
    return (
      <svg
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        role={labeled ? "img" : undefined}
        aria-hidden={labeled ? undefined : true}
        aria-labelledby={title && !props["aria-label"] ? id : undefined}
        {...props}
        {...(tone ? textAttributes({ tone }, className) : { className })}
      >
        {title ? <title id={id}>{title}</title> : null}
        {glyph}
        {children}
      </svg>
    );
  });
  Component.displayName = name;
  return Component;
}

/** Three usage bars; the settings and workspace navigation use it for Usage. */
export const UsageIcon = custom("UsageIcon", <path d="M5 20V12M12 20V4M19 20V8" />);
/** Android robot head; the Devices panel marks Android phones and emulators with it. */
export const AndroidIcon = custom(
  "AndroidIcon",
  <path d="M4 18a8 8 0 0 1 16 0v1H4zM7 5.5l2 3.6M17 5.5l-2 3.6M9 14.5h.01M15 14.5h.01" />,
);

/** A slash tile, echoing the `/name` a skill is invoked with; marks one agent skill. */
export const SkillIcon = custom(
  "SkillIcon",
  <>
    <rect x="3" y="3" width="18" height="18" rx="3" />
    <path d="m14.5 8-5 8" />
  </>,
);
/** The skill tile stacked over a second card; marks a named bundle of skills. */
export const SkillGroupIcon = custom(
  "SkillGroupIcon",
  <>
    <rect x="3" y="3" width="14" height="14" rx="2.5" />
    <path d="m12 7-4 6M21 7v12a2 2 0 0 1-2 2H7" />
  </>,
);

/** Marks files edited during a turn. */
export const ChatEdit = custom(
  "ChatEdit",
  <path d="M12.5 4H7a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-5.5M13.5 10.5 20 4" />,
);

/** Marks a search, read, or project exploration step. */
export const ChatExplore = custom(
  "ChatExplore",
  <path d="M15 8a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0ZM14 11l3 3M5 17.5h14M7 21h7" />,
);

/** Marks shell commands run during a turn. */
export const ChatRun = custom(
  "ChatRun",
  <path d="M6 4.5h12a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-9a3 3 0 0 1 3-3ZM3 9h18m-14 3 2.5 2.5L7 17m6-.5h4" />,
);

/** Marks work delegated to a subagent. */
export const ChatAgent = custom(
  "ChatAgent",
  <path d="M3 12h3c4 0 3-5 8-5m-8 5c4 0 3 5 8 5M16 4h3a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm0 10h3a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2Z" />,
);

/** Marks a message written by another agent session. */
export const AgentMessage = custom(
  "AgentMessage",
  <>
    <path d="M7 4h10a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4h-7l-5 3v-3.5A4 4 0 0 1 3 14V8a4 4 0 0 1 4-4Z" />
    <path d="M12 7c.5 2.5 1.5 3.5 4 4-2.5.5-3.5 1.5-4 4-.5-2.5-1.5-3.5-4-4 2.5-.5 3.5-1.5 4-4Z" />
  </>,
);

/** Marks the voice-assistant room and fallback assistant launcher with a theme-matched acoustic waveform and spark. */
export const VoiceRoom = custom(
  "VoiceRoom",
  <>
    <path d="M4 10.5v3" />
    <path d="M8 7v10" />
    <path d="M12 4.5v15" />
    <path d="M16 8.5v7" />
    <path d="M20 11v2" />
    <path d="M19.5 3.5v3M18 5h3" />
  </>,
);

/** A closed toolbox; marks a tool call without a dedicated activity glyph. */
export const ChatTool = custom(
  "ChatTool",
  <path d="M6.5 8h11a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3v-6a3 3 0 0 1 3-3ZM8.5 8V6.5A2.5 2.5 0 0 1 11 4h2a2.5 2.5 0 0 1 2.5 2.5V8M3.5 13h6.5m4 0h6.5M10 12h4v3.5h-4Z" />,
);

/** Marks a narrated step in the activity list. */
export const ChatNote = custom("ChatNote", <path d="M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z" />);

/** Marks a queued call that has yet to start. */
export const ChatPending = custom(
  "ChatPending",
  <path d="M4 10a8.25 8.25 0 0 1 6-6m4 0a8.25 8.25 0 0 1 6 6m0 4a8.25 8.25 0 0 1-6 6m-4 0a8.25 8.25 0 0 1-6-6" />,
);

/** Marks a failed or rejected call. */
export const ChatFailed = custom(
  "ChatFailed",
  <path d="M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0ZM9.5 9.5l5 5m0-5-5 5" />,
);

/** Marks the fold containing the turn’s collected work. */
export const ChatWork = custom(
  "ChatWork",
  <path d="M4.5 7.5 11 4.25a2.24 2.24 0 0 1 2 0l6.5 3.25a1.12 1.12 0 0 1 0 2L13 12.75a2.24 2.24 0 0 1-2 0L4.5 9.5a1.12 1.12 0 0 1 0-2ZM4 13l7 3.5a2.24 2.24 0 0 0 2 0l7-3.5M4 17l7 3.5a2.24 2.24 0 0 0 2 0l7-3.5" />,
);

/** Copies a chat message. */
export const ChatCopy = custom(
  "ChatCopy",
  <>
    <rect x="8" y="8" width="14" height="14" rx="2" />
    <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
  </>,
);

/** Confirms that a chat message was copied. */
export const ChatCopied = custom(
  "ChatCopied",
  <>
    <rect x="8" y="8" width="14" height="14" rx="2" />
    <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    <path d="m11.5 15 2.25 2.25 4.75-4.75" />
  </>,
);

/** Retries a chat turn. */
export const ChatRetry = custom(
  "ChatRetry",
  <path d="M4.5 8.5a8.5 8.5 0 1 1 1.25 9m-1.25-14v5h5" />,
);

/** Edits the user’s chat message. */
export const ChatEditMessage = custom(
  "ChatEditMessage",
  <path d="M12 4H6a3 3 0 0 0-3 3v7a3 3 0 0 0 2 2.83V21l5-4h8a3 3 0 0 0 3-3v-2.5M13.5 10.5 21 3" />,
);

export const AlertCircle = wrap(LucideAlertCircle, "AlertCircle");
export const AppWindow = wrap(LucideAppWindow, "AppWindow");
export const Archive = wrap(LucideArchive, "Archive");
export const ArrowDownCircle = wrap(LucideArrowDownCircle, "ArrowDownCircle");
export const ArrowDown = wrap(LucideArrowDown, "ArrowDown");
export const ArrowLeft = wrap(LucideArrowLeft, "ArrowLeft");
export const ArrowLeftRight = wrap(LucideArrowLeftRight, "ArrowLeftRight");
export const ArrowRight = wrap(LucideArrowRight, "ArrowRight");
export const ArrowUp = wrap(LucideArrowUp, "ArrowUp");
export const Home = wrap(LucideHome, "Home");
export const BlockQuote = wrap(LucideBlockQuote, "BlockQuote");
export const Bold = wrap(LucideBold, "Bold");
export const Bot = wrap(LucideBot, "Bot");
export const Brain = wrap(LucideBrain, "Brain");
export const CheckList = wrap(LucideCheckList, "CheckList");
export const CodeBlock = wrap(LucideCodeBlock, "CodeBlock");
export const Heading = wrap(LucideHeading, "Heading");
export const Italic = wrap(LucideItalic, "Italic");
export const Link = wrap(LucideLink, "Link");
export const Link2 = wrap(LucideLink2, "Link2");
export const ListNumbered = wrap(LucideListNumbered, "ListNumbered");
export const AiIdea = wrap(LucideAiIdea, "AiIdea");
export const CaseSensitive = wrap(LucideCaseSensitive, "CaseSensitive");
export const Chatting = wrap(LucideChatting, "Chatting");
export const StandaloneChat = custom(
  "StandaloneChat",
  <>
    <path d="M6 4.5h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H9.5L4 21v-4.3a3 3 0 0 1-1-2.2v-7a3 3 0 0 1 3-3Z" />
    <circle cx="9" cy="11" r="1" fill="currentColor" stroke="none" />
    <circle cx="15" cy="11" r="1" fill="currentColor" stroke="none" />
  </>,
);
export const Check = wrap(LucideCheck, "Check");
export const CheckCheck = wrap(LucideCheckCheck, "CheckCheck");
export const CheckCircle = wrap(LucideCheckCircle, "CheckCircle");
export const ChevronDown = wrap(LucideChevronDown, "ChevronDown");
export const ChevronLeft = wrap(LucideChevronLeft, "ChevronLeft");
export const ChevronRight = wrap(LucideChevronRight, "ChevronRight");
export const CornerDownRight = wrap(LucideCornerDownRight, "CornerDownRight");
export const ChevronUp = wrap(LucideChevronUp, "ChevronUp");
export const ChevronsDownUp = wrap(LucideChevronsDownUp, "ChevronsDownUp");
export const ChevronsUpDown = wrap(LucideChevronsUpDown, "ChevronsUpDown");
export const CircleAlert = wrap(LucideCircleAlert, "CircleAlert");
export const CircleDashed = wrap(LucideCircleDashed, "CircleDashed");
export const CircleDot = wrap(LucideCircleDot, "CircleDot");
export const CircleHelp = wrap(LucideCircleHelp, "CircleHelp");
export const Info = wrap(LucideInfo, "Info");
export const CircleX = wrap(LucideCircleX, "CircleX");
export const CloudUpload = wrap(LucideCloudUpload, "CloudUpload");
export const Calendar = wrap(LucideCalendar, "Calendar");
export const CalendarDays = wrap(LucideCalendarDays, "CalendarDays");
export const ImageOff = wrap(LucideImageOff, "ImageOff");
export const TriangleAlert = wrap(LucideTriangleAlert, "TriangleAlert");
export const Clock = wrap(LucideClock, "Clock");
export const Copy = wrap(LucideCopy, "Copy");
export const CursorMagicSelection = wrap(LucideCursorMagicSelection, "CursorMagicSelection");
export const DashboardSquare = wrap(LucideDashboardSquare, "DashboardSquare");
export const ExternalLink = wrap(LucideExternalLink, "ExternalLink");
export const File = wrap(LucideFile, "File");
export const FileDiff = wrap(LucideFileDiff, "FileDiff");
export const FilePlus = wrap(LucideFilePlus, "FilePlus");
export const FilePlusCorner = wrap(LucideFilePlusCorner, "FilePlusCorner");
export const FileScript = wrap(LucideFileScript, "FileScript");
export const FoldVertical = wrap(LucideFoldVertical, "FoldVertical");
export const Folder = wrap(LucideFolder, "Folder");
export const FolderGit2 = wrap(LucideFolderGit2, "FolderGit2");
export const FolderOpen = wrap(LucideFolderOpen, "FolderOpen");
export const Eye = wrap(LucideEye, "Eye");
export const EyeOff = wrap(LucideEyeOff, "EyeOff");
export const FolderPlus = wrap(LucideFolderPlus, "FolderPlus");
export const FolderTree = wrap(LucideFolderTree, "FolderTree");
export const Gauge = wrap(LucideGauge, "Gauge");
export const ChartBreakoutSquare = wrap(LucideChartBreakoutSquare, "ChartBreakoutSquare");
export const GitBranch = wrap(LucideGitBranch, "GitBranch");
export const GitCommitVertical = wrap(LucideGitCommitVertical, "GitCommitVertical");
export const GitCompare = wrap(LucideGitCompare, "GitCompare");
export const GitGraph = wrap(LucideGitGraph, "GitGraph");
export const GitMerge = wrap(LucideGitMerge, "GitMerge");
export const GitPullRequest = wrap(LucideGitPullRequest, "GitPullRequest");
export const GitPullRequestClosed = wrap(LucideGitPullRequestClosed, "GitPullRequestClosed");
export const GitPullRequestDraft = wrap(LucideGitPullRequestDraft, "GitPullRequestDraft");
export const GripVertical = wrap(LucideGripVertical, "GripVertical");
export const Globe = wrap(LucideGlobe, "Globe");
export const Internet = wrap(LucideInternet, "Internet");
export const ImagePlus = wrap(LucideImagePlus, "ImagePlus");
export const Inbox = wrap(LucideInbox, "Inbox");
export const Bell = wrap(LucideBell, "Bell");
export const BellOff = wrap(LucideBellOff, "BellOff");
export const Keyboard = wrap(LucideKeyboard, "Keyboard");
export const ListBullet = wrap(LucideListBullet, "ListBullet");
export const SquareKanban = wrap(LucideSquareKanban, "SquareKanban");
export const LayoutGrid = wrap(LucideLayoutGrid, "LayoutGrid");
export const ListEnd = wrap(LucideListEnd, "ListEnd");
export const ListFilter = wrap(LucideListFilter, "ListFilter");
export const ListTree = wrap(LucideListTree, "ListTree");
/**
 * @deprecated Pending state uses `Spinner` (`./Spinner`): token sizes, `currentColor` and a
 * reduced-motion fallback. A spinning icon with `animate-spin` ignores reduced motion.
 */
export const Loader = wrap(LucideLoader, "Loader");
/**
 * @deprecated Pending state uses `Spinner` (`./Spinner`), or `LoadingText` for a status line.
 */
export const KeyRound = wrap(LucideKeyRound, "KeyRound");
export const Lock = wrap(LucideLock, "Lock");
export const LockOpen = wrap(LucideLockOpen, "LockOpen");
export const Maximize2 = wrap(LucideMaximize2, "Maximize2");
export const Menu = wrap(LucideMenu, "Menu");
export const Minimize2 = wrap(LucideMinimize2, "Minimize2");
export const MessageMultiple = wrap(LucideMessageMultiple, "MessageMultiple");
export const MessageSquare = wrap(LucideMessageSquare, "MessageSquare");
export const Mic = wrap(LucideMic, "Mic");
export const MicOff = wrap(LucideMicOff, "MicOff");
export const Laptop = wrap(LucideLaptop, "Laptop");
export const AudioLines = wrap(LucideAudioLines, "AudioLines");
export const Languages = wrap(LucideLanguages, "Languages");
export const Volume2 = wrap(LucideVolume2, "Volume2");
export const VolumeX = wrap(LucideVolumeX, "VolumeX");
export const MessageSquarePlus = wrap(LucideMessageSquarePlus, "MessageSquarePlus");
export const NewSession = custom(
  "NewSession",
  <path d="M18 14v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5l3 3h.5M18.5 3.5v7M15 7h7" />,
);
export const Minus = wrap(LucideMinus, "Minus");
export const Strikethrough = wrap(LucideStrikethrough, "Strikethrough");
export const Table = wrap(LucideTable, "Table");
export const MoreHorizontal = wrap(LucideMoreHorizontal, "MoreHorizontal");
export const Palette = wrap(LucidePalette, "Palette");
export const Pause = wrap(LucidePause, "Pause");
export const PanelBottom = wrap(LucidePanelBottom, "PanelBottom");
export const PanelLeft = wrap(LucidePanelLeft, "PanelLeft");

const sidebarFrame = <rect x="3" y="3" width="18" height="18" rx="2" />;
const sidebarRailDivider = <path d="M8 3v18" />;

/** The compact project rail with the session panel closed. */
export const SidebarRail = custom(
  "SidebarRail",
  <>
    {sidebarFrame}
    {sidebarRailDivider}
  </>,
);

/** The compact project rail beside an open session panel. */
export const SidebarRailPanel = custom(
  "SidebarRailPanel",
  <>
    {sidebarFrame}
    {sidebarRailDivider}
    <rect x="8" y="3" width="4" height="18" fill="currentColor" stroke="none" />
  </>,
);

/** The expanded sidebar. */
export const SidebarFull = custom(
  "SidebarFull",
  <>
    {sidebarFrame}
    <path d="M14 3v18H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" fill="currentColor" stroke="none" />
  </>,
);

export const PanelRight = wrap(LucidePanelRight, "PanelRight");
export const PanelTop = wrap(LucidePanelTop, "PanelTop");
export const PanelBottomClose = wrap(LucidePanelBottomClose, "PanelBottomClose");
export const PanelLeftClose = wrap(LucidePanelLeftClose, "PanelLeftClose");
export const PanelRightClose = wrap(LucidePanelRightClose, "PanelRightClose");
export const PanelTopClose = wrap(LucidePanelTopClose, "PanelTopClose");
export const PenLine = wrap(LucidePenLine, "PenLine");
export const Pencil = wrap(LucidePencil, "Pencil");
export const Pin = wrap(LucidePin, "Pin");
export const PinOff = wrap(LucidePinOff, "PinOff");
export const Play = wrap(LucidePlay, "Play");
export const Pipette = wrap(LucidePipette, "Pipette");
export const Plus = wrap(LucidePlus, "Plus");
export const RefreshCw = wrap(LucideRefreshCw, "RefreshCw");
export const Regex = wrap(LucideRegex, "Regex");
export const Replace = wrap(LucideReplace, "Replace");
export const Rocket = wrap(LucideRocket, "Rocket");
export const Footprints = wrap(LucideFootprints, "Footprints");
export const RotateCcw = wrap(LucideRotateCcw, "RotateCcw");
export const Save = wrap(LucideSave, "Save");
export const Search = wrap(LucideSearch, "Search");
export const Settings = wrap(LucideSettings, "Settings");
export const BookOpen = wrap(LucideBookOpen, "BookOpen");
export const Briefcase = wrap(LucideBriefcase, "Briefcase");
export const UserRound = wrap(LucideUserRound, "UserRound");
export const UsersRound = wrap(LucideUsersRound, "UsersRound");
export const Share = wrap(LucideShare, "Share");
export const Shield = wrap(LucideShield, "Shield");
export const ShieldCheck = wrap(LucideShieldCheck, "ShieldCheck");
export const ShieldOff = wrap(LucideShieldOff, "ShieldOff");
export const SlidersHorizontal = wrap(LucideSlidersHorizontal, "SlidersHorizontal");
export const Smartphone = wrap(LucideSmartphone, "Smartphone");
export const MonitorSmartphone = wrap(LucideMonitorSmartphone, "MonitorSmartphone");
export const Dices = wrap(LucideDices, "Dices");
export const Sparkles = wrap(LucideSparkles, "Sparkles");
export const Square = wrap(LucideSquare, "Square");
export const Hand = wrap(LucideHand, "Hand");
export const PhoneOff = wrap(LucidePhoneOff, "PhoneOff");
export const SplitSquare = wrap(LucideSplitSquare, "SplitSquare");
export const SquarePlus = wrap(LucideSquarePlus, "SquarePlus");
export const Star = wrap(LucideStar, "Star");
export const StickyNote = wrap(LucideStickyNote, "StickyNote");
export const Terminal = wrap(LucideTerminal, "Terminal");
export const Server = wrap(LucideServer, "Server");
export const Trash2 = wrap(LucideTrash2, "Trash2");
export const Undo2 = wrap(LucideUndo2, "Undo2");
export const UnfoldVertical = wrap(LucideUnfoldVertical, "UnfoldVertical");
export const Ungroup = wrap(LucideUngroup, "Ungroup");
export const WandSparkles = wrap(LucideWandSparkles, "WandSparkles");
export const WholeWord = wrap(LucideWholeWord, "WholeWord");
export const WrapText = wrap(LucideWrapText, "WrapText");
export const Accessibility = wrap(LucideAccessibility, "Accessibility");
export const Apple = wrap(LucideApple, "Apple");
export const Crosshair = wrap(LucideCrosshair, "Crosshair");
export const Download = wrap(LucideDownload, "Download");
export const Wrench = wrap(LucideWrench, "Wrench");
export const FlaskConical = wrap(LucideFlaskConical, "FlaskConical");
export const X = wrap(LucideX, "X");
export const Zap = wrap(LucideZap, "Zap");
export const Turtle = wrap(LucideTurtle, "Turtle");
export const Sun = wrap(LucideSun, "Sun");
export const Moon = wrap(LucideMoon, "Moon");
export const Underline = wrap(LucideUnderline, "Underline");
