import type { ReactNode } from "react";
import { t } from "../../../../../shared/i18n";
import { Disclosure } from "../../../../../shared/ui/Disclosure";
import type { EditorField } from "../contentRules";

/** Marks the control that answers a problem, so "Show" in the editor can open and focus it. */
export function AnswerField({ field, children }: { field: EditorField; children: ReactNode }) {
  return <div data-editor-field={field}>{children}</div>;
}

/** The options an account does not need for a normal post; open when one of them is already set. */
export function MoreOptions({ used, children }: { used: boolean; children: ReactNode }) {
  return (
    <Disclosure summary={t("More options")} variant="row" size="sm" defaultOpen={used}>
      <div className="content-platform-more">{children}</div>
    </Disclosure>
  );
}
