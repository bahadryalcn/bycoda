import type { SocialActionModule } from "../core/social-actions";
import { mediaLibraryActions } from "./media-library";
import { postSetActions } from "./post-sets";
import { postingSlotActions } from "./posting-slots";

/** Posting times, account sets, signatures and the media library. */
export const publishingKitActions: SocialActionModule = {
  ...postingSlotActions,
  ...postSetActions,
  ...mediaLibraryActions,
};
