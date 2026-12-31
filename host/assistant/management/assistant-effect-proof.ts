import { voiceToolCatalog } from "../../voice/voice-tools";
import { sameDesktopApp } from "../../desktop/desktop-control-permission";
import { roomManagementToolAllowed } from "./assistant-management-dispatch";
import {
  callReadOnly,
  effectEvidence,
  externalAnswer,
  NOT_EVIDENCE,
  observes,
  READING_INPUTS,
  row,
  rows,
  type EffectEvidence,
  type ScreenTarget,
} from "./assistant-turn-evidence";

/**
 * Which look can show which change. The rules read a tool's declared inputs, the receipt and the
 * target of a call, so a new tool needs no entry here. Where no read can show a change, its outcome
 * stays uncertain instead of blocking the request.
 */
type Row = Record<string, unknown>;
export type ProofCall = {
  family: string;
  action: string;
  input: Row;
  requestId: string;
  projectId?: string;
  accountId?: string;
};
type Tool = {
  family: string;
  action: string;
  area: string;
  accepts: ReadonlySet<string>;
  required: readonly string[];
  readOnly: boolean;
};

/** Screen input and windows share one area; files, clipboard and settings have their own state. */
function area(action: string): string {
  const parts = action.split(".");
  return parts[0] === "desktop" && ["files", "clipboard", "system"].includes(parts[1])
    ? `desktop.${parts[1]}`
    : parts[0];
}
let index: Map<string, Tool> | undefined;
/** Every tool a request may use here. A look that is refused could not settle anything. */
function tools(): Map<string, Tool> {
  index ??= new Map(
    voiceToolCatalog()
      .filter(
        ({ family, action }) =>
          roomManagementToolAllowed(family, action) ||
          roomManagementToolAllowed(family, action, "any-project"),
      )
      .map((tool) => {
        const schema = tool.inputSchema as { properties?: Row; required?: string[] };
        return [
          `${tool.family}:${tool.action}`,
          {
            family: tool.family,
            action: tool.action,
            area: area(tool.action),
            accepts: new Set(Object.keys(schema.properties ?? {})),
            required: schema.required ?? [],
            readOnly:
              !NOT_EVIDENCE.has(tool.action) &&
              callReadOnly({ family: tool.family, action: tool.action, input: {} }),
          },
        ];
      }),
  );
  return index;
}
const toolOf = (call: { family: string; action: string }) =>
  tools().get(`${call.family}:${call.action}`);
const sameArea = (a: { family: string; action: string }, b: { family: string; action: string }) =>
  a.family === b.family && area(a.action) === area(b.action);

/** Inputs that say where a call works. A read elsewhere cannot show it; the same place alone is not proof. */
const SCOPES = ["accountId", "projectId", "calendarId", "machineId", "root"] as const;
/** Inputs that name one thing. The unspecific ones mean something else in every area. */
const LOCAL_ADDRESS = /^(?:ids?|uid|path|name|url|item|key|parent|server|area|number)$/;
const isAddress = (key: string) =>
  key !== "requestId" &&
  !(SCOPES as readonly string[]).includes(key) &&
  (LOCAL_ADDRESS.test(key) || /[a-z]Ids?$/.test(key));
/** Inputs that steer a call and say nothing about its result. */
const isControl = (key: string) =>
  /^(?:requestId|action|kind|type|status|mode|scope|etag|expected.*|.*[rR]evision)$/.test(key) ||
  (SCOPES as readonly string[]).includes(key);
const CONTENT = /^(?:text|body|message|subject|content)$/;

/** A tool that forwards a named call addresses its target inside the forwarded arguments. */
const forwarded = (input: Row) => row(input.input) ?? row(input.arguments);
function argumentsOf(call: ProofCall): Row {
  const { input } = call;
  return {
    ...(forwarded(input) ?? input),
    ...((input.accountId ?? call.accountId)
      ? { accountId: input.accountId ?? call.accountId }
      : {}),
    ...((input.projectId ?? call.projectId)
      ? { projectId: input.projectId ?? call.projectId }
      : {}),
  };
}
const plain = (text: string) =>
  text
    .replace(/\\[nrt]/g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();
const plainValue = (value: unknown) => plain(JSON.stringify(value) ?? "");
type Leaf = { key: string; text: string };
/** What the call itself wrote or named, as text a result can contain. */
function ownValues(value: unknown, requestId = "", key = "", depth = 0): Leaf[] {
  if (depth > 5) return [];
  if (Array.isArray(value))
    return value.slice(0, 50).flatMap((item) => ownValues(item, requestId, key, depth + 1));
  const entries = row(value);
  if (entries)
    return Object.entries(entries).flatMap(([name, item]) =>
      isControl(name) ? [] : ownValues(item, requestId, name, depth + 1),
    );
  if (typeof value !== "string" || value === requestId || value.trim().length < 3) return [];
  // The start is enough: lists and search results shorten long texts.
  return [{ key, text: plain(JSON.stringify(value).slice(1, -1).trim()).slice(0, 60).trim() }];
}
const contains = (result: string, values: Leaf[], needed: number) =>
  values.length > 0 && values.filter(({ text }) => result.includes(text)).length >= needed;

/** The read asks for a stretch of time in which the change lies. */
function coversTime(read: Row, own: Leaf[]): boolean {
  const from = Date.parse(String(read.start ?? read.from ?? read.startDate ?? ""));
  const to = Date.parse(String(read.end ?? read.to ?? read.endDate ?? ""));
  return own.some(({ text }) => {
    const at = /^\d{4}-\d{2}-\d{2}/.test(text) ? Date.parse(text.toUpperCase()) : Number.NaN;
    return at >= from && at <= to;
  });
}
/** A list that says it ended, without a filter: what it lacks does not exist. */
function wholeList(read: Row, result: string): boolean {
  return (
    !read.query &&
    !read.search &&
    !read.cursor &&
    !read.offset &&
    /"next(?:offset|cursor)":null/.test(result) &&
    !/"next(?:offset|cursor)":(?!null)|"(?:truncated|partial)":true/.test(result)
  );
}
/** A read that finds an earlier request by its identity. */
const isReceipt = (tool: Tool) =>
  tool.readOnly && tool.required.length === 1 && tool.required[0] === "requestId";

/** One catalog tool for every tool of every external server. Its schema says nothing about them. */
const EXTERNAL_CALL = "mcp.tools.call";
type Sight =
  /** The read can show the changed target, whatever it says about it. */
  | "settles"
  /** The right place, but it cannot tell whether this change happened. */
  | "near"
  | undefined;
function serviceSight(effect: ProofCall, read: ProofCall, value: unknown): Sight {
  if (Object.values(read.input).includes(effect.requestId)) return "settles";
  const [changed, asked] = [argumentsOf(effect), argumentsOf(read)];
  const external = effect.action === EXTERNAL_CALL && read.action === EXTERNAL_CALL;
  const near = sameArea(effect, read);
  const siblings = [...tools().values()].filter((tool) => tool.readOnly && sameArea(tool, effect));
  // The reading mode of the same tool counts too, such as the clipboard's own "get".
  const unreadable = !siblings.length && effect.action !== read.action;
  if (effect.action === read.action && !external && !Object.keys(changed).some(isAddress))
    return "settles";
  const accepts = toolOf(read)?.accepts ?? new Set<string>();
  // An account overview knows nothing about what happened inside an account.
  const outside =
    near &&
    changed.accountId !== undefined &&
    asked.accountId === undefined &&
    !accepts.has("accountId");
  for (const scope of SCOPES) {
    if (changed[scope] === undefined) continue;
    if (asked[scope] !== undefined && asked[scope] !== changed[scope]) return;
  }
  const own = ownValues(changed, effect.requestId);
  const result = plainValue(value);
  const content = own.filter(({ key }) => CONTENT.test(key));
  // In an outside account the changed item is often another one than the item the call named: a reply
  // is not the message it answers. There the content itself has to be seen.
  const elsewhere = changed.accountId !== undefined && content.length > 0;
  const shown = elsewhere
    ? contains(result, content, 1)
    : contains(
        result,
        own,
        near ? Math.min(2, Math.ceil(own.length / 2)) : Math.min(2, own.length),
      ) || own.some(({ key, text }) => /[a-z]Ids?$/.test(key) && result.includes(`"${text}"`));
  let hit = false,
    other = false;
  for (const key of Object.keys(changed).filter(isAddress)) {
    if (!near && !unreadable && LOCAL_ADDRESS.test(key)) continue;
    if (asked[key] === undefined) continue;
    if (JSON.stringify(asked[key]) === JSON.stringify(changed[key])) hit = true;
    else other = true;
  }
  if (shown) return "settles";
  if (other || outside) return;
  const nearest = near || unreadable ? "near" : undefined;
  if (!near && !hit) return nearest;
  const receipts =
    toolOf(effect)?.accepts.has("requestId") === true && siblings.some((tool) => isReceipt(tool));
  if (hit) return elsewhere || receipts ? "near" : "settles";
  const named = Object.entries(asked).some(
    ([key, item]) =>
      !isControl(key) &&
      typeof item === "string" &&
      item.trim().length >= 3 &&
      own.some(
        ({ text }) => text.includes(plain(item.trim())) || plain(item.trim()).includes(text),
      ),
  );
  if (named || coversTime(asked, own)) return "settles";
  // An overview that takes no input never got near a change with a receipt of its own.
  if (elsewhere || receipts) return accepts.size ? nearest : undefined;
  const addresses = Object.keys(changed).filter(isAddress);
  if (addresses.length && wholeList(asked, result)) return "settles";
  // Nobody here knows what that server's tool reads. A change that named nothing is all it can show.
  if (external) return own.length || addresses.length ? "near" : "settles";
  // Left out, an optional address reads the current one or all of them.
  if (addresses.some((key) => accepts.has(key))) return "settles";
  if (forwarded(effect.input) && !forwarded(read.input)) return nearest;
  if (changed.accountId !== undefined) return nearest;
  if (siblings.some((tool) => addresses.some((key) => tool.accepts.has(key)))) return nearest;
  // Nothing here can be asked about one target, so the area's own state is the best there is. An
  // input-free read counts only when the area has no other or it is about the state itself.
  return accepts.size > 0 ||
    siblings.every((tool) => tool.accepts.size === 0) ||
    /\.(?:status|state|diagnose)$/.test(read.action)
    ? "settles"
    : nearest;
}

/** Changes of windows as such, which a list of windows shows. Everything else is inside a window. */
const windowLevel = (call: ProofCall) =>
  ["desktop.launch", "desktop.open", "desktop.window"].includes(call.action) ||
  (call.action === "desktop.act" && String(call.input.action).endsWith("-window"));
const onScreen = (call: ProofCall) =>
  area(call.action) === "desktop" &&
  // Forgetting a saved workflow touches no window.
  !(call.action === "desktop.workflow" && call.input.action === "forget");
/** What an input typed, not the labels it aimed at. */
const typedText = ({ input }: ProofCall) =>
  ownValues(
    input.steps
      ? rows(input.steps)
          .filter(({ kind }) => kind === "type")
          .map(({ text }) => text)
      : input.text,
  );
type View = ScreenTarget & { listed?: ReadonlySet<string>; content: boolean };

type Effect = {
  call: ProofCall;
  uncertain: boolean;
  /** Someone looked in the right place, although it could not show this change. */
  looked: boolean;
  target: ScreenTarget;
  /** Windows first seen later than this may have been opened by the effect. */
  at: number;
};

/** What this request changed, and what has been seen of it since. */
export class TurnEvidence {
  private pending: Effect[] = [];
  /** Which window a snapshot showed. */
  private readonly snapshots = new Map<string, ScreenTarget>();
  private readonly windows = new Map<string, number>();
  private clock = 0;

  /** Effects of which nobody knows whether they happened. */
  get uncertain(): ProofCall[] {
    return this.pending.filter((effect) => effect.uncertain).map(({ call }) => call);
  }
  /** A change whose result nothing has shown yet. */
  get unproven(): boolean {
    return this.pending.length > 0;
  }
  /** What the model can read to see the changes that are still open. */
  get open(): { action: string; requestId: string; uncertain?: true; lookWith: string }[] {
    return this.pending.map(({ call, uncertain, target }) => ({
      action: call.action,
      requestId: call.requestId,
      ...(uncertain ? { uncertain: true as const } : {}),
      lookWith: waysToSee(call, target),
    }));
  }
  /** Uncertain effects that must be looked at before `change` may run. */
  blocks(change: ProofCall): ProofCall[] {
    return this.pending
      .filter((effect) => effect.uncertain && (!effect.looked || sameArea(effect.call, change)))
      .map(({ call }) => call);
  }

  /** A read answered. */
  look(call: ProofCall, value: unknown): void {
    if (observes(call, value)) this.settle(call, value);
    this.remember(value);
  }
  /**
   * A tool that the Hub trusts as a read answered for an external server. That trust rests on the
   * server's own word, so the answer counts only for changes on the same server.
   */
  lookOutside(call: ProofCall, value: unknown): void {
    if (!externalAnswer(value)) return;
    this.settle(
      call,
      value,
      (effect) => effect.action === EXTERNAL_CALL && effect.input.server === call.input.server,
    );
  }
  /** A changing call answered. */
  changed(call: ProofCall, value: unknown): EffectEvidence {
    const target = this.target(call, value);
    const evidence = effectEvidence(value, call.action, (seen) =>
      call.action === "desktop.workflow"
        ? endsWhereItChanged(rows(call.input.steps))
        : this.sameWindow(target, seen, this.clock),
    );
    if (evidence.effect === "none") {
      // An operator run that changed nothing can still have shown the window.
      if (row(row(row(value)?.data)?.observation)?.windowId) this.settle(call, value);
    } else this.add(call, evidence.effect === "uncertain", evidence.observed, target);
    this.remember(value);
    return evidence;
  }
  /** A changing call failed without proof that nothing happened. */
  failed(call: ProofCall, effect: "applied" | "uncertain"): void {
    this.add(call, effect === "uncertain", false, this.target(call, undefined));
  }

  private add(call: ProofCall, uncertain: boolean, observed: boolean, target: ScreenTarget) {
    const input = onScreen(call);
    // The next input in the same place continues the earlier one: one look shows them both.
    this.pending = this.pending.filter(
      (effect) =>
        effect.uncertain ||
        !input ||
        !onScreen(effect.call) ||
        !(
          windowLevel(effect.call) ||
          (effect.target.windowId && target.windowId
            ? effect.target.windowId === target.windowId
            : sameApp(effect.target, target))
        ),
    );
    if (!observed) this.pending.push({ call, uncertain, looked: false, target, at: this.clock });
  }
  private settle(
    read: ProofCall,
    value: unknown,
    concerns: (effect: ProofCall) => boolean = () => true,
  ) {
    const view = onScreen(read) ? this.view(read, value) : undefined;
    this.pending = this.pending.filter((effect) => {
      if (!concerns(effect.call)) return true;
      const sight = onScreen(effect.call)
        ? this.screenSight(effect, view, value)
        : serviceSight(effect.call, read, value);
      if (sight === "near") effect.looked = true;
      return sight !== "settles";
    });
  }
  private screenSight(effect: Effect, view: View | undefined, value: unknown): Sight {
    if (!view) {
      // Typed text that was saved can be read back from the file or record it went to.
      const typed = typedText(effect.call);
      return contains(plainValue(value), typed, typed.length) ? "settles" : undefined;
    }
    if (windowLevel(effect.call))
      return view.listed
        ? sameApp(effect.target, view)
          ? "settles"
          : undefined
        : this.sameWindow(effect.target, view, effect.at) || !effect.target.app
          ? "settles"
          : undefined;
    // A closed window can no longer be looked at. A list without it is the proof.
    if (view.listed)
      return effect.target.windowId &&
        sameApp(effect.target, view) &&
        !view.listed.has(effect.target.windowId)
        ? "settles"
        : undefined;
    return view.content && this.sameWindow(effect.target, view, effect.at) ? "settles" : undefined;
  }
  /** The same window, a whole screen, or one that appeared only after the effect. */
  private sameWindow(target: ScreenTarget, seen: ScreenTarget, at: number): boolean {
    if (seen.windowId && target.windowId)
      return (
        seen.windowId === target.windowId || (this.windows.get(seen.windowId) ?? Infinity) > at
      );
    if (seen.windowId && (this.windows.get(seen.windowId) ?? Infinity) > at) return true;
    return sameApp(target, seen);
  }
  private target(call: ProofCall, value: unknown): ScreenTarget {
    const { input } = call;
    const known = this.snapshots.get(String(input.snapshotId));
    if (known) return known;
    if (call.action !== "desktop.workflow") return screenTarget(input);
    const seen = screenTarget(row(row(value)?.data)?.observation);
    if (seen.windowId) return seen;
    return screenTarget(rows(input.steps).findLast((step) => step.windowId || step.app));
  }
  private view(call: ProofCall, value: unknown): View {
    const source = row(value);
    const { input } = call;
    if (call.action === "desktop.windows.list")
      return {
        ...screenTarget(input),
        listed: new Set(rows(source?.windows).map(({ id }) => String(id))),
        content: false,
      };
    const found = row(row(source?.waitResult)?.window);
    if (found)
      return {
        app: String(found.app),
        windowId: String(found.id),
        content: input.kind === "text",
      };
    if (input.scope === "screen") return { content: true };
    const shown = [
      source?.snapshot,
      source?.screenshot,
      row(source?.data)?.observation,
      this.snapshots.get(String(input.snapshotId)),
      input,
    ]
      .map(screenTarget)
      .find(({ app, windowId }) => app || windowId);
    return { ...shown, content: call.action !== "desktop.workflow" || input.action !== "history" };
  }
  private remember(value: unknown) {
    const source = row(value);
    const data = row(source?.data);
    this.clock++;
    const seen = [
      ...[source?.snapshot, source?.next, source?.screenshot, data?.observation].map(screenTarget),
      ...[...rows(source?.windows), ...rows(data?.windows)].map(({ app, id }) =>
        screenTarget({ app, windowId: id }),
      ),
    ];
    for (const { windowId } of seen)
      if (windowId && !this.windows.has(windowId)) this.windows.set(windowId, this.clock);
    for (const snapshot of [row(source?.snapshot), row(source?.next)])
      if (typeof snapshot?.snapshotId === "string")
        this.snapshots.set(snapshot.snapshotId, screenTarget(snapshot));
  }
}

function screenTarget(value: unknown): ScreenTarget {
  const source = row(value);
  return {
    ...(typeof source?.app === "string" ? { app: source.app } : {}),
    ...(typeof source?.windowId === "string" ? { windowId: source.windowId } : {}),
  };
}
/** Whether an operator run ends on the window of its last change. A step without one stays there. */
function endsWhereItChanged(steps: Row[]): boolean {
  const place: Row = {};
  let changed = "";
  for (const { kind, app, title, windowId } of steps) {
    if (app ?? title ?? windowId) Object.assign(place, { app, title, windowId });
    if (kind !== "read" && kind !== "wait") changed = JSON.stringify(place);
  }
  return changed === JSON.stringify(place);
}
/** An app that one side does not name is not a different one. */
const sameApp = (a: ScreenTarget, b: ScreenTarget) =>
  !a.app || !b.app || sameDesktopApp(a.app, b.app);

/** Words for the model: how to see the result of `call`, or that no tool shows it. */
export function waysToSee(call: ProofCall, target: ScreenTarget = {}): string {
  if (onScreen(call)) {
    const place = [target.app, target.windowId && `window ${target.windowId}`]
      .filter(Boolean)
      .join(", ");
    return windowLevel(call)
      ? "desktop.windows.list, or a look at the window"
      : `a look at ${place || "that window"}; desktop.windows.list if it closed`;
  }
  if (call.action === EXTERNAL_CALL)
    return `a read-only tool of the server ${JSON.stringify(call.input.server)} that shows this item`;
  return readsThatShow(call).slice(0, 3).join(", ") || "no tool shows it: say it is uncertain";
}
/** Reads of the same area that can be asked about this change, the most exact first. */
export function readsThatShow(call: ProofCall): string[] {
  const changed = argumentsOf(call);
  const addresses = Object.keys(changed).filter(isAddress);
  const family = [...tools().values()].filter(
    (tool) => tool.readOnly && tool.family === call.family,
  );
  const own = family.filter((tool) => sameArea(tool, call));
  // An area without reads is seen through a record of the same name elsewhere, if there is one.
  const reads = own.length
    ? own
    : family.filter((tool) => addresses.some((key) => tool.accepts.has(key)));
  const receipts = toolOf(call)?.accepts.has("requestId") ? reads.filter(isReceipt) : [];
  const exact = reads.filter((tool) => addresses.some((key) => tool.accepts.has(key)));
  const searches = reads.filter(
    ({ accepts }) => (accepts.has("query") || accepts.has("start")) && !accepts.has("requestId"),
  );
  const modes = READING_INPUTS[call.action];
  if (modes) return [`${call.action} (action ${modes.join(", ")})`];
  const ranked = [...new Set([...receipts, ...exact, ...searches])];
  return (ranked.length ? ranked : reads).map(({ action }) => action);
}
