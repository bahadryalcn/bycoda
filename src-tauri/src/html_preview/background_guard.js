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
  // Scenes play on fast displays too, so every frame callback shares one cap of about 30 a
  // second. Callbacks get the display's own time. It moves forward (by 1 ms at most) only when a
  // step would be shorter than STEP, so a scene's own 30 fps check never skips every other frame.
  const request = globalThis.requestAnimationFrame;
  if (typeof request === "function") {
    const STEP = 33.34;
    const queued = new Map();
    let running = new Map();
    let lastId = 0;
    let previous = -Infinity;
    let armed = false;
    const arm = () => {
      if (armed || !queued.size) return;
      armed = true;
      request.call(globalThis, tick);
    };
    const tick = (now) => {
      armed = false;
      const time = Math.max(now, previous + STEP);
      if (time - now <= 1 && queued.size) {
        previous = time;
        running = new Map(queued);
        queued.clear();
        for (const [id, callback] of running) {
          running.delete(id);
          try {
            callback(time);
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
      if (key in globalThis)
        Object.defineProperty(globalThis, key, { value, writable: false, configurable: false });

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
