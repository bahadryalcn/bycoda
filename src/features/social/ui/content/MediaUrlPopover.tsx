import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Popover, type PopoverAnchor } from "../../../../shared/ui/Popover";
import { RadioGroup } from "../../../../shared/ui/RadioGroup";
import { TextField } from "../../../../shared/ui/TextField";
import type { ContentMedia } from "./contentDraft";
import { mediaFromUrl, type MediaRules } from "./contentMedia";

/** Attaches media that a platform downloads from its public web address. */
export function MediaUrlPopover({
  anchor,
  media,
  rules,
  onAdd,
  onClose,
}: {
  anchor: PopoverAnchor;
  media: ContentMedia[];
  rules: MediaRules;
  onAdd: (item: ContentMedia) => void;
  onClose: () => void;
}) {
  const [address, setAddress] = useState("");
  const [kind, setKind] = useState<"image" | "video">("image");
  const [error, setError] = useState<string>();
  return (
    <Popover
      anchor={anchor}
      kind="dialog"
      variant="panel"
      size="lg"
      align="start"
      flow="scroll"
      aria-label={t("From a web address")}
      onDismiss={onClose}
    >
      <form
        className="content-popover-form"
        onSubmit={(event) => {
          event.preventDefault();
          const result = mediaFromUrl(address, kind, media, rules);
          if ("problem" in result) {
            setError(result.problem);
            return;
          }
          onAdd(result.item);
          onClose();
        }}
      >
        <TextField
          label={t("Public media URL")}
          description={
            rules.allowTikTokPhotoUrls
              ? t("Use photo URLs on a TikTok-verified domain or URL prefix.")
              : undefined
          }
          type="url"
          maxLength={2048}
          value={address}
          error={error}
          onChange={(event) => {
            setAddress(event.target.value);
            setError(undefined);
          }}
        />
        {rules.publicMedia ? (
          <RadioGroup
            variant="inline"
            label={t("Media type")}
            value={kind}
            options={[
              { value: "image", label: t("Image") },
              { value: "video", label: t("Video") },
            ]}
            onValueChange={(value) => setKind(value === "video" ? "video" : "image")}
          />
        ) : null}
        <Button type="submit" variant="primary" size="sm" disabled={!address.trim()}>
          {t("Attach")}
        </Button>
      </form>
    </Popover>
  );
}
