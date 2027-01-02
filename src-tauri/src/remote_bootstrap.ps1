$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$base = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.bycoda-host'
$version = @@VERSION@@
$release = @@RELEASE@@
$forceUpgrade = $env:BYCODA_HOST_FORCE_UPGRADE -eq '1'
$repair = $env:BYCODA_HOST_REPAIR -eq '1'
$stageOnly = $env:BYCODA_HOST_STAGE_ONLY -eq '1'
$noService = $env:BYCODA_HOST_NO_SERVICE -eq '1'
$hostPort = if ($env:BYCODA_HOST_PORT) { [int] $env:BYCODA_HOST_PORT } else { 3776 }
# A package shipped inside the desktop installer, verified like a download.
$bundledArchive = $env:BYCODA_HOST_ARCHIVE
@@ACL@@

function Download-Bycoda([string] $Url, [string] $Destination) {
  Add-Type -AssemblyName System.Net.Http
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $handler = New-Object Net.Http.HttpClientHandler
  $handler.AllowAutoRedirect = $false
  $client = New-Object Net.Http.HttpClient($handler)
  $client.Timeout = [TimeSpan]::FromSeconds(180)
  try {
    $uri = [Uri] $Url
    for ($i = 0; $i -lt 10; $i++) {
      if ($uri.Scheme -ne 'https') { throw 'Host downloads require HTTPS.' }
      # Headers only: the client timeout then bounds the wait for the response, and the body
      # below gives up only when no data arrives for 60 s, not after a fixed total time.
      $response = $client.GetAsync($uri, [Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
      try {
        if ([int]$response.StatusCode -ge 300 -and [int]$response.StatusCode -lt 400) {
          if ($null -eq $response.Headers.Location) { throw 'Missing download redirect.' }
          $uri = New-Object Uri($uri, $response.Headers.Location)
          continue
        }
        $null = $response.EnsureSuccessStatusCode()
        $stream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
        $file = [IO.File]::Create($Destination)
        try {
          $buffer = New-Object byte[] 81920
          while ($true) {
            $read = $stream.ReadAsync($buffer, 0, $buffer.Length)
            if (-not $read.Wait(60000)) { throw 'The download stalled.' }
            if ($read.Result -le 0) { break }
            $file.Write($buffer, 0, $read.Result)
          }
        } finally { $file.Dispose(); $stream.Dispose() }
        return
      } finally { $response.Dispose() }
    }
    throw 'Too many download redirects.'
  } finally { $client.Dispose(); $handler.Dispose() }
}

$script:bycodaSha256 = $null
function Get-BycodaSha256([string] $Path) {
  if ($null -eq $script:bycodaSha256) {
    $script:bycodaSha256 = [Security.Cryptography.SHA256]::Create()
  }
  $stream = [IO.File]::OpenRead($Path)
  try {
    $buffered = [IO.BufferedStream]::new($stream, 131072)
    try {
      [BitConverter]::ToString($script:bycodaSha256.ComputeHash($buffered)).Replace('-', '')
    } finally { $buffered.Dispose() }
  } finally { $stream.Dispose() }
}

function Move-BycodaRuntime([string] $Source, [string] $Destination) {
  for ($attempt = 1; ; $attempt++) {
    try {
      # Both paths live under runtimeRoot. Move-Item can fall back to moving
      # individual files when Windows refuses to rename a locked directory.
      [IO.Directory]::Move($Source, $Destination)
      return
    } catch [IO.IOException], [UnauthorizedAccessException] {
      # An open child such as node.exe can also surface as access denied on
      # the parent directory. A virus scanner can hold a freshly unpacked
      # node.exe for many seconds, so wait up to 30 seconds for locks to clear
      # while keeping the entire package staged.
      $code = $_.Exception.GetBaseException().HResult
      if ($attempt -ge 120 -or $code -notin @(0x80070005, 0x80070020, 0x80070021)) { throw }
      Start-Sleep -Milliseconds 250
    }
  }
}

function Format-BycodaProcessArg([string] $Value) {
  if ($Value -notmatch '[\s"]') { return $Value }
  '"' + ($Value -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
}

function Invoke-BycodaRecovery([string] $Executable, [string[]] $ArgList, [int] $TimeoutMs = 30000) {
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = $Executable
  $psi.Arguments = (($ArgList | ForEach-Object { Format-BycodaProcessArg $_ }) -join ' ')
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $proc = New-Object Diagnostics.Process
  $proc.StartInfo = $psi
  try {
    if (-not $proc.Start()) { return -1 }
    $outTask = $proc.StandardOutput.ReadToEndAsync()
    $errTask = $proc.StandardError.ReadToEndAsync()
    if (-not $proc.WaitForExit($TimeoutMs)) {
      try { $proc.Kill() } catch {}
      return -2
    }
    try { $null = $outTask.Wait(1000) } catch {}
    try { $null = $errTask.Wait(1000) } catch {}
    return $proc.ExitCode
  } catch {
    return -1
  } finally {
    $proc.Dispose()
  }
}

# Returns $true when a Host process may still be serving or holding the data
# directory, so recovery must not start a second Host.
function Test-BycodaHostMayBeRunning([string] $RecoveryNode, [string] $RecoveryEntry) {
  if ((Invoke-BycodaRecovery $RecoveryNode @($RecoveryEntry, 'connection-info') 5000) -eq 0) {
    return $true
  }
  $runningPath = Join-Path $base 'running.json'
  if (Test-Path -LiteralPath $runningPath) {
    try {
      $running = Get-Content -Raw -LiteralPath $runningPath | ConvertFrom-Json
      if ($null -eq $running -or -not ($running.pid -is [int] -or $running.pid -is [long]) -or [int]$running.pid -le 0) {
        return $true
      }
      if ($null -ne (Get-Process -Id ([int]$running.pid) -ErrorAction SilentlyContinue)) {
        return $true
      }
    } catch {
      return $true
    }
  }
  return $false
}

New-Item -ItemType Directory -Force -Path $base | Out-Null
Protect-BycodaDirectory $base
$lock = $null
$temporary = $null
$reportTiming = $env:BYCODA_HOST_REPORT_TIMING -eq '1'
$timings = [ordered]@{}
try {
  $pointer = Join-Path $base 'runtime-path'
  $runtimeBeforeWait = if (Test-Path -LiteralPath $pointer) { [IO.File]::ReadAllText($pointer).Trim() } else { $null }
  # File sharing locks serialize separate SSH logons, too. A whole update takes about a
  # minute; giving up after 30 s reported it as failed. Stay well below the caller's 5 minutes.
  for ($attempt = 0; $attempt -lt 360; $attempt++) {
    try {
      $lock = [IO.File]::Open((Join-Path $base 'install.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
      break
    } catch [IO.IOException] { Start-Sleep -Milliseconds 250 }
  }
  if ($null -eq $lock) { throw 'Another host installation is running. Try again shortly.' }
  $existed = Test-Path -LiteralPath $pointer
  $previousRuntime = if ($existed) { [IO.File]::ReadAllText($pointer).Trim() } else { $null }
  if ($env:BYCODA_HOST_SSH_UPGRADE -eq '1' -and -not $repair -and $previousRuntime) {
    $liveNode = Join-Path $previousRuntime 'node.exe'
    $liveEntry = Join-Path $previousRuntime 'host.mjs'
    if ((Test-Path -LiteralPath $liveNode) -and (Test-Path -LiteralPath $liveEntry)) {
      $liveVersion = & $liveNode $liveEntry --version
      if ($LASTEXITCODE -eq 0 -and $liveVersion -match '^\d+\.\d+\.\d+$' -and $version -match '^\d+\.\d+\.\d+$' -and [version]$liveVersion -ge [version]$version) {
        $info = & $liveNode $liveEntry connection-info 2>$null
        if ($LASTEXITCODE -eq 0) { Write-Output $info; return }
        if ([version]$liveVersion -gt [version]$version) { throw 'A newer Host is installed but did not answer.' }
      }
    }
  }
  # The installer this one waited for just installed this very version. Installing it again
  # would only stop the Host a second time.
  if ($forceUpgrade -and -not $repair -and $previousRuntime -and $previousRuntime -ne $runtimeBeforeWait -and (Split-Path -Leaf $previousRuntime).StartsWith("$version-", [StringComparison]::OrdinalIgnoreCase)) {
    $forceUpgrade = $false
  }
  $launcherPath = Join-Path $base 'bin/bycoda-host.cmd'
  $previousLauncher = if (Test-Path -LiteralPath $launcherPath) { [IO.File]::ReadAllBytes($launcherPath) } else { $null }
  $published = $false
  if (-not $env:BYCODA_HOST_PORT -and (Test-Path -LiteralPath (Join-Path $base 'service.ps1'))) {
    $savedService = [IO.File]::ReadAllText((Join-Path $base 'service.ps1'))
    if ($savedService -match "--port'?\s+'?(\d+)") { $hostPort = [int] $Matches[1] }
  }
  if (-not $existed -or $forceUpgrade -or $stageOnly) {
    if (-not $release -and -not $bundledArchive) { throw 'bycoda host distribution is not configured. Set BYCODA_HOST_RELEASE_URL when building the desktop, or install an bycoda host package manually.' }
    $arch = $env:PROCESSOR_ARCHITEW6432
    if (-not $arch) { $arch = $env:PROCESSOR_ARCHITECTURE }
    switch ($arch.ToUpperInvariant()) {
      'AMD64' { $target = 'win32-x64' }
      'ARM64' { $target = 'win32-arm64' }
      default { throw 'bycoda Host requires x64 or ARM64 Windows.' }
    }
    $filename = "bycoda-host-$target.zip"
    $runtimeRoot = Join-Path $base 'runtime'
    New-Item -ItemType Directory -Force -Path $runtimeRoot | Out-Null
    $temporary = Join-Path $runtimeRoot ('.install-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $temporary | Out-Null
    if ($bundledArchive) {
      $archiveSource = $bundledArchive
      $checksum = "$bundledArchive.sha256"
    } else {
      $archiveSource = Join-Path $temporary $filename
      $checksum = Join-Path $temporary 'checksum'
      try {
        Download-Bycoda "$release/$filename" $archiveSource
        Download-Bycoda "$release/$filename.sha256" $checksum
      } catch { throw "The Windows host package for version $version could not be downloaded. Install a release with host packages. $($_.Exception.Message)" }
    }
    $verifyWatch = [Diagnostics.Stopwatch]::StartNew()
    $expected = ((Get-Content -LiteralPath $checksum -Raw).Trim() -split '\s+')[0]
    if ($expected -notmatch '^[a-fA-F0-9]{64}$') { throw 'Invalid host package checksum.' }
    if ((Get-BycodaSha256 $archiveSource) -ne $expected) { throw 'bycoda Host package checksum mismatch.' }
    $runtime = Join-Path $runtimeRoot ("$version-$target-" + [Guid]::NewGuid().ToString('N'))
    $reusePackage = $env:BYCODA_HOST_REUSE_PACKAGE -eq '1'
    if ($reusePackage -or $stageOnly) { $runtime = Join-Path $runtimeRoot ("$version-$target-package-" + $expected.ToLowerInvariant()) }
    if (Test-Path -LiteralPath $runtime) {
      # Never overwrite a runtime that may still serve requests. Reuse only
      # bytes inventoried after the archive's checksum was verified.
      $inventoryPath = Join-Path $runtime '.package-files.json'
      if (-not (Test-Path -LiteralPath $inventoryPath)) { throw 'The cached host package is incomplete. Reinstall the host with the local update coordinator.' }
      $inventory = Get-Content -LiteralPath $inventoryPath -Raw | ConvertFrom-Json
      if ($inventory.Count -eq 0) { throw 'The cached host package inventory is empty.' }
      # Normalize both sides: Windows PowerShell's GetFullPath expands 8.3 short
      # names (RUNNER~1) that $runtime may still contain.
      $runtimeFull = [IO.Path]::GetFullPath($runtime).TrimEnd([IO.Path]::DirectorySeparatorChar)
      foreach ($item in $inventory) {
        $file = [IO.Path]::GetFullPath((Join-Path $runtime $item.path))
        if (-not $file.StartsWith($runtimeFull + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid cached host package path.' }
        if ((Get-BycodaSha256 $file) -ne $item.hash) { throw 'The cached host package changed. Reinstall the host with the local update coordinator.' }
      }
      if ($stageOnly) {
        $actual = & (Join-Path $runtime 'node.exe') (Join-Path $runtime 'host.mjs') --version
        if ($LASTEXITCODE -ne 0 -or $actual -ne $version) { throw 'bycoda Host version mismatch.' }
      }
      $verifyWatch.Stop()
      $timings.verifyMs = $verifyWatch.ElapsedMilliseconds
    } else {
      $unpacked = Join-Path $temporary 'unpacked'
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      [IO.Compression.ZipFile]::ExtractToDirectory($archiveSource, $unpacked)
      $actual = & (Join-Path $unpacked 'node.exe') (Join-Path $unpacked 'host.mjs') --version
      if ($LASTEXITCODE -ne 0 -or $actual -ne $version) { throw 'bycoda Host version mismatch.' }
      if ($reusePackage -or $stageOnly) {
        # Relative paths come from equally normalized full paths; child FullName
        # values may spell an 8.3 prefix (RUNNER~1) differently from $unpacked.
        $unpackedFull = [IO.Path]::GetFullPath($unpacked).TrimEnd([IO.Path]::DirectorySeparatorChar)
        $inventory = @(Get-ChildItem -LiteralPath $unpacked -File -Recurse | ForEach-Object {
          @{ path = [IO.Path]::GetFullPath($_.FullName).Substring($unpackedFull.Length + 1); hash = (Get-BycodaSha256 $_.FullName) }
        })
        [IO.File]::WriteAllText((Join-Path $unpacked '.package-files.json'), (ConvertTo-Json -InputObject $inventory), (New-Object Text.UTF8Encoding($false)))
      }
      Move-BycodaRuntime $unpacked $runtime
      $verifyWatch.Stop()
      $timings.verifyMs = $verifyWatch.ElapsedMilliseconds
    }
    if ($stageOnly) { return }
    $bin = Join-Path $base 'bin'
    New-Item -ItemType Directory -Force -Path $bin | Out-Null
    $runtimeName = Split-Path -Leaf $runtime
    # Keep the batch file ASCII; cmd's set /p would misread a UTF-8 profile path.
    $launcher = "@echo off`r`nsetlocal DisableDelayedExpansion`r`n`"%~dp0..\runtime\$runtimeName\node.exe`" `"%~dp0..\runtime\$runtimeName\host.mjs`" %*`r`nexit /b %errorlevel%`r`n"
    $nextPointer = Join-Path $temporary 'runtime-path'
    [IO.File]::WriteAllText($nextPointer, $runtime, (New-Object Text.UTF8Encoding($false)))
  }
  if (-not $runtime) { $runtime = $previousRuntime }
  $node = Join-Path $runtime 'node.exe'
  $entry = Join-Path $runtime 'host.mjs'
  $modePath = Join-Path $base 'lifecycle.json'
  $appMode = (Test-Path -LiteralPath $modePath) -and ((Get-Content -Raw -LiteralPath $modePath | ConvertFrom-Json).mode -eq 'app')
  $hostStopped = $true
  $priorServiceRemoved = $false
  $sameRuntimeRegistered = $false
  $uninstallFailed = $false
  # An upgrade changes the task in one step below; only a repair registers it from nothing.
  $replaceService = $forceUpgrade -and -not $repair -and -not $noService -and -not $appMode -and $existed
  try {
    if (-not $noService -and -not $appMode -and $existed -and $repair) {
      $priorServiceRemoved = $true
      $uninstallWatch = [Diagnostics.Stopwatch]::StartNew()
      & $node $entry service uninstall --preserve-mode | Out-Null
      $uninstallWatch.Stop()
      $timings.uninstallMs = $uninstallWatch.ElapsedMilliseconds
      if ($LASTEXITCODE -ne 0) {
        $uninstallFailed = $true
        throw 'Could not uninstall the old host service.'
      }
    }
    if ($noService) {
      if (-not (Test-Path -LiteralPath $modePath)) {
        & $node $entry service uninstall --initialize-app | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Could not confirm fresh app lifecycle mode.' }
      }
      & $node $entry app-runtime-prepare | Out-Null
      if ($LASTEXITCODE -ne 0) { throw 'Could not prepare the app-owned Host runtime.' }
    } else {
      $installArgs = @('service', 'install', '--port', $hostPort)
      if (-not $bundledArchive) { $installArgs += '--ssh-setup' }
      if ($replaceService) { $installArgs += '--replace' }
      $installWatch = [Diagnostics.Stopwatch]::StartNew()
      $installed = & $node $entry @installArgs
      $installWatch.Stop()
      $timings.installMs = $installWatch.ElapsedMilliseconds
      if ($replaceService -and $LASTEXITCODE -eq 3) {
        # The old Host may still be serving: leave it and its service alone.
        $hostStopped = $false
        throw 'Could not stop the old host service.'
      }
      if ($LASTEXITCODE -ne 0) { throw 'Host service setup failed. Check the error above and sign in to the Windows desktop as the SSH user.' }
      if ($previousRuntime -and $runtime -eq $previousRuntime) {
        $sameRuntimeRegistered = $true
      }
      $connectionArgs = @('connection-info')
      if (($installed | Select-Object -Last 1) -match '"enabledBackgroundService":true') {
        $connectionArgs += '--background-service-enabled'
      }
      $connectWatch = [Diagnostics.Stopwatch]::StartNew()
      $connection = & $node $entry @connectionArgs
      $connectWatch.Stop()
      $timings.connectMs = $connectWatch.ElapsedMilliseconds
      if ($LASTEXITCODE -ne 0) { throw 'The host did not report a connection.' }
    }
    # Publish the installed version only after the new service answers.
    if ($nextPointer) {
      if ($existed) {
        [IO.File]::Replace($nextPointer, $pointer, (Join-Path $temporary 'previous-runtime-path'))
      } else {
        [IO.File]::Move($nextPointer, $pointer)
      }
      $published = $true
      [IO.File]::WriteAllText((Join-Path $bin 'bycoda-host.cmd'), $launcher, [Text.Encoding]::ASCII)
      # Every install unpacks a fresh runtime (with its Node engine) beside the
      # old ones. The new service answers now, so drop the others except the
      # previous runtime, which sessions started from it (and a rollback) may
      # still launch. An old node.exe still exiting stays locked; the next
      # install removes it.
      # Runtimes are compared by folder name: every runtime lives directly in
      # $runtimeRoot, and full paths differ in form (8.3 short names such as
      # RUNNER~1 in $base versus the long names Get-ChildItem returns).
      $previousPointer = Join-Path $base 'previous-runtime-path'
      $current = Split-Path -Leaf $runtime
      if ($previousRuntime -and (Split-Path -Leaf $previousRuntime) -ne $current) {
        [IO.File]::WriteAllText($previousPointer, $previousRuntime, (New-Object Text.UTF8Encoding($false)))
      }
      $keep = if (Test-Path -LiteralPath $previousPointer) { Split-Path -Leaf ([IO.File]::ReadAllText($previousPointer).Trim()) } else { $null }
      $runtimes = if (Test-Path -LiteralPath (Join-Path $runtimeRoot $current)) { Get-ChildItem -LiteralPath $runtimeRoot -Directory } else { @() }
      foreach ($old in $runtimes) {
        if ($old.Name.StartsWith('.') -or $old.Name -eq $current -or $old.Name -eq $keep) { continue }
        Remove-Item -LiteralPath $old.FullName -Recurse -Force -ErrorAction SilentlyContinue
      }
    }
    if (-not $noService) { Write-Output $connection }
  } catch {
    $failure = $_
    $rollbackErrors = New-Object Collections.Generic.List[string]
    if ($published -and $previousRuntime) {
      try {
        [IO.File]::WriteAllText($pointer, $previousRuntime, (New-Object Text.UTF8Encoding($false)))
        if ($null -ne $previousLauncher) { [IO.File]::WriteAllBytes($launcherPath, $previousLauncher) }
      } catch {
        $rollbackErrors.Add("could not restore previous launcher ($($_.Exception.Message))")
      }
    }
    if ($hostStopped -and -not $noService -and -not $appMode -and $previousRuntime -and -not $sameRuntimeRegistered -and ($priorServiceRemoved -or $runtime -ne $previousRuntime)) {
      $prevNode = Join-Path $previousRuntime 'node.exe'
      $prevEntry = Join-Path $previousRuntime 'host.mjs'
      $recoveryInstallArgs = @($prevEntry, 'service', 'install', '--port', [string]$hostPort)
      if (-not $bundledArchive) { $recoveryInstallArgs += '--ssh-setup' }
      if ($uninstallFailed) {
        if (-not (Test-BycodaHostMayBeRunning $prevNode $prevEntry)) {
          $installExit = Invoke-BycodaRecovery $prevNode $recoveryInstallArgs 30000
          if ($installExit -ne 0) {
            $rollbackErrors.Add("could not restore previous service registration (exit $installExit)")
          }
        }
      } else {
        $uninstallExit = Invoke-BycodaRecovery $node @($entry, 'service', 'uninstall', '--preserve-mode') 30000
        if ($uninstallExit -eq 0 -or -not (Test-BycodaHostMayBeRunning $prevNode $prevEntry)) {
          $installExit = Invoke-BycodaRecovery $prevNode $recoveryInstallArgs 30000
          if ($installExit -ne 0) {
            $rollbackErrors.Add("could not restore previous service registration (exit $installExit)")
          }
        } else {
          $rollbackErrors.Add("could not clear failed service registration (exit $uninstallExit)")
        }
      }
    }
    if ($rollbackErrors.Count -gt 0) {
      $detail = $rollbackErrors -join '; '
      [Console]::Error.WriteLine("Host recovery failed: $detail")
      throw "$($failure.Exception.Message) (Host recovery failed: $detail)"
    }
    throw $failure
  }
} finally {
  if ($reportTiming -and $timings.Count -gt 0) {
    [Console]::Error.WriteLine('BYCODA_TIMING ' + ($timings | ConvertTo-Json -Compress))
  }
  if ($null -ne $script:bycodaSha256) { $script:bycodaSha256.Dispose() }
  if ($null -ne $lock) { $lock.Dispose() }
  # A lock that outlasts promotion can also block removal of the staged copy.
  if ($temporary -and (Test-Path -LiteralPath $temporary)) { Remove-Item -LiteralPath $temporary -Recurse -Force -ErrorAction SilentlyContinue }
}
