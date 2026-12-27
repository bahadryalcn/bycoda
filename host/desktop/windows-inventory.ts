import { z } from "zod";

/** A Store app's window belongs to the shared ApplicationFrameHost process. Its content window
 * names the app itself; a minimized app keeps that window at the top level, under the same title. */
export const WINDOWS_STORE_APP = String.raw`
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern IntPtr FindWindowExW(IntPtr parent, IntPtr after, string cls, string title);
  private static uint AppProcess(IntPtr hwnd, uint pid, string image) {
    if (!"ApplicationFrameHost.exe".Equals(image,StringComparison.OrdinalIgnoreCase)) return pid;
    const string content = "Windows.UI.Core.CoreWindow";
    IntPtr window = FindWindowExW(hwnd,IntPtr.Zero,content,null);
    if (window == IntPtr.Zero) {
      var title = new System.Text.StringBuilder(4001);
      if (GetWindowText(hwnd,title,title.Capacity) > 0) window = FindWindowExW(IntPtr.Zero,IntPtr.Zero,content,title.ToString());
    }
    uint app;
    return window != IntPtr.Zero && GetWindowThreadProcessId(window,out app) != 0 ? app : pid;
  }
`;

// Fixed source compiled with the existing read-only Windows presence helper.
// QueryFullProcessImageName avoids loading an app or requesting its UI tree.
export const WINDOWS_INVENTORY = String.raw`
  private delegate bool WindowCallback(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback visit, IntPtr data);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, System.Text.StringBuilder text, int count);
  [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] private static extern bool QueryFullProcessImageName(IntPtr handle, int flags, System.Text.StringBuilder path, ref int size);
  [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
  [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, uint attribute, out int value, int size);
  ${WINDOWS_STORE_APP}
  private static string ImageName(uint pid, System.Collections.Generic.Dictionary<uint,string> names) {
    string name;
    if (names.TryGetValue(pid,out name)) return name;
    IntPtr handle = OpenProcess(0x1000,false,pid);
    if (handle == IntPtr.Zero) return null;
    try {
      var path = new System.Text.StringBuilder(4001);
      int size = path.Capacity;
      if (!QueryFullProcessImageName(handle,0,path,ref size)) return null;
      return names[pid] = System.IO.Path.GetFileName(path.ToString());
    } finally { CloseHandle(handle); }
  }
  public static object[] Windows(string app, bool includeChat) {
    var rows = new System.Collections.Generic.List<object>();
    var names = new System.Collections.Generic.Dictionary<uint,string>();
    var text = new System.Text.StringBuilder(4001);
    bool complete = EnumWindows(delegate(IntPtr hwnd, IntPtr data) {
      uint pid;
      if (!IsWindowVisible(hwnd) || GetWindowThreadProcessId(hwnd,out pid)==0) return true;
      string name = ImageName(pid,names);
      if (name == null) return true;
      uint owner = AppProcess(hwnd,pid,name);
      if (owner != pid) name = ImageName(owner,names) ?? name;
      if (!name.Equals(app,StringComparison.OrdinalIgnoreCase) &&
          !(includeChat && name.Equals("ChatGPT.exe",StringComparison.OrdinalIgnoreCase))) return true;
      int cloaked;
      if (DwmGetWindowAttribute(hwnd,14,out cloaked,sizeof(int))==0 && cloaked!=0) return true;
      if (GetWindowText(hwnd,text,text.Capacity)==0) return true;
      uint checkedPid;
      if (GetWindowThreadProcessId(hwnd,out checkedPid)==0 || pid!=checkedPid) return true;
      rows.Add(new { window_id=hwnd.ToInt64(),pid=pid,app_name=name,title=text.ToString(),
                     minimized=IsIconic(hwnd),z_index=Int32.MaxValue-rows.Count });
      return rows.Count<=200;
    }, IntPtr.Zero);
    if (!complete) throw new InvalidOperationException("Window enumeration incomplete.");
    return rows.ToArray();
  }
`;

const windows = z
  .array(
    z.object({
      window_id: z.number().int().positive(),
      pid: z.number().int().positive(),
      app_name: z.string().min(1).max(200),
      title: z.string().max(4000),
      minimized: z.boolean(),
      z_index: z.number().int(),
    }),
  )
  .max(200);

export function parseWindows(line: string) {
  const result = JSON.parse(line);
  if (result?.locked) throw new Error("Desktop presence is locked or unknown.");
  return windows.parse(result?.windows);
}
