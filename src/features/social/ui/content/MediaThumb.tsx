import { File, Play } from "../../../../shared/ui/icons";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import type { SocialMedia } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { useUploadPreview } from "./useContentKit";

type ThumbProps = { media: SocialMedia; className?: string };

/** A picture as it is, or a mark for a video, a document or a picture that cannot be read. */
export function MediaThumb({ client, ...props }: ThumbProps & { client?: SocialClient }) {
  const { kind, url, uploadId } = props.media;
  if (kind === "image" && !url && uploadId && client)
    return <UploadThumb client={client} uploadId={uploadId} {...props} />;
  return <Thumb src={kind === "image" ? url : undefined} {...props} />;
}

function UploadThumb({
  client,
  uploadId,
  ...props
}: ThumbProps & { client: SocialClient; uploadId: string }) {
  return <Thumb src={useUploadPreview(client, uploadId).data} {...props} />;
}

function Thumb({ media, className, src }: ThumbProps & { src?: string }) {
  return (
    <span
      {...surfaceAttributes(
        { radius: "control", variant: "inset" },
        ["content-thumb", className].filter(Boolean).join(" "),
      )}
    >
      {src ? (
        <img src={src} alt={media.alt ?? ""} referrerPolicy="no-referrer" draggable={false} />
      ) : media.kind === "video" ? (
        <Play className="icon-md" aria-hidden />
      ) : (
        <File className="icon-md" aria-hidden />
      )}
    </span>
  );
}
