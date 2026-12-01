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
    const MIN_SAMPLES = 60;
    const MAX_SAMPLES = 120;
    const queued = new Map();
    let running = new Map();
    let lastId = 0;
    let armed = false;

    // The average over many refreshes. Jitter cancels out in it, and a missed refresh only makes
    // the display look slower, so mistakes draw more frames and never fewer.
    let refreshes = [];
    let period = 0;
    let keep = 1;
    let slower = 0;
    const measure = (now) => {
      const interval = now - refreshes[refreshes.length - 1];
      slower = period && interval > period * 1.15 ? slower + 1 : 0;
      // After a pause, or once the display has become slower, draw everything and measure again.
      if (!(interval >= 0 && interval < 100) || slower === 6) {
        refreshes = [];
        period = slower = 0;
        keep = 1;
      }
      refreshes.push(now);
      if (refreshes.length > MAX_SAMPLES + 1) refreshes.shift();
      if (refreshes.length <= MIN_SAMPLES) return;
      period = (now - refreshes[0]) / (refreshes.length - 1);
      keep = period > 0 ? Math.max(1, Math.floor(LONGEST_STEP / period)) : 1;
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
      // Half a refresh early, so jitter never moves a frame to the next refresh.
      if (queued.size && (keep === 1 || now - drawn >= (keep - 0.5) * period)) {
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
