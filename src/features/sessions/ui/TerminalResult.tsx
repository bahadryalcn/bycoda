import { useState } from "react";
import { copyText } from "../../../platform/tauri/clipboard";
import { useT } from "../../../shared/i18n";
import { StatusBadge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { Terminal, X } from "../../../shared/ui/icons";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { codeRunExitStatus, CodeRunResultDialog } from "../../terminal/public/codeExecution";
import { chipCitationLabel, type TerminalCitation } from "../model/chatCitation";
import styles from "./TerminalResult.module.css";

/** The details of a terminal result that is in a draft, a queued message or a sent message. */
export function TerminalResultDialog({
  citation,
  onClose,
}: {
  citation: TerminalCitation;
  onClose: () => void;
}) {
  return (
    <CodeRunResultDialog
      result={{ ...citation.terminal, output: citation.text }}
      onClose={onClose}
    />
  );
}

function useExitText(exitCode: number | null): string {
  const t = useT();
  return exitCode === null ? t("unknown exit code") : t("exit {p0}", { p0: exitCode });
}

/** The command and its exit, with an icon and text; used inside a button that opens the details. */
function ResultName({ citation }: { citation: TerminalCitation }) {
  const { exitCode } = citation.terminal;
  return (
    <>
      <Text as="span" size="caption" tone="inherit" truncate className={styles.command}>
        {chipCitationLabel(citation)}
      </Text>
      <StatusBadge status={codeRunExitStatus(exitCode)} size="xs" className={styles.exit}>
        {useExitText(exitCode)}
      </StatusBadge>
    </>
  );
}

/** A terminal result in a sent message: the block or inline chip that opens its details. */
export function TerminalResultPill({ citation }: { citation: TerminalCitation }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="link"
        layout="text"
        motion="none"
        type="button"
        className={styles.pill}
        aria-haspopup="dialog"
        tooltip={citation.terminal.cwd}
        onClick={(event) => {
          event.stopPropagation();
          setOpen(true);
        }}
      >
        <span
          {...surfaceAttributes(
            { radius: "control", tone: "accent", ring: "tone-accent" },
            styles.token,
          )}
        >
          <Terminal className={styles.icon} aria-hidden />
          <ResultName citation={citation} />
        </span>
      </Button>
      {open ? <TerminalResultDialog citation={citation} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** A terminal result above the draft: open its details, copy its output or remove it. */
export function TerminalResultRow({
  citation,
  disabled,
  disabledReason,
  className,
  onRemove,
}: {
  citation: TerminalCitation;
  disabled?: boolean;
  disabledReason?: string;
  className?: string;
  onRemove: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div {...surfaceAttributes({ frame: "card", edge: "all", radius: "card" }, className)}>
      <Button
        variant="ghost"
        size="sm"
        align="start"
        className={styles.source}
        startIcon={<Terminal />}
        aria-haspopup="dialog"
        tooltip={citation.terminal.cwd}
        onClick={() => setOpen(true)}
      >
        <ResultName citation={citation} />
      </Button>
      {citation.text ? (
        <CopyButton
          iconOnly
          size="sm"
          label={t("Copy output")}
          resetKeys={[citation.id]}
          onCopy={() => copyText(citation.text)}
        />
      ) : null}
      <Button
        iconOnly
        label={t("Remove terminal result")}
        variant="ghost"
        size="sm"
        disabled={disabled}
        disabledReason={disabledReason ?? t("Wait for the current action to finish.")}
        onClick={onRemove}
      >
        <X />
      </Button>
      {open ? <TerminalResultDialog citation={citation} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}
