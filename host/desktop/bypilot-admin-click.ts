import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { ByPilotActionResult, ByPilotPointerInput } from "./bypilot-windows";

export type ClickAuthority = {
  signal: AbortSignal;
  authorize: () => Promise<boolean>;
};

const pixel = z.number().int().min(-2147483648).max(2147483647);
const preflight = z.object({
  ok: z.literal(false),
  code: z.literal("target-elevated"),
  delivery: z.literal("not_delivered"),
  pid: z.number().int().positive().max(0xffffffff),
  windowId: z.string().regex(/^[1-9]\d{0,18}$/),
  x: pixel,
  y: pixel,
  left: pixel,
  top: pixel,
  right: pixel,
  bottom: pixel,
});

function failure(code: string, message: string, uncertain = false): ByPilotActionResult {
  return {
    ok: false,
    verified: false,
    delivery: uncertain ? "delivered_unverified" : "not_delivered",
    code,
    message,
  };
}

const expired = () =>
  failure("approval_expired", "The click expired or desktop control stopped. No click was sent.");

// The paired launcher ships beside the Host bundle. Never look in PATH, the
// workspace or a location specified by a tool, environment override or model.
async function packagedLauncher() {
  const folder = dirname(fileURLToPath(import.meta.url));
  const binary = join(folder, "bycoda-host-launcher.exe");
  const manifest = join(folder, "host-service-launcher.json");
  for (const [path, limit] of [
    [binary, 16 * 1024 * 1024],
    [manifest, 8192],
  ] as const) {
    const info = await lstat(path);
    if (
      !info.isFile() ||
      info.size > limit ||
      (await realpath(path)).toLowerCase() !== path.toLowerCase()
    )
      throw new Error("Invalid ByPilot helper path.");
  }
  const metadata = z
    .object({
      version: z.literal(1),
      target: z.literal("win32-" + process.arch),
      sha256: z.string(),
    })
    .parse(JSON.parse(await readFile(manifest, "utf8")));
  if (
    metadata.sha256 !==
    createHash("sha256")
      .update(await readFile(binary))
      .digest("hex")
  )
    throw new Error("ByPilot helper checksum mismatch.");
  return binary;
}

export async function requestAdminClick(
  input: ByPilotPointerInput,
  raw: unknown,
  authority: ClickAuthority,
  launcher = packagedLauncher,
  start = spawn,
): Promise<ByPilotActionResult | undefined> {
  if (
    input.target !== "window" ||
    !input.app?.trim() ||
    !["click", "right-click", "middle-click", "double-click"].includes(input.action)
  )
    return;
  const parsed = preflight.safeParse(raw);
  if (!parsed.success) return;
  const t = parsed.data;
  if (
    input.windowId !== t.windowId ||
    (input.pid !== undefined && input.pid !== t.pid) ||
    t.x < t.left ||
    t.x >= t.right ||
    t.y < t.top ||
    t.y >= t.bottom
  )
    return failure("target_changed", "The target window changed before Windows approval.");
  const { signal, authorize } = authority;
  const allowed = async () =>
    !signal.aborted && (await authorize().catch(() => false)) && !signal.aborted;
  if (!(await allowed())) return expired();
  let path: string;
  try {
    path = await launcher();
  } catch {
    return failure(
      "helper_unavailable",
      "Update the Windows Host to use ByPilot administrator clicks.",
    );
  }
  if (signal.aborted) return expired();
  // All arguments are fixed enums, numeric geometry or an opaque per-call nonce.
  const args = [
    "--bypilot-click",
    randomBytes(16).toString("hex"),
    t.windowId,
    ...[t.pid, t.x, t.y, t.left, t.top, t.right, t.bottom].map(String),
    input.action,
  ];
  const child = start(path, args, { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  return new Promise<ByPilotActionResult>((resolve, reject) => {
    let granted = false;
    let finished = false;
    let ready = "";
    const finish = (result?: ByPilotActionResult) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (child.exitCode === null) child.kill();
      if (result) resolve(result);
      else
        reject(
          new Error("Click delivery is unknown. Inspect the window before taking another action."),
        );
    };
    const abort = () => finish(granted ? undefined : expired());
    const timer = setTimeout(abort, 35_000);
    signal.addEventListener("abort", abort, { once: true });
    child.once("error", abort);
    child.stdin.once("error", abort);
    child.stdout.once("error", abort);
    child.stdout.on("data", (data: Buffer) => {
      ready += data.toString("ascii");
      if (!"ready\n".startsWith(ready)) return abort();
      if (ready !== "ready\n") return;
      void allowed()
        .then((ok) => {
          if (finished) return;
          if (!ok || signal.aborted) return abort();
          granted = true;
          child.stdin.end("allow\n");
        })
        .catch(abort);
    });
    child.once("close", (code) => {
      switch (code) {
        case 0:
          return finish(
            granted ? { ok: true, verified: false, delivery: "delivered_unverified" } : undefined,
          );
        case 41:
          return finish(
            failure(
              "owner_cancelled",
              "Windows approval or input was cancelled. Do not retry automatically.",
            ),
          );
        case 42:
          return finish(
            failure(
              "target_changed",
              "The window moved, lost focus or is covered. Refresh the target.",
            ),
          );
        case 43:
          return finish(failure("input_blocked", "Windows blocked the administrator click."));
        case 44:
          return finish(
            failure(
              "partial_input",
              "Only part of the click was sent. Inspect the window before continuing.",
              true,
            ),
          );
        case 45:
          return finish(expired());
        default:
          return finish(
            granted
              ? undefined
              : failure(
                  "helper_unavailable",
                  "ByPilot administrator clicks are unavailable on this Host.",
                ),
          );
      }
    });
    if (signal.aborted) abort();
  });
}
