// Copies the canonical Guide text to the website and account portal checkouts beside this one.
// Usage: node scripts/build/sync-guide.mjs [--check]. --check writes nothing and fails on a difference.
import { access, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("../../", import.meta.url);
const source = await readFile(new URL("src/features/onboarding/model/wiki.json", root));
const check = process.argv.includes("--check");
const targets = [
  "../bycode-website/src/site/guide/wiki.json",
  "../bycoda-cloud/apps/portal/src/features/guide/wiki.json",
];

let failed = false;
for (const target of targets) {
  const url = new URL(target, root);
  const file = fileURLToPath(url);
  const exists = await access(new URL("./", url)).then(
    () => true,
    () => false,
  );
  if (!exists) {
    console.error(`Missing checkout: ${file}`);
    failed = true;
    continue;
  }
  const current = await readFile(url).catch(() => null);
  if (current?.equals(source)) {
    console.log(`Current: ${file}`);
  } else if (check) {
    console.error(`Out of date: ${file}. Run node scripts/build/sync-guide.mjs`);
    failed = true;
  } else {
    await writeFile(url, source);
    console.log(`Updated: ${file}`);
  }
}
if (failed) process.exitCode = 1;
