import { useState } from "react";
import { useT } from "../../../shared/i18n";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { Row } from "../../../shared/ui/settings";

/**
 * The owner's list of tools that only read, for tools whose server does not say. A choice is
 * saved when the list closes, so choosing five tools is one change.
 */
export function McpReadTools({
  undeclared,
  chosen,
  disabled,
  disabledReason,
  onSave,
}: {
  /** From the last successful check; undefined until one ran. */
  undeclared: readonly string[] | undefined;
  chosen: readonly string[];
  disabled: boolean;
  disabledReason?: string;
  onSave: (tools: string[]) => Promise<void>;
}) {
  const t = useT();
  const [draft, setDraft] = useState<string[]>();
  const value = draft ?? chosen;
  const options = [...new Set([...(undeclared ?? []), ...chosen])].sort();
  // Every tool of this server says what it does, so there is nothing to choose.
  if (undeclared && !options.length) return null;
  const untested = !options.length;
  const blocked = disabled || untested;
  const reason = disabledReason ?? (untested ? t("Test the connection first.") : undefined);

  async function save() {
    if (!draft) return;
    const changed = draft.length !== chosen.length || draft.some((tool) => !chosen.includes(tool));
    if (changed) await onSave(draft);
    setDraft(undefined);
  }

  return (
    <Row
      label={t("Read-only tools")}
      description={t("The tools you choose run without asking you.")}
      descriptionVisible
      info={t(
        "This server does not say which of its tools only read. The ones you choose also work in read-only connections. Choose only tools that change nothing.",
      )}
      controlWidth="aligned"
      disabled={blocked}
      disabledReason={reason}
    >
      <SearchableSelect
        multiple
        hideLabel
        label={t("Read-only tools")}
        placeholder={t("None")}
        value={value}
        options={options.map((tool) => ({ value: tool, label: tool }))}
        disabled={blocked}
        disabledReason={reason}
        onChange={setDraft}
        onClose={() => void save()}
      />
    </Row>
  );
}
