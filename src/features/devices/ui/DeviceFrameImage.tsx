import type { ComponentProps } from "react";
import { useImageObjectUrl } from "../../../shared/hooks/useImageObjectUrl";
import type { DeviceFrame } from "../types";

/** A device still. It owns the frame's object URL, so a new frame re-renders only this image. */
export function DeviceFrameImage({
  frame,
  alt,
  ...props
}: Omit<ComponentProps<"img">, "src" | "alt"> & { frame: DeviceFrame; alt: string }) {
  return <img {...props} alt={alt} src={useImageObjectUrl(frame)} />;
}
