import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useT } from "../../../shared/i18n";
import { isRemoteProjectPath } from "../../../shared/lib/paths";
import { Button } from "../../../shared/ui/Button";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { Play } from "../../../shared/ui/icons";
import { toast } from "../../../shared/ui/ToastRegion";
import { reportFailure } from "../../../shared/ui/reportFailure";
import {
  codeShellKind,
  type CodeShellKind,
  createCodeTerminal,
  type CodeTerminalController,
  type CodeTerminalOptions,
  type RemoteCodeRun,
  type CodeRunResult,
  codeRunResult,
  CodeTerminalDialog,
  discardTerminalRun,
  loadCodeRunReport,
} from "../../terminal/public/codeExecution";
import { serializeChatCitation } from "../model/chatCitation";

export type CodeExecutionScope = {
  sessionId: string;
  projectCwd: string;
  native: boolean;
  /** Where the conversation works, when the transcript's folder does not name it. */
  cwd?: string;
  /** Opens the queued native run as a project dock terminal; false falls back to the dialog. */
  openTerminal?: (sessionId: string, cwd: string, profile: string, terminalId: string) => boolean;
  openRemoteTerminal?: (sessionId: string, run: RemoteCodeRun) => boolean;
};

/** Adds the settled dock run's output to the composer once, when the owner setting allows it. */
function reportWhenSettled(
  controller: CodeTerminalController,
  options: CodeTerminalOptions,
  report: RemoteCodeRun["onReport"],
) {
  const unsubscribe = controller.subscribe(() => {
    const state = controller.snapshot();
    if (state.phase !== "exited" && state.phase !== "unknown") return;
    unsubscribe();
    if (state.phase !== "exited" || !report || !loadCodeRunReport()) return;
    report(codeRunResult(options, state));
  });
}

/** The result as one citation, so the draft, queue and sent message show it as a chip. */
function terminalCitation({ output, ...terminal }: CodeRunResult): string {
  return serializeChatCitation({
    version: 1,
    id: crypto.randomUUID(),
    text: output,
    comment: "",
    terminal,
  });
}

const CodeExecutionContext = createContext<
  ((command: string, shellKind: CodeShellKind) => void) | undefined
>(undefined);

export function CodeExecutionDisabled({ children }: { children: ReactNode }) {
  return <CodeExecutionContext value={undefined}>{children}</CodeExecutionContext>;
}

/** Kept with the pooled transcript, including its original result destination. */
export function CodeExecutionProvider({
  scope: requestedScope,
  cwd: transcriptCwd,
  onReport: onAddToChat,
  children,
}: {
  scope?: CodeExecutionScope;
  cwd?: string;
  /** Receives the finished run as a serialized terminal result; `false` means it was not added. */
  onReport?: (text: string) => boolean | void;
  children: ReactNode;
}) {
  const t = useT();
  // A folder without its computer's address names no other computer, so nothing may run there.
  const scope =
    requestedScope?.native || isRemoteProjectPath(requestedScope?.projectCwd ?? "")
      ? requestedScope
      : undefined;
  const cwd = scope?.cwd ?? transcriptCwd;
  const latest = useRef({ scope, cwd });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep pending native launch guards synchronized with the committed conversation authority.
  useLayoutEffect(() => {
    latest.current = { scope, cwd };
  }, [scope, cwd]);
  const active = useRef(false);
  const [run, setRun] = useState<{
    controller: CodeTerminalController;
    options: CodeTerminalOptions;
    report?: RemoteCodeRun["onReport"];
  }>();
  const execute = useStableCallback((command: string, shellKind: CodeShellKind) => {
    if (!scope || !cwd) return;
    const onReport: RemoteCodeRun["onReport"] =
      onAddToChat && ((result) => onAddToChat(terminalCitation(result)));
    if (active.current) return;
    active.current = true;
    const options: CodeTerminalOptions = {
      projectCwd: scope.projectCwd,
      native: scope.native,
      cwd,
      command,
      shellKind,
      isCurrent: () =>
        latest.current.cwd === cwd &&
        latest.current.scope?.sessionId === scope.sessionId &&
        latest.current.scope?.projectCwd === scope.projectCwd &&
        latest.current.scope?.native === scope.native,
    };
    const controller = createCodeTerminal(options);
    const openTerminal = scope.openTerminal;
    if (
      !scope.native &&
      scope.openRemoteTerminal?.(scope.sessionId, { controller, options, onReport })
    ) {
      void controller
        .start()
        .finally(() => {
          active.current = false;
        })
        .catch(() => {});
      return;
    }
    if (!scope.native || !openTerminal) {
      setRun({ controller, options, report: onReport });
      void controller.start().catch(() => {});
      return;
    }
    // Native runs open in the project terminal dock; the dialog stays the fallback.
    void controller
      .start()
      .then(() => {
        const state = controller.snapshot();
        if (state.phase !== "running" || !state.profile) {
          if (state.actionError && options.isCurrent()) {
            setRun({ controller, options, report: onReport });
            return;
          }
          active.current = false;
          if (!state.actionError)
            return reportFailure(state.error ?? t("Could not run the command."), { toast });
          return;
        }
        if (!options.isCurrent()) {
          // The conversation moved on before the terminal opened: never run its code later.
          discardTerminalRun(state.id);
          active.current = false;
          return;
        }
        if (!openTerminal(scope.sessionId, cwd, state.profile, state.id)) {
          setRun({ controller, options, report: onReport });
          return;
        }
        active.current = false;
        reportWhenSettled(controller, options, onReport);
      })
      .catch(() => {
        active.current = false;
      });
  });
  return (
    <CodeExecutionContext.Provider value={scope && cwd ? execute : undefined}>
      {children}
      {run ? (
        <CodeTerminalDialog
          controller={run.controller}
          options={run.options}
          onReport={run.report}
          onClose={() => {
            active.current = false;
            setRun(undefined);
          }}
        />
      ) : null}
    </CodeExecutionContext.Provider>
  );
}

export function CodeRunButton({
  code,
  language,
  incomplete,
}: {
  code: string;
  language: string;
  incomplete: boolean;
}) {
  const t = useT();
  const execute = useContext(CodeExecutionContext);
  const shellKind = codeShellKind(language);
  if (!execute || !shellKind) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      motion="none"
      iconOnly
      label={t("Run in terminal")}
      className="markdown-code-copy markdown-code-run"
      disabled={incomplete || !code.trim()}
      disabledReason={
        incomplete ? t("Wait until the code block is complete.") : t("There is no code to run.")
      }
      onClick={() => execute(code.replace(/\r?\n$/, ""), shellKind)}
    >
      <Play aria-hidden className="icon-sm" />
    </Button>
  );
}
