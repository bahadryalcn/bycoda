/**
 * Drawn images in the temporary folder that a result still needs because it is not saved yet.
 * `generation-jobs.ts` adds and removes them; `background-image.ts` never prunes them.
 */
export const imagesInUse = new Set<string>();
