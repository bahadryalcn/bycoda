type PointerPress = { button: "left" | "middle" | "right"; clickCount?: number };

type BrowserInputPage = {
  goBack?(options: { waitUntil: "commit"; timeout: number }): Promise<unknown>;
  goForward?(options: { waitUntil: "commit"; timeout: number }): Promise<unknown>;
  evaluate?: <T, A>(callback: (arg: A) => T, arg: A) => Promise<T>;
  mouse: {
    click(x: number, y: number, options?: { button?: "right"; clickCount?: number }): Promise<void>;
    wheel(x: number, y: number): Promise<void>;
    move?(x: number, y: number): Promise<void>;
    down?(options: PointerPress): Promise<void>;
    up?(options: PointerPress): Promise<void>;
  };
  keyboard: {
    type(text: string): Promise<void>;
    insertText?(text: string): Promise<void>;
    press(key: string): Promise<void>;
    down?(key: string): Promise<void>;
    up?(key: string): Promise<void>;
  };
};

const NAMED_KEYS = new Set([
  "Enter",
  "Tab",
  "Escape",
  "Backspace",
  "Delete",
  "Insert",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Space",
  "ContextMenu",
  "Pause",
  "PrintScreen",
  "Backquote",
  "Minus",
  "Equal",
  "BracketLeft",
  "BracketRight",
  "Backslash",
  "Semicolon",
  "Quote",
  "Comma",
  "Period",
  "Slash",
  ...Array.from({ length: 12 }, (_, index) => `F${index + 1}`),
]);

const KEY_NAMES = new Map([
  ...[...NAMED_KEYS].map((key) => [key.toLowerCase(), key] as const),
  ["esc", "Escape"],
  ["return", "Enter"],
  ["del", "Delete"],
  ["up", "ArrowUp"],
  ["down", "ArrowDown"],
  ["left", "ArrowLeft"],
  ["right", "ArrowRight"],
]);
const MODIFIER_NAMES = new Map([
  ["control", "Control"],
  ["ctrl", "Control"],
  ["alt", "Alt"],
  ["option", "Alt"],
  ["shift", "Shift"],
  ["meta", "Meta"],
  ["cmd", "Meta"],
  ["command", "Meta"],
]);

/**
 * The key press for a named key, letter or digit, alone or as a whole shortcut ("Control+K").
 * Everything else printable arrives as text.
 */
function keyPress(value: unknown, modifiers: string[]): string {
  const parts = typeof value === "string" ? value.split("+") : [];
  const last = parts.pop() ?? "";
  const key = /^[a-z0-9]$/i.test(last) ? last : KEY_NAMES.get(last.toLowerCase());
  const held = parts.map((part) => MODIFIER_NAMES.get(part.toLowerCase()));
  if (!key || held.includes(undefined))
    throw new Error(
      'Unsupported browser key. Send one key or shortcut, such as "Enter", "Escape", "ArrowDown", "F5" or "Control+K" (modifiers Control, Alt, Shift, Meta). Send other characters with kind "text".',
    );
  const all = [...new Set([...modifiers, ...held])];
  // With a modifier, a page expects event.key "k"; "K" would arrive as if Shift were held.
  return [...all, all.length && key.length === 1 ? key.toLowerCase() : key].join("+");
}

function inputModifiers(value: unknown): string[] {
  const modifiers = value ?? [];
  if (
    !Array.isArray(modifiers) ||
    modifiers.length > 4 ||
    new Set(modifiers).size !== modifiers.length ||
    modifiers.some((key) => !["Control", "Alt", "Shift", "Meta"].includes(key))
  )
    throw new Error("Unsupported browser key modifiers");
  return modifiers;
}

/** Temporarily holds modifiers for a mouse event and releases every key even on failure. */
async function withMouseModifiers(
  keyboard: BrowserInputPage["keyboard"],
  modifiers: string[],
  work: () => Promise<void>,
) {
  if (modifiers.length && (!keyboard.down || !keyboard.up))
    throw new Error("Pointer modifiers are unavailable on this host browser");
  const held: string[] = [];
  try {
    for (const key of modifiers) {
      await keyboard.down!(key);
      held.push(key);
    }
    await work();
  } finally {
    for (const key of held.reverse()) await keyboard.up!(key).catch(() => {});
  }
}

const CURSORS = new Set(
  "default pointer text wait progress help move grab grabbing crosshair not-allowed no-drop copy alias cell context-menu vertical-text zoom-in zoom-out all-scroll col-resize row-resize n-resize e-resize s-resize w-resize ne-resize nw-resize se-resize sw-resize ew-resize ns-resize nesw-resize nwse-resize none".split(
    " ",
  ),
);

/** The CSS cursor keyword the page shows at a point; never a page-supplied image URL. */
async function cursorAt(page: BrowserInputPage, x: number, y: number) {
  try {
    const cursor = await page.evaluate?.(
      (point) => {
        const view = globalThis as any;
        const element = view.document.elementFromPoint(point.x, point.y);
        if (!element) return "default";
        const value = String(view.getComputedStyle(element).cursor).split(",").pop()!.trim();
        return value === "auto" ? (element.isContentEditable ? "text" : "default") : value;
      },
      { x, y },
    );
    return typeof cursor === "string" && CURSORS.has(cursor) ? cursor : "default";
  } catch {
    // The document changed under the pointer; the next move reports it.
    return undefined;
  }
}

function position(
  params: Record<string, unknown>,
  viewport: { width: number; height: number },
  message: string,
) {
  const x = Number(params.x),
    y = Number(params.y);
  if (!(x >= 0 && x < viewport.width && y >= 0 && y < viewport.height)) throw new Error(message);
  return { x, y };
}

type CursorReport = (cursor: string) => void;
const cursorLookups = new WeakMap<
  BrowserInputPage,
  { next?: { x: number; y: number; report: CursorReport } }
>();

/** Looks up the cursor without holding input back: one lookup runs per page and only the newest
 * position waits for it. */
function cursorLater(page: BrowserInputPage, x: number, y: number, report: CursorReport) {
  const running = cursorLookups.get(page);
  if (running) {
    running.next = { x, y, report };
    return;
  }
  const lookup: { next?: { x: number; y: number; report: CursorReport } } = {
    next: { x, y, report },
  };
  cursorLookups.set(page, lookup);
  void (async () => {
    while (lookup.next) {
      const point = lookup.next;
      lookup.next = undefined;
      const cursor = await cursorAt(page, point.x, point.y);
      if (cursor) point.report(cursor);
    }
    cursorLookups.delete(page);
  })().catch(() => cursorLookups.delete(page));
}

/** The cursor for the reply, or nothing when the caller takes it later through `onCursor`. A
 * function cannot arrive over RPC, so only the Host's own input stream sets it. */
function reportedCursor(
  page: BrowserInputPage,
  params: Record<string, unknown>,
  x: number,
  y: number,
) {
  if (typeof params.onCursor !== "function") return cursorAt(page, x, y);
  cursorLater(page, x, y, params.onCursor as CursorReport);
  return undefined;
}

/** The only keys a streamed input may set: nothing that selects a browser, a file or an element. */
const STREAMED_KEYS = [
  "kind",
  "action",
  "x",
  "y",
  "button",
  "clickCount",
  "modifiers",
  "text",
  "key",
  "direction",
];
const MAX_QUEUED_INPUTS = 256;
const BUSY_RETRY_MS = 5;
const BUSY_LIMIT_MS = 2000;

type StreamedInput = { seq: number; params: Record<string, unknown> };

function parseStreamedInput(text: string): StreamedInput | undefined {
  let message: any;
  try {
    message = JSON.parse(text);
  } catch {
    return;
  }
  const { type, seq, leaseId, documentId, input } = message ?? {};
  const id = (value: unknown) => typeof value === "string" && value !== "" && value.length <= 128;
  if (
    type !== "input" ||
    !Number.isSafeInteger(seq) ||
    !id(leaseId) ||
    (documentId !== undefined && !id(documentId)) ||
    !input ||
    typeof input !== "object"
  )
    return;
  const params: Record<string, unknown> = {
    leaseId,
    ...(documentId ? { documentId } : {}),
  };
  for (const key of STREAMED_KEYS) if (input[key] !== undefined) params[key] = input[key];
  return { seq, params };
}

/** Joins a newer move or scroll into one that still waits, so a slow page never builds a backlog. */
function mergeInput(tail: StreamedInput | undefined, next: StreamedInput) {
  if (!tail) return false;
  const same = (key: string) => String(tail.params[key]) === String(next.params[key]);
  if (!["kind", "action", "modifiers", "leaseId", "documentId"].every(same)) return false;
  if (next.params.kind === "scroll") {
    for (const axis of ["x", "y"])
      tail.params[axis] = Math.max(
        -2000,
        Math.min(2000, Number(tail.params[axis] ?? 0) + Number(next.params[axis] ?? 0)),
      );
  } else if (
    next.params.kind === "hover" ||
    (next.params.kind === "pointer" && next.params.action === "move")
  )
    tail.params = next.params;
  else return false;
  tail.seq = next.seq;
  return true;
}

const releases = (params: Record<string, unknown>) =>
  params.kind === "pointer" && params.action === "up";

/**
 * Applies one viewer's streamed input in order, with no reply for success. `apply` is the same
 * `browser.input` call an RPC makes, so lease and document checks are identical. After a failure
 * the inputs behind it are dropped, except a pointer release.
 */
export function browserInputLane({
  apply,
  authorized,
  send,
}: {
  apply: (params: Record<string, unknown>) => Promise<unknown>;
  authorized: () => Promise<boolean>;
  send: (message: Record<string, unknown>) => void;
}) {
  let queue: StreamedInput[] = [];
  let running: Promise<void> | undefined;
  let closed = false;
  let held: Record<string, unknown> | undefined;
  let lastCursor = "";
  const onCursor = (cursor: string) => {
    if (closed || cursor === lastCursor) return;
    lastCursor = cursor;
    send({ type: "cursor", cursor });
  };
  const failed = (seq: number, message: string) => {
    queue = queue.filter((entry) => releases(entry.params));
    if (!closed) send({ type: "inputFailed", seq, message });
  };
  // The page is busy with another request for a moment (a status read, an agent step).
  const applyWhenFree = async (params: Record<string, unknown>) => {
    for (const started = performance.now(); ;) {
      try {
        return await apply(params);
      } catch (error) {
        if (
          (error as { code?: unknown }).code !== "BROWSER_BUSY" ||
          performance.now() - started > BUSY_LIMIT_MS
        )
          throw error;
        await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS));
      }
    }
  };
  const drain = async () => {
    while (queue.length && !closed) {
      const { seq, params } = queue.shift()!;
      try {
        if (!(await authorized()) || closed) return;
        const result = (await applyWhenFree({ ...params, onCursor })) as
          | { dialog?: unknown }
          | undefined;
        if (params.kind === "pointer" && params.action === "down") held = params;
        else if (releases(params)) held = undefined;
        // The page now holds a dialog; the viewer reads the status to show it.
        if (result?.dialog) failed(seq, "BROWSER_DIALOG_PENDING");
      } catch (error) {
        const { code, message } = error as { code?: unknown; message?: string };
        failed(seq, code === "BROWSER_DIALOG_PENDING" ? code : (message ?? "Browser input failed"));
      }
    }
  };
  const run = () => {
    running ??= drain().finally(() => {
      running = undefined;
      if (queue.length && !closed) run();
    });
  };
  return {
    /** False for a message that is not a streamed input. */
    push(text: string) {
      const entry = parseStreamedInput(text);
      if (!entry) return false;
      if (mergeInput(queue.at(-1), entry)) return true;
      if (queue.length >= MAX_QUEUED_INPUTS && !releases(entry.params))
        failed(entry.seq, "Browser input queue is full. Wait for pending actions, then try again.");
      else queue.push(entry);
      run();
      return true;
    },
    /** Drops waiting input and releases a button the viewer left pressed. Nothing is replayed. */
    close() {
      closed = true;
      queue = [];
      void (running ?? Promise.resolve())
        .then(async () => {
          if (held) await applyWhenFree({ ...held, action: "up" });
          held = undefined;
        })
        // The lease or the page ended with the viewer; nothing is left to release.
        .catch(() => {});
    },
  };
}

/** Applies one validated pointer, scroll, text or key action; pointer actions report the cursor. */
export async function applyBrowserInput(
  page: BrowserInputPage,
  params: Record<string, unknown>,
  viewport: { width: number; height: number },
) {
  if (params.kind === "history") {
    const direction = params.direction;
    if (direction !== "back" && direction !== "forward")
      throw new Error("Invalid browser history direction");
    const navigate = direction === "back" ? page.goBack : page.goForward;
    if (!navigate) throw new Error("Browser history is unavailable on this host browser");
    await navigate.call(page, { waitUntil: "commit", timeout: 10_000 });
  } else if (params.kind === "click") {
    const { x, y } = position(params, viewport, "Invalid click position");
    await page.mouse.click(x, y);
  } else if (params.kind === "doubleClick" || params.kind === "rightClick") {
    const { x, y } = position(params, viewport, "Invalid click position");
    if (params.kind === "doubleClick") await page.mouse.click(x, y, { clickCount: 2 });
    else await page.mouse.click(x, y, { button: "right" });
  } else if (params.kind === "hover") {
    const { x, y } = position(params, viewport, "Invalid hover position");
    if (!page.mouse.move) throw new Error("Pointer input is unavailable on this host browser");
    await page.mouse.move(x, y);
    return reportedCursor(page, params, x, y);
  } else if (params.kind === "pointer") {
    const { x, y } = position(params, viewport, "Invalid pointer position");
    const button = params.button ?? "left";
    if (button !== "left" && button !== "middle" && button !== "right")
      throw new Error("Invalid pointer button");
    if (!["move", "down", "up"].includes(String(params.action)))
      throw new Error("Unsupported pointer action");
    const clickCount = params.clickCount;
    if (clickCount !== undefined && clickCount !== 1 && clickCount !== 2 && clickCount !== 3)
      throw new Error("Invalid pointer click count");
    const modifiers = inputModifiers(params.modifiers);
    if (
      !page.mouse.move ||
      (params.action === "down" && !page.mouse.down) ||
      (params.action === "up" && !page.mouse.up)
    )
      throw new Error("Pointer input is unavailable on this host browser");
    const options = { button, ...(clickCount === undefined ? {} : { clickCount }) } as PointerPress;
    await withMouseModifiers(page.keyboard, modifiers, async () => {
      await page.mouse.move!(x, y);
      if (params.action === "down") await page.mouse.down!(options);
      else if (params.action === "up") await page.mouse.up!(options);
    });
    return reportedCursor(page, params, x, y);
  } else if (params.kind === "scroll") {
    const y = Number(params.y);
    const x = params.x === undefined ? 0 : Number(params.x);
    if (!Number.isFinite(x) || Math.abs(x) > 2000 || !Number.isFinite(y) || Math.abs(y) > 2000)
      throw new Error("Invalid scroll distance");
    await withMouseModifiers(page.keyboard, inputModifiers(params.modifiers), () =>
      page.mouse.wheel(x, y),
    );
  } else if (params.kind === "text") {
    if (typeof params.text !== "string" || params.text.length > 4096 || params.text.includes("\0"))
      throw new Error("Invalid browser text");
    if (page.keyboard.insertText) await page.keyboard.insertText(params.text);
    else await page.keyboard.type(params.text);
  } else if (params.kind === "key") {
    await page.keyboard.press(keyPress(params.key, inputModifiers(params.modifiers)));
  } else throw new Error("Unsupported browser input");
  return undefined;
}
