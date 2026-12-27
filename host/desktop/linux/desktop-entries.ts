import { posix } from "node:path";
import { foldOcrText, type ByPilotAppEntry } from "../bypilot-windows";

export type LinuxAppRecord = {
  entry: ByPilotAppEntry;
  /** Every name the app answers to: all translations, the executable and the entry id. */
  names: string[];
};

export type LinuxDirEntry = { name: string; isDirectory(): boolean };

type Ports = {
  readDir(path: string): Promise<LinuxDirEntry[]>;
  readFile(path: string): Promise<Buffer>;
  homeDir: string;
  env: NodeJS.ProcessEnv;
};

const MAX_ENTRY_BYTES = 256 * 1024;
const RUNNERS =
  /^(?:env|sh|bash|dash|zsh|python[\d.]*|perl|ruby|node|java|electron\d*|mono|wine|flatpak|snap|gtk-launch|gio|xdg-open|dbus-launch|pkexec|sudo)$/;

/** Application folders in precedence order: the first entry with an id wins, also when it
 * hides the app. */
function applicationRoots({ homeDir, env }: Pick<Ports, "homeDir" | "env">) {
  const dataHome = env.XDG_DATA_HOME || posix.join(homeDir, ".local/share");
  const dataDirs = (env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":");
  return [
    ...new Set(
      [
        dataHome,
        posix.join(dataHome, "flatpak/exports/share"),
        ...dataDirs,
        "/var/lib/flatpak/exports/share",
        "/var/lib/snapd/desktop",
      ]
        .filter((dir) => posix.isAbsolute(dir))
        .map((dir) => posix.join(dir, "applications")),
    ),
  ];
}

/** Locale keys a desktop file may use for the owner's language, most specific first. */
function localeKeys(env: NodeJS.ProcessEnv) {
  const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG || "";
  const [full] = locale.split(/[.@]/);
  const [language] = full.split("_");
  return [...new Set([full, language])].filter((key) => key && key !== "C" && key !== "POSIX");
}

/** The program an Exec line runs, past `env` settings and the flatpak runner. */
function executableOf(exec: string) {
  const tokens = (exec.match(/"(?:[^"\\]|\\.)*"|\S+/g) ?? []).map((token) =>
    token.replace(/^"|"$/g, ""),
  );
  let index = 0;
  if (posix.basename(tokens[0] ?? "") === "env") index = 1;
  while (/^[A-Za-z_]\w*=/.test(tokens[index] ?? "")) index++;
  const program = posix.basename(tokens[index] ?? "");
  if (program === "flatpak" && tokens[index + 1] === "run")
    return tokens.slice(index + 2).find((token) => !token.startsWith("-")) ?? program;
  return program;
}

function parseDesktopEntry(
  text: string,
  path: string,
  id: string,
  locales: string[],
): LinuxAppRecord | undefined {
  const fields = new Map<string, string>();
  let main = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("[")) {
      main = line.trim() === "[Desktop Entry]";
      continue;
    }
    const separator = line.indexOf("=");
    if (!main || separator < 1 || line.startsWith("#")) continue;
    fields.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
  }
  const name = fields.get("Name");
  if (
    !name ||
    fields.get("Type") !== "Application" ||
    fields.get("NoDisplay") === "true" ||
    fields.get("Hidden") === "true"
  )
    return undefined;
  const program = executableOf(fields.get("Exec") ?? "");
  // A runner starts many apps, so it identifies none of them.
  const executable = RUNNERS.test(program) ? "" : program;
  const translations = [...fields].filter(([key]) => key.startsWith("Name["));
  const own = locales.map((locale) => fields.get(`Name[${locale}]`));
  // A running app may report its program, entry id or window class. Of the translations only
  // the owner's language is returned: apps ship dozens of them.
  const aliases = [...new Set([...own, executable, id, fields.get("StartupWMClass")])].filter(
    (alias): alias is string => !!alias && alias !== name,
  );
  return {
    entry: {
      name,
      ...(executable ? { executable } : {}),
      path,
      ...(aliases.length ? { aliases } : {}),
    },
    names: [
      ...new Set([name, executable, id, ...translations.map(([, value]) => value)].filter(Boolean)),
    ],
  };
}

export async function scanDesktopEntries(ports: Ports): Promise<LinuxAppRecord[]> {
  const locales = localeKeys(ports.env);
  const seen = new Set<string>();
  const records: LinuxAppRecord[] = [];
  const walk = async (dir: string, prefix: string, depth: number) => {
    const entries = await ports.readDir(dir).catch(() => []);
    for (const entry of entries) {
      const path = posix.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < 2) await walk(path, `${prefix}${entry.name}-`, depth + 1);
        continue;
      }
      if (!entry.name.endsWith(".desktop")) continue;
      const id = prefix + entry.name.slice(0, -".desktop".length);
      if (seen.has(id)) continue;
      const bytes = await ports.readFile(path).catch(() => undefined);
      if (!bytes || bytes.length > MAX_ENTRY_BYTES) continue;
      seen.add(id);
      const record = parseDesktopEntry(bytes.toString("utf8"), path, id, locales);
      if (record) records.push(record);
    }
  };
  for (const root of applicationRoots(ports)) await walk(root, "", 0);
  return records;
}

const appNameOrder = new Intl.Collator(undefined, { sensitivity: "base" });

/** Exact name first, then prefix, then substring, over every name of the app. */
export function filterLinuxApps(
  records: readonly LinuxAppRecord[],
  query: string | undefined,
  limit: number,
): ByPilotAppEntry[] {
  const needle = foldOcrText(query?.trim() ?? "");
  const ranked = records.flatMap(({ entry, names }) => {
    if (!needle) return [{ entry, rank: 0 }];
    let rank = 3;
    for (const name of names) {
      const folded = foldOcrText(name);
      if (folded === needle) rank = 0;
      else if (folded.startsWith(needle)) rank = Math.min(rank, 1);
      else if (folded.includes(needle)) rank = Math.min(rank, 2);
    }
    return rank < 3 ? [{ entry, rank }] : [];
  });
  ranked.sort((a, b) => a.rank - b.rank || appNameOrder.compare(a.entry.name, b.entry.name));
  return ranked.slice(0, limit).map(({ entry }) => ({ ...entry }));
}
