import { Badge } from "../../shared/ui/Badge";
import { Alert } from "../../shared/ui/Alert";
import {
  Activity,
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Bot,
  DashboardSquare,
  ExternalLink,
  Globe,
  Inbox,
  StickyNote,
  Server,
  VoiceRoom,
  Zap,
  Wrench,
  Terminal,
} from "../../shared/ui/icons";
import { useT } from "../../shared/i18n";
import { TOOL_IDS, workTool, type WorkspaceToolId } from "../model/toolWindows";
import { routeWindowDestination } from "../model/windowNavigation";
import { Button } from "../../shared/ui/Button";
import { ErrorDetails } from "../../shared/ui/ErrorDetails";
import { Tab, TabList, Tabs } from "../../shared/ui/Tabs";
import { SearchableSelect } from "../../shared/ui/SearchableSelect";
import { useSshRunbookQueue } from "../../features/connections/model/sshRunbookQueue";
import { Text } from "../../shared/ui/Text";
import "./toolNavigation.css";
import { preloadToolSurface } from "../workspace/surfaces/lazySurfaces";
import { useAssistantIdentity } from "../../features/assistant/model/assistantClient";
import { useExperimentalFeature } from "../../features/settings/public/experimentalFeatures";

// Retained panels own separate headers. Carry keyboard focus into the header
// revealed by switching tools, after the previous tablist becomes hidden.
let pendingKeyboardFocus: WorkspaceToolId | null = null;
let pendingPickerFocus = false;
function requestKeyboardFocus(tool: WorkspaceToolId, picker = false) {
  pendingKeyboardFocus = tool;
  pendingPickerFocus = picker;
  // Opening a separate window may leave the current navigation unchanged.
  window.setTimeout(() => {
    if (pendingKeyboardFocus === tool) pendingKeyboardFocus = null;
  }, 1000);
}
function clearKeyboardFocus() {
  pendingKeyboardFocus = null;
  pendingPickerFocus = false;
}

export const ToolNavigationContext = createContext<{
  history?: { canBack: boolean; canForward: boolean; onBack: () => void; onForward: () => void };
  active: WorkspaceToolId | null;
  cwd: string;
  notesEnabled: boolean;
  grouped?: boolean;
  rail?: "compact" | "expanded";
  onToggleSidebar?: () => void;
  includeServers?: boolean;
  includeAuxiliaryTools?: boolean;
  onSelect: (tool: WorkspaceToolId) => void;
} | null>(null);

/** The mounted Servers workspace owns opening its reviews dialog. */
export const OpenSshReviewsContext = createContext<(() => void) | undefined>(undefined);

export function ToolHeader({ children }: { children: ReactNode }) {
  const navigation = useContext(ToolNavigationContext);
  return navigation?.active ? <ToolNavigation /> : children;
}

const icons = {
  servers: Server,
  social: Globe,
  tasks: DashboardSquare,
  automations: Zap,
  crews: Bot,
  inbox: Inbox,
  notes: StickyNote,
  "conversation-tools": Wrench,
  terminal: Terminal,
  assistant: VoiceRoom,
};

/** Mount on first visit, retain edits and selection, suspend effects while hidden. */
export function ToolPanel({
  active,
  children,
  keepEffects = false,
}: {
  active: boolean;
  children: ReactNode;
  keepEffects?: boolean;
}) {
  const visited = useRef(false);
  // A hidden panel keeps the element it last showed: React skips an identical
  // element, so workspace renders do not re-render the hidden tool's tree.
  const shown = useRef(children);
  if (active) {
    visited.current = true;
    shown.current = children;
  }
  if (visited.current && keepEffects)
    return (
      <div
        className={active ? "ui-page-enter flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}
        inert={!active ? true : undefined}
      >
        {children}
      </div>
    );
  return visited.current ? (
    <Activity mode={active ? "visible" : "hidden"}>
      <div className="ui-page-enter flex min-h-0 min-w-0 flex-1 flex-col">{shown.current}</div>
    </Activity>
  ) : null;
}

/** Opens the tool in its own window; resolves to the failure text, or null. Never rejects. */
async function openToolWindow(
  tool: WorkspaceToolId,
  cwd: string,
  grouped: boolean,
): Promise<string | null> {
  try {
    if (await routeWindowDestination({ kind: "tool", tool, cwd, grouped })) return null;
    await invoke("open_tool_window", { tool, cwd, grouped });
    return null;
  } catch (cause) {
    return String(cause);
  }
}

export function ToolNavigation() {
  const t = useT();
  const socialExperimental = useExperimentalFeature("social");
  const assistant = useAssistantIdentity();
  const labels: Record<WorkspaceToolId, string> = {
    servers: t("Servers"),
    social: t("Social Media"),
    tasks: t("Workflows"),
    automations: t("Workflows"),
    crews: t("Workflows"),
    inbox: t("Inbox"),
    notes: t("Notes"),
    "conversation-tools": t("Conversation tools"),
    terminal: t("Terminal"),
    assistant: assistant.room,
  };
  const label = (tool: WorkspaceToolId) => labels[tool];
  const sshReviews = useSshRunbookQueue();
  const openSshReviews = useContext(OpenSshReviewsContext);
  const navigation = useContext(ToolNavigationContext);
  const [opening, setOpening] = useState(false);
  const openingRef = useRef(false);
  const [error, setError] = useState("");
  const tabRefs = useRef(new Map<WorkspaceToolId, HTMLButtonElement>());
  const pickerRef = useRef<HTMLButtonElement>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- restore DOM focus to the selected tab or picker after the destination header mounts.
  useLayoutEffect(() => {
    if (pendingKeyboardFocus && pendingKeyboardFocus === navigation?.active) {
      (pendingPickerFocus ? pickerRef.current : tabRefs.current.get(pendingKeyboardFocus))?.focus();
      clearKeyboardFocus();
    }
  }, [navigation?.active]);
  if (!navigation?.active) return null;
  // Automations and Crews are tabs inside Workflows, not top-level tools of their own.
  const shown = workTool(navigation.active);
  const ActiveIcon = icons[shown];
  const sshReviewCount = sshReviews.intents.length;
  const actionableSshReviews =
    navigation.active === "servers" && openSshReviews && sshReviewCount > 0;
  const tools: WorkspaceToolId[] =
    navigation.grouped === false
      ? [shown]
      : TOOL_IDS.filter((id) =>
          id === "terminal" || id === "automations" || id === "crews"
            ? false
            : id === "notes"
              ? navigation.notesEnabled
              : id === "social"
                ? socialExperimental
                : id === "servers"
                  ? navigation.includeServers || navigation.active === "servers"
                  : id === "conversation-tools" || id === "assistant"
                    ? navigation.includeAuxiliaryTools
                    : true,
        );
  const open = async () => {
    if (openingRef.current) return;
    const active = navigation.active!;
    const target = active === "crews" ? "tasks" : active;
    openingRef.current = true;
    setOpening(true);
    setError("");
    const failure = await openToolWindow(target, navigation.cwd, true);
    if (failure !== null) setError(failure);
    openingRef.current = false;
    setOpening(false);
  };
  return (
    <Text
      as="div"
      tone="inherit"
      leading="inherit"
      className="tool-navigation"
      data-tool-picker={(!navigation.rail && tools.length > 1) || undefined}
      data-tauri-drag-region="deep"
    >
      {navigation.rail ? (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <ActiveIcon className="icon-sm shrink-0" aria-hidden tone="muted" />
          <Text size="body" tone="inherit" truncate>
            {label(shown)}
          </Text>
        </div>
      ) : (
        <>
          {tools.length > 1 ? (
            <div className="tool-picker" data-tauri-drag-region="false">
              <SearchableSelect
                hideLabel
                label={t("Workspace tools")}
                value={shown}
                options={tools.map((tool) => ({
                  value: tool,
                  label: label(tool),
                  description:
                    tool === "servers" && sshReviews.intents.length
                      ? t("Pending SSH reviews")
                      : undefined,
                }))}
                triggerProps={{ ref: pickerRef }}
                onChange={(value) => {
                  const tool = tools.find((id) => id === value);
                  if (!tool || tool === shown) return;
                  requestKeyboardFocus(tool, true);
                  navigation.onSelect(tool);
                }}
              />
            </div>
          ) : null}
          <Tabs
            value={shown}
            panels="none"
            onValueChange={(value) => {
              const tool = tools.find((id) => id === value);
              if (!tool) return;
              requestKeyboardFocus(tool);
              navigation.onSelect(tool);
            }}
          >
            <TabList className="tool-tabs" scroll="auto" label={t("Workspace tools")}>
              {tools.map((tool) => {
                const Icon = icons[tool];
                return (
                  <Tab
                    value={tool}
                    key={tool}
                    data-tauri-drag-region="false"
                    ref={(node) => {
                      if (node) tabRefs.current.set(tool, node);
                      else tabRefs.current.delete(tool);
                    }}
                    onPointerEnter={() => preloadToolSurface(tool)}
                    onFocus={() => preloadToolSurface(tool)}
                  >
                    <Icon className="icon-sm shrink-0" aria-hidden />
                    <span>{label(tool)}</span>
                    {tool === "servers" && sshReviewCount > 0 && !actionableSshReviews ? (
                      <Badge
                        variant="count"
                        size="xs"
                        tone="warning"
                        aria-label={t("Pending SSH reviews")}
                      >
                        {sshReviewCount}
                      </Badge>
                    ) : null}
                  </Tab>
                );
              })}
            </TabList>
          </Tabs>
        </>
      )}
      <div className="tool-window-actions">
        {actionableSshReviews ? (
          <Button
            variant="ghost"
            motion="none"
            aria-label={t("Pending SSH reviews")}
            aria-haspopup="dialog"
            data-tauri-drag-region="false"
            onClick={openSshReviews}
          >
            <Badge variant="count" size="xs" tone="warning" aria-hidden>
              {sshReviewCount}
            </Badge>
          </Button>
        ) : null}
        <Button
          variant="ghost"
          motion="none"
          iconOnly
          label={t("Open in new window")}
          tooltip={t("Open all tools in one window")}
          data-tauri-drag-region="false"
          disabled={opening}
          disabledReason={t("A window is opening")}
          loading={opening}
          onClick={() => void open()}
        >
          <ExternalLink className="icon-sm" aria-hidden />
        </Button>
      </div>
      {error ? (
        <Alert tone="danger" data-tauri-drag-region="false">
          <span>{t("Could not open window")}</span>
          <ErrorDetails title={t("Could not open window")} detail={error} />
          <Button variant="ghost" motion="none" onClick={() => setError("")}>
            {t("Dismiss")}
          </Button>
        </Alert>
      ) : null}
    </Text>
  );
}
