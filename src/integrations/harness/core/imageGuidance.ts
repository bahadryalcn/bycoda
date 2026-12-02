import {
  IMAGE_MODELS_KEY,
  decodeImageModels,
} from "../../../shared/model/host-contracts/image-models";

/** Point to the session-scoped model selection and readiness. */
export function imageGuidance(settings: Readonly<Record<string, string>> | undefined): string {
  const selected = decodeImageModels(settings?.[IMAGE_MODELS_KEY]);
  if (selected?.length === 0) return "";
  return "When the task needs raster generation, check conversation_images_status.";
}
