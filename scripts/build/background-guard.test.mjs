import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createContext, runInContext } from "node:vm";

const guard = await readFile(
  new URL("../../src-tauri/src/html_preview/background_guard.js", import.meta.url),
  "utf8",
);

test("background guard tolerates native readonly placeholders without exposing a mutable bridge", () => {
  const context = createContext({});
  runInContext(
    `Object.defineProperty(globalThis, '__TAURI_INTERNALS__', { value: { plugins: {} } });`,
    context,
  );
  assert.doesNotThrow(() => runInContext(guard, context));
  assert.equal(runInContext("Object.keys(__TAURI_INTERNALS__).length", context), 0);
  assert.equal(runInContext("Object.isFrozen(__TAURI_INTERNALS__)", context), true);
  assert.equal(runInContext("Object.getPrototypeOf(__TAURI_INTERNALS__)", context), null);
  assert.equal(runInContext("typeof __TAURI_INTERNALS__.invoke", context), "undefined");
  assert.equal(runInContext("typeof __TAURI_IPC__", context), "undefined");
});

test("background capabilities stay retired, including readonly configurable and writable fixed globals", () => {
  const context = createContext({});
  runInContext(
    `Object.defineProperty(globalThis, 'WebSocket', { value: function(){}, writable: true }); Object.defineProperty(globalThis, 'Worker', { value: function(){}, configurable: true });`,
    context,
  );
  runInContext(guard, context);
  for (const key of [
    "RTCPeerConnection",
    "WebTransport",
    "WebSocket",
    "Worker",
    "SharedWorker",
    "__TAURI__",
  ]) {
    assert.equal(runInContext(`typeof globalThis[${JSON.stringify(key)}]`, context), "undefined");
    assert.throws(
      () =>
        runInContext(
          `Object.defineProperty(globalThis, ${JSON.stringify(key)}, { value: function(){} })`,
          context,
        ),
      /Cannot redefine property/,
    );
  }
  assert.doesNotThrow(() => runInContext(guard, context));
});

test("immutable native shims cannot recover their WebView2 transport", () => {
  const context = createContext({});
  runInContext(
    `
    globalThis.chrome = { webview: { postMessage() { throw new Error('native transport reached'); } } };
    const bridge = {};
    Object.defineProperty(bridge, 'invoke', { value: () => globalThis.chrome.webview.postMessage('test') });
    Object.defineProperty(globalThis, '__TAURI_INTERNALS__', { value: bridge });
  `,
    context,
  );
  assert.doesNotThrow(() => runInContext(guard, context));
  assert.equal(runInContext("typeof chrome", context), "undefined");
  assert.throws(
    () => runInContext("__TAURI_INTERNALS__.invoke()", context),
    /Cannot read properties of undefined/,
  );
  assert.throws(
    () => runInContext("Object.defineProperty(globalThis, 'chrome', { value: {} })", context),
    /Cannot redefine property/,
  );
});

/** A display the test drives by hand. `tick` runs one refresh, as the browser does. */
function display(extra = {}) {
  const context = createContext({ frames: [], timers: [], ...extra });
  runInContext(
    `globalThis.requestAnimationFrame = (callback) => frames.push(callback);
     globalThis.cancelAnimationFrame = () => {};
     globalThis.setTimeout = (callback) => timers.push(callback);`,
    context,
  );
  runInContext(guard, context);
  return {
    context,
    run: (source) => runInContext(source, context),
    tick: (now) => context.frames.splice(0).forEach((callback) => callback(now)),
  };
}

test("scenes get about 30 frames a second on any display, with real time and no short step", () => {
  for (const hz of [60, 75, 120, 144, 165, 240]) {
    const { run, tick } = display();
    run(
      "globalThis.times = []; const loop = (now) => { times.push(now); requestAnimationFrame(loop); }; requestAnimationFrame(loop);",
    );
    const seconds = 20;
    const shown = [];
    for (let frame = 0; frame < hz * seconds; frame++) {
      const now = (frame * 1000) / hz;
      const before = run("times.length");
      tick(now);
      if (run("times.length") > before) shown.push([now, run("times.at(-1)")]);
    }
    const rate = shown.length / seconds;
    assert.ok(rate > 24 && rate <= 30.05, `${hz} Hz ran at ${rate}`);
    // Movement follows the display's clock, so the scene is never slower and never jumps.
    for (const [now, time] of shown) assert.ok(time >= now && time - now <= 1, `${hz} Hz`);
    for (let i = 1; i < shown.length; i++)
      assert.ok(shown[i][1] - shown[i - 1][1] >= 1000 / 30, `${hz} Hz step ${i}`);
  }
});

test("a scene with its own 30 fps check still draws every frame it gets", () => {
  const { run, tick } = display();
  run(
    "globalThis.drawn = 0; let last = 0; const loop = (now) => { if (now - last >= 1000 / 30) { drawn++; last = now; } requestAnimationFrame(loop); }; requestAnimationFrame(loop);",
  );
  // Real refreshes are not perfectly even.
  for (let frame = 1; frame <= 2400; frame++) tick((frame * 1000) / 240 + (frame % 3 ? 0.2 : -0.2));
  const drawn = run("drawn");
  assert.ok(drawn > 280 && drawn <= 301, `drew ${drawn} frames in 10 s`);
});

test("a slow display and a pause keep the real time", () => {
  const { run, tick } = display();
  run(
    "globalThis.times = []; const loop = (now) => { times.push(now); requestAnimationFrame(loop); }; requestAnimationFrame(loop);",
  );
  for (const now of [0, 50, 100, 5000, 5050]) tick(now);
  assert.deepEqual([...run("times")], [0, 50, 100, 5000, 5050]);
});

test("frame callbacks keep the browser's rules", () => {
  const { run, tick, context } = display();
  run(`
    globalThis.log = [];
    requestAnimationFrame((now) => { log.push("a" + now); cancelAnimationFrame(third); requestAnimationFrame((then) => log.push("next" + then)); });
    requestAnimationFrame(() => { throw new Error("scene"); });
    globalThis.third = requestAnimationFrame(() => log.push("cancelled during the frame"));
    const early = requestAnimationFrame(() => log.push("cancelled before the frame"));
    cancelAnimationFrame(early);
    requestAnimationFrame((now) => log.push("b" + now));
  `);
  assert.equal(context.frames.length, 1, "one display frame serves every callback");
  tick(10);
  assert.deepEqual([...run("log")], ["a10", "b10"], "same time, and a new request waits");
  assert.equal(context.timers.length, 1);
  assert.throws(() => context.timers[0](), /scene/);
  tick(20);
  assert.equal(run("log.length"), 2);
  tick(60);
  assert.equal(run("log.at(-1)"), "next60");
  assert.equal(context.frames.length, 0, "an idle scene asks for no frames");
  assert.throws(() => run("requestAnimationFrame(null)"), /frame callback is required/);
  assert.throws(
    () => run("Object.defineProperty(globalThis, 'requestAnimationFrame', { value: null })"),
    /Cannot redefine property/,
  );
});

/** A frame that starts at 0x0, with a canvas sized from the window as scenes do. */
function unsizedFrame() {
  const listeners = new Set();
  const frame = display({
    innerWidth: 0,
    innerHeight: 0,
    document: { readyState: "loading" },
    Event: class {
      constructor(type) {
        this.type = type;
      }
    },
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
    dispatchEvent: () => [...listeners].forEach((listener) => listener()),
  });
  frame.run(`
    globalThis.canvas = {}; globalThis.resizes = 0;
    const resize = () => { canvas.width = Math.max(1, innerWidth); canvas.height = Math.max(1, innerHeight); };
    resize();
    addEventListener("resize", () => { resizes++; resize(); });
  `);
  return frame;
}

test("a scene that starts in a 0x0 frame gets its real size without a browser resize event", () => {
  const { context, run, tick } = unsizedFrame();
  assert.equal(run("canvas.width"), 1);
  context.document.readyState = "complete";
  tick(0);
  assert.equal(run("resizes"), 0, "still 0x0");
  Object.assign(context, { innerWidth: 640, innerHeight: 400 });
  tick(16);
  assert.deepEqual([run("canvas.width"), run("canvas.height")], [640, 400]);
  tick(32);
  assert.equal(run("resizes"), 1);
  assert.equal(context.frames.length, 0, "the check ends");
});

test("the size check waits for the whole scene and never repeats the browser's own event", () => {
  const early = unsizedFrame();
  Object.assign(early.context, { innerWidth: 640, innerHeight: 400 });
  early.run("dispatchEvent()");
  early.tick(0);
  assert.equal(early.run("resizes"), 1, "a later script may still miss this event");
  early.context.document.readyState = "complete";
  early.tick(16);
  assert.equal(early.run("resizes"), 2);

  const native = unsizedFrame();
  native.context.document.readyState = "complete";
  Object.assign(native.context, { innerWidth: 640, innerHeight: 400 });
  native.run("dispatchEvent()");
  native.tick(0);
  assert.equal(native.run("resizes"), 1);
  assert.equal(native.context.frames.length, 0);
});
