import { useState, type Ref, type RefObject } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { DropdownMenu, type DropdownMenuItem } from "../../../../shared/ui/DropdownMenu";
import { Plus, Sparkles } from "../../../../shared/ui/icons";
import { PromptField } from "../../../../shared/ui/PromptField";
import type { PostSignature } from "../../model/publishingKit";
import { currentSignature } from "./contentSignature";
import type { ComposerMedia } from "./useComposerMedia";

const SIGNATURE = "signature:";

export type EditorComposerProps = {
  text: string;
  onText: (text: string) => void;
  textRef?: Ref<HTMLTextAreaElement>;
  /** Shows the text without letting it be edited here. */
  readOnly: boolean;
  /** Why nothing can be changed right now. */
  locked?: string;
  media: ComposerMedia;
  /** Commands besides attachments, such as Link and First comment. */
  extras: DropdownMenuItem[];
  onExtra: (id: string) => void;
  signatures: PostSignature[];
  signaturesError?: string;
  /** Puts a signature at the end of the text; none removes the present one. */
  onSignature: (signature: PostSignature | undefined) => void;
  /** AI commands; none hides the button. */
  ai: DropdownMenuItem[];
  onAi: (id: string) => void;
  addRef: RefObject<HTMLButtonElement | null>;
  aiRef: RefObject<HTMLButtonElement | null>;
  /** Switches the open account between the shared text and its own. */
  own?: { label: string; onToggle: () => void };
};

/** One box to write in: the text, its attachments, and menus for everything that is optional. */
export function EditorComposer({
  text,
  onText,
  textRef,
  readOnly,
  locked,
  media,
  extras,
  onExtra,
  signatures,
  signaturesError,
  onSignature,
  ai,
  onAi,
  addRef,
  aiRef,
  own,
}: EditorComposerProps) {
  const [menu, setMenu] = useState<"add" | "ai">();
  const signature = currentSignature(text, signatures);
  const items: DropdownMenuItem[] = [
    ...media.menu,
    ...(extras.length ? [{ kind: "sep" as const }, ...extras] : []),
    ...(readOnly || (!signatures.length && !signaturesError)
      ? []
      : [
          {
            kind: "item" as const,
            id: "signature",
            label: t("Signature"),
            value: signature?.name,
            disabled: !!signaturesError,
            disabledReason: signaturesError,
            submenu: signaturesError
              ? undefined
              : [undefined, ...signatures].map((option) => ({
                  kind: "item" as const,
                  id: `${SIGNATURE}${option?.id ?? ""}`,
                  label: option?.name ?? t("None"),
                  selectionRole: "radio" as const,
                  checked: option?.id === signature?.id,
                })),
          },
        ]),
  ];
  const pick = (id: string) => {
    if (id.startsWith(SIGNATURE))
      onSignature(signatures.find((item) => item.id === id.slice(SIGNATURE.length)));
    else if (extras.some((item) => item.kind === "item" && item.id === id)) onExtra(id);
    else media.pick(id);
  };
  return (
    <div className="content-composer">
      <div data-editor-field="text">
        <PromptField
          ref={textRef}
          label={t("Post")}
          placeholder={t("Write the post")}
          minRows={5}
          maxRows={14}
          value={text}
          readOnly={readOnly}
          disabled={!!locked}
          onChange={(event) => onText(event.target.value)}
          frameProps={media.drop}
          header={media.attachments}
          toolbarLeading={
            <>
              <Button
                ref={addRef}
                variant="ghost"
                size="sm"
                startIcon={<Plus className="icon-sm" aria-hidden />}
                aria-haspopup="menu"
                aria-expanded={menu === "add"}
                data-editor-field="media"
                disabled={!!locked}
                disabledReason={locked}
                onClick={() => setMenu(menu === "add" ? undefined : "add")}
              >
                {t("Add")}
              </Button>
              {ai.length ? (
                <Button
                  ref={aiRef}
                  variant="ghost"
                  size="sm"
                  startIcon={<Sparkles className="icon-sm" aria-hidden />}
                  aria-haspopup="menu"
                  aria-expanded={menu === "ai"}
                  disabled={!!locked}
                  disabledReason={locked}
                  onClick={() => setMenu(menu === "ai" ? undefined : "ai")}
                >
                  {t("AI (name)")}
                </Button>
              ) : null}
            </>
          }
          toolbarTrailing={
            own ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={!!locked}
                disabledReason={locked}
                onClick={own.onToggle}
              >
                {own.label}
              </Button>
            ) : undefined
          }
        />
      </div>
      {menu ? (
        <DropdownMenu
          anchor={menu === "add" ? addRef : aiRef}
          label={menu === "add" ? t("Add") : t("AI (name)")}
          align="start"
          items={menu === "add" ? items : ai}
          onPick={menu === "add" ? pick : onAi}
          onClose={() => setMenu(undefined)}
        />
      ) : null}
    </div>
  );
}
