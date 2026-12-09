//! One remote shell/platform detection shared by runbooks, the AI SSH tool and
//! the saved-server terminal. A stock Windows OpenSSH server has no `sh` and
//! often no `pwsh`, only Windows PowerShell 5.1 (`powershell.exe`).
use crate::ssh_security::SshEndpoint;
use std::{
    collections::HashMap,
    process::Command,
    sync::{Mutex, OnceLock},
    time::Duration,
};

const PROBE_DEADLINE: Duration = Duration::from_secs(15);
/// `sh -c "exit 0"` and `-Command "exit 0"` parse identically under sh, cmd.exe and PowerShell.
const PROBE_POSIX: &str = "sh -c \"exit 0\"";
const PROBE_PWSH: &str = "pwsh -NoLogo -NoProfile -NonInteractive -Command \"exit 0\"";
const PROBE_WINDOWS_POWERSHELL: &str =
    "powershell.exe -NoLogo -NoProfile -NonInteractive -Command \"exit 0\"";

/// The PowerShell executable a remote server provides.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PowerShellProgram {
    /// PowerShell 7+ (`pwsh`), also the only choice on Linux and macOS remotes.
    Pwsh,
    /// Windows PowerShell 5.1 (`powershell.exe`).
    WindowsPowerShell,
}

impl PowerShellProgram {
    pub(crate) fn executable(self) -> &'static str {
        match self {
            Self::Pwsh => "pwsh",
            Self::WindowsPowerShell => "powershell.exe",
        }
    }
    /// Reads the script from stdin; identical flags work on 5.1 and 7.
    pub(crate) fn stdin_command(self) -> String {
        format!(
            "{} -NoLogo -NoProfile -NonInteractive -Command -",
            self.executable()
        )
    }
}

/// What a remote server can run non-interactively.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RemoteFlavor {
    Posix,
    PowerShell(PowerShellProgram),
}

/// Outcome of the platform probe for an interactive terminal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TerminalPlatform {
    /// `sh` works (Linux, macOS, or Windows with a POSIX shell).
    Posix,
    /// No `sh`, but PowerShell exists.
    PowerShell(PowerShellProgram),
    /// Neither: start the account's own login shell without a wrapper.
    Plain,
    /// The probe could not run (offline, host key not trusted yet, password-only
    /// login, HTTP proxy). Callers keep their historical behavior.
    Unknown,
}

fn cache() -> &'static Mutex<HashMap<String, RemoteFlavor>> {
    static CACHE: OnceLock<Mutex<HashMap<String, RemoteFlavor>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

fn cache_key(endpoint: &SshEndpoint) -> String {
    format!(
        "{}|{}|{:?}|{:?}|{:?}|{:?}",
        endpoint.host,
        endpoint.port,
        endpoint.user,
        endpoint.identity_file,
        endpoint.jump_host,
        endpoint.jump_hosts
    )
}

/// Runs one fixed probe command. `Some(true)` exit 0, `Some(false)` the remote
/// command failed (not found), `None` the probe itself could not be answered.
fn probe(endpoint: &SshEndpoint, envs: &[(String, String)], remote: &str) -> Option<bool> {
    let mut args = crate::ssh_security::connection_args(endpoint).ok()?;
    args.extend([
        "-o".into(),
        "BatchMode=yes".into(),
        "-o".into(),
        "ConnectTimeout=8".into(),
        "-T".into(),
        "--".into(),
        endpoint.host.clone(),
        remote.into(),
    ]);
    let mut command = Command::new("ssh");
    command
        .args(args)
        .env("SSH_ASKPASS_REQUIRE", "never")
        .env("PATH", crate::harness::gui_search_path());
    command.envs(envs.iter().map(|(k, v)| (k, v)));
    crate::hide_window_console(&mut command);
    let output = crate::fs::output_with_timeout(&mut command, PROBE_DEADLINE).ok()?;
    match output.status.code() {
        Some(0) => Some(true),
        // 255 is an ssh-level failure, not an answer from the remote shell.
        Some(255) | None => None,
        Some(_) => Some(false),
    }
}

/// Tries `pwsh`, then `powershell.exe`. `Ok(None)`: the probe was inconclusive.
fn probe_powershell(
    endpoint: &SshEndpoint,
    envs: &[(String, String)],
) -> Result<Option<PowerShellProgram>, String> {
    match probe(endpoint, envs, PROBE_PWSH) {
        Some(true) => return Ok(Some(PowerShellProgram::Pwsh)),
        None => return Ok(None),
        Some(false) => {}
    }
    match probe(endpoint, envs, PROBE_WINDOWS_POWERSHELL) {
        Some(true) => Ok(Some(PowerShellProgram::WindowsPowerShell)),
        None => Ok(None),
        Some(false) => Err(
            "The SSH server has no PowerShell: tried pwsh and powershell.exe, neither was found"
                .into(),
        ),
    }
}

/// PowerShell program for a runbook or tool that declares PowerShell.
/// Inconclusive probes fall back to `pwsh` (the historical choice) without caching.
pub(crate) fn resolve_powershell(
    endpoint: &SshEndpoint,
    envs: &[(String, String)],
) -> Result<PowerShellProgram, String> {
    let key = cache_key(endpoint);
    if let Some(RemoteFlavor::PowerShell(program)) = cached(&key) {
        return Ok(program);
    }
    let program = probe_powershell(endpoint, envs)?;
    if let Some(program) = program {
        remember(key, RemoteFlavor::PowerShell(program));
    }
    Ok(program.unwrap_or(PowerShellProgram::Pwsh))
}

/// Environment a probe needs to reach the server through the same HTTP proxy.
pub(crate) fn proxy_environment(
    proxy: Option<&std::sync::Arc<crate::ssh_http_proxy::HttpProxyLease>>,
) -> Vec<(String, String)> {
    proxy
        .map(|proxy| {
            proxy
                .environment()
                .into_iter()
                .map(|(key, value)| (key.to_owned(), value))
                .collect()
        })
        .unwrap_or_default()
}

/// The declared shell kind, or detection on the server when none is declared.
pub(crate) fn resolve_declared(
    endpoint: &SshEndpoint,
    declared: Option<crate::ssh_group_defaults::RemoteShellKind>,
    envs: &[(String, String)],
) -> Result<RemoteFlavor, String> {
    use crate::ssh_group_defaults::RemoteShellKind;
    match declared {
        Some(RemoteShellKind::Posix) => Ok(RemoteFlavor::Posix),
        Some(RemoteShellKind::Powershell) => {
            resolve_powershell(endpoint, envs).map(RemoteFlavor::PowerShell)
        }
        None => resolve_undeclared(endpoint, envs),
    }
}

impl RemoteFlavor {
    pub(crate) fn kind(self) -> crate::ssh_group_defaults::RemoteShellKind {
        match self {
            Self::Posix => crate::ssh_group_defaults::RemoteShellKind::Posix,
            Self::PowerShell(_) => crate::ssh_group_defaults::RemoteShellKind::Powershell,
        }
    }
    /// The remote command that reads the script from stdin.
    pub(crate) fn stdin_command(self) -> String {
        match self {
            Self::Posix => crate::ssh_execution::POSIX_REMOTE_SHELL.to_owned(),
            Self::PowerShell(program) => program.stdin_command(),
        }
    }
}

/// Shell for a server whose kind is not declared: POSIX `sh` when present,
/// otherwise PowerShell. Inconclusive probes fall back to POSIX without caching.
pub(crate) fn resolve_undeclared(
    endpoint: &SshEndpoint,
    envs: &[(String, String)],
) -> Result<RemoteFlavor, String> {
    Ok(detect_undeclared(endpoint, envs)?.unwrap_or(RemoteFlavor::Posix))
}

/// `Ok(None)`: the probe was inconclusive.
fn detect_undeclared(
    endpoint: &SshEndpoint,
    envs: &[(String, String)],
) -> Result<Option<RemoteFlavor>, String> {
    let key = cache_key(endpoint);
    if let Some(flavor) = cached(&key) {
        return Ok(Some(flavor));
    }
    let flavor = match probe(endpoint, envs, PROBE_POSIX) {
        Some(true) => Some(RemoteFlavor::Posix),
        None => None,
        Some(false) => match probe_powershell(endpoint, envs) {
            Ok(Some(program)) => Some(RemoteFlavor::PowerShell(program)),
            Ok(None) => None,
            Err(_) => {
                return Err(
                    "The SSH server has no usable shell: tried sh, pwsh and powershell.exe, none was found"
                        .into(),
                )
            }
        },
    };
    if let Some(flavor) = flavor {
        remember(key, flavor);
    }
    Ok(flavor)
}

/// Platform for an interactive terminal. Never fails: any doubt keeps the
/// historical `sh` wrapper (`Unknown`) so working servers are unaffected.
pub(crate) fn detect_terminal_platform(endpoint: &SshEndpoint) -> TerminalPlatform {
    if endpoint.http_proxy.is_some() {
        // shortcut: the proxy lease is created later in the spawn path, so a probe
        // cannot route through it; upgrade when the lease can be shared.
        return TerminalPlatform::Unknown;
    }
    match detect_undeclared(endpoint, &[]) {
        Ok(Some(RemoteFlavor::Posix)) => TerminalPlatform::Posix,
        Ok(Some(RemoteFlavor::PowerShell(program))) => TerminalPlatform::PowerShell(program),
        Ok(None) => TerminalPlatform::Unknown,
        Err(_) => TerminalPlatform::Plain,
    }
}

fn cached(key: &str) -> Option<RemoteFlavor> {
    cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(key)
        .copied()
}

fn remember(key: String, flavor: RemoteFlavor) {
    cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, flavor);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stdin_commands_name_the_attempted_program() {
        assert_eq!(
            PowerShellProgram::Pwsh.stdin_command(),
            "pwsh -NoLogo -NoProfile -NonInteractive -Command -"
        );
        assert_eq!(
            PowerShellProgram::WindowsPowerShell.stdin_command(),
            "powershell.exe -NoLogo -NoProfile -NonInteractive -Command -"
        );
    }

    #[test]
    fn probes_parse_the_same_under_sh_cmd_and_powershell() {
        // Only double quotes: cmd.exe does not understand single quotes.
        for probe in [PROBE_POSIX, PROBE_PWSH, PROBE_WINDOWS_POWERSHELL] {
            assert!(!probe.contains('\''), "{probe}");
        }
    }

    #[test]
    fn cached_flavor_is_returned_without_probing() {
        let endpoint = SshEndpoint {
            host: "cache-test.invalid".into(),
            port: 22,
            ..Default::default()
        };
        remember(
            cache_key(&endpoint),
            RemoteFlavor::PowerShell(PowerShellProgram::WindowsPowerShell),
        );
        assert_eq!(
            resolve_powershell(&endpoint, &[]).unwrap(),
            PowerShellProgram::WindowsPowerShell
        );
        assert_eq!(
            resolve_undeclared(&endpoint, &[]).unwrap(),
            RemoteFlavor::PowerShell(PowerShellProgram::WindowsPowerShell)
        );
        assert_eq!(
            detect_terminal_platform(&endpoint),
            TerminalPlatform::PowerShell(PowerShellProgram::WindowsPowerShell)
        );
    }
}
