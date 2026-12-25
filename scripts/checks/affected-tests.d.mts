/** The files Vitest may run, or undefined for the whole suite. */
export function selectedTestFiles(
  suite: "web" | "host",
  env?: Record<string, string | undefined>,
): string[] | undefined;
