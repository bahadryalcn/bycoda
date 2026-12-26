import { MetaLine } from "../../../../shared/ui/MetaLine";
import { useRef, useState } from "react";
import { projectDisplayNameFrom, useProjectLabels } from "../../../projects/public/projectNames";
import type { Session } from "../../../sessions/public/session";
import { formatNumber, useT } from "../../../../shared/i18n";
import { projectKey } from "../../../../shared/lib/paths";
import { Button } from "../../../../shared/ui/Button";
import { CollectionRow } from "../../../../shared/ui/CollectionRow";
import { Bot, MessageMultiple, TriangleAlert } from "../../../../shared/ui/icons";
import { Popover } from "../../../../shared/ui/Popover";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { StatusText, type StatusTextTone } from "../../../../shared/ui/StatusText";
import { Timestamp } from "../../../../shared/ui/Timestamp";
import {
  voiceLiveSessions,
  type VoiceElsewhereSession,
  type VoiceLiveState,
  type VoiceLiveSummary,
} from "./voiceLiveSessions";

type OpenSession = (sessionId: string, cwd: string) => void;

/**
 * Working sessions and active subagents inside the voice scope, as one quiet control that opens
 * their list. Renders nothing while nothing runs. Reads the sessions it is given; no polling.
 */
export function VoiceLiveAgents({
  sessions,
  visible,
  elsewhere,
  compact = false,
  onOpenSession,
}: {
  sessions: readonly Session[];
  /** Locked, private and out-of-scope projects answer false. */
  visible: (cwd: string) => boolean;
  /** Sessions running in another window or on a Host without being open here. */
  elsewhere?: readonly VoiceElsewhereSession[];
  /** The compact pill shows figures only; the accessible name keeps the words. */
  compact?: boolean;
  /** Opens a row's session; without it rows are not actionable. */
  onOpenSession?: OpenSession;
}) {
  const live = voiceLiveSessions(sessions, { visible, elsewhere });
  if (!live.sessions.length) return null;
  return <LiveAgentsControl live={live} compact={compact} onOpenSession={onOpenSession} />;
}

/** Owns the open list, so work that ends takes the list with it. */
function LiveAgentsControl({
  live,
  compact,
  onOpenSession,
}: {
  live: VoiceLiveSummary;
  compact: boolean;
  onOpenSession?: OpenSession;
}) {
  const t = useT();
  const labels = useProjectLabels();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const figures = [
    {
      key: "needs-input",
      count: live.needsInput,
      word: t("Needs input"),
      name: t("Sessions needing input: {p0}", { p0: formatNumber(live.needsInput) }),
      icon: <TriangleAlert className="icon-sm" tone="warning" />,
    },
    {
      key: "working",
      count: live.working,
      word: t("Working"),
      name: t("Working sessions: {p0}", { p0: formatNumber(live.working) }),
      icon: <MessageMultiple className="icon-sm" />,
    },
    {
      key: "subagents",
      count: live.subagents,
      word: t("Subagents"),
      name: t("Active subagents: {p0}", { p0: formatNumber(live.subagents) }),
      icon: <Bot className="icon-sm" />,
    },
  ].filter((figure) => figure.count > 0);
  if (!figures.length)
    figures.push({
      key: "waiting",
      count: live.sessions.length,
      word: t("Waiting"),
      name: t("Waiting sessions: {p0}", { p0: formatNumber(live.sessions.length) }),
      icon: <MessageMultiple className="icon-sm" />,
    });
  const states: Record<VoiceLiveState, [StatusTextTone, string]> = {
    "needs-input": ["needs-you", t("Needs input")],
    working: ["running", t("Working")],
    waiting: ["idle", t("Waiting")],
  };
  return (
    <>
      <Button
        ref={trigger}
        size="sm"
        variant="ghost"
        touchTarget="control"
        data-voice-live-agents=""
        className="justify-self-center"
        aria-label={figures.map((figure) => figure.name).join(", ")}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="flex items-center gap-3 tabular-nums">
          {figures.map((figure) => (
            <span key={figure.key} className="flex items-center gap-1" data-figure={figure.key}>
              {figure.icon}
              {compact ? null : <span>{figure.word}</span>}
              <span>{formatNumber(figure.count)}</span>
            </span>
          ))}
        </span>
      </Button>
      {open ? (
        <Popover
          anchor={trigger}
          kind="dialog"
          variant="compact"
          flow="scroll"
          side="top"
          align="center"
          width={360}
          maxHeight={360}
          aria-label={t("Sessions")}
          onDismiss={() => setOpen(false)}
        >
          <SectionLabel as="h3">{t("Sessions")}</SectionLabel>
          <ul className="grid min-w-0 gap-1">
            {live.sessions.map((session) => {
              const [tone, label] = states[session.state];
              const openSession = onOpenSession
                ? () => {
                    setOpen(false);
                    onOpenSession(session.id, session.cwd);
                  }
                : undefined;
              return (
                <li key={session.id} className="grid min-w-0">
                  <CollectionRow
                    title={session.title}
                    secondary={projectDisplayNameFrom(projectKey(session.cwd), labels)}
                    trailing={<StatusText tone={tone}>{label}</StatusText>}
                    primary={{ disabled: !openSession, "data-voice-live-session": session.id }}
                    onOpen={openSession}
                  />
                  {session.subagents.length ? (
                    <ul className="grid min-w-0 ps-4">
                      {session.subagents.map((agent) => (
                        <li key={agent.blockId} className="min-w-0">
                          <CollectionRow
                            leading={<Bot className="icon-xs" tone="secondary" />}
                            title={agent.name}
                            titleWeight="regular"
                            secondary={<MetaLine items={[agent.model, agent.detail]} />}
                            trailing={
                              <>
                                <StatusText tone={agent.needsInput ? "needs-you" : "running"}>
                                  {agent.needsInput ? t("Needs input") : t("Running")}
                                </StatusText>
                                {agent.startedAt !== undefined ? (
                                  <Timestamp
                                    value={agent.startedAt}
                                    format="relative"
                                    relativeStyle="narrow"
                                    size="caption"
                                    tone="secondary"
                                  />
                                ) : null}
                              </>
                            }
                            primary={{
                              disabled: !openSession,
                              "data-voice-live-subagent": agent.blockId,
                            }}
                            onOpen={openSession}
                          />
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Popover>
      ) : null}
    </>
  );
}
