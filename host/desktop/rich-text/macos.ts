// Included in the existing JXA worker. Use process-directed Unicode events.
// The pasteboard is never opened, including for multiline text.
export const MACOS_DOCUMENT_WRITE = String.raw`
ObjC.import("ApplicationServices");
// Without these types the bridge returns references that it then refuses as arguments.
[
  ["AXUIElementCreateApplication", ["id", ["int"]]],
  ["AXUIElementSetMessagingTimeout", ["int", ["id", "float"]]],
  ["AXUIElementCopyAttributeValue", ["int", ["id", "id", "id *"]]],
  ["AXUIElementSetAttributeValue", ["int", ["id", "id", "id"]]],
  ["AXUIElementPerformAction", ["int", ["id", "id"]]],
  ["AXValueGetValue", ["bool", ["id", "int", "void *"]]],
  ["AXValueCreate", ["id", ["int", "void *"]]],
  ["CFEqual", ["bool", ["id", "id"]]],
  ["CGEventKeyboardSetUnicodeString", ["void", ["void *", "unsigned long", "void *"]]],
].forEach(function (f) { ObjC.bindFunction(f[0], f[1]); });

function axApp(pid) {
  var app = $.AXUIElementCreateApplication(pid);
  $.AXUIElementSetMessagingTimeout(app, 0.25);
  return app;
}
function axAttr(node, key) {
  if (!node) return null;
  var ref = Ref();
  return $.AXUIElementCopyAttributeValue(node, $(key), ref) === 0 ? ref[0] : null;
}
function axValue(node, key) {
  var v = axAttr(node, key);
  return v ? ObjC.unwrap(v) : null;
}
/** Reads what decides about a secret field: only "no value" and "no such attribute" mean no. */
function axChecked(node, key) {
  var ref = Ref();
  var error = $.AXUIElementCopyAttributeValue(node, $(key), ref);
  if (error === 0) return ref[0];
  if (error === -25205 || error === -25212) return null;
  throw Error("Accessibility check failed: " + error);
}
function axSecret(node) {
  var subrole = axChecked(node, "AXSubrole"), hidden = axChecked(node, "AXProtectedContent");
  return (!!subrole && ObjC.unwrap(subrole) === "AXSecureTextField") || (!!hidden && Boolean(ObjC.unwrap(hidden)));
}
function protectedFocus(pid) {
  try {
    if (typeof $.IsSecureEventInputEnabled !== "function") {
      ObjC.import("Carbon");
      ObjC.bindFunction("IsSecureEventInputEnabled", ["bool", []]);
    }
    if ($.IsSecureEventInputEnabled()) return true;
    var field = axChecked(axApp(pid), "AXFocusedUIElement");
    return !!field && axSecret(field);
  } catch (_e) { return true; }
}
/** Key down and up that carry text instead of a key, so the keyboard layout does not matter. */
function unicodeKey(text) {
  var ns = $.NSString.stringWithString(text);
  var data = ns.dataUsingEncoding($.NSUTF16LittleEndianStringEncoding);
  return [true, false].map(function (down) {
    var ev = $.CGEventCreateKeyboardEvent(eventSource(), 0, down);
    $.CGEventKeyboardSetUnicodeString(ev, ns.length, data.bytes);
    setModifiers(ev, 0);
    return ev;
  });
}
function writeDocument(input) {
  var attempted = false;
  function stop(code) {
    return { ok: false, verified: false, code: code, message: "Document input stopped.",
      delivery: attempted ? "delivered_unverified" : "not_delivered" };
  }
  try {
    var pid = input.pid, title = input.expectedTitle, mode = input.writeMode;
    if (input.target !== "window" || !pid || !title || !input.app || !input.text ||
        input.text.length > 10000 || input.text.indexOf("\0") >= 0 ||
        ["insert-at-caret", "append", "replace-all"].indexOf(mode) < 0) return stop("invalid_write");
    var app = axApp(pid), attr = axAttr, value = axValue;
    function same(a, b) { return !!a && !!b && Boolean($.CFEqual(a, b)); }
    var win = attr(app, "AXFocusedWindow"), writing = false;
    function current() {
      if (inputStopped() || isScreenLocked() || getFrontmostPid() !== pid ||
          (win ? !same(win, attr(app, "AXFocusedWindow")) : !!attr(app,"AXFocusedWindow"))) return false;
      var cg = verifyCgWindow(input.windowId, pid, input.app, true);
      if (!cg.ok || !cg.onscreen || (!writing && cg.title !== title)) return false;
      return exactFront(pid, input.windowId);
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
        if (kind === "AXToolbar" || axSecret(parent)) return false;
        parent = attr(parent, "AXParent");
      }
      if (win ? !same(parent, win) : !visual) return false;
      if (/address bar|omnibox|urlbar|password|securetext/i.test(
          String(value(node, "AXIdentifier")) + " " + String(value(node, "AXDescription")))) return false;
      return role === "AXTextArea" || role === "AXTextField" || Boolean(value(node, "AXEditable")) ||
        (visual && ["AXGroup","AXDocument","AXWebArea","AXWindow","AXUnknown"].indexOf(role)>=0);
    }
    if (!current() || (win && axWindowNumber(win) !== input.windowId)) return stop("target_changed");
    var field = attr(app, "AXFocusedUIElement");
    if ((field && axSecret(field)) || (!visual && protectedInput())) return stop("protected_field");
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
      if (!body || !current() || $.AXUIElementSetAttributeValue(body, $("AXFocused"), $(true)) !== 0)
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
    function unbroken(v) { return v.replace(/[\r\n]/g, ""); }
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
      if (!postKeyCode(mode === "append" ? 125 : keyCodeFor("a", 0, 0x00100000).code, 0x00100000)) return stop("selection_failed");
      delay(0.08);
      if (!safe()) return stop("target_changed");
      if (mode === "append" && value(field, "AXSelectedText")) return stop("selection_active");
      if (mode === "replace-all") {
        // Chrome leaves the breaks between paragraphs out of the selected text.
        var selected = value(field, "AXSelectedText");
        if (read() !== before || typeof selected !== "string" || unbroken(selected) !== unbroken(before))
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
      // A line break goes alone: an editor takes it as a command and drops what follows it.
      // It goes as "\r" without the Return key: browsers ignore "\n", and chats send on Return.
      var line = expected.indexOf("\n", start), end = Math.min(start + 16, expected.length);
      if (line === start) end = start + 1;
      else if (line > 0 && line < end) end = line;
      if (end < expected.length && /[\uD800-\uDBFF]/.test(expected.charAt(end - 1))) end++;
      var keys = unicodeKey(expected.substring(start, end).replace("\n", "\r"));
      if (!safe()) return stop("target_changed");
      attempted = true;
      $.CGEventPostToPid(pid, keys[0]);
      $.CGEventPostToPid(pid, keys[1]);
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
