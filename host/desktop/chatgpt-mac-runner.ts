import { randomUUID } from "node:crypto";
import { z } from "zod";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { AGENT_DESKTOP_PROTOCOL } from "../../src/shared/model/host-contracts/desktop-control";
import { chatGptKeys, openComputerUse } from "./chatgpt-input";
import { cuaActionEnvelope, cuaKeys } from "./cua-driver-runner";
import type { DesktopRunner } from "./desktop-control-runner";

type Session = ReturnType<typeof openComputerUse>;
type Row = { depth: number; line: string; text: string };
type Seen = { app: string; title: string; rows: Row[] };

const IDLE_MS = 2 * 60_000;
const RETRY_MS = 60_000;
const MARK = "\u0001bycoda:";
const rowPattern = /^(\t*)(\d+) (.*)$/;
/** ChatGPT names controls in the system language, so role names cannot tell a secret apart. */
const secret = /password|passphrase|secure text|şifre|parola|güvenli metin/i;

/** Rows are numbered in order, so a line that breaks the order belongs to the text above it. */
export function parseMacState(
  state: string,
): { title: string; app: string; rows: Row[] } | undefined {
  const [header, ...lines] = state.split("\n");
  const named = /^Window: "(.*)", App: (.+)\.$/.exec(header);
  if (!named) return undefined;
  const rows: Row[] = [];
  for (const line of lines) {
    const row = rowPattern.exec(line);
    if (row && Number(row[2]) === rows.length)
      rows.push({ depth: row[1].length, line: row[3], text: row[3] });
    else if (/^(?:Selected:|Note:|The focused UI element)/.test(line)) break;
    else if (rows.length && line.trim()) rows[rows.length - 1].text += `\n${line.trim()}`;
  }
  return { title: named[1], app: named[2], rows };
}

const shownText = (row: Row) =>
  secret.test(row.text) ? row.text.replace(/(Value: )[\s\S]*$/, "$1[redacted:password]") : row.text;

type Node = { text: string; ref_id: string; children: Node[] };
function macTree(rows: Row[], id: string) {
  const root: { children: Node[] } = { children: [] };
  const path: { children: Node[] }[] = [root];
  rows.forEach((row, index) => {
    const node: Node = { text: shownText(row), ref_id: `@${id}:e${index}`, children: [] };
    const depth = Math.min(row.depth, path.length - 1);
    path[depth].children.push(node);
    path.length = depth + 1;
    path.push(node);
  });
  return root.children.length === 1 ? root.children[0] : { role: "window", ...root };
}

const windowSchema = z.object({
  data: z.array(
    z.object({ id: z.string(), title: z.string(), is_focused: z.boolean().optional() }).loose(),
  ),
});

/** Finds the same row again and acts on it in one step. A changed window or row sends nothing. */
const actCell = (seen: Seen, row: Row | undefined, index: number, action: string) => String.raw`
const state = await app.getAXState({emit:false, disableDiffing:true});
const lines = state.split("\n");
const rows = [];
for (const line of lines.slice(1)) {
  const hit = /^\t*(\d+) (.*)$/.exec(line);
  if (hit && Number(hit[1]) === rows.length) rows.push(hit[2]);
}
const wanted = ${JSON.stringify(row?.line ?? null)};
let at = ${index};
if (wanted !== null && rows[at] !== wanted) {
  const same = rows.flatMap((text, i) => text === wanted ? [i] : []);
  at = same.length === 1 ? same[0] : -1;
}
if (at < 0 || !lines[0].startsWith(${JSON.stringify(`Window: "${seen.title}", App: `)})) {
  nodeRepl.write(${JSON.stringify(MARK + "stale")});
} else {
  ${action}
  nodeRepl.write(${JSON.stringify(MARK + "sent")});
}`;

/** ChatGPT presses, clicks and types in the background; a missing entry stays with the helper. */
function actionCode(command: string, text: string, flag: (name: string) => string | undefined) {
  const value = JSON.stringify(text);
  switch (command) {
    case "click":
    case "toggle":
      return "await app.click(at);";
    case "double-click":
      return "await app.click(at, {clickCount: 2});";
    case "right-click":
      return 'await app.click(at, {mouseButton: "right"});';
    case "type":
      return `await app.click(at); await app.typeText(${value});`;
    case "set-value":
      return `await app.setValue(at, ${value});`;
    case "clear":
      return 'await app.setValue(at, "");';
    case "expand":
      return 'await app.performSecondaryAction(at, "Expand");';
    case "collapse":
      return 'await app.performSecondaryAction(at, "Collapse");';
    case "scroll":
      return `await app.scroll(at, ${JSON.stringify(flag("direction"))}, ${Number(flag("amount") ?? 1)});`;
  }
}

/** On macOS ChatGPT Computer Use can observe and act by itself. It reads large windows that keep
 * the accessibility helper past its deadline, and works while the app stays in the background.
 * Everything it does not offer, and every observation it cannot make, goes to `native`. */
export function createChatGptMacRunner(native: DesktopRunner, open = openComputerUse) {
  const seen = new Map<string, Seen>();
  let session: Session | undefined;
  let app = "";
  let bound = "";
  let check: () => Promise<void> = async () => {};
  let idle: ReturnType<typeof setTimeout> | undefined;
  let failedAt: number | undefined;

  const close = () => {
    clearTimeout(idle);
    const old = session;
    session = undefined;
    bound = "";
    void old?.close().catch(() => undefined);
  };
  /** Runs a cell against the wanted app and returns what it wrote. */
  const cell = async (target: string, code: string, sending?: () => void) => {
    clearTimeout(idle);
    app = target;
    if (!session || session.closed) {
      bound = "";
      session = open({ check: () => check(), app: () => app });
      if (!(await session.connect())) throw new Error("Computer Use is unavailable.");
    }
    if (bound !== target) {
      await session.cell(`var app = await cua.getApp(${JSON.stringify(target)});`);
      bound = target;
    }
    const written = (await session.cell(code, sending)).join("");
    idle = setTimeout(close, IDLE_MS);
    idle.unref?.();
    const at = written.lastIndexOf(MARK);
    return at < 0 ? undefined : written.slice(at + MARK.length);
  };
  const answer = (command: string, data: unknown) => ({
    stdout: JSON.stringify({ version: AGENT_DESKTOP_PROTOCOL, ok: true, command, data }),
    exitCode: 0,
  });
  const refuse = (command: string, code: string) => ({
    stdout: JSON.stringify({
      version: AGENT_DESKTOP_PROTOCOL,
      ok: false,
      command,
      error: { code, disposition: { delivery: "not_delivered", retry: "safe" } },
    }),
    exitCode: 1,
  });

  const run: DesktopRunner = async (binary, args, options) => {
    if (!options.useChatGpt) return native(binary, args, options);
    const rest = args[0] === "--session" ? args.slice(2) : args;
    const headed = rest[0] === "--headed";
    const [command, ...tail] = headed ? rest.slice(1) : rest;
    const flag = (name: string) => {
      const at = tail.findIndex((arg) => arg === `--${name}` || arg.startsWith(`--${name}=`));
      if (at < 0) return undefined;
      return tail[at] === `--${name}` ? tail[at + 1] : tail[at].slice(name.length + 3);
    };
    const { signal } = options;
    check = async () => {
      signal.throwIfAborted();
      if (headed) await options.checkInput?.();
      signal.throwIfAborted();
    };
    // Only the running command may be stopped, never an idle session.
    const stop = () => close();
    signal.addEventListener("abort", stop, { once: true });
    try {
      // Role names follow the system language here, and a row holds more than the exact name.
      const words = ["name", "text"].flatMap((name) => flag(name)?.toLowerCase() ?? []);
      const search =
        command === "find" && words.length && !flag("role") && !tail.includes("--exact");
      if (command === "snapshot" || search) {
        if (failedAt !== undefined && elapsedSince(failedAt) < RETRY_MS)
          return native(binary, args, options);
        const observed = await observe(flag("app")!, flag("window-id")).catch(() => {
          close();
          failedAt = monotonicNow();
          return undefined;
        });
        signal.throwIfAborted();
        if (!observed) return native(binary, args, options);
        if (!search) return answer(command, observed);
        const { snapshot_id } = observed;
        const matches = seen.get(snapshot_id)!.rows.flatMap((row, index) => {
          const name = shownText(row).slice(0, 4000);
          return words.every((word) => name.toLowerCase().includes(word))
            ? [
                {
                  ref_id: `@${snapshot_id}:e${index}`,
                  role: "element",
                  name,
                  value: null,
                  states: [],
                  interactive: true,
                },
              ]
            : [];
        });
        return answer(command, {
          snapshot_id,
          matches: matches.slice(0, 50),
          truncated: matches.length > 50,
        });
      }
      const separator = tail.indexOf("--");
      const [first, text = ""] = separator < 0 ? [] : tail.slice(separator + 1);
      const target = command === "press" ? latest(flag("app")!) : first && seenRef(first);
      if (!target)
        return tail.some((arg) => /^(?:--element=)?@c[0-9a-f]{12}:/.test(arg))
          ? refuse(command, "unsupported_action")
          : native(binary, args, options);
      // ChatGPT on macOS names the command key without a side.
      const keys =
        command === "press"
          ? chatGptKeys(cuaKeys(first))?.replaceAll("Super_L", "super")
          : undefined;
      if (command === "press" && !keys) return native(binary, args, options);
      const code = keys
        ? `await app.pressKey(${JSON.stringify(keys)});`
        : actionCode(command, text, flag);
      if (!code) return refuse(command, "unsupported_action");
      let sent = false;
      const result = await cell(
        target.seen.app,
        actCell(target.seen, target.row, target.index, code),
        () => {
          sent = true;
        },
      ).catch(() => {
        close();
        return undefined;
      });
      if (result === "stale") return refuse(command, "target_changed");
      if (!result && !sent) return refuse(command, "chatgpt_unavailable");
      const envelope = cuaActionEnvelope(command, result === "sent" ? {} : { isError: true });
      return { stdout: JSON.stringify(envelope), exitCode: envelope.ok ? 0 : 1 };
    } finally {
      signal.removeEventListener("abort", stop);
    }

    /** Undefined when ChatGPT shows another window of the app than the wanted one. */
    async function observe(target: string, windowId?: string) {
      const listed = await native(
        binary,
        [...args.slice(0, args.length - rest.length), "list-windows", `--app=${target}`],
        options,
      );
      const windows = windowSchema.safeParse(JSON.parse(listed.stdout)).data?.data;
      if (!windows?.length) return undefined;
      const state = await cell(
        target,
        `nodeRepl.write(${JSON.stringify(MARK)} + await app.getAXState({emit:false, disableDiffing:true}));`,
      );
      const parsed = state === undefined ? undefined : parseMacState(state);
      if (!parsed?.rows.length) return undefined;
      const named = windows.filter((window) => window.title === parsed.title);
      const shown =
        windows.length === 1
          ? windows[0]
          : named.length === 1
            ? named[0]
            : named.find((window) => window.is_focused);
      if (!shown || (windowId && shown.id !== windowId)) return undefined;
      const id = `c${randomUUID().replaceAll("-", "").slice(0, 12)}`;
      if (seen.size >= 100) seen.delete(seen.keys().next().value!);
      seen.set(id, { app: target, title: parsed.title, rows: parsed.rows });
      return {
        app: parsed.app,
        window: { id: shown.id, title: parsed.title },
        snapshot_id: id,
        complete: true,
        tree: macTree(parsed.rows, id),
      };
    }
  };
  const seenRef = (ref: string) => {
    const match = /^@(c[0-9a-f]{12}):e(\d+)$/.exec(ref);
    const from = match && seen.get(match[1]);
    const row = from ? from.rows[Number(match[2])] : undefined;
    return from && row ? { seen: from, row, index: Number(match[2]) } : undefined;
  };
  const latest = (target: string) => {
    const from = [...seen.values()].findLast((entry) => entry.app === target);
    return from && { seen: from, row: undefined, index: 0 };
  };
  return Object.assign(run, { close });
}
