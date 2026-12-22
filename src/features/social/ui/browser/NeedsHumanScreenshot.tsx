import { useEffect, useState } from "react";
import { useImageObjectUrl } from "../../../../shared/hooks/useImageObjectUrl";
import { t } from "../../../../shared/i18n";
import { InlineError } from "../../../../shared/ui/InlineError";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import type { SocialScreenProps } from "../shell/screens";

export type NeedsHumanScreenshotProps = Pick<SocialScreenProps, "client"> & {
  /** The waiting item whose capture is shown. */
  itemId: string;
  /** Describes the captured page for assistive technology. */
  alt: string;
};

/** The page the account stopped on, as the Host captured it when the item opened. */
export function NeedsHumanScreenshot({ client, itemId, alt }: NeedsHumanScreenshotProps) {
  const [image, setImage] = useState<string | null | undefined>(undefined);
  const imageUrl = useImageObjectUrl(image ? { mime: "image/jpeg", base64: image } : undefined);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reads this item's capture from the Host while it is shown; `current` drops a read that settles after the item changed.
  useEffect(() => {
    let current = true;
    setImage(undefined);
    client.browser.needsHuman.screenshot(itemId).then(
      (result) => {
        if (current) setImage(result.image ?? null);
      },
      () => {
        if (current) setImage(null);
      },
    );
    return () => {
      current = false;
    };
  }, [client, itemId]);

  if (image === undefined) return <LoadingText>{t("Loading…")}</LoadingText>;
  if (image === null) return <InlineError>{t("The screenshot could not be loaded.")}</InlineError>;
  return <img className="block max-w-full h-auto" src={imageUrl} alt={alt} />;
}
