/** Public group-lock contract; exports stay explicit to preserve load isolation. */
export { computeLockSnapshot, isProjectLockedIn, type LockSnapshot } from "../model/lockState";
