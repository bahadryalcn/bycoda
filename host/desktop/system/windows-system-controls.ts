/**
 * Lock, sleep, sign out, restart and shut down. Compiled with the ByPilot worker's C# source.
 * No call passes a force flag, so an app with unsaved work can hold the shutdown and ask.
 */
export const WINDOWS_POWER_CSHARP = String.raw`
public static class BycodaPower {
  [StructLayout(LayoutKind.Sequential, Pack=4)]
  private struct TOKEN_PRIVILEGES { public uint Count; public long Luid; public uint Attributes; }
  [DllImport("user32.dll", SetLastError=true)] private static extern bool LockWorkStation();
  [DllImport("user32.dll", SetLastError=true)] private static extern bool ExitWindowsEx(uint flags, uint reason);
  [DllImport("powrprof.dll", SetLastError=true)] [return: MarshalAs(UnmanagedType.U1)]
  private static extern bool SetSuspendState([MarshalAs(UnmanagedType.U1)] bool hibernate, [MarshalAs(UnmanagedType.U1)] bool force, [MarshalAs(UnmanagedType.U1)] bool disableWake);
  [DllImport("kernel32.dll")] private static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
  [DllImport("advapi32.dll", SetLastError=true)] private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)] private static extern bool LookupPrivilegeValueW(string system, string name, out long luid);
  [DllImport("advapi32.dll", SetLastError=true)] private static extern bool AdjustTokenPrivileges(IntPtr token, bool disableAll, ref TOKEN_PRIVILEGES state, int length, IntPtr previous, IntPtr needed);

  private static object Refused(string code, int error) {
    return new { ok = false, verified = false, delivery = "not_delivered", code = code, message = "Windows refused the request (error " + error.ToString(CultureInfo.InvariantCulture) + ")." };
  }
  private static object Accepted() {
    return new { ok = true, verified = false, delivery = "delivered_unverified" };
  }
  private static int EnableShutdownPrivilege() {
    IntPtr token;
    if (!OpenProcessToken(GetCurrentProcess(), 0x28, out token)) return Marshal.GetLastWin32Error();
    try {
      var state = new TOKEN_PRIVILEGES { Count = 1, Attributes = 2 };
      if (!LookupPrivilegeValueW(null, "SeShutdownPrivilege", out state.Luid)) return Marshal.GetLastWin32Error();
      AdjustTokenPrivileges(token, false, ref state, 0, IntPtr.Zero, IntPtr.Zero);
      return Marshal.GetLastWin32Error();
    } finally { CloseHandle(token); }
  }
  private static bool Stopped(string permit) {
    return !String.IsNullOrEmpty(permit) && !Directory.Exists(permit);
  }
  private static object Cancelled() {
    return new { ok = false, verified = false, delivery = "not_delivered", code = "owner_takeover", message = "The change was stopped before it was sent." };
  }
  private static object Exit(uint flags, string code, string permit) {
    int error = EnableShutdownPrivilege();
    if (error != 0) return Refused(code, error);
    if (Stopped(permit)) return Cancelled();
    return ExitWindowsEx(flags, 0x80000000) ? Accepted() : Refused(code, Marshal.GetLastWin32Error());
  }
  private static object Sleep(string permit) {
    int error = EnableShutdownPrivilege();
    if (error != 0) return Refused("sleep_failed", error);
    if (Stopped(permit)) return Cancelled();
    // The call returns after the computer wakes, so only an early refusal is waited for.
    bool cancelled = false;
    var call = new Thread(delegate() {
      if (Stopped(permit)) { cancelled = true; return; }
      if (!SetSuspendState(false, false, false)) { int code = Marshal.GetLastWin32Error(); error = code == 0 ? -1 : code; }
    });
    call.IsBackground = true;
    call.Start();
    call.Join(1500);
    if (cancelled) return Cancelled();
    return error == 0 ? Accepted() : Refused("sleep_failed", error);
  }
  public static object Run(string action, string permit) {
    switch (action) {
      case "lock":
        if (Stopped(permit)) return Cancelled();
        return LockWorkStation() ? Accepted() : Refused("lock_failed", Marshal.GetLastWin32Error());
      case "sleep": return Sleep(permit);
      case "sign-out": return Exit(0, "sign_out_failed", permit);
      case "restart": return Exit(2, "restart_failed", permit);
      case "shut-down": return Exit(8, "shut_down_failed", permit);
      default: return new { ok = false, verified = false, delivery = "not_delivered", code = "unknown_action", message = "Unsupported system action." };
    }
  }
}
`;

/**
 * Wi-Fi and Bluetooth through the WinRT radio API that Windows quick settings use; it needs no
 * administrator. Relies on the worker script's `Ensure-WinRt`.
 */
export const WINDOWS_RADIO_SCRIPT = String.raw`
# The Host removes the permit directory on Stop. Checked right before each setter.
$script:stopped = @{ ok = $false; verified = $false; delivery = 'not_delivered'; code = 'owner_takeover'; message = 'The change was stopped before it was sent.' }
function Test-Stopped { return ([bool]$req.inputPermit -and -not [System.IO.Directory]::Exists([string]$req.inputPermit)) }
function Wait-RadioTask($op, $type, [int]$ms) {
  $task = $script:asTaskGeneric.MakeGenericMethod($type).Invoke($null, @($op))
  if (-not $task.Wait($ms)) { throw 'Windows did not answer the radio request in time.' }
  return $task.Result
}
function Get-Radios([string]$kind) {
  Ensure-WinRt
  $null = [Windows.Devices.Radios.Radio, Windows.System.Devices, ContentType=WindowsRuntime]
  $all = Wait-RadioTask ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]]) 3000
  return @($all | Where-Object { [string]$_.Kind -eq $kind })
}
function Read-Radio([string]$kind) {
  try {
    $found = @(Get-Radios $kind)
    if ($found.Count -eq 0) { return $null }
    return (@($found | Where-Object { [string]$_.State -eq 'On' }).Count -gt 0)
  } catch { return $null }
}
function Set-Radio([string]$kind, [string]$name, [bool]$enabled) {
  $no = @{ ok = $false; verified = $false; delivery = 'not_delivered' }
  $ready = $script:readyRadios
  $script:readyRadios = $null
  $found = @(if ($null -ne $ready -and $ready.kind -eq $kind) { $ready.items } else { Get-Radios $kind })
  if ($found.Count -eq 0) { return $no + @{ code = $name + '_unavailable'; message = 'This computer has no such radio.' } }
  $found = @($found | Where-Object { [string]$_.State -ne 'Disabled' })
  if ($found.Count -eq 0) { return $no + @{ code = $name + '_disabled'; message = 'The radio is disabled by a hardware switch, its driver or a policy.' } }
  $null = [Windows.Devices.Radios.RadioAccessStatus, Windows.System.Devices, ContentType=WindowsRuntime]
  $want = if ($enabled) { [Windows.Devices.Radios.RadioState]::On } else { [Windows.Devices.Radios.RadioState]::Off }
  $sent = 0
  foreach ($radio in $found) {
    if (Test-Stopped) { if ($sent -eq 0) { return $script:stopped }; break }
    try { $access = [string](Wait-RadioTask ($radio.SetStateAsync($want)) ([Windows.Devices.Radios.RadioAccessStatus]) 3000) } catch { $access = 'Unknown' }
    if ($access -eq 'Allowed' -or $access -eq 'Unknown') { $sent++ }
  }
  if ($sent -eq 0) { return $no + @{ code = $name + '_denied'; message = 'Windows does not let apps control this radio. Allow it in Settings, Privacy, Radios.' } }
  $state = $null
  for ($i = 0; $i -lt 8; $i++) {
    $state = Read-Radio $kind
    if ($state -eq $enabled) { break }
    Start-Sleep -Milliseconds 250
  }
  $done = $state -eq $enabled
  $res = @{
    ok = $done
    verified = $done
    delivery = if ($done) { 'delivered_verified' } else { 'delivered_unverified' }
    system = @{ ($name + 'Enabled') = $state }
  }
  if (-not $done) { $res.code = $name + '_unconfirmed'; $res.message = 'The radio did not report the requested state.' }
  return $res
}
`;
