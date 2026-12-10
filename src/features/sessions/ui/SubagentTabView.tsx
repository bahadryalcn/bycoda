import { useContext, useState } from "react";
import {
  canStopHarnessBackgroundWork,
  stopHarnessBackgroundWork,
} from "../../../integrations/harness";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Heading } from "../../../shared/ui/Heading";
import { InlineError } from "../../../shared/ui/InlineError";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { WorkingIndicator } from "../../../shared/ui/WorkingIndicator";
import {
  ArrowLeft,
  Bot,
  CornerDownRight,
  MessageSquarePlus,
  Square,
} from "../../../shared/ui/icons";
import {
  DelegatedSessionRequests,
  useDelegatedMessageReceipts,
} from "../../connections/public/DelegatedSessionRequests";
import { remoteSessionActions } from "../../connections/public/remoteSessionActions";
import { useHostSessionBindingReader } from "../../connections/public/useHostSessionBinding";
import { useRemoteSessionBindings } from "../../connections/public/useRemoteSessionBinding";
import { advisorPhase, blockLifecycle } from "../model/activityDock";
import {
  delegatedAgentBlock,
  delegationParentOf,
  isDelegatedChildOf,
} from "../model/delegatedAgents";
import { requestAddToChat } from "../model/quoteDraft";
import {
  useAdvisorModelName,
  useDelegatedDockAgents,
  useNestedDelegationOwner,
  useSubagentModelName,
} from "../model/reactiveReads";
import { sessionNeedsInput, sessionWorkCwd, type Block } from "../model/session";
import { getSessions, usePaneSession, useSessionsSelector } from "../model/sessionsStore";
import { sessionToolFilePaths } from "../model/sessionToolPaths";
import { subagentRelayBlock, subagentRelayBlockText } from "../model/subagentRelay";
import { isAdvisorBlock, subagentName } from "../model/transcriptActivity";
import { requestTranscriptJump } from "../model/transcriptJump";
import { AdvisorStatus } from "./AdvisorRow";
import { AdvisorBody } from "./AdvisorSheet";
import { HarnessIcon } from "./HarnessIcon";
import { NestedSubagentList } from "./NestedSubagentList";
import { PresentationVisibility } from "./presentationVisibility";
import {
  canOwnDelegatedSession,
  isHostChild,
  receiptAuthority,
  stopChild,
} from "./SessionSubagentSheet";
import { requestOpenSubagent } from "./subagentFocus";
import { SubagentStateLine, runLabelWith } from "./SubagentAnatomy";
import { useSubagentRunIdentity } from "./useSubagentRunIdentity";
import { SubagentChatComposer, SubagentMessageForm } from "./SubagentMessageForm";
import { SubagentOpenContext, type SubagentTabTarget } from "./SubagentOpenContext";
import { CopyTranscriptButton, SubagentTrail, subagentQuoteText } from "./SubagentSheet";
import { SubagentTabActionsContext } from "./SubagentTabActionsContext";
import { TranscriptToolPaths } from "./TranscriptToolPaths";
import { useStopRequests } from "./useStopRequests";
import { useSubagentRelay } from "./useSubagentRelay";
import styles from "./SubagentTabView.module.css";

const NO_BLOCKS: Block[] = [];
const EMPTY_BLOCK: Block = { id: "", role: "assistant", text: "" };

type SubagentTabViewProps = {
  fileId: string;
  target: SubagentTabTarget;
  cwd: string;
  projectCwd?: string;
  visible: boolean;
  onOpenFile?: (path: string) => void;
};

/** Live tab-strip icon for a subagent tab: pulsing working dots while running, else harness/bot icon. */
export function SubagentTabIcon({ subagent }: { subagent: SubagentTabTarget }) {
  const status = useSessionsSelector((sessions) => {
    if (subagent.childSessionId) {
      const child = sessions.find((entry) => entry.id === subagent.childSessionId);
      if (!child) return "done" as const;
      return child.busy || child.continuingElsewhere ? ("running" as const) : ("done" as const);
    }
    const parent = sessions.find((entry) => entry.id === subagent.parentSessionId);
    const block = parent?.blocks.find((entry) => entry.id === subagent.blockId);
    if (!parent || !block) return "done" as const;
    return blockLifecycle(block, !!parent.busy) === "running"
      ? ("running" as const)
      : ("done" as const);
  });
  if (status === "running") return <WorkingIndicator size="xs" />;
  if (subagent.harness)
    return <HarnessIcon harness={subagent.harness} className="icon-sm shrink-0" />;
  return <Bot className="icon-sm shrink-0" aria-hidden />;
}

/**
 * Full-pane inspector for one subagent or advisor, opened like a file tab beside or above its
 * chat while preserving all live streaming, approvals, messaging and citations.
 */
export function SubagentTabView({
  fileId,
  target,
  cwd,
  projectCwd,
  visible,
  onOpenFile,
}: SubagentTabViewProps) {
  return (
    <PresentationVisibility.Provider value={visible}>
      <SubagentTabViewContent
        fileId={fileId}
        target={target}
        cwd={cwd}
        projectCwd={projectCwd}
        visible={visible}
        onOpenFile={onOpenFile}
      />
    </PresentationVisibility.Provider>
  );
}

function SubagentTabViewContent({
  fileId,
  target,
  cwd,
  projectCwd,
  visible,
  onOpenFile,
}: SubagentTabViewProps) {
  const t = useT();
  const subagentOpen = useContext(SubagentOpenContext);
  const tabActions = useContext(SubagentTabActionsContext);
  const readHostBinding = useHostSessionBindingReader();
  const remoteBindings = useRemoteSessionBindings();
  const stops = useStopRequests();
  const composerStops = useStopRequests();
  const [historyTarget, setHistoryTarget] = useState<HTMLDivElement | null>(null);

  const parent = usePaneSession(target.parentSessionId, visible);
  const child = usePaneSession(target.childSessionId, visible);
  const nativeBlock =
    !target.childSessionId && target.blockId
      ? parent?.blocks.find((entry) => entry.id === target.blockId)
      : undefined;

  const canOwn = (session: NonNullable<typeof child>) =>
    canOwnDelegatedSession(session, readHostBinding, remoteBindings);

  const receiptTarget =
    visible && child ? receiptAuthority(child, readHostBinding, remoteBindings) : undefined;
  const receipts = useDelegatedMessageReceipts(
    receiptTarget?.environmentId,
    receiptTarget?.sessionId,
    receiptTarget?.machineId,
  );
  const childBlock = child ? delegatedAgentBlock(child, { history: true, receipts }) : undefined;

  const nestedAgents = useDelegatedDockAgents(
    child ? child.id : "",
    child ? child.blocks : NO_BLOCKS,
  );
  const waitingIds = nestedAgents.flatMap((agent) =>
    agent.needsInput && agent.sessionId ? [agent.sessionId] : [],
  );
  const waiting = useSessionsSelector(
    (sessions) => sessions.filter((session) => waitingIds.includes(session.id)),
    (a, b) => a.length === b.length && a.every((entry, index) => entry === b[index]),
  );
  const owner = useNestedDelegationOwner(child?.id);

  const activeBlock = childBlock ?? nativeBlock;
  const isAdvisor = !!nativeBlock && isAdvisorBlock(nativeBlock);
  const advisorModel = useAdvisorModelName(parent?.modelSettings);
  const subagentModel = useSubagentModelName(activeBlock ?? EMPTY_BLOCK);
  const {
    provider: runProvider,
    account: runAccount,
    effort: runEffort,
  } = useSubagentRunIdentity(child, activeBlock?.agentRun?.model);
  const activeCwd = child ? sessionWorkCwd(child) : parent ? sessionWorkCwd(parent) : cwd;

  const relayBlock =
    parent && nativeBlock && !isAdvisor ? subagentRelayBlock(parent, nativeBlock) : undefined;
  const relayBlockedReason =
    parent && nativeBlock && !isAdvisor
      ? parent.inboxAsk || parent.worktreeRemoved
        ? t("Messaging is unavailable in this conversation.")
        : relayBlock && subagentRelayBlockText(relayBlock, t)
      : undefined;
  const subagentRelay = useSubagentRelay({
    sessionId: parent?.id ?? target.parentSessionId,
    block: !isAdvisor ? nativeBlock : undefined,
    blocked: !parent || !!relayBlockedReason,
    deliver: async (message) =>
      (await remoteSessionActions(target.parentSessionId)?.subagentMessage?.(message)) ?? {
        state: "refused" as const,
        reason: t("Wait for this conversation to load, then try again."),
      },
  });

  const parentToolPaths = useContext(TranscriptToolPaths);
  const toolPaths = useStableCallback(() => [
    ...(activeBlock ? sessionToolFilePaths([activeBlock], activeCwd) : []),
    ...(parentToolPaths?.() ?? []),
  ]);

  const openDiff = tabActions?.onOpenDiff
    ? (path: string) =>
        tabActions.onOpenDiff!(path, {
          sessionId: child?.id ?? parent?.id ?? target.parentSessionId,
          cwd: activeCwd,
        })
    : undefined;

  const switchToTarget = (next: SubagentTabTarget, newTab = false) => {
    if (!subagentOpen) return;
    if (newTab) {
      subagentOpen.openTab({
        ...next,
        cwd: activeCwd,
        projectCwd: projectCwd ?? parent?.cwd,
        newTab: true,
      });
      return;
    }
    subagentOpen.switchTab(fileId, next);
  };

  if (!activeBlock) {
    return (
      <div className="grid h-full place-items-center p-4">
        <EmptyState
          context="panel"
          illustration="not-found"
          title={t("This subagent is no longer in the session.")}
          description={t("Open the session that started it to see its activity.")}
        />
      </div>
    );
  }

  const running = child
    ? !!child.busy || !!child.continuingElsewhere
    : blockLifecycle(activeBlock, !!parent?.busy) === "running";
  const needsInput = !!child && running && sessionNeedsInput(child);
  const name = isAdvisor
    ? advisorModel
      ? t("Advisor: {p0}", { p0: advisorModel })
      : t("Advisor")
    : subagentName(activeBlock);
  const steps = activeBlock.agentRun?.steps ?? [];
  const quoteText = isAdvisor
    ? (activeBlock.tool?.detail?.trim() ?? "")
    : subagentQuoteText(activeBlock, name);
  const stopKey = child?.id ?? activeBlock.tool?.callId ?? activeBlock.id;
  const stopping = stops.stopping.has(stopKey);
  const agentRole = child ? delegationParentOf(child)?.kind : undefined;
  const nativeCallId =
    nativeBlock && !nativeBlock.agentRun?.workflow ? nativeBlock.tool?.callId : undefined;
  const canStopNative =
    !!parent &&
    !!nativeBlock &&
    !isAdvisor &&
    !!nativeCallId &&
    canStopHarnessBackgroundWork(parent.harness);
  const onStop =
    running && child && tabActions
      ? async () => {
          await stopChild(child.id, tabActions.onStop);
        }
      : running && canStopNative && parent && nativeCallId
        ? () => stopHarnessBackgroundWork(parent.harness, parent.id, nativeCallId)
        : undefined;

  const canShowInTranscript = !owner && !!parent;
  const showInTranscript = () => {
    requestOpenSubagent(activeBlock.id);
    requestTranscriptJump(target.parentSessionId, activeBlock.id);
  };

  const parentSessionId = child ? delegationParentOf(child)?.parentSessionId : undefined;
  const nestedRequests = child
    ? waiting.filter(canOwn).map((session) => (
        <section key={session.id} data-nested-requests={session.id}>
          <Text as="p" size="caption" tone="secondary" className="px-4 pt-2">
            {t("Subagent: {p0}", { p0: delegatedAgentBlock(session).text })}
          </Text>
          <DelegatedSessionRequests
            child={session}
            visible={visible}
            onOpenFile={onOpenFile}
            onOpenDiff={openDiff}
          />
        </section>
      ))
    : [];
  const ownRequests =
    child && canOwn(child) ? (
      <DelegatedSessionRequests
        key={child.id}
        child={child}
        visible={visible}
        composer={{ name: activeBlock.text, parentSessionId }}
        historyTarget={historyTarget}
        onOpenFile={onOpenFile}
        onOpenDiff={openDiff}
      />
    ) : null;
  const requests = nestedRequests.length ? (
    <>
      {nestedRequests}
      {ownRequests}
    </>
  ) : (
    (ownRequests ?? undefined)
  );
  const composer =
    child && !isHostChild(child, readHostBinding) && tabActions ? (
      <>
        {composerStops.failed.has(child.id) ? (
          <InlineError inset="row">{t("Could not stop this subagent.")}</InlineError>
        ) : null}
        <SubagentChatComposer
          key={child.id}
          name={activeBlock.text}
          session={child}
          visible={visible}
          parentSessionId={parentSessionId}
          onDeleteQueuedMessage={(messageId) =>
            tabActions.onDeleteQueuedMessage(child.id, messageId)
          }
          onEditQueuedMessage={(messageId, text, attachments) =>
            tabActions.onEditQueuedMessage(child.id, messageId, text, attachments)
          }
          onQueuedMessageEditingChange={(messageId) =>
            tabActions.onQueuedMessageEditingChange(child.id, messageId)
          }
          onReorderQueuedMessages={
            tabActions.onReorderQueuedMessages
              ? (messageIds) => tabActions.onReorderQueuedMessages!(child.id, messageIds)
              : undefined
          }
          onSteerQueuedMessage={(messageId) => tabActions.onSteerQueuedMessage(child.id, messageId)}
          onResumeQueue={() => tabActions.onResumeQueue(child.id)}
          onStop={() =>
            composerStops.request(child.id, async () => {
              await tabActions.onStop(child.id);
            })
          }
          onSubmit={(text, attachments, options) =>
            tabActions.onSubmit(child.id, text, attachments ?? [], options)
          }
        />
      </>
    ) : undefined;
  const nativeRelay =
    nativeBlock && !isAdvisor ? { ...subagentRelay, blockedReason: relayBlockedReason } : undefined;
  const relayBlockedOnly =
    !!nativeRelay?.blockedReason && !nativeRelay.draft.trim() && !nativeRelay.status;

  return (
    <TranscriptToolPaths.Provider value={toolPaths}>
      <div data-subagent-tab className={`${styles.root} font-sans`}>
        <header {...surfaceAttributes({ frame: "pane", edge: "bottom" }, "shrink-0")}>
          <div
            data-chat-column
            className="mx-auto flex w-full min-w-0 items-start justify-between gap-3 px-4 py-2"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2 py-0.5">
              {owner ? (
                <Button
                  iconOnly
                  size="sm"
                  variant="ghost"
                  type="button"
                  label={t("Back")}
                  tooltip={delegatedAgentBlock(owner).text}
                  className="shrink-0"
                  data-subagent-back
                  onClick={() =>
                    switchToTarget({
                      parentSessionId: target.parentSessionId,
                      childSessionId: owner.id,
                      title: delegatedAgentBlock(owner).text,
                      harness: owner.harness,
                    })
                  }
                >
                  <ArrowLeft className="icon-sm" aria-hidden />
                </Button>
              ) : null}
              <Heading size="item" level={2} className="sr-only">
                {name}
              </Heading>
              <div className="flex min-w-0 flex-1 items-center">
                {isAdvisor ? (
                  <AdvisorStatus status={advisorPhase(activeBlock, !!parent?.busy)} />
                ) : (
                  <SubagentStateLine
                    block={activeBlock}
                    busy={child ? running : !!parent?.busy}
                    steps={steps}
                    model={subagentModel}
                    harness={runProvider ?? target.harness}
                    account={runAccount}
                    effort={runEffort}
                    needsInput={needsInput}
                  />
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {quoteText ? (
                <Button
                  iconOnly
                  size="sm"
                  variant="ghost"
                  type="button"
                  label={t("Add to chat")}
                  tooltip={t("Quote into chat")}
                  onClick={() => requestAddToChat(quoteText, "quote")}
                >
                  <MessageSquarePlus className="icon-sm" aria-hidden />
                </Button>
              ) : null}
              {!isAdvisor ? (
                <CopyTranscriptButton
                  size="sm"
                  block={activeBlock}
                  busy={child ? running : !!parent?.busy}
                  status={runLabelWith(activeBlock, child ? running : !!parent?.busy, t)}
                />
              ) : null}
              {canShowInTranscript ? (
                <Button
                  iconOnly
                  size="sm"
                  variant="ghost"
                  type="button"
                  label={t("Show in transcript")}
                  tooltip={t("Scroll to this agent in the transcript")}
                  onClick={showInTranscript}
                >
                  <CornerDownRight className="icon-sm" aria-hidden />
                </Button>
              ) : null}
              {onStop && running ? (
                <Button
                  size="sm"
                  variant="ghost"
                  type="button"
                  loading={stopping}
                  loadingLabel={t("Stopping…")}
                  startIcon={<Square className="icon-sm" aria-hidden />}
                  tooltip={
                    stops.failed.has(stopKey)
                      ? t("Could not stop it. Try again.")
                      : agentRole === "advisor"
                        ? t("Stop")
                        : t("Stop this subagent")
                  }
                  onClick={() => stops.request(stopKey, onStop)}
                >
                  {stops.failed.has(stopKey) ? t("Could not stop. Retry") : t("Stop")}
                </Button>
              ) : null}
            </div>
          </div>
        </header>

        <div className={styles.body}>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {child && nestedAgents.length > 0 ? (
              <div data-chat-column className="mx-auto w-full shrink-0">
                <NestedSubagentList
                  agents={nestedAgents}
                  onOpen={(id) => {
                    const nested = getSessions().find((session) => session.id === id);
                    if (!nested || !isDelegatedChildOf(nested, child)) return false;
                    switchToTarget({
                      parentSessionId: target.parentSessionId,
                      childSessionId: nested.id,
                      title: delegatedAgentBlock(nested).text,
                      harness: nested.harness,
                    });
                    return true;
                  }}
                />
              </div>
            ) : null}
            {isAdvisor ? (
              <ScrollArea
                gutter="stable"
                className="min-h-0 flex-1 overflow-y-auto overscroll-none"
              >
                <div data-chat-column className="mx-auto w-full min-w-0 px-4 py-3">
                  <AdvisorBody
                    block={activeBlock}
                    visible={visible}
                    cwd={activeCwd}
                    onOpenFile={onOpenFile}
                  />
                </div>
              </ScrollArea>
            ) : (
              <SubagentTrail
                key={activeBlock.id}
                block={activeBlock}
                steps={steps}
                running={running}
                visible={visible}
                cwd={activeCwd}
                historySlot={ownRequests ? setHistoryTarget : undefined}
                onOpenFile={onOpenFile}
                onOpenDiff={openDiff}
              />
            )}
            {!isAdvisor && (requests || composer) ? (
              <div className={styles.requests}>
                <ScrollArea gutter="stable" className="min-h-0 flex-1">
                  <div data-chat-column className="mx-auto w-full min-w-0">
                    {requests}
                    {composer ??
                      (nativeRelay && !relayBlockedOnly ? (
                        <SubagentMessageForm name={name} relay={nativeRelay} />
                      ) : null)}
                  </div>
                </ScrollArea>
              </div>
            ) : !isAdvisor && nativeRelay && !relayBlockedOnly ? (
              <SubagentMessageForm name={name} relay={nativeRelay} />
            ) : !isAdvisor && relayBlockedOnly ? (
              <div {...surfaceAttributes({ frame: "pane", edge: "top" }, "shrink-0")}>
                <Text
                  as="p"
                  size="caption"
                  tone="muted"
                  data-chat-column
                  className="mx-auto w-full px-4 py-2"
                >
                  {nativeRelay.blockedReason}
                </Text>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </TranscriptToolPaths.Provider>
  );
}
