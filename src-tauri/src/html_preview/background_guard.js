// CSP does not consistently gate WebRTC. Retire capabilities before authored code.
(() => {
  for (const key of [
    "RTCPeerConnection",
    "webkitRTCPeerConnection",
    "mozRTCPeerConnection",
    "webkit",
    "WebTransport",
    "WebSocket",
    "Worker",
    "SharedWorker",
    // WebView2's immutable IPC shims look up this transport at call time.
    "chrome",
    "__TAURI_INTERNALS__",
    "__TAURI__",
    "__TAURI_IPC__",
  ]) {
    const property = Object.getOwnPropertyDescriptor(globalThis, key);
    if (!property || property.configurable) {
      Object.defineProperty(globalThis, key, {
        value: undefined,
        writable: false,
        configurable: false,
      });
    } else if (property.writable) {
      Object.defineProperty(globalThis, key, { value: undefined, writable: false });
    } else if (property.value && typeof property.value === "object") {
      // WebView2 injects a nonconfigurable, readonly { plugins: {} } placeholder
      // even into opaque frames. Empty and seal it instead of redefining its global.
      for (const member of Reflect.ownKeys(property.value)) {
        const field = Object.getOwnPropertyDescriptor(property.value, member);
        if (field.configurable) delete property.value[member];
        else if (field.writable)
          Object.defineProperty(property.value, member, { value: undefined });
      }
      Object.setPrototypeOf(property.value, null);
      Object.freeze(property.value);
    }
  }
  // Scenes play on fast displays too. There, only the refreshes beyond about 60 a second are
  // skipped: every `keep`th refresh draws, so the steps stay even. Below about 118 Hz `keep` is 1
  // and every refresh draws. Callbacks always get the display's own time.
  const request = globalThis.requestAnimationFrame;
  if (typeof request === "function") {
    // Just below 60, so a 119.88 Hz display still counts as twice 60.
    const LONGEST_STEP = 1000 / 59;
    const MEASURE_EVERY = 60;
    const LONG_GAPS = 6;
    // Above what 1 ms of jitter on each refresh can add up to.
    const MAX_BEHIND = 3;
    const queued = new Map();
    let running = new Map();
    let lastId = 0;
    let armed = false;

    // The time of one refresh, from the last gaps between refreshes. A gap with missed refreshes
    // counts as that many refreshes, so a busy scene never makes the display look slower.
    const gaps = new Float64Array(2 * MEASURE_EVERY);
    const sorted = new Float64Array(gaps.length);
    let count = 0;
    let last = NaN;
    let period = 0;
    let keep = 1;
    let gap = 0;
    let skipped = false;
    // Long gaps in a row. `waited`: a refresh was skipped among them. `lost`: the gap after a
    // skipped one was as long as a missed refresh.
    let long = 0;
    let waited = false;
    let lost = false;
    // How far single refreshes have fallen behind, in ms. Jitter cancels out in the sum.
    let behind = 0;
    const measure = (now) => {
      gap = now - last;
      last = now;
      // A pause says nothing about the display.
      if (!(gap > 0 && gap < 100)) {
        long = behind = 0;
        waited = lost = false;
        return;
      }
      const missed = gap > period * 1.5;
      behind = period && !missed ? Math.max(0, behind + gap - period * 1.045) : 0;
      if (period && gap > period * 1.15) {
        long++;
        lost = lost || (missed && skipped);
      } else {
        long = 0;
        waited = lost = false;
      }
      // Skipping costs almost no time, so only a slower display has long gaps after it, never a
      // busy scene. Then draw everything and measure again.
      if (behind > MAX_BEHIND || (long >= LONG_GAPS && lost)) {
        count = period = long = behind = 0;
        keep = 1;
        waited = lost = false;
      }
      gaps[count++ % gaps.length] = gap;
      if (count % MEASURE_EVERY === 0) update();
    };
    const update = () => {
      const size = Math.min(count, gaps.length);
      sorted.set(gaps);
      sorted.fill(Infinity, size);
      sorted.sort();
      // Up to three of four gaps may hold missed refreshes. Once known, the time of one refresh
      // only gets longer through small corrections here, or when it is measured again.
      const shortest = Math.min(sorted[size >> 2], period || Infinity);
      period = shortest;
      // Jitter makes the shortest quarter too short a start, so the limit follows the average.
      for (let pass = 0; pass < 3; pass++) {
        let sum = 0;
        let singles = 0;
        for (; sorted[singles] < period * 1.5; singles++) sum += sorted[singles];
        if (singles) period = sum / singles;
      }
      // Each pass counts with a better value, so jitter is not taken for a missed refresh.
      for (let pass = 0; pass < 3; pass++) {
        let total = 0;
        let refreshes = 0;
        for (let i = 0; i < size; i++) {
          total += gaps[i];
          refreshes += Math.max(1, Math.round(gaps[i] / period));
        }
        period = total / refreshes;
      }
      keep = Math.max(1, Math.floor(LONGEST_STEP / period));
    };

    // The wait counts from the last callback that drew. A scene with its own frame limit draws
    // nothing in most callbacks; counting those would delay its next frame. A scene that never
    // draws on a canvas (DOM, SVG) counts every callback.
    let drew = false;
    let usesCanvas = false;
    let called = -Infinity;
    let drawn = -Infinity;
    const apply = Reflect.apply;
    const webgl = [
      "clear",
      "drawArrays",
      "drawElements",
      "drawArraysInstanced",
      "drawElementsInstanced",
      "drawRangeElements",
      "blitFramebuffer",
    ];
    const canvas2d = [
      "clearRect",
      "fillRect",
      "strokeRect",
      "fill",
      "stroke",
      "fillText",
      "strokeText",
      "drawImage",
      "putImageData",
    ];
    for (const [type, methods] of [
      ["WebGLRenderingContext", webgl],
      ["WebGL2RenderingContext", webgl],
      ["CanvasRenderingContext2D", canvas2d],
      ["OffscreenCanvasRenderingContext2D", canvas2d],
      ["ImageBitmapRenderingContext", ["transferFromImageBitmap"]],
      ["GPUQueue", ["submit"]],
    ])
      for (const method of methods) {
        const prototype = globalThis[type] && globalThis[type].prototype;
        const property = prototype && Object.getOwnPropertyDescriptor(prototype, method);
        if (!property || !property.configurable || typeof property.value !== "function") continue;
        const native = property.value;
        Object.defineProperty(prototype, method, {
          ...property,
          value: function () {
            drew = usesCanvas = true;
            return apply(native, this, arguments);
          },
        });
      }

    const arm = () => {
      if (armed || !queued.size) return;
      armed = true;
      request.call(globalThis, tick);
    };
    const tick = (now) => {
      armed = false;
      measure(now);
      // Read here, because a scene may also draw after its callback, for example after an await.
      if (drew || !usesCanvas) drawn = called;
      // Half a refresh early, so jitter never moves a frame to the next refresh. While every gap is
      // long and draws, the display is slower or the scene is busy. Nothing is skipped until a gap
      // is short again.
      const slow = long >= LONG_GAPS && !waited && gap >= Math.max(LONGEST_STEP / 2, period * 1.3);
      const due = keep === 1 || slow || now - drawn >= (keep - 0.5) * period;
      skipped = !due;
      waited = waited || skipped;
      if (due && queued.size) {
        called = now;
        drew = false;
        running = new Map(queued);
        queued.clear();
        for (const [id, callback] of running) {
          running.delete(id);
          try {
            callback(now);
          } catch (error) {
            // As in the browser, one failing callback never stops the others.
            setTimeout(() => {
              throw error;
            });
          }
        }
      }
      arm();
    };
    const requestFrame = (callback) => {
      if (typeof callback !== "function") throw new TypeError("A frame callback is required");
      queued.set(++lastId, callback);
      arm();
      return lastId;
    };
    const cancelFrame = (id) => {
      queued.delete(Number(id));
      running.delete(Number(id));
    };
    for (const [key, value] of [
      ["requestAnimationFrame", requestFrame],
      ["webkitRequestAnimationFrame", requestFrame],
      ["cancelAnimationFrame", cancelFrame],
      ["webkitCancelAnimationFrame", cancelFrame],
      ["webkitCancelRequestAnimationFrame", cancelFrame],
    ])
      // Replaceable, as in the browser: a scene may assign its own fallback. This saves power and
      // is no security boundary.
      if (key in globalThis)
        Object.defineProperty(globalThis, key, {
          value,
          writable: true,
          enumerable: true,
          configurable: true,
        });

    // A nested frame can run its script before it has a size. The browser may then never send
    // `resize`, and a canvas sized from the window would stay 1x1, stretched to one flat color.
    // Once the frame has a size and the scene has loaded, send the event the browser left out.
    const unsized = () => globalThis.innerWidth === 0 || globalThis.innerHeight === 0;
    if (unsized()) {
      let resized = false;
      const onResize = () => {
        resized = !unsized() && document.readyState === "complete";
      };
      addEventListener("resize", onResize);
      const check = () => {
        if (!resized && (unsized() || document.readyState !== "complete")) {
          request.call(globalThis, check);
          return;
        }
        removeEventListener("resize", onResize);
        if (!resized) dispatchEvent(new Event("resize"));
      };
      request.call(globalThis, check);
    }
  }
  // CSP frame-src does not cover about:blank, so a frame would be a fresh realm with
  // unpatched constructors. Refuse to create, expose or keep any nested browsing context.
  if (typeof Document === "undefined" || typeof MutationObserver === "undefined") return;
  const blocked = /^(i?frame|object|embed)$/i;
  const originalCreate = Document.prototype.createElement;
  Object.defineProperty(Document.prototype, "createElement", {
    value: function createElement(name, ...rest) {
      if (blocked.test(String(name)))
        throw new DOMException("Frames are disabled", "NotSupportedError");
      return originalCreate.call(this, name, ...rest);
    },
    configurable: false,
    writable: false,
  });
  for (const key of ["contentWindow", "contentDocument"]) {
    for (const name of [
      "HTMLIFrameElement",
      "HTMLFrameElement",
      "HTMLObjectElement",
      "HTMLEmbedElement",
    ]) {
      const type = globalThis[name];
      if (type && type.prototype && Object.getOwnPropertyDescriptor(type.prototype, key)) {
        Object.defineProperty(type.prototype, key, { get: () => null, configurable: false });
      }
    }
  }
  const sweep = (node) => {
    if (node.nodeType !== 1) return;
    if (blocked.test(node.localName)) node.remove();
    else node.querySelectorAll("iframe,frame,object,embed").forEach((frame) => frame.remove());
  };
  new MutationObserver((records) => {
    for (const record of records) record.addedNodes.forEach(sweep);
  }).observe(document, { childList: true, subtree: true });
})();
