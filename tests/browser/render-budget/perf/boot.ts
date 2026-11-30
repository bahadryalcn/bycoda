import { installProbe } from "./probe";
import { FakeHost } from "./fake-host";
import { FakeNative } from "./fake-tauri";
import type { FixtureConfig } from "./config";

// Runs before any application module: the Tauri boundary and the probe must exist when the app's
// modules evaluate, because some of them call into Tauri at import time.

export const probe = installProbe();

export const config = JSON.parse(
  new URLSearchParams(location.search).get("cfg") ?? "null",
) as FixtureConfig | null;
if (!config) throw new Error("fixture needs ?cfg=<FixtureConfig json>");

export function buildHost(): FakeHost {
  const host = new FakeHost(config!.seed);
  for (let index = 0; index < config!.openSessions; index++)
    host.addSession(index, config!.transcriptBlocks);
  if (config!.sidebarRows > config!.openSessions)
    host.addListRows(config!.sidebarRows, config!.openSessions);
  return host;
}

export const host = buildHost();
export const native = new FakeNative(host);
native.onSearchReply = (time) => probe.noteSearchReply(time);
native.install();
