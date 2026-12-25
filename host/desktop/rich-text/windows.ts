// Compiled in BycodaByPilot. UIA references are supplied by the worker bootstrap.
export const WINDOWS_DOCUMENT_WRITE = String.raw`
  private static object WriteResult(string delivery, string code) {
    bool ok = code == null || code == "append_position_unconfirmed";
    return new { ok = ok, verified = delivery == "delivered_verified",
      delivery = delivery, code = code, message = ok ? null : "Document input stopped." };
  }

  private static bool WriteWindow(IntPtr hwnd, long pid, string title, string permit) {
    uint current;
    var buf = new StringBuilder(2049);
    return !InputStopped(permit) && !IsSessionLocked() &&
      GetWindowThreadProcessId(hwnd, out current) != 0 && current == pid &&
      GetWindowTextW(hwnd, buf, buf.Capacity) > 0 && buf.ToString() == title &&
      GetForegroundWindow() == hwnd;
  }

  private static bool DocsFrame(AutomationElement node) {
    return node.Current.ClassName.Contains("docs-texteventtarget-iframe");
  }

  private static bool Editor(AutomationElement node, AutomationElement root, string app, string title) {
    if (node == null || !node.Current.IsEnabled || node.Current.IsPassword) return false;
    var type = node.Current.ControlType;
    var browser = System.Text.RegularExpressions.Regex.IsMatch(app,
      @"^(chrome|msedge|firefox|brave|opera|vivaldi|chromium)(\.exe)?$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
    bool document = false, frame = false;
    var parent = node;
    for (int i = 0; i < 48; i++) {
      if (parent == null || parent.Current.IsPassword || parent.Current.ControlType == ControlType.ToolBar)
        return false;
      if (Automation.Compare(parent, root)) break;
      if (parent != node && parent.Current.ControlType == ControlType.Document) document = true;
      if (DocsFrame(parent)) frame = true;
      parent = TreeWalker.RawViewWalker.GetParent(parent);
    }
    if (parent == null || !Automation.Compare(parent, root)) return false;
    if (title.Contains("Google Docs") && !frame) return false;
    if (String.Equals(app, "WINWORD", StringComparison.OrdinalIgnoreCase) ||
        String.Equals(app, "WINWORD.exe", StringComparison.OrdinalIgnoreCase))
      if (type != ControlType.Document) return false;
    if (!frame && (node.Current.IsOffscreen || (browser && !document))) return false;
    if (System.Text.RegularExpressions.Regex.IsMatch(node.Current.Name + " " + node.Current.AutomationId +
        " " + node.Current.ClassName, "omnibox|address and search|address bar|urlbar|locationbar|password|securetext",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase)) return false;
    if (frame) return true;
    object value;
    if (node.TryGetCurrentPattern(ValuePattern.Pattern, out value) && ((ValuePattern)value).Current.IsReadOnly)
      return false;
    if (type == ControlType.Edit) return true;
    if (type != ControlType.Document) return false;
    object pattern;
    if (!node.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) return false;
    return Object.Equals(((TextPattern)pattern).DocumentRange.GetAttributeValue(TextPattern.IsReadOnlyAttribute), false);
  }

  private static string BodyText(AutomationElement node) {
    object pattern;
    string s = null;
    if (node.TryGetCurrentPattern(TextPattern.Pattern, out pattern))
      s = ((TextPattern)pattern).DocumentRange.GetText(100001);
    else if (node.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
      s = ((ValuePattern)pattern).Current.Value;
    return s == null || s.Length > 100000 ? null : s.Replace("\r\n", "\n").Replace("\r", "\n");
  }

  // True when the document holds the old text plus the new one exactly where the mode puts it.
  private static bool WriteConfirmed(string mode, string before, string after, string expected, string mark) {
    if (mode == "replace-all") return after == expected ||
      (mark != "" && before.EndsWith(mark, StringComparison.Ordinal) && after == expected + mark);
    if (mode == "append") return before.EndsWith(mark, StringComparison.Ordinal) &&
      after == before.Substring(0, before.Length - mark.Length) + expected + mark;
    if (after.Length != before.Length + expected.Length) return false;
    for (int i = 0; i <= before.Length; i++) {
      if (String.CompareOrdinal(after, i, expected, 0, expected.Length) == 0 &&
          String.CompareOrdinal(after, i + expected.Length, before, i, before.Length - i) == 0) return true;
      if (i == before.Length || after[i] != before[i]) return false;
    }
    return false;
  }

  // Word ends every document with one paragraph mark that the caret cannot pass. Null for
  // anything else between the caret and the end.
  private static string ParagraphMark(string app, string rest) {
    bool word = String.Equals(app, "WINWORD", StringComparison.OrdinalIgnoreCase) ||
      String.Equals(app, "WINWORD.exe", StringComparison.OrdinalIgnoreCase);
    return word && (rest == "\r" || rest == "\n" || rest == "\r\n") ? "\n" : null;
  }

  private static uint WriteChord(ushort vk) {
    var keys = new INPUT[] { MakeKeyVk(17, false, false), MakeKeyVk(vk, vk == 35, false),
      MakeKeyVk(vk, vk == 35, true), MakeKeyVk(17, false, true) };
    int size = Marshal.SizeOf(typeof(INPUT));
    uint sent = SendInput(4, keys, size);
    if (sent > 0 && sent < 4) {
      var release = sent == 2 ? new INPUT[] { keys[2], keys[3] } : new INPUT[] { keys[3] };
      SendInput((uint)release.Length, release, size);
    }
    return sent;
  }

  public static object WriteDocument(string windowId, long pid, string app, string title,
      string mode, string text, string permit) {
    bool attempted = false;
    // Whether the editor reported its caret, and why a last check refused.
    bool caretKnown = false;
    string refusal = "target_changed";
    string mark = "";
    try {
      IntPtr hwnd; string code, message;
      if (pid <= 0 || String.IsNullOrEmpty(app) || String.IsNullOrWhiteSpace(title) ||
          String.IsNullOrEmpty(text) || text.Length > 10000 || text.Contains("\0") ||
          (mode != "insert-at-caret" && mode != "append" && mode != "replace-all") ||
          !VerifyWindow(windowId, pid, app, out hwnd, out code, out message) ||
          !WriteWindow(hwnd, pid, title, permit)) return WriteResult("not_delivered", "target_changed");
      var root = AutomationElement.FromHandle(hwnd);
      var field = AutomationElement.FocusedElement;
      if (!Editor(field, root, app, title)) {
        // Only focus a single known document, never guess a screen point.
        bool docs = title.Contains("Google Docs");
        Condition query = docs
          ? new PropertyCondition(AutomationElement.ClassNameProperty, "docs-texteventtarget-iframe")
          : new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document);
        var bodies = root.FindAll(TreeScope.Descendants, query);
        if (bodies.Count != 1 || !WriteWindow(hwnd, pid, title, permit) ||
            !Editor(bodies[0], root, app, title)) return WriteResult("not_delivered", "no_editor");
        bodies[0].SetFocus();
        Thread.Sleep(60);
        field = AutomationElement.FocusedElement;
        if (!Editor(field, root, app, title) || (!docs && !Automation.Compare(bodies[0], field)))
          return WriteResult("not_delivered", "no_editor");
      }
      Func<bool> safe = delegate {
        var now = AutomationElement.FocusedElement;
        return now != null && Automation.Compare(field, now) && Editor(now, root, app, title) &&
          WriteWindow(hwnd, pid, title, permit);
      };
      string previous; uint sequence;
      bool paste = TryGetClipboardText(out previous, out sequence);
      if (!paste && Array.Exists(text.ToCharArray(), Char.IsControl))
        return WriteResult("not_delivered", "clipboard_preserved");
      string before = BodyText(field);
      if (mode == "replace-all" && before == null) return WriteResult("not_delivered", "unreadable_selection");
      if (!safe()) return WriteResult("not_delivered", "target_changed");
      if (mode != "insert-at-caret") {
        if (WriteChord((ushort)(mode == "append" ? 35 : 65)) != 4)
          return WriteResult("not_delivered", "selection_failed");
        Thread.Sleep(80);
      }
      Func<bool> ready = delegate {
        if (mode == "replace-all") {
          object p;
          if (before == null || !safe() || BodyText(field) != before ||
              !field.TryGetCurrentPattern(TextPattern.Pattern, out p)) return false;
          var selected = ((TextPattern)p).GetSelection();
          if (selected.Length != 1 || !selected[0].Compare(((TextPattern)p).DocumentRange)) return false;
        } else {
          object p;
          if (field.TryGetCurrentPattern(TextPattern.Pattern, out p)) {
            var selected = ((TextPattern)p).GetSelection();
            if (selected.Length > 1 || (selected.Length == 1 && selected[0].GetText(1).Length > 0)) return false;
            mark = "";
            if (mode == "append" && selected.Length == 1 && selected[0].CompareEndpoints(
                System.Windows.Automation.Text.TextPatternRangeEndpoint.End, ((TextPattern)p).DocumentRange,
                System.Windows.Automation.Text.TextPatternRangeEndpoint.End) != 0) {
              var rest = ((TextPattern)p).DocumentRange.Clone();
              rest.MoveEndpointByRange(System.Windows.Automation.Text.TextPatternRangeEndpoint.Start, selected[0],
                System.Windows.Automation.Text.TextPatternRangeEndpoint.End);
              mark = ParagraphMark(app, rest.GetText(3));
              if (mark == null) {
                refusal = "caret_not_at_end";
                return false;
              }
            }
            caretKnown = selected.Length == 1;
          }
        }
        return safe();
      };
      if (paste) {
        uint installed, unused;
        if (!ready()) return WriteResult("not_delivered", refusal);
        if (!TryReplaceClipboard(text, sequence, out installed)) {
          if (installed != 0 && previous != null && !TryReplaceClipboard(previous, installed, out unused))
            return WriteResult("not_delivered", "clipboard_restore_failed");
          return WriteResult("not_delivered", "clipboard_unavailable");
        }
        uint sent = 0;
        bool restored = false;
        try {
          if (ready() && GetClipboardSequenceNumber() == installed) {
            attempted = true;
            sent = WriteChord(86);
            Thread.Sleep(180);
          }
        } finally {
          restored = GetClipboardSequenceNumber() != installed || TryReplaceClipboard(previous, installed, out unused);
        }
        if (!restored || sent != 4) return WriteResult(sent > 0 ? "delivered_unverified" : "not_delivered",
          restored ? "input_blocked" : "clipboard_restore_failed");
      } else {
        var keys = new List<INPUT>();
        foreach (char c in text) {
          keys.Add(MakeKeyUnicode(c, false));
          keys.Add(MakeKeyUnicode(c, true));
        }
        if (!ready()) return WriteResult("not_delivered", refusal);
        attempted = true;
        uint sent = SendInput((uint)keys.Count, keys.ToArray(), Marshal.SizeOf(typeof(INPUT)));
        if (sent != keys.Count) return WriteResult(sent == 0 ? "not_delivered" : "delivered_unverified", "input_blocked");
      }
      string expected = text.Replace("\r\n", "\n").Replace("\r", "\n");
      // Word keeps its final paragraph mark although everything was selected.
      if (mode == "replace-all") mark = ParagraphMark(app, "\n") ?? "";
      bool changed = false;
      for (int i = 0; i < 4; i++) {
        Thread.Sleep(65);
        if (!safe()) return WriteResult("delivered_unverified", "target_changed");
        string after = BodyText(field);
        if (before == null || after == null) break;
        changed = after != before && !WriteConfirmed(mode, before, after, expected, mark);
        if (after == before || changed) continue;
        // Without a readable caret nothing proves that the append began at the end.
        if (mode == "append" && !caretKnown) break;
        return WriteResult("delivered_verified", null);
      }
      return WriteResult("delivered_unverified", changed ? "text_unconfirmed" :
        mode == "append" && !caretKnown ? "append_position_unconfirmed" : null);
    } catch {
      return WriteResult(attempted ? "delivered_unverified" : "not_delivered", "editor_unavailable");
    }
  }
`;
