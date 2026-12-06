import { OwnerApprovalInbox } from "../../features/notifications";
import { OwnerRequestSource } from "../../features/sessions/ui/OwnerRequestSource";
import { NotificationProjectIconContext } from "../../features/sessions/ui/NotificationHistoryItem";
import { Text } from "../../shared/ui/Text";
import { SessionProjectIcon } from "../../features/projects/ui/useSessionProjectAppearance";
import {
  ownerApprovalsSnapshot,
  subscribeOwnerApprovals,
} from "../../features/notifications/model/ownerApprovals";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, type KeyboardEvent } from "react";
import {
  isAppConfirmAbandoned,
  markAppConfirmShown,
  registerAppConfirmHost,
  type AppConfirmRequest,
} from "../../shared/model/appConfirm";
import { useConfirm } from "../../shared/ui/ConfirmDialog";
import { restoreWindowFocus } from "../model/windowFocus";
import { startOwnerApprovalSessions } from "../workspace/bridges/ownerApprovalSessions";

/** A key that opened a menu item must not be able to answer the dialog it opened. */
const GUARD_MS = 350;
/** Longest wait for the window to regain focus after a native menu closes. */
const FOCUS_WAIT_MS = 400;

/** Resolves once the native menu that triggered the action is gone and the page has focus again. */
export function afterNativeMenuClose(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.removeEventListener("focus", onFocus);
      window.clearTimeout(timeout);
      // One more frame so the closing popup has released the window before the dialog mounts.
      requestAnimationFrame(() => resolve());
    };
    const onFocus = () => finish();
    const timeout = window.setTimeout(finish, FOCUS_WAIT_MS);
    if (document.hasFocus()) window.setTimeout(finish, 0);
    else window.addEventListener("focus", onFocus);
  });
}

async function revealWindow(): Promise<void> {
  if (!isTauri()) return;
  await restoreWindowFocus(getCurrentWindow()).catch(() => undefined);
}

/**
 * The one in-app surface for confirmations (session delete, discarding unsaved files, git, MCP, ...). It
 * renders the shared ConfirmDialog (danger action, Cancel secondary, Escape cancels, pending and retry
 * from the dialog itself) and opens it only after the menu that started the action has closed, so a
 * WebView overlay is no longer lost to a native macOS menu. Mount it once.
 */
export function AppConfirmHost({
  onOpenSession,
}: {
  onOpenSession?: (sessionId: string) => unknown;
}) {
  const { confirm, dialog } = useConfirm();
  const openedAt = useRef(0);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribe to native approval and session stores while the confirmation host is mounted.
  useEffect(() => startOwnerApprovalSessions(), []);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reveal the window when a new owner approval arrives while the host is mounted.
  useEffect(() => {
    let lastId: string | undefined;
    return subscribeOwnerApprovals(() => {
      const pending = ownerApprovalsSnapshot();
      const id = pending[pending.length - 1]?.id;
      if (id && id !== lastId) {
        openedAt.current = performance.now();
        void revealWindow().catch(() => undefined);
      }
      lastId = id;
    });
  }, []);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Register this mounted confirmation dialog as the active in-app confirmation host.
  useEffect(
    () =>
      registerAppConfirmHost(async (request: AppConfirmRequest) => {
        if (request.reveal) await revealWindow();
        if (isAppConfirmAbandoned(request)) return false;
        await afterNativeMenuClose();
        // The platform dialog already took this request over: opening here would ask twice.
        if (isAppConfirmAbandoned(request)) return false;
        openedAt.current = performance.now();
        const answer = confirm({
          title: request.title,
          message: request.message,
          confirmLabel: request.confirmLabel,
          cancelLabel: request.cancelLabel,
          danger: request.tone === "danger",
          body: request.body,
          size: request.size,
          height: request.height,
          onConfirm: request.onConfirm,
        });
        markAppConfirmShown(request);
        return answer;
      }),
    [confirm],
  );
  const guard = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (event.repeat || performance.now() - openedAt.current < GUARD_MS) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  return (
    <div className="contents" onKeyDownCapture={guard} onKeyUpCapture={guard}>
      {dialog}
      <NotificationProjectIconContext value={SessionProjectIcon}>
        <OwnerApprovalInbox
          onOpenSession={onOpenSession}
          // The dialog names who asked: the project and conversation, or the Assistant Room.
          source={(request) => (
            <Text as="div" size="secondary" tone="secondary">
              <OwnerRequestSource
                sessionId={request.sessionId}
                threadId={request.threadId}
                cwd={request.cwd}
              />
            </Text>
          )}
        />
      </NotificationProjectIconContext>
    </div>
  );
}
