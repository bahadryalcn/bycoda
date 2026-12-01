import type { ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { OutputBlock } from "../../../shared/ui/OutputBlock";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { StatusBadge, type BadgeStatus } from "../../../shared/ui/Badge";
import { Text } from "../../../shared/ui/Text";
import type { CodeRunResult } from "../model/codeTerminal";

/** How a finished run ended. Success, failure and "can't tell" must never look alike. */
export function codeRunExitStatus(exitCode: number | null): BadgeStatus {
  return exitCode === null ? "warning" : exitCode === 0 ? "done" : "failed";
}

/** A named part of a run (its command or its output) with its Copy action, if it has one. */
function CodeRunSection({
  label,
  copyLabel,
  text,
  children,
}: {
  label: string;
  copyLabel?: string;
  text: string;
  children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <SectionLabel
        actions={
          copyLabel && text ? (
            <CopyButton iconOnly size="sm" label={copyLabel} text={text} resetKeys={[text]} />
          ) : null
        }
      >
        {label}
      </SectionLabel>
      {children}
    </section>
  );
}

export function CodeRunCommand({ command }: { command: string }) {
  const t = useT();
  return (
    <CodeRunSection label={t("Command")} copyLabel={t("Copy command")} text={command}>
      <OutputBlock
        frame="filled"
        tone="primary"
        scroll
        tabIndex={0}
        aria-label={t("Command")}
        className="max-h-32"
      >
        {command}
      </OutputBlock>
    </CodeRunSection>
  );
}

/** The output as plain text, as tall as its content up to a limit. `output` has no ANSI codes. */
export function CodeRunOutput({
  output,
  empty,
  busy,
  copyInFooter,
}: {
  output: string;
  /** Shown while there is no output. */
  empty: string;
  busy?: boolean;
  /** The dialog's footer already has Copy output. */
  copyInFooter?: boolean;
}) {
  const t = useT();
  return (
    <CodeRunSection
      label={t("Output")}
      copyLabel={copyInFooter ? undefined : t("Copy output")}
      text={output}
    >
      {output ? (
        <OutputBlock
          frame="filled"
          scroll
          tabIndex={0}
          aria-label={t("Output")}
          aria-busy={busy || undefined}
          className="max-h-[min(28rem,50dvh)]"
        >
          {output}
        </OutputBlock>
      ) : (
        <Text as="p" size="caption" tone="secondary">
          {empty}
        </Text>
      )}
    </CodeRunSection>
  );
}

export function CodeRunTruncated() {
  const t = useT();
  return (
    <InlineMessage tone="warning">
      {t("Only the latest terminal output is included.")}
    </InlineMessage>
  );
}

/** Read-only details of a result that was added to a conversation. It never runs anything. */
export function CodeRunResultDialog({
  result,
  onClose,
}: {
  result: CodeRunResult;
  onClose: () => void;
}) {
  const t = useT();
  const { command, cwd, shell, exitCode, output, truncated } = result;
  return (
    <Modal
      title={t("Terminal result")}
      size="xl"
      onClose={onClose}
      footer={
        <ModalActions>
          {output ? (
            <CopyButton label={t("Copy output")} text={output} resetKeys={[output]} />
          ) : null}
          <Button variant="ghost" onClick={onClose}>
            {t("Close")}
          </Button>
        </ModalActions>
      }
    >
      <div className="flex min-w-0 flex-col gap-3">
        <DescriptionList size="sm">
          <DescriptionItem term={t("Exit code")}>
            <StatusBadge status={codeRunExitStatus(exitCode)}>
              {exitCode === null ? t("Unknown") : String(exitCode)}
            </StatusBadge>
          </DescriptionItem>
          <DescriptionItem term={t("Folder")} monospace={!!cwd}>
            {cwd || t("Unknown")}
          </DescriptionItem>
          <DescriptionItem term={t("Shell")}>{shell || t("Unknown")}</DescriptionItem>
        </DescriptionList>
        <CodeRunCommand command={command} />
        <CodeRunOutput output={output} empty={t("No output.")} copyInFooter />
        {truncated ? <CodeRunTruncated /> : null}
      </div>
    </Modal>
  );
}
