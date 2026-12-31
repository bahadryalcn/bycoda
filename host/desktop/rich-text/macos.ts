// Included in the existing JXA worker. Use process-directed Unicode events.
// The pasteboard is never opened, including for multiline text.
export const MACOS_DOCUMENT_WRITE = String.raw`
function protectedFocus(pid) {
  try {
    ObjC.import("ApplicationServices");
    if (typeof $.IsSecureEventInputEnabled !== "function") {
      ObjC.import("Carbon");
      ObjC.bindFunction("IsSecureEventInputEnabled", ["bool", []]);
    }
    if ($.IsSecureEventInputEnabled()) return true;
    var app = $.AXUIElementCreateApplication(pid), field = Ref();
    $.AXUIElementSetMessagingTimeout(app, 0.25);
    if ($.AXUIElementCopyAttributeValue(app, $("AXFocusedUIElement"), field) !== 0) return false;
    var attr = Ref();
    return ($.AXUIElementCopyAttributeValue(field[0], $("AXSubrole"), attr) === 0 &&
      ObjC.unwrap(attr[0]) === "AXSecureTextField") ||
      ($.AXUIElementCopyAttributeValue(field[0], $("AXProtectedContent"), attr) === 0 &&
      Boolean(ObjC.unwrap(attr[0])));
  } catch (_e) { return true; }
}
function writeDocument(input) {
  var attempted = false;
  function stop(code) {
    return { ok: false, verified: false, code: code, message: "Document input stopped.",
      delivery: attempted ? "delivered_unverified" : "not_delivered" };
  }
  try {
    ObjC.import("ApplicationServices");
    var pid = input.pid, title = input.expectedTitle, mode = input.writeMode;
    if (input.target !== "window" || !pid || !title || !input.app || !input.text ||
        input.text.length > 10000 || input.text.indexOf("\0") >= 0 ||
        ["insert-at-caret", "append", "replace-all"].indexOf(mode) < 0) return stop("invalid_write");
    var app = $.AXUIElementCreateApplication(pid);
    $.AXUIElementSetMessagingTimeout(app, 0.25);
    function attr(node, key) {
      if (!node) return null;
      var ref = Ref();
      return $.AXUIElementCopyAttributeValue(node, $(key), ref) === 0 ? ref[0] : null;
    }
    function value(node, key) {
      var v = attr(node, key);
      return v ? ObjC.unwrap(v) : null;
    }
    function same(a, b) { return !!a && !!b && Boolean($.CFEqual(a, b)); }
    var win = attr(app, "AXFocusedWindow"), writing = false;
    function current() {
      if (inputStopped() || isScreenLocked() || getFrontmostPid() !== pid ||
          (win ? !same(win, attr(app, "AXFocusedWindow")) || (!writing && value(win, "AXTitle") !== null && value(win,"AXTitle")!==title)
               : !!attr(app,"AXFocusedWindow"))) return false;
      var cg = verifyCgWindow(input.windowId, pid, input.app, true);
      if (!cg.ok || !cg.onscreen || (!writing && cg.title !== title)) return false;
      var windows = getWindowList(true);
      for (var i = 0; i < windows.length; i++) {
        var w = windows[i];
        if (Number(w.kCGWindowOwnerPID) === pid && Number(w.kCGWindowLayer) === 0)
          return String(w.kCGWindowNumber) === input.windowId;
      }
      return false;
    }
    var visual = !!input.visualBody && mode === "insert-at-caret";
    function protectedInput() {
      try {
        if (typeof $.IsSecureEventInputEnabled !== "function") {
          ObjC.import("Carbon");
          ObjC.bindFunction("IsSecureEventInputEnabled", ["bool", []]);
        }
        return Boolean($.IsSecureEventInputEnabled());
      } catch (_e) { return visual && !field; }
    }
    function editor(node) {
      if (!node || value(node, "AXEnabled") === false) return false;
      var role = value(node, "AXRole");
      var parent = node;
      for (var i = 0; parent && i < 48 && !same(parent, win); i++) {
        var kind = value(parent, "AXRole");
        if (kind === "AXToolbar" || value(parent, "AXSubrole") === "AXSecureTextField" ||
            value(parent, "AXProtectedContent")) return false;
        parent = attr(parent, "AXParent");
      }
      if (win ? !same(parent, win) : !visual) return false;
      if (/address bar|omnibox|urlbar|password|securetext/i.test(
          String(value(node, "AXIdentifier")) + " " + String(value(node, "AXDescription")))) return false;
      return role === "AXTextArea" || role === "AXTextField" || Boolean(value(node, "AXEditable")) ||
        (visual && ["AXGroup","AXDocument","AXWebArea","AXWindow","AXUnknown"].indexOf(role)>=0);
    }
    if (!current()) return stop("target_changed");
    var field = attr(app, "AXFocusedUIElement");
    if (value(field,"AXSubrole")==="AXSecureTextField" || value(field,"AXProtectedContent"))
      return stop("protected_field");
    if (visual) {
      var cg = verifyCgWindow(input.windowId,pid,input.app,true);
      if (!cg.ok || !cg.bounds || !current()) return stop("target_changed");
      var pt=mapNormalizedPoint(cg.bounds,input.visualBody.x,input.visualBody.y);
      if (!hitsWindow(pid,pt,input.windowId)) return stop("target_changed");
      attempted=true;
      postMouseEvent(5,pt,0,0);
      if (!current()) return stop("target_changed");
      postMouseEvent(1,pt,0,1);
      postMouseEvent(2,pt,0,1);
      delay(0.1);
      field=attr(app,"AXFocusedUIElement");
      if (!current() || protectedInput() || (field && !editor(field))) return stop("focus_unconfirmed");
    } else if (!editor(field)) {
      if (input.focusedOnly) return stop("no_editor");
      var queue = [win], body = null;
      for (var j = 0; j < queue.length && j < 160; j++) {
        var node = queue[j], role = value(node, "AXRole");
        if (role === "AXTextArea" || (role === "AXDocument" && value(node,"AXEditable"))) {
          if (body) return stop("ambiguous_editor");
          body = node;
          continue;
        }
        if (role === "AXToolbar" || role === "AXMenuBar" || role === "AXButton") continue;
        var children = attr(node, "AXChildren");
        if (!children) continue;
        if (queue.length + Number(children.count) > 160) return stop("no_editor");
        for (var k = 0; k < Number(children.count); k++) queue.push(children.objectAtIndex(k));
      }
      if (!body || !current() || $.AXUIElementSetAttributeValue(body, $("AXFocused"), $.kCFBooleanTrue) !== 0)
        return stop("no_editor");
      delay(0.06);
      field = attr(app, "AXFocusedUIElement");
      if (!editor(field) || !same(field, body)) return stop("focus_unconfirmed");
    }
    function safe() {
      var live=attr(app,"AXFocusedUIElement");
      return (field ? same(field,live) && editor(field) : visual && !live) && !protectedInput() && current();
    }
    function plain(v) { return v.replace(/\r\n?/g, "\n"); }
    function raw() {
      var v = value(field, "AXValue");
      return typeof v === "string" && v.length <= 100000 ? v : null;
    }
    function read() {
      var v = raw();
      return v === null ? null : plain(v);
    }
    // The caret as a CFRange (AXValue type 4: two 64-bit integers), or null when not reported.
    function caret() {
      var range = attr(field, "AXSelectedTextRange");
      if (!range) return null;
      try {
        ObjC.bindFunction("AXValueGetValue", ["bool", ["id", "int", "void *"]]);
        var bytes = $.NSMutableData.dataWithLength(16).mutableBytes;
        if (!$.AXValueGetValue(range, 4, bytes)) return null;
        var found = $.NSValue.valueWithBytesObjCType(bytes, "{_NSRange=QQ}").rangeValue;
        var at = Number(found.location), length = Number(found.length);
        return Number.isSafeInteger(at) && Number.isSafeInteger(length) ? { at: at, length: length } : null;
      } catch (e) {
        return null;
      }
    }
    // What follows the caret: "" at the end, "\n" before Word's one final paragraph mark, false
    // for anything else, and null when the editor does not report its caret or length.
    function endMark() {
      var now = caret(), size = value(field, "AXNumberOfCharacters"), text = raw();
      if (typeof size !== "number") size = text === null ? null : text.length;
      if (now === null || size === null) return null;
      if (now.length) return false;
      if (now.at === size) return "";
      return text !== null && text.length === size &&
        (text.slice(now.at)==="\r" || text.slice(now.at)==="\r\n") ? "\n" : false;
    }
    var original = raw(), before = original === null ? null : plain(original);
    var place = mode === "insert-at-caret" ? caret() : null, mark = null;
    if (!input.focusedOnly && mode === "insert-at-caret" && (value(field, "AXSelectedText") || (place && place.length)))
      return stop("selection_active");
    if (!safe()) return stop("target_changed");
    if (mode !== "insert-at-caret") {
      if (mode === "replace-all" && before === null) return stop("unreadable_selection");
      if (!postKeyCode(mode === "append" ? 125 : 0, 0x00100000)) return stop("selection_failed");
      delay(0.08);
      if (!safe()) return stop("target_changed");
      if (mode === "append" && value(field, "AXSelectedText")) return stop("selection_active");
      if (mode === "replace-all") {
        var selected = value(field, "AXSelectedText");
        if (read() !== before || typeof selected !== "string" || selected.replace(/\r\n?/g, "\n") !== before)
          return stop("selection_changed");
      }
    }
    var expected = input.text.replace(/\r\n?/g, "\n");
    // The focused selection, if any, is replaced. All other text must survive.
    function inserted(after) {
      if (place) return after === plain(original.slice(0, place.at)) + expected +
        plain(original.slice(place.at + place.length));
      if (after.length !== before.length + expected.length) return false;
      for (var i = 0; i <= before.length; i++) {
        if (after.substr(i, expected.length) === expected && after.slice(i + expected.length) === before.slice(i)) return true;
        if (after.charAt(i) !== before.charAt(i)) return false;
      }
      return false;
    }
    function matches(after) {
      // Word keeps its final paragraph mark although everything was selected.
      if (mode === "replace-all") return after === expected ||
        (original.slice(-1)==="\r" && after === expected + "\n");
      if (mode !== "append") return inserted(after);
      var end = before.length - (mark || "").length;
      return before.slice(end) === (mark || "") && after === before.slice(0, end) + expected + (mark || "");
    }
    if (mode === "append" && (mark = endMark()) === false) return stop("caret_not_at_end");
    for (var start = 0; start < expected.length;) {
      var end = Math.min(start + 16, expected.length);
      if (end < expected.length && /[\uD800-\uDBFF]/.test(expected.charAt(end - 1))) end++;
      var ns = $.NSString.stringWithString(expected.substring(start, end));
      var data = ns.dataUsingEncoding($.NSUTF16LittleEndianStringEncoding);
      var down = $.CGEventCreateKeyboardEvent(null, 0, true), up = $.CGEventCreateKeyboardEvent(null, 0, false);
      if (!down || !up) return stop("keyboard_event_failed");
      $.CGEventKeyboardSetUnicodeString(down, ns.length, data.bytes);
      $.CGEventKeyboardSetUnicodeString(up, ns.length, data.bytes);
      if (!safe()) return stop("target_changed");
      attempted = true;
      $.CGEventPostToPid(pid, down);
      $.CGEventPostToPid(pid, up);
      writing = true;
      start = end;
      delay(0.005);
    }
    var changed = false;
    for (var attempt = 0; attempt < 4; attempt++) {
      delay(0.065);
      if (!safe()) return stop("target_changed");
      var after = read();
      if (before === null || after === null) break;
      changed = after !== before && !matches(after);
      if (after === before || changed) continue;
      // Without a readable caret nothing proves that the append began at the end.
      if (mode === "append" && mark === null) break;
      return { ok: true, verified: true, delivery: "delivered_verified" };
    }
    if (changed) return stop("text_unconfirmed");
    return mode === "append" && mark === null
      ? { ok: true, verified: false, delivery: "delivered_unverified", code: "append_position_unconfirmed" }
      : sentUnverified();
  } catch (e) {
    return stop("editor_unavailable");
  }
}
`;
