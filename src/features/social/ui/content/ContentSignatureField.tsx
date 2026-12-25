import { t } from "../../../../shared/i18n";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Select } from "../../../../shared/ui/Select";
import type { PostSignature } from "../../model/publishingKit";
import { chooseSignature, currentSignature } from "./contentSignature";
import { kitErrorText } from "./useContentKit";

/** Puts a saved signature at the end of the open text, where it can be read and edited. */
export function ContentSignatureField({
  signatures,
  error,
  text,
  onText,
  disabled,
}: {
  signatures: PostSignature[];
  error: unknown;
  text: string;
  onText: (change: (text: string) => string) => void;
  disabled: boolean;
}) {
  if (error)
    return (
      <InlineError details={kitErrorText(error)}>{t("Could not load the signatures.")}</InlineError>
    );
  if (!signatures.length) return null;
  return (
    <Select
      label={t("Signature")}
      value={currentSignature(text, signatures)?.id ?? ""}
      disabled={disabled}
      options={[
        { value: "", label: t("None") },
        ...signatures.map((signature) => ({ value: signature.id, label: signature.name })),
      ]}
      onValueChange={(id) =>
        onText((current) =>
          chooseSignature(
            current,
            signatures,
            signatures.find((signature) => signature.id === id),
          ),
        )
      }
    />
  );
}
