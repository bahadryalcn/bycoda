import { randomUUID } from "node:crypto";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import {
  VOICE_WINDOW_STALE_MS,
  VOICE_WINDOW_WAIT_MS,
  type VoiceWindowItem,
  type VoiceWindowRequest,
  type VoiceWindowTool,
} from "../../src/shared/model/host-contracts/voice-window";
import { ChangeSignal } from "../changeSignal";
import type { VoiceWorkEvent } from "../../src/shared/model/host-contracts/assistant";
import { VoiceToolError } from "./voice-tool-error";

/** A window that took a call has this long, until it says that it waits for the owner. */
const CALL_LIMIT_MS = 40_000;
const MAX_ITEMS = 200;
const MAX_CALLS = 32;
/** A description this short is enough to choose from the list; the full tool follows by name. */
const SUMMARY_CHARS = 200;

type Unnumbered<T> = T extends { seq: number } ? Omit<T, "seq"> : never;
type Item = Unnumbered<VoiceWindowItem>;
export type VoiceWindowResult = { value: unknown; projectPaths: string[] };
type Call = {
  seq: number;
  readOnly: boolean;
  at: number;
  waitsForOwner: boolean;
  resolve(result: VoiceWindowResult): void;
  reject(error: Error): void;
};
type Window = {
  windowId: string;
  device: string;
  tools: VoiceWindowTool[];
  items: VoiceWindowItem[];
  /** Everything up to here was handed to the window at least once. */
  delivered: number;
  seq: number;
  seenAt: number;
  polls: number;
  calls: Map<string, Call>;
  signal: ChangeSignal;
};
type Context = { authorized(): boolean | Promise<boolean>; signal?: AbortSignal };

/**
 * The live voice windows, one per conversation. A window belongs to the device that opened it, and
 * only a request from that same device may use it. The window keeps its own checks: what it offers
 * is what the owner could do there with a click, never more authority.
 */
export class VoiceWindows {
  private readonly windows = new Map<string, Window>();
  private unfollow?: () => void;
  constructor(
    /** Progress of running requests in every conversation of this Host. */
    private readonly follow?: (
      listener: (work: { threadId: string; event: VoiceWorkEvent }) => void,
    ) => () => void,
    private readonly now: () => number = monotonicNow,
  ) {}

  private current(threadId: string, device: string): Window | undefined {
    const window = this.windows.get(threadId);
    if (!window || window.device !== device) return undefined;
    if (!window.polls && elapsedSince(window.seenAt, this.now()) > VOICE_WINDOW_STALE_MS) {
      this.drop(threadId, window);
      return undefined;
    }
    return window;
  }
  attached(threadId: string, device: string): boolean {
    return !!this.current(threadId, device);
  }

  async request(
    input: VoiceWindowRequest,
    device: string,
    context: Context,
  ): Promise<{ items: VoiceWindowItem[] }> {
    if (input.op === "voice.window.next") return this.next(input, device, context);
    const window = this.windows.get(input.threadId);
    if (window?.windowId !== input.windowId || window.device !== device) return { items: [] };
    if (input.op === "voice.window.close") {
      this.drop(input.threadId, window);
      return { items: [] };
    }
    const call = window.calls.get(input.callId);
    if (!call) return { items: [] };
    if (input.waitsForOwner) {
      call.waitsForOwner = true;
      return { items: [] };
    }
    window.calls.delete(input.callId);
    window.items = window.items.filter(
      (item) => item.type !== "call" || item.callId !== input.callId,
    );
    try {
      const value: unknown = JSON.parse(input.output ?? "");
      if (input.image && !/^[A-Za-z0-9+/]+={0,2}$/.test(input.image.data))
        throw new Error("The picture is not base64.");
      call.resolve({
        // Like a screenshot: the turn takes the bytes out before the model reads the value.
        value: input.image ? { ...Object(value), image: input.image } : value,
        projectPaths: input.projectPaths ?? [],
      });
    } catch {
      call.reject(
        new VoiceToolError(
          "UNVERIFIED_RESULT",
          "The window's answer could not be read.",
          call.readOnly,
        ),
      );
    }
    return { items: [] };
  }

  private async next(
    input: Extract<VoiceWindowRequest, { op: "voice.window.next" }>,
    device: string,
    context: Context,
  ): Promise<{ items: VoiceWindowItem[] }> {
    let window = this.windows.get(input.threadId);
    if (!window || window.windowId !== input.windowId || window.device !== device) {
      // A newer window of this conversation takes over, for example after a reload.
      if (window) this.drop(input.threadId, window);
      window = {
        windowId: input.windowId,
        device,
        tools: [],
        items: [],
        // A window that outlived a Host restart must not skip the new items.
        delivered: input.after,
        seq: input.after,
        seenAt: this.now(),
        polls: 0,
        calls: new Map(),
        signal: new ChangeSignal(),
      };
      this.windows.set(input.threadId, window);
      // The end of a request comes with its own reply, where its disclosure is checked.
      this.unfollow ??= this.follow?.(({ threadId, event }) => {
        if (event.type === "step")
          this.notify(threadId, { type: "step", taskId: event.taskId, action: event.action });
      });
    }
    const own = window;
    if (input.tools) own.tools = input.tools;
    own.items = own.items.filter((item) => item.seq > input.after);
    own.seenAt = this.now();
    own.polls++;
    const deadline = Date.now() + VOICE_WINDOW_WAIT_MS;
    const gone = async () =>
      this.windows.get(input.threadId) !== own ||
      context.signal?.aborted === true ||
      !(await context.authorized());
    try {
      for (;;) {
        const version = own.signal.version;
        if (await gone()) return { items: [] };
        if (own.items.length || Date.now() >= deadline) {
          own.delivered = Math.max(own.delivered, own.items.at(-1)?.seq ?? 0);
          return { items: [...own.items] };
        }
        await own.signal.wait(deadline, gone, version, context.signal);
      }
    } finally {
      own.polls--;
      own.seenAt = this.now();
    }
  }

  /** Progress of a request in this conversation. It is lost when no window listens. */
  notify(threadId: string, item: Extract<Item, { type: "step" | "waiting_owner" }>) {
    const window = this.windows.get(threadId);
    if (window) this.push(window, item);
  }

  /** What the open window offers. Without `names` only a short line of each. */
  tools(threadId: string, device: string, names?: readonly string[]) {
    const { tools } = this.require(threadId, device);
    if (!names?.length)
      return {
        tools: tools.map(({ name, description, readOnly }) => ({
          name,
          readOnly,
          description: truncateGraphemes(description, SUMMARY_CHARS),
        })),
        next: "Read the exact input schema with names before using one.",
      };
    return {
      tools: tools
        .filter((tool) => names.includes(tool.name))
        .map((tool) => ({ ...tool, inputSchema: JSON.parse(tool.inputSchema) as unknown })),
      missing: names.filter((name) => !tools.some((tool) => tool.name === name)),
    };
  }

  async call(
    threadId: string,
    device: string,
    name: string,
    input: Record<string, unknown>,
    options: { readOnly: boolean; signal: AbortSignal; images?: boolean },
  ): Promise<VoiceWindowResult> {
    const window = this.require(threadId, device);
    const tool = window.tools.find((entry) => entry.name === name);
    if (!tool)
      throw new VoiceToolError("VOICE_TOOL_UNKNOWN", "The open window does not offer this.", true);
    if (options.readOnly !== tool.readOnly)
      throw new VoiceToolError(
        "VOICE_TOOL_INVALID_PARAMS",
        tool.readOnly ? "Use voice.window.read for this." : "Use voice.window.call for this.",
        true,
      );
    if (window.calls.size >= MAX_CALLS)
      throw new VoiceToolError("HOST_BUSY", "The window is still busy with earlier work.", true);
    options.signal.throwIfAborted();
    const callId = randomUUID();
    let watch: ReturnType<typeof setInterval> | undefined;
    const abort = () =>
      this.giveUp(window, callId, "CONNECTION_LOST", "The call to the window was ended.");
    try {
      return await new Promise<VoiceWindowResult>((resolve, reject) => {
        window.calls.set(callId, {
          readOnly: tool.readOnly,
          seq: window.seq + 1,
          at: this.now(),
          waitsForOwner: false,
          resolve,
          reject,
        });
        this.push(window, {
          type: "call",
          callId,
          name,
          input: JSON.stringify(input),
          ...(options.images ? { images: true as const } : {}),
        });
        options.signal.addEventListener("abort", abort, { once: true });
        watch = setInterval(() => {
          // Dropping a silent window ends its calls.
          this.current(threadId, device);
          const call = window.calls.get(callId);
          if (call && !call.waitsForOwner && elapsedSince(call.at, this.now()) > CALL_LIMIT_MS)
            this.giveUp(window, callId, "HOST_RPC_DEADLINE", "The window did not answer.");
        }, 1_000);
        watch.unref?.();
      });
    } finally {
      clearInterval(watch);
      options.signal.removeEventListener("abort", abort);
    }
  }

  close() {
    this.unfollow?.();
    this.unfollow = undefined;
    for (const [threadId, window] of this.windows) this.drop(threadId, window);
  }

  private require(threadId: string, device: string): Window {
    const window = this.current(threadId, device);
    if (!window)
      throw new VoiceToolError(
        "VOICE_WINDOW_CLOSED",
        "No voice window of this conversation is open on the owner's computer.",
        true,
      );
    return window;
  }
  private push(window: Window, item: Item) {
    window.items.push({ ...item, seq: ++window.seq } as VoiceWindowItem);
    // Steps are only progress; a call or its end must reach the window.
    while (window.items.length > MAX_ITEMS) {
      const step = window.items.findIndex((entry) => entry.type === "step");
      window.items.splice(Math.max(0, step), 1);
    }
    window.signal.notify();
  }
  /** A call the window never received had no effect. After that only a read is known to have none. */
  private giveUp(
    window: Window,
    callId: string,
    code: "CONNECTION_LOST" | "HOST_RPC_DEADLINE",
    message: string,
  ) {
    const call = window.calls.get(callId);
    if (!call) return;
    window.calls.delete(callId);
    const delivered = call.seq <= window.delivered;
    window.items = window.items.filter((item) => item.type !== "call" || item.callId !== callId);
    if (delivered) this.push(window, { type: "cancel", callId });
    call.reject(new VoiceToolError(code, message, call.readOnly || !delivered));
  }
  private drop(threadId: string, window: Window) {
    if (this.windows.get(threadId) === window) this.windows.delete(threadId);
    for (const callId of window.calls.keys())
      this.giveUp(window, callId, "CONNECTION_LOST", "The voice window was closed.");
    window.signal.notify();
  }
}
