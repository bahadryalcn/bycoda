import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { build } from "esbuild";
import { expect, it } from "vitest";
// @ts-expect-error JavaScript build helper runs directly under Node.
import { hostBuildPlans } from "../../../scripts/build/host-inputs.mjs";
import { HOST_REPLIES } from "../management/assistant-operator";
import { FOLLOWED_KINDS, FOLLOWED_STATES } from "./assistant-narration-source";
// @ts-expect-error JavaScript build helper runs directly under Node.
import { SPOKEN_SENTENCES, spokenCatalogs } from "./spoken-catalogs.mjs";

const root = resolve(import.meta.dirname, "../../..");

it("embeds every sentence the Host says, in every language", () => {
  const said = [HOST_REPLIES, FOLLOWED_STATES, FOLLOWED_KINDS].flatMap(Object.values);
  expect([...SPOKEN_SENTENCES].sort()).toEqual([...said].sort());
  for (const [locale, catalog] of Object.entries(spokenCatalogs()))
    expect(Object.keys(catalog as object), locale).toHaveLength(SPOKEN_SENTENCES.length);
});

it("says its own words in the owner's language from the packaged Host", async () => {
  const [plan] = hostBuildPlans(await readFile(join(root, "host/build.mjs"), "utf8"));
  const folder = await mkdtemp(join(tmpdir(), "bycoda-spoken-"));
  const outfile = join(folder, "reply.mjs");
  try {
    await build({
      bundle: true,
      platform: "node",
      format: "esm",
      define: plan.define,
      absWorkingDir: root,
      stdin: {
        contents: `export { translateInLocale } from "./src/shared/i18n/core";`,
        resolveDir: root,
      },
      outfile,
      logLevel: "silent",
    });
    const { translateInLocale } = await import(/* @vite-ignore */ pathToFileURL(outfile).href);
    expect(await translateInLocale("tr", HOST_REPLIES.stopped)).toBe("Durdurdum.");
    expect(await translateInLocale("pt-BR", HOST_REPLIES.stopped)).not.toBe(HOST_REPLIES.stopped);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
