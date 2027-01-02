// Test double for the bykit CLI: records each call and answers like `bykit page --session`.
// FAKE_BYKIT_LOG: file that receives one JSON line per call ({ args, cwd }).
// FAKE_BYKIT_VERSION: version printed by --version (default 0.2.4).
// FAKE_BYKIT_MODE: ok (default), page-error, invalid, crash, hang, big, close-incomplete.
// A `--click=#missing` ends with 1 and a `--press=Nope` with 2 in every mode.
// `shot` writes FAKE_BYKIT_SHOT_BYTES bytes to --out, or fails in shot-error mode.
// `daemon` runs each request line as such a call; worker-old mode rejects them, worker-dies ends.
// oxlint-disable-next-line no-restricted-imports -- the picture is a scratch file of one test call.
import { appendFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
if (process.env.FAKE_BYKIT_LOG)
  appendFileSync(process.env.FAKE_BYKIT_LOG, `${JSON.stringify({ args, cwd: process.cwd() })}\n`);
if (args[0] === "--version") {
  console.log(`bykit ${process.env.FAKE_BYKIT_VERSION ?? "0.2.4"}`);
  process.exit(0);
}
const session = args.find((arg) => arg.startsWith("--session="))?.slice(10) ?? "none";
const mode = process.env.FAKE_BYKIT_MODE ?? "ok";
if (args[0] === "daemon") {
  console.log('{"ready":1}');
  for await (const line of createInterface({ input: process.stdin })) {
    if (mode === "worker-dies") process.exit(3);
    if (mode === "worker-hangs") continue;
    if (mode === "worker-old") {
      console.log('{"code":2,"stdout":"","stderr":"error: not supported","rejected":true}');
      continue;
    }
    const call = spawnSync(process.execPath, [process.argv[1], ...JSON.parse(line).args], {
      encoding: "utf8",
      env: { ...process.env, FAKE_BYKIT_LOG: "" },
      windowsHide: true,
    });
    const { status: code, stdout, stderr } = call;
    console.log(JSON.stringify({ code, stdout, stderr }));
  }
  process.exit(0);
}
if (args.includes("--close")) {
  if (mode === "close-incomplete") {
    console.error(
      `error: session ${session} was not closed completely: browser processes may still be running\npid 42 is still running`,
    );
    process.exit(1);
  }
  console.log(`session ${session} closed`);
  process.exit(0);
}
if (args[0] === "shot") {
  if (mode === "shot-error") {
    console.error("the browser closed");
    process.exit(1);
  }
  const out = args.find((arg) => arg.startsWith("--out=")).slice(6);
  writeFileSync(out, Buffer.alloc(Number(process.env.FAKE_BYKIT_SHOT_BYTES ?? 8), 7));
  process.exit(0);
}
if (args.includes("--click=#missing")) {
  console.error("timed out after 10s while waiting for #missing (raise --timeout)");
  process.exit(1);
}
if (args.includes("--press=Nope")) {
  console.error("--press expects a character or Enter");
  process.exit(2);
}
if (mode === "page-error") {
  console.log(`Fixture · http://127.0.0.1/ · 1280×900 · session ${session}`);
  console.error("page script failed: ReferenceError: missing is not defined");
  process.exit(1);
}
if (mode === "invalid") {
  console.error(`session ${session} has no page yet: give a URL`);
  process.exit(2);
}
if (mode === "crash") process.exit(3);
if (mode === "hang") setTimeout(() => process.exit(0), 60_000);
else if (mode === "big") {
  process.stdout.write(`${"x".repeat(50_000)}\n`);
} else {
  // One invalid UTF-8 byte must not drop the line after it.
  process.stdout.write(Buffer.from([0xff, 0x0a]));
  console.log(`Fixture · http://127.0.0.1/ · 1280×900 · session ${session}`);
  console.log("--- text body ---\nhello");
}
