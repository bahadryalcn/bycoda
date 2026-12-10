function Protect-BycodaDirectory([string] $Path) {
  $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
  if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
    throw 'The host data directory must not be a link or junction.'
  }
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $expected = @(@($sid.Value, 'S-1-5-18', 'S-1-5-32-544') | Select-Object -Unique)
  $inheritance = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
  # Skip rewriting inherited ACLs across thousands of child files when the root
  # directory already has the exact protected owner and 3-principal DACL.
  try {
    $current = $item.GetAccessControl(
      [Security.AccessControl.AccessControlSections]::Owner -bor
      [Security.AccessControl.AccessControlSections]::Access
    )
    if ($current.AreAccessRulesProtected -and
        $current.GetOwner([Security.Principal.SecurityIdentifier]) -eq $sid) {
      $rules = @($current.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
      $matched = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
      $exact = $rules.Count -eq $expected.Count
      foreach ($rule in $rules) {
        if (-not $exact) { break }
        if ($rule.IsInherited -or
            $rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or
            ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -ne [Security.AccessControl.FileSystemRights]::FullControl -or
            $rule.InheritanceFlags -ne $inheritance -or
            $rule.PropagationFlags -ne [Security.AccessControl.PropagationFlags]::None -or
            $rule.IdentityReference.Value -notin $expected) {
          $exact = $false
          break
        }
        [void] $matched.Add($rule.IdentityReference.Value)
      }
      if ($exact -and $matched.Count -eq $expected.Count) {
        return
      }
    }
  } catch {
    # Fall through and enforce the canonical security descriptor.
  }
  $acl = New-Object Security.AccessControl.DirectorySecurity
  $acl.SetOwner($sid)
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($identity in $expected) {
    $principal = New-Object Security.Principal.SecurityIdentifier($identity)
    $rule = New-Object Security.AccessControl.FileSystemAccessRule($principal, 'FullControl', $inheritance, 'None', 'Allow')
    $acl.AddAccessRule($rule)
  }
  # Set-Acl rewrites every section, including the audit list, which needs
  # SeSecurityPrivilege. The scheduled task's limited token does not have it.
  $item.SetAccessControl($acl)
}
