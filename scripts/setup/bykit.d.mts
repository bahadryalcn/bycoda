/** Types for the Host test that runs the pinned bykit. */
export function copyBykit(options: {
  target: string;
  folder: string;
  cacheRoot?: string;
}): Promise<{ path: string; version: string; target: string }>;
