import { parseProcessJson } from "../parse-process-json.mjs";
import type { DevProcessIdentity } from "../../src/features/host-tools/devServerTypes.js";

export type TreeTermination = {
  /** Verified identities of processes the Host started. Anything else is found through them. */
  roots: DevProcessIdentity[];
  /** False ends only `roots`. */
  tree: boolean;
  /** Skip the close request that a process with a window gets first. */
  force: boolean;
  graceMs: number;
};
export type TreeTerminationResult = {
  /** Ports the tree listened on just before it was signalled; undefined when unreadable. */
  ports?: number[];
  stopped: DevProcessIdentity[];
  alive: DevProcessIdentity[];
};

/** How long killed processes get to disappear before they are reported as alive. */
const EXIT_WAIT_MS = 3_000;

/**
 * Defines `$tcp`, the listening sockets. netstat answers in tens of milliseconds;
 * Get-NetTCPConnection loads a module first and took over a second on a busy PC. State names
 * are localized, so a listener is recognized by its remote port 0.
 */
export const windowsListenerRows = `
$tcp=@()
try{
  $tcp=@(foreach($line in @(& "$env:SystemRoot\\System32\\netstat.exe" -ano)){
    if($line -match '^\\s*TCP\\s+(\\S+):(\\d+)\\s+\\S+:0\\s.*?(\\d+)\\s*$'){
      [pscustomobject]@{OwningProcess=[int]$Matches[3];LocalAddress=$Matches[1].Trim('[',']');LocalPort=[int]$Matches[2]}
    }
  })
}catch{}
if($tcp.Count -eq 0){$tcp=@(Get-NetTCPConnection -State Listen -ErrorAction Stop)}`;

/**
 * Defines `Read-Processes`, Get-CimInstance for a read-only process query. Windows cancels it
 * (0x80041032) when several run at once, which a busy PC with many agents does all the time.
 */
export const windowsProcessQuery = `
function Read-Processes([hashtable]$query){
  for($try=1;;$try++){
    try{return @(Get-CimInstance @query)}
    catch{
      if($try -ge 5 -or $_.FullyQualifiedErrorId -notmatch '0x80041032'){throw}
      Start-Sleep -Milliseconds (200*$try+(Get-Random -Maximum 200))
    }
  }
}`;

/**
 * Ends a tree in one PowerShell run instead of several runs per process. The Host uses its
 * native helper (`windows_tree_termination.rs`, same rules) where it is installed: each process
 * query here takes over two seconds on a PC with many processes.
 *
 * PID reuse: a process is only signalled through an open handle whose start time was checked,
 * and the handles stay open to the end. Windows cannot recycle a PID while a handle to it is
 * open, so a row naming a held PID as its parent is a real child, unless it is older than that
 * parent, which marks an orphan of the PID's previous owner. Nothing is signalled until the
 * whole tree has been opened and verified. The tree is read again after each round, because a
 * process may start a child while it is being stopped.
 */
export function windowsTreeTerminationScript(request: TreeTermination, hostPid: number): string {
  const roots = request.roots.map(({ pid, startedAt }) => {
    if (!Number.isInteger(pid) || pid <= 0 || !/^\d+$/.test(startedAt))
      throw new Error("Process birth identity is unavailable; management is disabled");
    if (pid === hostPid) throw new Error("The bycoda host process cannot be stopped");
    return `@{id=${pid};birth='${startedAt}'}`;
  });
  return `
$ErrorActionPreference='Stop'${windowsProcessQuery}
$clock=[Diagnostics.Stopwatch]::StartNew()
$held=@{};$order=New-Object System.Collections.ArrayList
$unverified=New-Object System.Collections.ArrayList
$signalled=$false
function Skip-Unverified([int]$id){
  if(-not $script:signalled){throw 'A process birth identity in the selected tree is unavailable; no process was signalled.'}
  $null=$script:unverified.Add($id)
}
function Open-Verified([int]$id){
  try{$target=[System.Diagnostics.Process]::GetProcessById($id)}catch [System.ArgumentException]{return $null}
  try{$null=$target.Handle;$ticks=$target.StartTime.ToUniversalTime().Ticks}
  catch{
    $gone=$false;try{$gone=$target.HasExited}catch{}
    $target.Dispose()
    if(-not $gone){Skip-Unverified $id}
    return $null
  }
  return @{target=$target;id=$id;ticks=$ticks}
}
function Wait-Exit($entries,[int]$ms){
  $until=$clock.ElapsedMilliseconds+$ms
  foreach($entry in $entries){$null=$entry.target.WaitForExit([int][Math]::Max(0,$until-$clock.ElapsedMilliseconds))}
}
foreach($root in @(${roots.join(",")})){
  $entry=Open-Verified $root.id
  if($null -eq $entry){continue}
  if($entry.ticks.ToString() -cne $root.birth){$entry.target.Dispose();continue}
  $held[$entry.id]=$entry;$null=$order.Add($entry)
}
$listeners=$null;$done=0
for($round=0;$round -lt 10 -and $order.Count;$round++){
  ${
    request.tree
      ? `$unverified.Clear();$ignored=@{}
  $rows=@(Read-Processes @{Query='SELECT ProcessId,ParentProcessId,CreationDate FROM Win32_Process'})
  do{
    $added=$false
    foreach($row in $rows){
      $parent=$held[[int]$row.ParentProcessId]
      if($null -eq $parent){continue}
      $id=[int]$row.ProcessId
      if($held.ContainsKey($id) -or $ignored.ContainsKey($id)){continue}
      $entry=$null
      if($null -eq $row.CreationDate){Skip-Unverified $id}else{$entry=Open-Verified $id}
      if($null -eq $entry){$ignored[$id]=1;continue}
      if($entry.ticks -lt $parent.ticks -or [Math]::Abs($entry.ticks-$row.CreationDate.ToUniversalTime().Ticks) -gt 10){
        $entry.target.Dispose();$ignored[$id]=1;continue
      }
      if($id -eq ${hostPid}){throw 'The selected process tree contains the host and cannot be stopped.'}
      $held[$id]=$entry;$null=$order.Add($entry);$added=$true
    }
  }while($added)`
      : ""
  }
  if($order.Count -eq $done){break}
  if($round -eq 0){
    try{${windowsListenerRows}
      $listeners=@($tcp | Where-Object {$held.ContainsKey([int]$_.OwningProcess)} | ForEach-Object {[int]$_.LocalPort})
    }catch{}
  }
  $signalled=$true
  $new=@($order.GetRange($done,$order.Count-$done));$done=$order.Count
  ${
    request.force
      ? ""
      : `$asked=@(foreach($entry in $new){$sent=$false;try{$sent=$entry.target.CloseMainWindow()}catch{};if($sent){$entry}})
  if($asked.Count){Wait-Exit $asked ${Math.max(0, Math.trunc(request.graceMs))}}`
  }
  foreach($entry in $new){if(-not $entry.target.HasExited){try{$entry.target.Kill()}catch{}}}
  Wait-Exit $new ${EXIT_WAIT_MS}
}
$stopped=@();$alive=@()
foreach($entry in $order){
  $row=@{pid=$entry.id;startedAt=$entry.ticks.ToString()}
  if($entry.target.HasExited){$stopped+=$row}else{$alive+=$row}
}
foreach($id in $unverified){$alive+=@{pid=$id;startedAt=''}}
ConvertTo-Json -InputObject @{listeners=$listeners;stopped=$stopped;alive=$alive} -Compress -Depth 4`;
}

export function parseTreeTermination(output: string): TreeTerminationResult {
  const data = parseProcessJson(output) as Record<string, unknown> | null;
  const identities = (value: unknown): DevProcessIdentity[] => {
    if (!Array.isArray(value)) throw new Error("Invalid process termination response");
    return value.map((row: Record<string, unknown>) => {
      if (!Number.isInteger(row.pid) || typeof row.startedAt !== "string")
        throw new Error("Invalid process termination response");
      return { pid: Number(row.pid), startedAt: row.startedAt };
    });
  };
  const ports = Array.isArray(data?.listeners)
    ? [...new Set(data.listeners.map(Number))].sort((a, b) => a - b)
    : undefined;
  return { ports, stopped: identities(data?.stopped), alive: identities(data?.alive) };
}
