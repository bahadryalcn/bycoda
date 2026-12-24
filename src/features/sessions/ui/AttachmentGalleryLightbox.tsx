import { useT } from "../../../shared/i18n";
import { ImageLightbox } from "../../../shared/ui/ImageLightbox";
import type { Attachment } from "../model/session";
import { useAttachmentPreview } from "./useAttachmentPreview";

/** One message's images in the shared viewer; Left and Right step through all of them, also those past the last tile. */
export function AttachmentGalleryLightbox({
  images,
  index,
  onNavigate,
  onClose,
}: {
  images: readonly Attachment[];
  index: number;
  onNavigate: (index: number) => void;
  onClose: () => void;
}) {
  const t = useT();
  const attachment = images[index]!;
  // Preloading reads the image the viewer opened or stepped to; a deferred one loads only here.
  const { src, loading, error, retry, recover } = useAttachmentPreview(attachment, true);
  return (
    <ImageLightbox
      src={src ?? ""}
      alt={attachment.name}
      resetKey={attachment.id}
      onClose={onClose}
      loading={loading}
      error={error ? t("Preview unavailable. Try again.") : undefined}
      onRetry={retry}
      onImageError={recover}
      navigation={{ index, count: images.length, onNavigate }}
    />
  );
}
