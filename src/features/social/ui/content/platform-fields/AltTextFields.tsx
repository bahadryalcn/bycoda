import { t } from "../../../../../shared/i18n";
import { FieldGroup } from "../../../../../shared/ui/FieldGroup";
import { TextField } from "../../../../../shared/ui/TextField";
import type { PlatformFieldProps } from "./PlatformFields";

/** Alternative text for the images of one account, where the platform publishes it. */
export function AltTextFields({ account, value, media, disabled, onChange }: PlatformFieldProps) {
  const images = media.filter((item) => item.media.kind === "image");
  if (!images.length) return null;
  return (
    <FieldGroup legend={t("Alt text")} hideLegend disabled={disabled}>
      {images.map((item) => (
        <TextField
          key={item.localId}
          label={t("Alt text for {p0}", { p0: item.name })}
          value={value.altText?.[item.localId] ?? item.media.alt ?? ""}
          maxLength={account.platform === "pinterest" ? 500 : 1000}
          onChange={(event) =>
            onChange({
              ...value,
              altText: { ...value.altText, [item.localId]: event.target.value },
            })
          }
        />
      ))}
    </FieldGroup>
  );
}
