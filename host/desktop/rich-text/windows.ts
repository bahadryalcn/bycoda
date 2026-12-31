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
      (title == null || (GetWindowTextW(hwnd, buf, buf.Capacity) > 0 && buf.ToString() == title)) &&
      GetForegroundWindow() == hwnd;
  }

  private static bool Editor(AutomationElement node, AutomationElement root, bool visual) {
    if (node == null || !node.Current.IsEnabled || node.Current.IsPassword) return false;
    var type = node.Current.ControlType;
    var parent = node;
    for (int i = 0; i < 48; i++) {
      if (parent == null || parent.Current.IsPassword || parent.Current.ControlType == ControlType.ToolBar)
        return false;
      if (Automation.Compare(parent, root)) break;
      parent = TreeWalker.RawViewWalker.GetParent(parent);
    }
    if (parent == null || !Automation.Compare(parent, root)) return false;
    if (!visual && node.Current.IsOffscreen) return false;
    if (System.Text.RegularExpressions.Regex.IsMatch(node.Current.Name + " " + node.Current.AutomationId +
        " " + node.Current.ClassName, "omnibox|address and search|address bar|urlbar|locationbar|password|securetext",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase)) return false;
    object value;
    if (node.TryGetCurrentPattern(ValuePattern.Pattern, out value) && ((ValuePattern)value).Current.IsReadOnly)
      return false;
    if (type == ControlType.Edit) return true;
    if (visual && (type == ControlType.Pane || type == ControlType.Custom ||
        type == ControlType.Window || type == ControlType.Document || type == ControlType.Group)) return true;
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

  private static string SelectedReplacement(string before, string prefix, string selection, string text) {
    if (before == null || prefix == null || String.IsNullOrEmpty(selection)) return null;
    prefix = prefix.Replace("\r\n", "\n").Replace("\r", "\n");
    selection = selection.Replace("\r\n", "\n").Replace("\r", "\n");
    if (!before.StartsWith(prefix + selection, StringComparison.Ordinal)) return null;
    return prefix + text + before.Substring(prefix.Length + selection.Length);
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
  private static string ParagraphMark(bool document, string rest) {
    return document && (rest == "\r" || rest == "\r\n") ? "\n" : null;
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
      string mode, string text, string permit, double bodyX, double bodyY, bool focusedOnly) {
    bool attempted = false;
    Func<string,object> refuse = code =>
      WriteResult(attempted ? "delivered_unverified" : "not_delivered", code);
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
      if (field!=null && field.Current.IsPassword) return WriteResult("not_delivered","protected_field");
      bool visual = bodyX>0 && bodyY>0 && mode=="insert-at-caret";
      IntPtr focusHandle = IntPtr.Zero;
      if (visual) {
        RECT rect = GetFrameRect(hwnd);
        int x=rect.Left+(int)Math.Round(bodyX*(rect.Right-rect.Left-1));
        int y=rect.Top+(int)Math.Round(bodyY*(rect.Bottom-rect.Top-1));
        uint count;
        if (!HitsWindow(hwnd,x,y) || !WriteWindow(hwnd,pid,title,permit))
          return WriteResult("not_delivered","target_changed");
        attempted=true;
        if (SendClick(x,y,"click",out count)!=count) return WriteResult("delivered_unverified","input_blocked");
        Thread.Sleep(100);
        var info=new GuiInfo {size=Marshal.SizeOf(typeof(GuiInfo))};
        if (!GetGUIThreadInfo(0,ref info) || info.active!=hwnd || info.focus==IntPtr.Zero ||
            GetAncestor(info.focus,2)!=hwnd || (info.caret!=IntPtr.Zero && GetAncestor(info.caret,2)!=hwnd))
          return WriteResult("delivered_unverified","focus_unconfirmed");
        focusHandle=info.focus;
        field=AutomationElement.FocusedElement ?? AutomationElement.FromHandle(focusHandle);
        if (!Editor(field,root,true)) return WriteResult("delivered_unverified","protected_field");
      } else if (!Editor(field, root, false)) {
        if (focusedOnly) return refuse("no_editor");
        Condition query = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document);
        var bodies = root.FindAll(TreeScope.Descendants, query);
        if (bodies.Count != 1 || !WriteWindow(hwnd, pid, title, permit) ||
            !Editor(bodies[0], root, false)) return refuse("no_editor");
        bodies[0].SetFocus();
        Thread.Sleep(60);
        field = AutomationElement.FocusedElement;
        if (!Editor(field, root, false) || !Automation.Compare(bodies[0], field))
          return refuse("focus_unconfirmed");
      }
      Func<bool> safe = delegate {
        var now = AutomationElement.FocusedElement ?? (visual ? AutomationElement.FromHandle(focusHandle) : null);
        var info=new GuiInfo {size=Marshal.SizeOf(typeof(GuiInfo))};
        if (visual && (!GetGUIThreadInfo(0,ref info) || info.focus!=focusHandle)) return false;
        return now != null && Automation.Compare(field, now) && Editor(now, root, visual) &&
          WriteWindow(hwnd, pid, title, permit);
      };
      string previous; uint sequence;
      previous=null; sequence=0;
      bool paste = (text.Length>256 || Array.Exists(text.ToCharArray(), Char.IsControl)) &&
        TryGetClipboardText(out previous, out sequence);
      if (!paste && Array.Exists(text.ToCharArray(), Char.IsControl))
        return refuse("clipboard_preserved");
      string before = BodyText(field);
      string expected = text.Replace("\r\n", "\n").Replace("\r", "\n");
      string replacement = null;
      if (mode == "replace-all" && before == null) return refuse("unreadable_selection");
      if (!safe()) return refuse("target_changed");
      if (mode != "insert-at-caret") {
        attempted = true;
        if (WriteChord((ushort)(mode == "append" ? 35 : 65)) != 4)
          return refuse("selection_failed");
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
            if (selected.Length > 1 || (!focusedOnly && selected.Length == 1 && selected[0].GetText(1).Length > 0)) return false;
            if (focusedOnly && selected.Length == 1 && selected[0].GetText(1).Length > 0) {
              var prefix = ((TextPattern)p).DocumentRange.Clone();
              prefix.MoveEndpointByRange(System.Windows.Automation.Text.TextPatternRangeEndpoint.End, selected[0],
                System.Windows.Automation.Text.TextPatternRangeEndpoint.Start);
              replacement = SelectedReplacement(before, prefix.GetText(100001), selected[0].GetText(100001), expected);
            }
            mark = "";
            if (mode == "append" && selected.Length == 1 && selected[0].CompareEndpoints(
                System.Windows.Automation.Text.TextPatternRangeEndpoint.End, ((TextPattern)p).DocumentRange,
                System.Windows.Automation.Text.TextPatternRangeEndpoint.End) != 0) {
              var rest = ((TextPattern)p).DocumentRange.Clone();
              rest.MoveEndpointByRange(System.Windows.Automation.Text.TextPatternRangeEndpoint.Start, selected[0],
                System.Windows.Automation.Text.TextPatternRangeEndpoint.End);
              mark = ParagraphMark(field.Current.ControlType==ControlType.Document, rest.GetText(3));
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
        if (!ready()) return refuse(refusal);
        if (!TryReplaceClipboard(text, sequence, out installed)) {
          if (installed != 0 && previous != null && !TryReplaceClipboard(previous, installed, out unused))
            return refuse("clipboard_restore_failed");
          return refuse("clipboard_unavailable");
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
        if (!restored || sent != 4) return refuse(restored ? "input_blocked" : "clipboard_restore_failed");
      } else {
        var keys = new List<INPUT>();
        foreach (char c in text) {
          keys.Add(MakeKeyUnicode(c, false));
          keys.Add(MakeKeyUnicode(c, true));
        }
        if (!ready()) return refuse(refusal);
        attempted = true;
        uint sent = SendInput((uint)keys.Count, keys.ToArray(), Marshal.SizeOf(typeof(INPUT)));
        if (sent != keys.Count) return refuse("input_blocked");
      }
      // The edit can change the title. Keep checking the exact HWND, PID and field during readback.
      title = null;
      // Word keeps its final paragraph mark although everything was selected.
      if (mode == "replace-all" && field.Current.ControlType==ControlType.Document) mark = "\n";
      bool changed = false;
      for (int i = 0; i < 4; i++) {
        Thread.Sleep(65);
        if (!safe()) return WriteResult("delivered_unverified", "target_changed");
        string after = BodyText(field);
        if (before == null || after == null) break;
        changed = after != before && (replacement != null ? after != replacement :
          !WriteConfirmed(mode, before, after, expected, mark));
        if (after == before || changed) continue;
        // Without a readable caret nothing proves that the append began at the end.
        if (mode == "append" && !caretKnown) break;
        return WriteResult("delivered_verified", null);
      }
      return WriteResult("delivered_unverified", changed ? "text_unconfirmed" :
        mode == "append" && !caretKnown ? "append_position_unconfirmed" : null);
    } catch {
      return refuse("editor_unavailable");
    }
  }
`;
