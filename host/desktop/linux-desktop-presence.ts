import type { DesktopPresence, PresenceCommand } from "./desktop-presence";

const unknown = { supported: false, locked: true } as const;
const locked = { supported: true, locked: true } as const;

async function screenLock(run: PresenceCommand): Promise<boolean | undefined> {
  for (const [bus, path] of [
    ["org.gnome.ScreenSaver", "/org/gnome/ScreenSaver"],
    ["org.freedesktop.ScreenSaver", "/ScreenSaver"],
    ["org.freedesktop.ScreenSaver", "/org/freedesktop/ScreenSaver"],
  ]) {
    const reply = await run(
      "/usr/bin/gdbus",
      ["call", "--session", "--dest", bus, "--object-path", path, "--method", bus + ".GetActive"],
      1200,
    ).catch(() => undefined);
    if (reply === undefined) continue;
    const match = /^\((true|false),\)$/.exec(reply.trim());
    return match ? match[1] === "true" : undefined;
  }
  return undefined;
}

async function linuxIdle(run: PresenceCommand, x11: boolean) {
  const reply = await run(
    "/usr/bin/gdbus",
    [
      "call",
      "--session",
      "--dest",
      "org.gnome.Mutter.IdleMonitor",
      "--object-path",
      "/org/gnome/Mutter/IdleMonitor/Core",
      "--method",
      "org.gnome.Mutter.IdleMonitor.GetIdletime",
    ],
    1200,
  ).catch(() => "");
  const idle =
    /^\(uint64 (\d+),\)$/.exec(reply.trim())?.[1] ??
    (x11 ? (await run("/usr/bin/xprintidle", [], 1000).catch(() => "")).trim() : "");
  return /^\d+$/.test(idle) && Number.isSafeInteger(Number(idle)) ? Number(idle) : undefined;
}

/** A user service may have no login session of its own. "auto" resolves the user's display
 * session. A negative logind hint alone cannot certify an unlocked desktop. */
export async function readLinuxDesktopPresence(
  run: PresenceCommand,
  uid: number,
  env: NodeJS.ProcessEnv,
): Promise<DesktopPresence> {
  if ((!env.DISPLAY && !env.WAYLAND_DISPLAY) || env.XDG_RUNTIME_DIR !== "/run/user/" + uid)
    return unknown;
  const session = env.XDG_SESSION_ID || "auto";
  if (!/^[a-zA-Z0-9_]{1,64}$/.test(session)) return unknown;
  const report = await run(
    "/usr/bin/loginctl",
    [
      "show-session",
      session,
      "--no-pager",
      "--property=User",
      "--property=Active",
      "--property=State",
      "--property=Remote",
      "--property=Type",
      "--property=Display",
      "--property=LockedHint",
    ],
    1500,
  );
  const fields = new Map<string, string>();
  for (const line of report.trim().split(/\r?\n/)) {
    const [name, value, extra] = line.split("=");
    if (!name || value === undefined || extra !== undefined || fields.has(name)) return unknown;
    fields.set(name, value);
  }
  const x11 = fields.get("Type") === "x11";
  if (
    fields.get("User") !== String(uid) ||
    fields.get("Remote") !== "no" ||
    fields.get("Active") !== "yes" ||
    fields.get("State") !== "active" ||
    (env.XDG_SESSION_TYPE && env.XDG_SESSION_TYPE !== fields.get("Type"))
  )
    return unknown;
  if (x11) {
    const display = fields.get("Display");
    if (!display || !/^:\d+$/.test(display) || env.DISPLAY?.replace(/\.0$/, "") !== display)
      return unknown;
  } else if (fields.get("Type") !== "wayland" || !/^wayland-\d+$/.test(env.WAYLAND_DISPLAY ?? "")) {
    return unknown;
  }
  if (fields.get("LockedHint") === "yes") return locked;
  if (fields.get("LockedHint") !== "no") return unknown;
  const [active, idleMs] = await Promise.all([screenLock(run), linuxIdle(run, x11)]);
  if (active === undefined) return unknown;
  if (active) return locked;
  return { supported: true, locked: false, ...(idleMs === undefined ? {} : { idleMs }) };
}
