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
  const apply = Reflect.apply;
  const toStr = String;
  const createNull = Object.create;
  const NativeDOMException = DOMException;
  const charCodeAt = String.prototype.charCodeAt;
  const sliceStr = String.prototype.slice;
  const weakMapGet = WeakMap.prototype.get;
  const weakMapSet = WeakMap.prototype.set;
  const nativeObserve = MutationObserver.prototype.observe;
  const XHTML_NS = "http://www.w3.org/1999/xhtml";
  const WRITE_TAIL = 64;

  const asciiLowerCode = (code) => (code >= 65 && code <= 90 ? code + 32 : code);
  const equalsAsciiLower = (str, start, end, lower) => {
    if (end - start !== lower.length) return false;
    for (let i = 0; i < lower.length; i++) {
      if (asciiLowerCode(apply(charCodeAt, str, [start + i])) !== apply(charCodeAt, lower, [i])) {
        return false;
      }
    }
    return true;
  };
  const containsAsciiLower = (str, lower) => {
    const n = str.length;
    const m = lower.length;
    if (m === 0 || n < m) return false;
    const first = apply(charCodeAt, lower, [0]);
    const limit = n - m;
    for (let i = 0; i <= limit; i++) {
      if (asciiLowerCode(apply(charCodeAt, str, [i])) !== first) continue;
      let match = true;
      for (let j = 1; j < m; j++) {
        if (asciiLowerCode(apply(charCodeAt, str, [i + j])) !== apply(charCodeAt, lower, [j])) {
          match = false;
          break;
        }
      }
      if (match) return true;
    }
    return false;
  };
  const isBlockedLocalName = (str, start, end) =>
    equalsAsciiLower(str, start, end, "iframe") ||
    equalsAsciiLower(str, start, end, "frame") ||
    equalsAsciiLower(str, start, end, "object") ||
    equalsAsciiLower(str, start, end, "embed");
  const isBlockedQualifiedName = (str) => {
    let start = 0;
    for (let i = 0; i < str.length; i++) {
      if (apply(charCodeAt, str, [i]) === 58) start = i + 1;
    }
    return isBlockedLocalName(str, start, str.length);
  };
  const hasBlockedMarkup = (str) =>
    containsAsciiLower(str, "frame") ||
    containsAsciiLower(str, "object") ||
    containsAsciiLower(str, "embed");
  const isTagPrefixChar = (c) =>
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 45 ||
    c === 46 ||
    c === 95;
  const isTagNameContinue = (c) =>
    (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45 || c === 95;
  const hasBlockedTagInStream = (str) => {
    const len = str.length;
    for (let i = 0; i < len; i++) {
      if (apply(charCodeAt, str, [i]) !== 60) continue;
      let start = i + 1;
      if (start >= len) continue;
      let scan = start;
      while (scan < len && isTagPrefixChar(apply(charCodeAt, str, [scan]))) scan++;
      if (scan > start && scan < len && apply(charCodeAt, str, [scan]) === 58) {
        start = scan + 1;
      }
      const matchTag = (word) => {
        const end = start + word.length;
        if (end > len) return false;
        if (!equalsAsciiLower(str, start, end, word)) return false;
        return end === len || !isTagNameContinue(apply(charCodeAt, str, [end]));
      };
      if (matchTag("iframe") || matchTag("frame") || matchTag("object") || matchTag("embed")) {
        return true;
      }
    }
    return false;
  };
  const hasShadowRootMode = (str) => containsAsciiLower(str, "shadowrootmode");

  const denyFrames = () => {
    throw new NativeDOMException("Frames are disabled", "NotSupportedError");
  };
  const makeArgs = (source, replaceCount, r0, r1, r2) => {
    const args = createNull(null);
    args.length = source.length;
    for (let i = 0; i < source.length; i++) args[i] = source[i];
    if (replaceCount > 0 && source.length > 0) args[0] = r0;
    if (replaceCount > 1 && source.length > 1) args[1] = r1;
    if (replaceCount > 2 && source.length > 2) args[2] = r2;
    return args;
  };
  const lockMethod = (target, key, value) => {
    if (!target) return;
    const desc = Object.getOwnPropertyDescriptor(target, key);
    if (desc && !desc.configurable) return;
    Object.defineProperty(target, key, {
      value,
      configurable: false,
      writable: false,
    });
  };
  const getterOf = (proto, key) => {
    let cur = proto;
    while (cur) {
      const desc = Object.getOwnPropertyDescriptor(cur, key);
      if (desc && typeof desc.get === "function") return desc.get;
      cur = Object.getPrototypeOf(cur);
    }
    return null;
  };
  const descriptorOf = (proto, key) => {
    let cur = proto;
    while (cur) {
      const desc = Object.getOwnPropertyDescriptor(cur, key);
      if (desc) return desc;
      cur = Object.getPrototypeOf(cur);
    }
    return null;
  };

  const getNodeType = getterOf(Node.prototype, "nodeType");
  const getFirstChild = getterOf(Node.prototype, "firstChild");
  const getNextSibling = getterOf(Node.prototype, "nextSibling");
  const getParentNode = getterOf(Node.prototype, "parentNode");
  const getLocalName = getterOf(Element.prototype, "localName");
  const getNamespaceURI = getterOf(Element.prototype, "namespaceURI");
  const getShadowRoot = getterOf(Element.prototype, "shadowRoot");
  const shadowProto = globalThis.ShadowRoot && globalThis.ShadowRoot.prototype;
  const getShadowMode = shadowProto ? getterOf(shadowProto, "mode") : null;
  const getDocumentElement = getterOf(Document.prototype, "documentElement");
  const templateProto = globalThis.HTMLTemplateElement && globalThis.HTMLTemplateElement.prototype;
  const getTemplateContent = templateProto ? getterOf(templateProto, "content") : null;
  const getAddedNodes = globalThis.MutationRecord
    ? getterOf(globalThis.MutationRecord.prototype, "addedNodes")
    : null;
  const nodeListProto = globalThis.NodeList && globalThis.NodeList.prototype;
  const getNodeListLength = nodeListProto ? getterOf(nodeListProto, "length") : null;
  const nodeListItem =
    nodeListProto && typeof nodeListProto.item === "function" ? nodeListProto.item : null;

  const nativeRemoveChild = Node.prototype.removeChild;
  const nativeAppendChild = Node.prototype.appendChild;
  const nativeInsertBefore = Node.prototype.insertBefore;
  const nativeCreateElement = Document.prototype.createElement;
  const nativeCreateElementNS = Document.prototype.createElementNS;
  const nativeCreateDocumentFragment = Document.prototype.createDocumentFragment;
  const nativeAttachShadow = Element.prototype.attachShadow;
  const closedShadows = new WeakMap();
  const inertDoc =
    document.implementation && typeof document.implementation.createHTMLDocument === "function"
      ? document.implementation.createHTMLDocument("")
      : null;

  const isHtmlNamespace = (ns) => ns === XHTML_NS || ns === null || ns === "";
  const isBlockedElement = (node) => {
    if (!node || typeof node !== "object") return false;
    let type;
    try {
      type = apply(getNodeType, node, []);
    } catch {
      return false;
    }
    if (type !== 1) return false;
    const name = apply(getLocalName, node, []);
    if (typeof name !== "string" || !isBlockedLocalName(name, 0, name.length)) return false;
    const ns = getNamespaceURI ? apply(getNamespaceURI, node, []) : XHTML_NS;
    return isHtmlNamespace(ns);
  };
  const isTemplate = (node) => {
    if (!node || typeof node !== "object") return false;
    try {
      if (apply(getNodeType, node, []) !== 1) return false;
      const name = apply(getLocalName, node, []);
      if (typeof name !== "string" || !equalsAsciiLower(name, 0, name.length, "template")) {
        return false;
      }
      return isHtmlNamespace(getNamespaceURI ? apply(getNamespaceURI, node, []) : XHTML_NS);
    } catch {
      return false;
    }
  };
  const scrub = (root, rejectRoot) => {
    if (!root || typeof root !== "object") return false;
    let type;
    try {
      type = apply(getNodeType, root, []);
    } catch {
      return false;
    }
    if (type === 1 && isBlockedElement(root)) {
      if (rejectRoot) denyFrames();
      const parent = apply(getParentNode, root, []);
      if (parent) apply(nativeRemoveChild, parent, [root]);
      return true;
    }
    let removed = false;
    const stack = createNull(null);
    let top = 0;
    stack[top++] = root;
    while (top > 0) {
      const current = stack[--top];
      stack[top] = undefined;
      let curType;
      try {
        curType = apply(getNodeType, current, []);
      } catch {
        continue;
      }
      if (curType === 1) {
        if (getTemplateContent && isTemplate(current)) {
          try {
            const content = apply(getTemplateContent, current, []);
            if (content) stack[top++] = content;
          } catch {}
        }
        let shadow = null;
        try {
          shadow =
            (getShadowRoot ? apply(getShadowRoot, current, []) : null) ||
            apply(weakMapGet, closedShadows, [current]) ||
            null;
        } catch {}
        if (shadow) stack[top++] = shadow;
      }
      let child = apply(getFirstChild, current, []);
      while (child) {
        const next = apply(getNextSibling, child, []);
        if (isBlockedElement(child)) {
          apply(nativeRemoveChild, current, [child]);
          removed = true;
        } else {
          stack[top++] = child;
        }
        child = next;
      }
    }
    return removed;
  };

  lockMethod(Document.prototype, "createElement", function createElement(name) {
    const tag = toStr(name);
    if (isBlockedLocalName(tag, 0, tag.length)) denyFrames();
    return apply(nativeCreateElement, this, makeArgs(arguments, 1, tag));
  });
  if (typeof nativeCreateElementNS === "function") {
    lockMethod(Document.prototype, "createElementNS", function createElementNS(ns, name) {
      const namespace = ns === null || ns === undefined ? null : toStr(ns);
      const qualified = toStr(name);
      if (isHtmlNamespace(namespace) && isBlockedQualifiedName(qualified)) denyFrames();
      return apply(nativeCreateElementNS, this, makeArgs(arguments, 2, namespace, qualified));
    });
  }
  const domImplProto = globalThis.DOMImplementation && globalThis.DOMImplementation.prototype;
  if (domImplProto && typeof domImplProto.createDocument === "function") {
    const nativeCreateDocument = domImplProto.createDocument;
    lockMethod(domImplProto, "createDocument", function createDocument(ns, qualifiedName) {
      const namespace = ns === null || ns === undefined ? null : toStr(ns);
      const qualified =
        qualifiedName === null || qualifiedName === undefined ? "" : toStr(qualifiedName);
      if (isHtmlNamespace(namespace) && isBlockedQualifiedName(qualified)) denyFrames();
      return apply(nativeCreateDocument, this, makeArgs(arguments, 2, namespace, qualified));
    });
  }
  if (typeof nativeAttachShadow === "function") {
    lockMethod(Element.prototype, "attachShadow", function attachShadow() {
      const shadow = apply(nativeAttachShadow, this, arguments);
      if (shadow && getShadowMode && apply(getShadowMode, shadow, []) === "closed") {
        apply(weakMapSet, closedShadows, [this, shadow]);
      }
      return shadow;
    });
  }
  if (templateProto && getTemplateContent) {
    const desc = Object.getOwnPropertyDescriptor(templateProto, "content");
    if (desc && desc.configurable) {
      Object.defineProperty(templateProto, "content", {
        get() {
          const content = apply(getTemplateContent, this, []);
          scrub(content, false);
          return content;
        },
        enumerable: desc.enumerable,
        configurable: false,
      });
    }
  }

  for (const [proto, key, index] of [
    [Node.prototype, "appendChild", 0],
    [Node.prototype, "insertBefore", 0],
    [Node.prototype, "replaceChild", 0],
    [Node.prototype, "moveBefore", 0],
    [Element.prototype, "moveBefore", 0],
    [Document.prototype, "moveBefore", 0],
    [DocumentFragment.prototype, "moveBefore", 0],
    [Element.prototype, "insertAdjacentElement", 1],
    [globalThis.Range && globalThis.Range.prototype, "insertNode", 0],
    [globalThis.Range && globalThis.Range.prototype, "surroundContents", 0],
  ]) {
    if (!proto) continue;
    const desc = Object.getOwnPropertyDescriptor(proto, key);
    if (!desc || !desc.configurable || typeof desc.value !== "function") continue;
    const native = desc.value;
    lockMethod(proto, key, function () {
      scrub(arguments[index], true);
      return apply(native, this, arguments);
    });
  }
  for (const [proto, keys] of [
    [Element.prototype, ["append", "prepend", "before", "after", "replaceWith", "replaceChildren"]],
    [Document.prototype, ["append", "prepend", "replaceChildren"]],
    [DocumentFragment.prototype, ["append", "prepend", "replaceChildren"]],
    [
      globalThis.CharacterData && globalThis.CharacterData.prototype,
      ["before", "after", "replaceWith"],
    ],
  ]) {
    if (!proto) continue;
    for (const key of keys) {
      const desc = Object.getOwnPropertyDescriptor(proto, key);
      if (!desc || !desc.configurable || typeof desc.value !== "function") continue;
      const native = desc.value;
      lockMethod(proto, key, function () {
        for (let i = 0; i < arguments.length; i++) scrub(arguments[i], true);
        return apply(native, this, arguments);
      });
    }
  }
  const nativeDOMParserParse =
    globalThis.DOMParser &&
    globalThis.DOMParser.prototype &&
    typeof globalThis.DOMParser.prototype.parseFromString === "function"
      ? globalThis.DOMParser.prototype.parseFromString
      : null;
  const inertParser = nativeDOMParserParse ? new globalThis.DOMParser() : null;
  for (const [proto, key, rejectRoot] of [
    [Node.prototype, "cloneNode", true],
    [Document.prototype, "importNode", true],
    [Document.prototype, "adoptNode", true],
    [globalThis.Range && globalThis.Range.prototype, "createContextualFragment", false],
    [globalThis.DOMParser && globalThis.DOMParser.prototype, "parseFromString", false],
    [globalThis.XSLTProcessor && globalThis.XSLTProcessor.prototype, "transformToFragment", false],
    [globalThis.XSLTProcessor && globalThis.XSLTProcessor.prototype, "transformToDocument", false],
  ]) {
    if (!proto) continue;
    const desc = Object.getOwnPropertyDescriptor(proto, key);
    if (!desc || !desc.configurable || typeof desc.value !== "function") continue;
    const native = desc.value;
    lockMethod(proto, key, function () {
      const result = apply(native, this, arguments);
      scrub(result, rejectRoot);
      return result;
    });
  }
  const outerHtmlDesc = descriptorOf(Element.prototype, "outerHTML");
  const nativeOuterHTMLGet = outerHtmlDesc && outerHtmlDesc.get;
  const sanitizeDocumentHTML = (text) => {
    if (!inertParser || !nativeDOMParserParse || !nativeOuterHTMLGet || !getDocumentElement) {
      denyFrames();
    }
    const parsed = apply(nativeDOMParserParse, inertParser, [text, "text/html"]);
    scrub(parsed, false);
    const docEl = apply(getDocumentElement, parsed, []);
    const safe = docEl ? apply(nativeOuterHTMLGet, docEl, []) : "";
    const verify = apply(nativeDOMParserParse, inertParser, [safe, "text/html"]);
    if (scrub(verify, false)) denyFrames();
    return safe;
  };
  for (const staticName of ["parseHTMLUnsafe", "parseHTML"]) {
    if (typeof Document[staticName] !== "function") continue;
    const nativeParseStatic = Document[staticName];
    lockMethod(Document, staticName, function (value) {
      const text = toStr(value);
      const safe =
        hasBlockedMarkup(text) && hasShadowRootMode(text) ? sanitizeDocumentHTML(text) : text;
      const doc = apply(nativeParseStatic, this, makeArgs(arguments, 1, safe));
      scrub(doc, false);
      return doc;
    });
  }

  const innerHtmlDesc = descriptorOf(Element.prototype, "innerHTML");
  const nativeInnerHTMLSet = innerHtmlDesc && innerHtmlDesc.set;
  const nativeInnerHTMLGet = innerHtmlDesc && innerHtmlDesc.get;
  const makeInertHolder = (context) => {
    if (!inertDoc) denyFrames();
    if (context && typeof context === "object") {
      try {
        if (apply(getNodeType, context, []) === 1) {
          const name = apply(getLocalName, context, []);
          const ns = getNamespaceURI ? apply(getNamespaceURI, context, []) : XHTML_NS;
          if (
            typeof name === "string" &&
            name.length > 0 &&
            !equalsAsciiLower(name, 0, name.length, "html") &&
            !equalsAsciiLower(name, 0, name.length, "head") &&
            !equalsAsciiLower(name, 0, name.length, "body") &&
            !isBlockedLocalName(name, 0, name.length)
          ) {
            return ns && ns !== XHTML_NS
              ? apply(nativeCreateElementNS, inertDoc, [ns, name])
              : apply(nativeCreateElement, inertDoc, [name]);
          }
        }
      } catch {}
    }
    return apply(nativeCreateElement, inertDoc, ["div"]);
  };
  const parseInertFragment = (context, markup) => {
    const holder = makeInertHolder(context);
    apply(nativeInnerHTMLSet, holder, [markup]);
    const source =
      isTemplate(holder) && getTemplateContent ? apply(getTemplateContent, holder, []) : holder;
    scrub(source, false);
    const fragment = apply(nativeCreateDocumentFragment, document, []);
    let child = apply(getFirstChild, source, []);
    while (child) {
      apply(nativeAppendChild, fragment, [child]);
      child = apply(getFirstChild, source, []);
    }
    return fragment;
  };
  const replaceAllChildren = (target, fragment) => {
    let child = apply(getFirstChild, target, []);
    while (child) {
      apply(nativeRemoveChild, target, [child]);
      child = apply(getFirstChild, target, []);
    }
    if (apply(getFirstChild, fragment, [])) apply(nativeAppendChild, target, [fragment]);
  };
  const sanitizeMarkupToString = (context, markup) => {
    const holder = makeInertHolder(context);
    apply(nativeInnerHTMLSet, holder, [markup]);
    scrub(holder, false);
    const serialized = apply(nativeInnerHTMLGet, holder, []);
    const verify = makeInertHolder(context);
    apply(nativeInnerHTMLSet, verify, [serialized]);
    if (scrub(verify, false)) denyFrames();
    return serialized;
  };

  for (const proto of [
    Element.prototype,
    globalThis.HTMLElement && globalThis.HTMLElement.prototype,
    shadowProto,
  ]) {
    if (!proto) continue;
    const desc = Object.getOwnPropertyDescriptor(proto, "innerHTML");
    if (desc && desc.configurable && typeof desc.set === "function") {
      const nativeSet = desc.set;
      Object.defineProperty(proto, "innerHTML", {
        get: desc.get,
        set(value) {
          const text = value === null ? "" : toStr(value);
          if (!hasBlockedMarkup(text)) {
            apply(nativeSet, this, [text]);
            return;
          }
          const target =
            isTemplate(this) && getTemplateContent ? apply(getTemplateContent, this, []) : this;
          replaceAllChildren(target, parseInertFragment(this, text));
        },
        enumerable: desc.enumerable,
        configurable: false,
      });
    }
    for (const methodName of ["setHTMLUnsafe", "setHTML"]) {
      const methodDesc = Object.getOwnPropertyDescriptor(proto, methodName);
      if (!methodDesc || !methodDesc.configurable || typeof methodDesc.value !== "function") {
        continue;
      }
      const nativeSetHTML = methodDesc.value;
      lockMethod(proto, methodName, function (value) {
        const text = toStr(value);
        if (!hasBlockedMarkup(text))
          return apply(nativeSetHTML, this, makeArgs(arguments, 1, text));
        if (methodName === "setHTML" || hasShadowRootMode(text)) {
          const safe = sanitizeMarkupToString(this, text);
          return apply(nativeSetHTML, this, makeArgs(arguments, 1, safe));
        }
        const target =
          isTemplate(this) && getTemplateContent ? apply(getTemplateContent, this, []) : this;
        replaceAllChildren(target, parseInertFragment(this, text));
      });
    }
  }
  if (outerHtmlDesc && outerHtmlDesc.configurable && typeof outerHtmlDesc.set === "function") {
    const nativeOuterSet = outerHtmlDesc.set;
    Object.defineProperty(Element.prototype, "outerHTML", {
      get: outerHtmlDesc.get,
      set(value) {
        const text = value === null ? "" : toStr(value);
        if (!hasBlockedMarkup(text)) {
          apply(nativeOuterSet, this, [text]);
          return;
        }
        const parent = apply(getParentNode, this, []);
        if (!parent) return;
        const fragment = parseInertFragment(parent, text);
        apply(nativeInsertBefore, parent, [fragment, this]);
        apply(nativeRemoveChild, parent, [this]);
      },
      enumerable: outerHtmlDesc.enumerable,
      configurable: false,
    });
  }
  if (typeof Element.prototype.insertAdjacentHTML === "function") {
    const nativeInsertAdjacentHTML = Element.prototype.insertAdjacentHTML;
    lockMethod(
      Element.prototype,
      "insertAdjacentHTML",
      function insertAdjacentHTML(position, value) {
        const pos = toStr(position);
        const text = toStr(value);
        if (!hasBlockedMarkup(text)) {
          return apply(nativeInsertAdjacentHTML, this, [pos, text]);
        }
        const beforeBegin = equalsAsciiLower(pos, 0, pos.length, "beforebegin");
        const afterEnd = equalsAsciiLower(pos, 0, pos.length, "afterend");
        const afterBegin = equalsAsciiLower(pos, 0, pos.length, "afterbegin");
        const beforeEnd = equalsAsciiLower(pos, 0, pos.length, "beforeend");
        if (beforeBegin || afterEnd) {
          const parent = apply(getParentNode, this, []);
          if (!parent)
            throw new NativeDOMException(
              "The element has no parent.",
              "NoModificationAllowedError",
            );
          const fragment = parseInertFragment(parent, text);
          apply(nativeInsertBefore, parent, [
            fragment,
            beforeBegin ? this : apply(getNextSibling, this, []),
          ]);
        } else if (afterBegin || beforeEnd) {
          const fragment = parseInertFragment(this, text);
          apply(nativeInsertBefore, this, [
            fragment,
            afterBegin ? apply(getFirstChild, this, []) : null,
          ]);
        } else {
          return apply(nativeInsertAdjacentHTML, this, [pos, ""]);
        }
      },
    );
  }
  if (typeof Document.prototype.execCommand === "function") {
    const nativeExecCommand = Document.prototype.execCommand;
    lockMethod(Document.prototype, "execCommand", function execCommand(commandId, showUI, value) {
      const cmd = toStr(commandId);
      if (equalsAsciiLower(cmd, 0, cmd.length, "inserthtml")) {
        if (arguments.length > 2) {
          const text = value === null || value === undefined ? "" : toStr(value);
          const safe = hasBlockedMarkup(text) ? sanitizeMarkupToString(null, text) : text;
          return apply(nativeExecCommand, this, makeArgs(arguments, 3, cmd, showUI, safe));
        }
        return apply(nativeExecCommand, this, makeArgs(arguments, 1, cmd));
      }
      return apply(nativeExecCommand, this, makeArgs(arguments, 1, cmd));
    });
  }
  const writeTails = new WeakMap();
  let writeDepth = 0;
  const observerOptions = createNull(null);
  observerOptions.childList = true;
  observerOptions.subtree = true;
  const observer = new MutationObserver((records) => {
    for (let i = 0; i < records.length; i++) {
      const added = getAddedNodes ? apply(getAddedNodes, records[i], []) : records[i].addedNodes;
      if (!added) continue;
      const len = getNodeListLength ? apply(getNodeListLength, added, []) : added.length;
      for (let j = 0; j < len; j++) {
        const node = nodeListItem ? apply(nodeListItem, added, [j]) : added[j];
        scrub(node, false);
      }
    }
  });
  const makeWriteGuard = (nativeFn, appendNewline) =>
    function () {
      if (writeDepth > 0) denyFrames();
      const args = createNull(null);
      args.length = arguments.length;
      let joined = "";
      for (let i = 0; i < arguments.length; i++) {
        const piece = toStr(arguments[i]);
        args[i] = piece;
        joined += piece;
      }
      if (appendNewline) joined += "\n";
      const hasObj = Boolean(this && typeof this === "object");
      const prev = (hasObj && apply(weakMapGet, writeTails, [this])) || "";
      const combined = prev + joined;
      if (hasBlockedTagInStream(combined)) denyFrames();
      const nextTail =
        combined.length > WRITE_TAIL
          ? apply(sliceStr, combined, [combined.length - WRITE_TAIL])
          : combined;
      if (hasObj) apply(weakMapSet, writeTails, [this, nextTail]);
      writeDepth++;
      try {
        return apply(nativeFn, this, args);
      } finally {
        writeDepth--;
      }
    };
  if (typeof Document.prototype.write === "function") {
    lockMethod(Document.prototype, "write", makeWriteGuard(Document.prototype.write, false));
  }
  if (typeof Document.prototype.writeln === "function") {
    lockMethod(Document.prototype, "writeln", makeWriteGuard(Document.prototype.writeln, true));
  }
  if (typeof Document.prototype.open === "function") {
    const nativeOpen = Document.prototype.open;
    lockMethod(Document.prototype, "open", function open() {
      if (arguments.length > 2) denyFrames();
      const result = apply(nativeOpen, this, arguments);
      try {
        apply(nativeObserve, observer, [this, observerOptions]);
      } catch {}
      return result;
    });
  }
  const framesDesc = Object.getOwnPropertyDescriptor(globalThis, "frames");
  if (framesDesc && framesDesc.configurable) {
    Object.defineProperty(globalThis, "frames", { get: () => undefined, configurable: false });
  }
  for (const key of ["contentWindow", "contentDocument", "getSVGDocument"]) {
    for (const name of [
      "HTMLIFrameElement",
      "HTMLFrameElement",
      "HTMLObjectElement",
      "HTMLEmbedElement",
    ]) {
      const type = globalThis[name];
      const desc = type && type.prototype && Object.getOwnPropertyDescriptor(type.prototype, key);
      if (desc && desc.configurable) {
        Object.defineProperty(
          type.prototype,
          key,
          typeof desc.value === "function"
            ? { value: () => null, configurable: false, writable: false }
            : { get: () => null, configurable: false },
        );
      }
    }
  }
  const rootEl = getDocumentElement ? apply(getDocumentElement, document, []) : null;
  if (rootEl) scrub(rootEl, false);
  apply(nativeObserve, observer, [document, observerOptions]);
})();
