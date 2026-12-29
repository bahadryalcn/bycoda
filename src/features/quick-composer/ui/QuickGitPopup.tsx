/** Different job: OS-window root owns native request lifecycle; shared native frame owns popup appearance. */
import { Text } from "../../../shared/ui/Text";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { LiveText } from "../../../shared/ui/LiveText";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { t, useLocale } from "../../../shared/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listenWindowAsync } from "../../../platform/tauri/listenWindow";
import { NativePopover } from "../../../shared/ui/Popover";
import { BranchPicker } from "../../source-control/ui/BranchPicker";
import {
  seedProjectBranches,
  useProjectBranchesState,
} from "../../source-control/hooks/useProjectBranches";
import { WorkspacePicker } from "../../workspace/ui/WorkspacePicker";
import { QUICK_GIT_REQUEST, type QuickGitRequest } from "../model/quickGitPopup";
import { describeRemoteError } from "../../connections/public/remoteFailure";
import type { QuickWorkspace } from "../model/quickWorkspace";

/** Native-window transport shell; the shared popup frame and domain pickers own its presentation. */
export function QuickGitPopup({ onShown }: { onShown: () => void }) {
  useLocale();
  const [request, setRequest] = useState<QuickGitRequest | null>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [failure, setFailure] = useState<{ presented: string; details: string } | null>(null);
  useEffect(() => {
    let disposed = false;
    let received = false;
    let stop: (() => void) | undefined;
    const accept = (request: QuickGitRequest | null) => {
      if (disposed) return;
      onShown();
      if (request?.branches) {
        seedProjectBranches(
          request.choice.tree?.path ?? request.choice.cwd ?? "",
          request.branches,
        );
      }
      setFailure(null);
      setRequest(request);
    };
    void listenWindowAsync<QuickGitRequest>(QUICK_GIT_REQUEST, ({ payload }) => {
      received = true;
      accept(payload);
    })
      .then(async (unlisten) => {
        if (disposed) {
          unlisten();
          return;
        }
        stop = unlisten;
        const initial = await invoke<QuickGitRequest | null>("quick_git_state");
        if (!received) accept(initial);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      stop?.();
    };
  }, [onShown]);

  useEffect(() => {
    const focus = () =>
      requestAnimationFrame(() =>
        host?.querySelector<HTMLInputElement>("input, textarea")?.focus({ preventScroll: true }),
      );
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [host]);

  const finish = useCallback(async (id: string, choice?: QuickWorkspace) => {
    setFailure(null);
    try {
      await invoke("quick_git_complete", {
        id,
        choice: choice ?? null,
        restoreFocus: true,
      });
    } catch (cause) {
      const described = describeRemoteError(cause);
      setFailure({ presented: described.message, details: described.details });
      throw cause;
    }
  }, []);

  return (
    <NativePopover
      ref={setHost}
      maxHeight={520}
      onContentSize={({ height }) => {
        if (!request || height <= 2) return;
        // Native transport currently accepts height only; width support belongs to its owner.
        void invoke("quick_git_fit", { id: request.id, height }).catch(() => undefined);
      }}
    >
      {failure ? (
        <InlineError inset="row" details={failure.details}>
          {failure.presented && failure.presented !== failure.details
            ? `${t("Could not apply the workspace choice.")} ${failure.presented}`
            : t("Could not apply the workspace choice.")}
        </InlineError>
      ) : null}
      {host && request ? (
        <QuickGitPopupPicker key={request.id} request={request} onFinish={finish} />
      ) : null}
    </NativePopover>
  );
}

export function QuickGitPopupPicker({
  request,
  onFinish,
}: {
  request: QuickGitRequest;
  onFinish: (id: string, choice?: QuickWorkspace) => Promise<void>;
}) {
  useLocale();
  const finished = useRef(false);
  const { choice } = request;
  const cwd = choice.tree?.path ?? choice.cwd ?? "";
  const { branches, settled } = useProjectBranchesState(cwd, true);
  const finish = useCallback(
    (value?: QuickWorkspace) => {
      if (finished.current) return;
      finished.current = true;
      void onFinish(request.id, value).catch(() => {
        finished.current = false;
      });
    },
    [onFinish, request.id],
  );
  const waiting = !settled || !branches;
  useEffect(() => {
    if (!waiting) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      finish();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [waiting, finish]);

  // This window has its own cold branch cache. Mounting an initially open
  // WorkspacePicker before it is enabled closes it permanently on first use.
  // Give the native window real content to measure while Git is loading.
  if (waiting)
    return settled ? (
      <Text as="div" size="caption" tone="inherit" className="flex items-center gap-3 px-3 py-3">
        <LiveText
          className="flex-1"
          size="inherit"
          tone="secondary"
          text={t("Couldn’t load branches for this project.")}
        />
        <Button variant="ghost" size="sm" motion="none" onClick={() => finish()}>
          {t("Close")}
        </Button>
      </Text>
    ) : (
      // Branch-shaped rows give the native window the picker's real size while Git loads.
      <div className="flex flex-col gap-2 p-3">
        <SkeletonList rows={4} lines={1} leading="icon" density="compact" label={t("Loading…")} />
        <Button
          variant="ghost"
          size="sm"
          motion="none"
          className="self-end"
          onClick={() => finish()}
        >
          {t("Close")}
        </Button>
      </div>
    );
  if (request.kind === "branch")
    return (
      <BranchPicker
        cwd={cwd}
        worktree={!!choice.tree && !choice.tree.isMain}
        initialOpen
        onDismiss={() => finish()}
        onChange={() => finish(choice)}
        onClose={() => finish()}
      />
    );
  return (
    <WorkspacePicker
      cwd={cwd}
      mode={choice.mode ?? choice.resolvedMode ?? "current"}
      base={choice.base}
      initialPicker={request.kind}
      onModeChange={(mode, base) =>
        finish({
          cwd: choice.cwd,
          mode,
          ...(mode === "worktree" ? { base } : {}),
        })
      }
      onBaseChange={(base) => finish({ ...choice, mode: "worktree", base })}
      onSelectWorktree={async (tree) => finish({ cwd: choice.cwd, mode: "current", tree })}
      onClose={() => finish()}
    />
  );
}
