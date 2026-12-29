//! One remote shell/platform detection shared by runbooks, the AI SSH tool and
//! the saved-server terminal. A stock Windows OpenSSH server has no `sh` and
//! often no `pwsh`, only Windows PowerShell 5.1 (`powershell.exe`).
use crate::ssh_security::SshEndpoint;
use std::{
    collections::HashMap,
    process::Command,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

const PROBE_DEADLINE: Duration = Duration::from_secs(15);
const CACHE_TTL: Duration = Duration::from_secs(10 * 60);
const MAX_CACHE_ENTRIES: usize = 256;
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum ProbeMode {
    Auto,
    ExplicitPowerShell,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct JumpPolicyKey {
    host: String,
    user: Option<String>,
    port: u16,
    identity_file: Option<String>,
    certificate_file: Option<String>,
    known_hosts_file: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct CacheKey {
    mode: ProbeMode,
    host: String,
    port: u16,
    user: Option<String>,
    identity_file: Option<String>,
    certificate_file: Option<String>,
    jump_host: Option<String>,
    jump_hosts: Vec<String>,
    jump_policies: Vec<JumpPolicyKey>,
    http_proxy: Option<(String, u16, bool)>,
    host_key_alias: Option<String>,
}

#[derive(Clone, Copy, Debug)]
struct CacheEntry {
    flavor: RemoteFlavor,
    cached_at: Instant,
    last_used: Instant,
}

struct ShellCache {
    entries: HashMap<CacheKey, CacheEntry>,
    max_entries: usize,
    ttl: Duration,
}

impl ShellCache {
    fn new(max_entries: usize, ttl: Duration) -> Self {
        Self {
            entries: HashMap::new(),
            max_entries,
            ttl,
        }
    }

    fn get(&mut self, key: &CacheKey, now: Instant) -> Option<RemoteFlavor> {
        let expired = self
            .entries
            .get(key)
            .is_some_and(|entry| now.saturating_duration_since(entry.cached_at) >= self.ttl);
        if expired {
            self.entries.remove(key);
            return None;
        }
        let entry = self.entries.get_mut(key)?;
        entry.last_used = now;
        Some(entry.flavor)
    }

    fn insert(&mut self, key: CacheKey, flavor: RemoteFlavor, now: Instant) {
        self.entries
            .retain(|_, entry| now.saturating_duration_since(entry.cached_at) < self.ttl);
        if !self.entries.contains_key(&key) && self.entries.len() >= self.max_entries {
            if let Some(evict) = self
                .entries
                .iter()
                .min_by_key(|(_, entry)| (entry.last_used, entry.cached_at))
                .map(|(candidate, _)| candidate.clone())
            {
                self.entries.remove(&evict);
            }
        }
        if self.max_entries == 0 {
            return;
        }
        self.entries.insert(
            key,
            CacheEntry {
                flavor,
                cached_at: now,
                last_used: now,
            },
        );
    }

    fn invalidate_endpoint(&mut self, endpoint: &SshEndpoint) {
        self.entries.remove(&cache_key(endpoint, ProbeMode::Auto));
        self.entries
            .remove(&cache_key(endpoint, ProbeMode::ExplicitPowerShell));
    }
}

fn cache() -> &'static Mutex<ShellCache> {
    static CACHE: OnceLock<Mutex<ShellCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(ShellCache::new(MAX_CACHE_ENTRIES, CACHE_TTL)))
}

fn cache_key(endpoint: &SshEndpoint, mode: ProbeMode) -> CacheKey {
    CacheKey {
        mode,
        host: endpoint.host.to_ascii_lowercase(),
        port: endpoint.port,
        user: endpoint.user.clone(),
        identity_file: endpoint.identity_file.clone(),
        certificate_file: endpoint.certificate_file.clone(),
        jump_host: endpoint.jump_host.clone(),
        jump_hosts: endpoint.jump_hosts.clone(),
        jump_policies: endpoint
            .jump_policies
            .iter()
            .map(|hop| JumpPolicyKey {
                host: hop.host.to_ascii_lowercase(),
                user: hop.user.clone(),
                port: hop.port,
                identity_file: hop.identity_file.clone(),
                certificate_file: hop.certificate_file.clone(),
                known_hosts_file: hop.known_hosts_file.clone(),
            })
            .collect(),
        http_proxy: endpoint.http_proxy.as_ref().map(|proxy| {
            (
                proxy.host.to_ascii_lowercase(),
                proxy.port,
                proxy.scheme == crate::ssh_http_proxy::HttpProxyScheme::Https,
            )
        }),
        host_key_alias: endpoint.host_key_alias.clone(),
    }
}

/// Runs one fixed probe command. `Ok(Some(true))` exit 0, `Ok(Some(false))` the remote
/// command failed (not found), `Ok(None)` the probe itself could not be answered.
/// Each probe starts its own one-shot HTTP proxy lease when configured so probing never
/// consumes the caller's command lease or another probe's lease.
fn probe(
    endpoint: &SshEndpoint,
    proxy_grant: Option<&crate::ssh_http_proxy_credentials::HttpProxyGrant>,
    remote: &str,
) -> Result<Option<bool>, String> {
    let proxy = crate::ssh_security::start_http_proxy_authorized(endpoint, proxy_grant)?;
    let Ok(mut args) = crate::ssh_security::connection_args(endpoint) else {
        return Ok(None);
    };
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
    if let Some(proxy) = &proxy {
        command.envs(proxy.environment());
    }
    crate::hide_window_console(&mut command);
    let Ok(output) = crate::fs::output_with_timeout(&mut command, PROBE_DEADLINE) else {
        return Ok(None);
    };
    Ok(match output.status.code() {
        Some(0) => Some(true),
        // 255 is an ssh-level failure, not an answer from the remote shell.
        Some(255) | None => None,
        Some(_) => Some(false),
    })
}

fn probe_powershell_with(
    mut run_probe: impl FnMut(&str) -> Result<Option<bool>, String>,
) -> Result<Option<PowerShellProgram>, String> {
    match run_probe(PROBE_PWSH)? {
        Some(true) => return Ok(Some(PowerShellProgram::Pwsh)),
        None => return Ok(None),
        Some(false) => {}
    }
    match run_probe(PROBE_WINDOWS_POWERSHELL)? {
        Some(true) => Ok(Some(PowerShellProgram::WindowsPowerShell)),
        None => Ok(None),
        Some(false) => Err(
            "The SSH server has no PowerShell: tried pwsh and powershell.exe, neither was found"
                .into(),
        ),
    }
}

fn probe_for_mode(
    mode: ProbeMode,
    mut run_probe: impl FnMut(&str) -> Result<Option<bool>, String>,
) -> Result<Option<RemoteFlavor>, String> {
    match mode {
        ProbeMode::ExplicitPowerShell => {
            probe_powershell_with(run_probe).map(|program| program.map(RemoteFlavor::PowerShell))
        }
        ProbeMode::Auto => match run_probe(PROBE_POSIX)? {
            Some(true) => Ok(Some(RemoteFlavor::Posix)),
            None => Ok(None),
            Some(false) => match probe_powershell_with(run_probe) {
                Ok(Some(program)) => Ok(Some(RemoteFlavor::PowerShell(program))),
                Ok(None) => Ok(None),
                Err(_) => Err(
                    "The SSH server has no usable shell: tried sh, pwsh and powershell.exe, none was found"
                        .into(),
                ),
            },
        },
    }
}

#[cfg(test)]
fn detect_with_cache(
    store: &mut ShellCache,
    endpoint: &SshEndpoint,
    mode: ProbeMode,
    now: Instant,
    mut run_probe: impl FnMut(&str) -> Option<bool>,
) -> Result<Option<RemoteFlavor>, String> {
    let key = cache_key(endpoint, mode);
    if let Some(flavor) = store.get(&key, now) {
        return Ok(Some(flavor));
    }
    let detected = probe_for_mode(mode, |remote| Ok(run_probe(remote)))?;
    if let Some(flavor) = detected {
        store.insert(key, flavor, now);
    }
    Ok(detected)
}

/// Tries `pwsh`, then `powershell.exe`. `Ok(None)`: the probe was inconclusive.
fn probe_powershell(
    endpoint: &SshEndpoint,
    proxy_grant: Option<&crate::ssh_http_proxy_credentials::HttpProxyGrant>,
) -> Result<Option<PowerShellProgram>, String> {
    probe_powershell_with(|remote| probe(endpoint, proxy_grant, remote))
}

/// PowerShell program for a runbook or tool that declares PowerShell.
/// Inconclusive probes fall back to `pwsh` (the historical choice) without caching.
pub(crate) fn resolve_powershell(
    endpoint: &SshEndpoint,
    proxy_grant: Option<&crate::ssh_http_proxy_credentials::HttpProxyGrant>,
) -> Result<PowerShellProgram, String> {
    let key = cache_key(endpoint, ProbeMode::ExplicitPowerShell);
    if let Some(RemoteFlavor::PowerShell(program)) = cached(&key) {
        return Ok(program);
    }
    let program = probe_powershell(endpoint, proxy_grant)?;
    if let Some(program) = program {
        remember(key, RemoteFlavor::PowerShell(program));
    }
    Ok(program.unwrap_or(PowerShellProgram::Pwsh))
}

/// The declared shell kind, or detection on the server when none is declared.
pub(crate) fn resolve_declared(
    endpoint: &SshEndpoint,
    declared: Option<crate::ssh_group_defaults::RemoteShellKind>,
    proxy_grant: Option<&crate::ssh_http_proxy_credentials::HttpProxyGrant>,
) -> Result<RemoteFlavor, String> {
    use crate::ssh_group_defaults::RemoteShellKind;
    match declared {
        Some(RemoteShellKind::Posix) => Ok(RemoteFlavor::Posix),
        Some(RemoteShellKind::Powershell) => {
            resolve_powershell(endpoint, proxy_grant).map(RemoteFlavor::PowerShell)
        }
        None => resolve_undeclared(endpoint, proxy_grant),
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
    proxy_grant: Option<&crate::ssh_http_proxy_credentials::HttpProxyGrant>,
) -> Result<RemoteFlavor, String> {
    Ok(detect_undeclared(endpoint, proxy_grant)?.unwrap_or(RemoteFlavor::Posix))
}

/// `Ok(None)`: the probe was inconclusive.
fn detect_undeclared(
    endpoint: &SshEndpoint,
    proxy_grant: Option<&crate::ssh_http_proxy_credentials::HttpProxyGrant>,
) -> Result<Option<RemoteFlavor>, String> {
    let key = cache_key(endpoint, ProbeMode::Auto);
    if let Some(flavor) = cached(&key) {
        return Ok(Some(flavor));
    }
    let flavor = probe_for_mode(ProbeMode::Auto, |remote| {
        probe(endpoint, proxy_grant, remote)
    })?;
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
    match detect_undeclared(endpoint, None) {
        Ok(Some(RemoteFlavor::Posix)) => TerminalPlatform::Posix,
        Ok(Some(RemoteFlavor::PowerShell(program))) => TerminalPlatform::PowerShell(program),
        Ok(None) => TerminalPlatform::Unknown,
        Err(_) => TerminalPlatform::Plain,
    }
}

/// Invalidates cached shell detection for the next request only when exit status
/// and stderr reliably indicate that the chosen shell executable itself was missing.
/// Never replays a command.
pub(crate) fn invalidate_if_missing_shell(
    endpoint: &SshEndpoint,
    flavor: RemoteFlavor,
    exit_code: Option<i32>,
    stderr: &str,
) -> bool {
    if !is_missing_shell_evidence(flavor, exit_code, stderr) {
        return false;
    }
    cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .invalidate_endpoint(endpoint);
    true
}

fn strip_shell_quotes(token: &str) -> &str {
    token.trim().trim_matches(|c| matches!(c, '\'' | '"' | '`'))
}

fn is_target_shell_name(flavor: RemoteFlavor, token: &str) -> bool {
    let name = strip_shell_quotes(token);
    match flavor {
        RemoteFlavor::Posix => matches!(name, "sh" | "/bin/sh" | "/usr/bin/sh"),
        RemoteFlavor::PowerShell(PowerShellProgram::Pwsh) => {
            matches!(name, "pwsh" | "pwsh.exe")
        }
        RemoteFlavor::PowerShell(PowerShellProgram::WindowsPowerShell) => {
            matches!(name, "powershell" | "powershell.exe")
        }
    }
}

fn is_missing_shell_evidence(flavor: RemoteFlavor, exit_code: Option<i32>, stderr: &str) -> bool {
    if !matches!(exit_code, Some(127) | Some(9009)) {
        return false;
    }
    for raw_line in stderr.lines() {
        let line = raw_line.trim().to_ascii_lowercase();
        if line.is_empty() {
            continue;
        }
        if let Some(before) = line
            .split(" is not recognized")
            .next()
            .filter(|_| line.contains(" is not recognized"))
        {
            let candidate = before
                .rsplit_once("the term ")
                .map(|(_, after)| after)
                .unwrap_or(before);
            if is_target_shell_name(flavor, candidate) {
                return true;
            }
        }
        if let Some((_, after)) = line.rsplit_once("command not found:") {
            if is_target_shell_name(flavor, after) {
                return true;
            }
        }
        for suffix in [
            ": command not found",
            ": not found",
            ": no such file or directory",
        ] {
            if let Some(prefix) = line.strip_suffix(suffix) {
                let mut parts = prefix.split(':').map(str::trim);
                let first = parts.next().unwrap_or("");
                let last = parts.next_back();
                match last {
                    None => {
                        if is_target_shell_name(flavor, first) {
                            return true;
                        }
                    }
                    Some(cmd) => {
                        if flavor == RemoteFlavor::Posix && is_target_shell_name(flavor, first) {
                            continue;
                        }
                        if is_target_shell_name(flavor, cmd) {
                            return true;
                        }
                    }
                }
            }
        }
    }
    false
}

#[cfg(test)]
pub(crate) fn cache_entry_for_test(
    endpoint: &SshEndpoint,
    explicit_powershell: bool,
) -> Option<RemoteFlavor> {
    let mode = if explicit_powershell {
        ProbeMode::ExplicitPowerShell
    } else {
        ProbeMode::Auto
    };
    cached(&cache_key(endpoint, mode))
}

#[cfg(test)]
pub(crate) fn seed_cache_for_test(
    endpoint: &SshEndpoint,
    explicit_powershell: bool,
    flavor: RemoteFlavor,
) {
    let mode = if explicit_powershell {
        ProbeMode::ExplicitPowerShell
    } else {
        ProbeMode::Auto
    };
    remember(cache_key(endpoint, mode), flavor);
}

fn cached(key: &CacheKey) -> Option<RemoteFlavor> {
    cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(key, Instant::now())
}

fn remember(key: CacheKey, flavor: RemoteFlavor) {
    cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, flavor, Instant::now());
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
            cache_key(&endpoint, ProbeMode::ExplicitPowerShell),
            RemoteFlavor::PowerShell(PowerShellProgram::WindowsPowerShell),
        );
        remember(
            cache_key(&endpoint, ProbeMode::Auto),
            RemoteFlavor::PowerShell(PowerShellProgram::WindowsPowerShell),
        );
        assert_eq!(
            resolve_powershell(&endpoint, None).unwrap(),
            PowerShellProgram::WindowsPowerShell
        );
        assert_eq!(
            resolve_undeclared(&endpoint, None).unwrap(),
            RemoteFlavor::PowerShell(PowerShellProgram::WindowsPowerShell)
        );
        assert_eq!(
            detect_terminal_platform(&endpoint),
            TerminalPlatform::PowerShell(PowerShellProgram::WindowsPowerShell)
        );
    }

    #[test]
    fn cache_keys_distinguish_proxy_jump_policies_certificate_alias_and_probe_mode() {
        let base = SshEndpoint {
            host: "same.invalid".into(),
            port: 22,
            user: Some("alice".into()),
            ..Default::default()
        };
        let mut with_proxy_a = base.clone();
        with_proxy_a.http_proxy = Some(crate::ssh_http_proxy::HttpProxyEndpoint {
            host: "proxy-a.invalid".into(),
            port: 8080,
            scheme: crate::ssh_http_proxy::HttpProxyScheme::Http,
        });
        let mut with_proxy_https = with_proxy_a.clone();
        with_proxy_https.http_proxy.as_mut().unwrap().scheme =
            crate::ssh_http_proxy::HttpProxyScheme::Https;

        let mut with_jump_policy = base.clone();
        with_jump_policy.jump_policies = vec![crate::ssh_jump_config::SshJumpPolicy {
            host: "bastion.invalid".into(),
            user: Some("ops".into()),
            port: 2222,
            identity_file: None,
            certificate_file: None,
            known_hosts_file: None,
        }];

        let mut with_cert = base.clone();
        with_cert.certificate_file = Some("/certs/a-cert.pub".into());

        let mut with_alias = base.clone();
        with_alias.host_key_alias = Some("work-alias".into());

        let base_auto = cache_key(&base, ProbeMode::Auto);
        let base_ps = cache_key(&base, ProbeMode::ExplicitPowerShell);
        assert_ne!(base_auto, base_ps);
        for variant in [
            &with_proxy_a,
            &with_proxy_https,
            &with_jump_policy,
            &with_cert,
            &with_alias,
        ] {
            assert_ne!(cache_key(variant, ProbeMode::Auto), base_auto);
            assert_ne!(cache_key(variant, ProbeMode::ExplicitPowerShell), base_ps);
        }
        assert_ne!(
            cache_key(&with_proxy_a, ProbeMode::Auto),
            cache_key(&with_proxy_https, ProbeMode::Auto)
        );
    }

    #[test]
    fn cache_separates_auto_and_explicit_powershell_expires_evicts_and_redetects_after_invalidation(
    ) {
        let start = Instant::now();
        let mut store = ShellCache::new(2, Duration::from_secs(60));
        let endpoint = SshEndpoint {
            host: "shell-change.invalid".into(),
            port: 22,
            ..Default::default()
        };

        // Auto mode finds Windows PowerShell; explicit PowerShell mode must still probe independently for pwsh.
        let auto_detected =
            detect_with_cache(&mut store, &endpoint, ProbeMode::Auto, start, |cmd| {
                Some(cmd == PROBE_WINDOWS_POWERSHELL)
            })
            .unwrap();
        assert_eq!(
            auto_detected,
            Some(RemoteFlavor::PowerShell(
                PowerShellProgram::WindowsPowerShell
            ))
        );
        let explicit_detected = detect_with_cache(
            &mut store,
            &endpoint,
            ProbeMode::ExplicitPowerShell,
            start,
            |cmd| Some(cmd == PROBE_PWSH),
        )
        .unwrap();
        assert_eq!(
            explicit_detected,
            Some(RemoteFlavor::PowerShell(PowerShellProgram::Pwsh))
        );

        // Simulated expiration causes fresh detection without touching the network.
        let mut probed_after_expiry = false;
        let after_expiry = detect_with_cache(
            &mut store,
            &endpoint,
            ProbeMode::Auto,
            start + Duration::from_secs(61),
            |cmd| {
                probed_after_expiry = true;
                Some(cmd == PROBE_POSIX)
            },
        )
        .unwrap();
        assert!(probed_after_expiry);
        assert_eq!(after_expiry, Some(RemoteFlavor::Posix));

        // Bounded eviction drops the least-recently-used entry when capacity is reached.
        let ep1 = SshEndpoint {
            host: "one.invalid".into(),
            port: 22,
            ..Default::default()
        };
        let ep2 = SshEndpoint {
            host: "two.invalid".into(),
            port: 22,
            ..Default::default()
        };
        let ep3 = SshEndpoint {
            host: "three.invalid".into(),
            port: 22,
            ..Default::default()
        };
        let mut bounded = ShellCache::new(2, Duration::from_secs(600));
        let k1 = cache_key(&ep1, ProbeMode::Auto);
        let k2 = cache_key(&ep2, ProbeMode::Auto);
        let k3 = cache_key(&ep3, ProbeMode::Auto);
        bounded.insert(k1.clone(), RemoteFlavor::Posix, start);
        bounded.insert(
            k2.clone(),
            RemoteFlavor::PowerShell(PowerShellProgram::Pwsh),
            start + Duration::from_secs(1),
        );
        // Touch k1 so k2 becomes the least-recently-used entry.
        assert_eq!(
            bounded.get(&k1, start + Duration::from_secs(2)),
            Some(RemoteFlavor::Posix)
        );
        bounded.insert(
            k3.clone(),
            RemoteFlavor::Posix,
            start + Duration::from_secs(3),
        );
        assert_eq!(bounded.entries.len(), 2);
        assert!(bounded.get(&k2, start + Duration::from_secs(4)).is_none());
        assert_eq!(
            bounded.get(&k1, start + Duration::from_secs(4)),
            Some(RemoteFlavor::Posix)
        );
        assert_eq!(
            bounded.get(&k3, start + Duration::from_secs(4)),
            Some(RemoteFlavor::Posix)
        );

        // Reliable missing-executable evidence invalidates the cache so the next request probes freshly,
        // while missing user commands inside an active shell never invalidate it.
        assert!(!is_missing_shell_evidence(
            RemoteFlavor::PowerShell(PowerShellProgram::Pwsh),
            Some(1),
            "pwsh: command failed"
        ));
        assert!(!is_missing_shell_evidence(
            RemoteFlavor::Posix,
            Some(127),
            "sh: 1: git: not found"
        ));
        assert!(!is_missing_shell_evidence(
            RemoteFlavor::Posix,
            Some(127),
            "sh: git: not found"
        ));
        assert!(!is_missing_shell_evidence(
            RemoteFlavor::Posix,
            Some(127),
            "sh: 1: sh: not found"
        ));
        assert!(!is_missing_shell_evidence(
            RemoteFlavor::PowerShell(PowerShellProgram::Pwsh),
            Some(127),
            "bash: line 1: my-pwsh-tool: command not found"
        ));
        assert!(!is_missing_shell_evidence(
            RemoteFlavor::PowerShell(PowerShellProgram::Pwsh),
            Some(127),
            "pwsh : The term 'git' is not recognized as the name of a cmdlet"
        ));
        assert!(is_missing_shell_evidence(
            RemoteFlavor::PowerShell(PowerShellProgram::Pwsh),
            Some(127),
            "bash: pwsh: command not found"
        ));
        assert!(is_missing_shell_evidence(
            RemoteFlavor::PowerShell(PowerShellProgram::Pwsh),
            Some(127),
            "sh: 1: pwsh: not found"
        ));
        assert!(is_missing_shell_evidence(
            RemoteFlavor::Posix,
            Some(127),
            "bash: line 1: sh: command not found"
        ));
        assert!(is_missing_shell_evidence(
            RemoteFlavor::Posix,
            Some(127),
            "zsh:1: command not found: sh"
        ));
        assert!(is_missing_shell_evidence(
            RemoteFlavor::Posix,
            Some(9009),
            "'sh' is not recognized as an internal or external command"
        ));

        let k_auto = cache_key(&endpoint, ProbeMode::Auto);
        assert!(store
            .get(&k_auto, start + Duration::from_secs(62))
            .is_some());
        store.invalidate_endpoint(&endpoint);
        assert!(store
            .get(&k_auto, start + Duration::from_secs(62))
            .is_none());
        let redetected = detect_with_cache(
            &mut store,
            &endpoint,
            ProbeMode::Auto,
            start + Duration::from_secs(63),
            |cmd| Some(cmd == PROBE_PWSH),
        )
        .unwrap();
        assert_eq!(
            redetected,
            Some(RemoteFlavor::PowerShell(PowerShellProgram::Pwsh))
        );
    }

    #[test]
    fn expired_cache_probe_and_real_command_use_separate_one_shot_proxy_leases() {
        use std::io::{Read, Write};
        use std::net::{TcpListener, TcpStream};
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        let target = TcpListener::bind("127.0.0.1:0").unwrap();
        let target_port = target.local_addr().unwrap().port();
        let target_thread = std::thread::spawn(move || {
            for _ in 0..2 {
                let (mut stream, _) = target.accept().unwrap();
                let mut buf = [0u8; 4];
                stream.read_exact(&mut buf).unwrap();
                stream.write_all(&buf).unwrap();
            }
        });

        let connects = Arc::new(AtomicUsize::new(0));
        let proxy_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        let proxy_connects = connects.clone();
        let proxy_thread = std::thread::spawn(move || {
            for _ in 0..2 {
                let (mut client, _) = proxy_listener.accept().unwrap();
                let mut req = Vec::new();
                let mut byte = [0u8; 1];
                while !req.ends_with(b"\r\n\r\n") {
                    client.read_exact(&mut byte).unwrap();
                    req.push(byte[0]);
                }
                proxy_connects.fetch_add(1, Ordering::SeqCst);
                let mut upstream = TcpStream::connect(("127.0.0.1", target_port)).unwrap();
                client
                    .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                    .unwrap();
                let mut c_read = client.try_clone().unwrap();
                let mut u_write = upstream.try_clone().unwrap();
                let a = std::thread::spawn(move || {
                    let _ = std::io::copy(&mut c_read, &mut u_write);
                });
                let _ = std::io::copy(&mut upstream, &mut client);
                let _ = a.join();
            }
        });

        let use_lease = |lease: &crate::ssh_http_proxy::HttpProxyLease, tag: &[u8; 4]| {
            let env = lease.environment();
            let addr = &env
                .iter()
                .find(|(k, _)| *k == "BYCODA_SSH_HTTP_PROXY_ADDRESS")
                .unwrap()
                .1;
            let cap = &env
                .iter()
                .find(|(k, _)| *k == "BYCODA_SSH_HTTP_PROXY_CAPABILITY")
                .unwrap()
                .1;
            let mut stream = TcpStream::connect(addr).unwrap();
            stream
                .write_all(format!("BYCODA_HTTP_PROXY_V1 {cap}\n").as_bytes())
                .unwrap();
            let mut ack = [0u8; 3];
            stream.read_exact(&mut ack).unwrap();
            assert_eq!(&ack, b"OK\n");
            stream.write_all(tag).unwrap();
            let mut echoed = [0u8; 4];
            stream.read_exact(&mut echoed).unwrap();
            assert_eq!(&echoed, tag);
            addr.clone()
        };

        let endpoint = SshEndpoint {
            host: "127.0.0.1".into(),
            port: target_port,
            http_proxy: Some(crate::ssh_http_proxy::HttpProxyEndpoint {
                scheme: crate::ssh_http_proxy::HttpProxyScheme::Http,
                host: "127.0.0.1".into(),
                port: proxy_port,
            }),
            ..Default::default()
        };

        let start = Instant::now();
        let mut store = ShellCache::new(8, Duration::from_secs(60));
        store.insert(
            cache_key(&endpoint, ProbeMode::Auto),
            RemoteFlavor::Posix,
            start,
        );

        // After TTL expiry, probing allocates its own one-shot proxy lease (which closes after
        // the probe connection); the real command then allocates a fresh one-shot lease and succeeds.
        let mut probe_addr = String::new();
        let flavor = detect_with_cache(
            &mut store,
            &endpoint,
            ProbeMode::Auto,
            start + Duration::from_secs(61),
            |_| {
                let probe_lease = crate::ssh_security::start_http_proxy_authorized(&endpoint, None)
                    .unwrap()
                    .unwrap();
                probe_addr = use_lease(&probe_lease, b"PRB1");
                // Confirm the one-shot probe lease is exhausted and refuses a second connection.
                assert!(TcpStream::connect(&probe_addr).is_err());
                Some(true)
            },
        )
        .unwrap();
        assert_eq!(flavor, Some(RemoteFlavor::Posix));

        let command_lease = crate::ssh_security::start_http_proxy_authorized(&endpoint, None)
            .unwrap()
            .unwrap();
        let command_addr = use_lease(&command_lease, b"CMD1");
        assert_ne!(probe_addr, command_addr);
        drop(command_lease);

        proxy_thread.join().unwrap();
        target_thread.join().unwrap();
        assert_eq!(connects.load(Ordering::SeqCst), 2);
    }
}
