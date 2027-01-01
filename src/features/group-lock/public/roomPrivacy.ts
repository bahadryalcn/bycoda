/** Public room-privacy fence: local group writes run inside it. */
export {
  getRoomPrivacyStatus,
  roomPrivacyScopeReader,
  settleHeldRoomPrivacyProjection,
  whileRoomPrivacyUnchanged,
  withRoomPrivacyMutation,
} from "../model/roomPrivacyProjection";
