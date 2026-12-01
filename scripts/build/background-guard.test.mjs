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

/** Refresh times for `[hz, seconds]` phases. Jitter moves each one by up to `jitter` ms. */
function refreshes(phases, jitter = 0) {
  let seed = 7;
  let time = 0;
  return phases.flatMap(([hz, seconds]) =>
    Array.from({ length: Math.round(hz * seconds) }, () => {
      seed = (seed * 16807) % 2147483647;
      time += 1000 / hz;
      return time + ((seed / 2147483647) * 2 - 1) * jitter;
    }),
  );
}

const FREE =
  "const loop = (now) => { context2d.fillRect(); draws.push(now); requestAnimationFrame(loop); }; requestAnimationFrame(loop);";

/** The times at which a scene draws, with or without the guard. */
function play(scene, times, guarded = true) {
  const context = createContext({ frames: [], draws: [] });
  runInContext(
    `globalThis.requestAnimationFrame = (callback) => frames.push(callback);
     globalThis.cancelAnimationFrame = () => {};
     globalThis.CanvasRenderingContext2D = class { fillRect() {} };
     globalThis.context2d = new CanvasRenderingContext2D();`,
    context,
  );
  if (guarded) runInContext(guard, context);
  runInContext(scene, context);
  for (const now of times) context.frames.splice(0).forEach((callback) => callback(now));
  return [...context.draws];
}

test("up to 100 Hz every refresh is drawn, exactly as without the guard", () => {
  for (const hz of [60, 75, 90, 100])
    for (const jitter of [0, 0.3, 1]) {
      const times = refreshes([[hz, 10]], jitter);
      assert.deepEqual(play(FREE, times), times, `${hz} Hz with ${jitter} ms jitter`);
    }
});

test("faster displays draw about 60 frames a second or more, in even steps of real time", () => {
  for (const [hz, keep] of [
    [119.88, 2],
    [120, 2],
    [144, 2],
    [165, 2],
    [175, 2],
    [240, 4],
  ])
    for (const jitter of [0, 0.3, 1]) {
      const times = refreshes([[hz, 10]], jitter);
      const draws = play(FREE, times);
      const known = new Set(times);
      // Measuring takes the first refreshes; from then on every `keep`th one is drawn.
      const steady = draws.filter((time) => time > 2000);
      for (let i = 0; i < steady.length; i++) {
        assert.ok(known.has(steady[i]), "a scene only sees the display's own time");
        if (i)
          assert.equal(
            times.indexOf(steady[i]) - times.indexOf(steady[i - 1]),
            keep,
            `${hz} Hz with ${jitter} ms jitter`,
          );
      }
    }
});

test("a display whose rate changes soon draws at its new rate", () => {
  for (const jitter of [0, 0.3, 1])
    for (const [before, after, keep] of [
      [240, 60, 1],
      [240, 75, 1],
      [240, 100, 1],
      [165, 100, 1],
      [120, 100, 1],
      [120, 90, 1],
      [144, 120, 2],
      [60, 240, 4],
    ]) {
      const times = refreshes(
        [
          [before, 5],
          [after, 5],
        ],
        jitter,
      );
      const draws = play(FREE, times);
      const label = `${before} to ${after} Hz with ${jitter} ms jitter`;
      const target = Math.max(17, 1000 / after) + 0.3 + 2 * jitter;
      const late = draws.filter((time, i) => time > 5010 && time - draws[i - 1] > target);
      assert.ok(late.length <= 6 && late.every((time) => time < 5200), `${label}: ${late}`);
      const steady = draws.filter((time) => time > 7500);
      for (let i = 1; i < steady.length; i++)
        assert.equal(times.indexOf(steady[i]) - times.indexOf(steady[i - 1]), keep, label);
    }
});

test("a scene with its own frame limit draws exactly the frames it drew without the guard", () => {
  const limited = (limit) =>
    `let last = 0; const loop = (now) => { if (now - last >= ${limit}) { context2d.fillRect(); draws.push(now); last = now; } requestAnimationFrame(loop); }; requestAnimationFrame(loop);`;
  const carrying =
    "let last = 0; const step = 1000 / 30; const loop = (now) => { const passed = now - last; if (passed >= step) { context2d.fillRect(); draws.push(now); last = now - (passed % step); } requestAnimationFrame(loop); }; requestAnimationFrame(loop);";
  // The first is the check of the bundled mountain lake.
  for (const scene of [limited("1000 / 30"), limited(33), limited("1000 / 60"), carrying])
    for (const hz of [60, 75, 90, 100, 120, 144, 165, 240])
      for (const jitter of [0, 0.3, 1]) {
        const times = refreshes([[hz, 10]], jitter);
        const label = `${hz} Hz with ${jitter} ms jitter: ${scene}`;
        assert.equal(play(scene, times).length, play(scene, times, false).length, label);
      }
});

test("a scene that draws without a canvas is paced too", () => {
  const times = refreshes([[240, 5]]);
  const dom =
    "const loop = (now) => { draws.push(now); requestAnimationFrame(loop); }; requestAnimationFrame(loop);";
  const steady = play(dom, times).filter((time) => time > 2000);
  assert.ok(steady.length >= 179 && steady.length <= 181, `${steady.length} frames in 3 s`);
});

test("drawing calls keep their arguments, receiver, result and errors", () => {
  const context = createContext({});
  runInContext(
    `globalThis.requestAnimationFrame = () => 1;
     globalThis.WebGL2RenderingContext = class {
       drawArrays(...args) { if (!args.length) throw new TypeError("no arguments"); return [this, ...args]; }
     };`,
    context,
  );
  runInContext(guard, context);
  assert.ok(
    runInContext(
      "const gl = new WebGL2RenderingContext(); const drawn = gl.drawArrays(4, 0, 3); drawn[0] === gl && drawn.slice(1).join() === '4,0,3'",
      context,
    ),
  );
  assert.throws(() => runInContext("gl.drawArrays()", context), /no arguments/);
});

test("a strict scene can assign its own fallback for the frame functions", () => {
  const { run, tick } = display();
  run(`"use strict";
    globalThis.kept = requestAnimationFrame;
    globalThis.requestAnimationFrame = globalThis.requestAnimationFrame || (() => 0);
    globalThis.cancelAnimationFrame = globalThis.cancelAnimationFrame || (() => {});
    globalThis.calls = 0;
    requestAnimationFrame(() => calls++);`);
  assert.ok(run("requestAnimationFrame === kept"), "the common fallback keeps the pacing");
  tick(0);
  assert.equal(run("calls"), 1);
  assert.doesNotThrow(() =>
    run(
      "Object.defineProperty(globalThis, 'requestAnimationFrame', { value: () => 7, configurable: true })",
    ),
  );
  assert.equal(run("requestAnimationFrame()"), 7);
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
  assert.equal(run("log.at(-1)"), "next20");
  assert.equal(context.frames.length, 0, "an idle scene asks for no frames");
  assert.throws(() => run("requestAnimationFrame(null)"), /frame callback is required/);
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
