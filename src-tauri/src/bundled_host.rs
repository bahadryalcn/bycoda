//! Keeps the bycoda Host on this computer in step with the desktop by
//! installing it from the package shipped inside the installer. The same
//! verified bootstrap script that sets up SSH hosts runs here, against the
//! bundled archive instead of a download.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use crate::remote_ssh::{bootstrap_script, HostPlatform};

/// Only installed release builds carry the host package.
pub(crate) const RELEASE_IDENTIFIER: &str = "com.bycoda.desktop";
/// A deferred upgrade is retried while the app stays open.
const RETRY_INTERVAL: Duration = Duration::from_secs(5 * 60);
const MAX_RETRY_INTERVAL: Duration = Duration::from_secs(60 * 60);
/// How long a Host may hold the owner lease without answering its lifecycle
/// endpoint and still count as starting. The Host takes the lease before it
/// opens and migrates its database, which dominates start-up, so this stays
/// well above a slow database open.
pub(crate) const HOST_BOOT_GRACE: Duration = Duration::from_secs(120);
const HOST_STARTING: &str = "The host is starting.";
const OTHER_INSTALL: &str = "Another host update is being installed.";
/// What the bootstrap script says when another installer kept its lock for the whole wait.
const SCRIPT_LOCK_BUSY: &str = "Another host installation is running";
const WAITING_FOR_SESSIONS: &str = "The host update waits until running sessions finish.";
/// Machine-readable `reason` of a status deferred for running sessions. The
/// renderer branches on this value; `message` is display text only.
const REASON_WAITING_FOR_SESSIONS: &str = "waiting-for-sessions";
/// Another installer usually finishes within a minute; checking again soon clears
/// the notice right after it does instead of up to a full retry interval later.
const OTHER_INSTALL_POLL: Duration = Duration::from_secs(15);

/// When to look again after deferring for `reason`.
fn deferred_retry(reason: &str) -> Duration {
    match reason {
        HOST_STARTING => HOST_BOOT_GRACE,
        OTHER_INSTALL => OTHER_INSTALL_POLL,
        _ => RETRY_INTERVAL,
    }
}

/// The machine-readable reason for a deferred status with this display text.
fn deferred_reason(message: &str) -> Option<String> {
    (message == WAITING_FOR_SESSIONS).then(|| REASON_WAITING_FOR_SESSIONS.to_string())
}

#[derive(Default, Deserialize, Serialize)]
struct RetryState {
    package: String,
    failures: u32,
    next_attempt: u64,
}

/// Losing the installer lock to another computer's update is a wait, not a failed update: it
/// must neither show an error nor start the back-off that failures get.
fn other_install_defers(error: String) -> Result<Option<&'static str>, String> {
    if error.contains(SCRIPT_LOCK_BUSY) {
        Ok(Some(OTHER_INSTALL))
    } else {
        Err(error)
    }
}

fn retry_delay(failures: u32) -> Duration {
    exponential_retry(failures, RETRY_INTERVAL, MAX_RETRY_INTERVAL)
}

pub(crate) fn exponential_retry(failures: u32, initial: Duration, max: Duration) -> Duration {
    initial
        .saturating_mul(1u32 << failures.saturating_sub(1).min(31))
        .min(max)
}

fn package_identity(archive: &Path) -> std::io::Result<String> {
    let mut file = std::fs::File::open(archive)?;
    let mut digest = Sha256::new();
    std::io::copy(&mut file, &mut digest)?;
    Ok(format!("{:x}", digest.finalize()))
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn unix_now_ms() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|elapsed| u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or_default()
}

impl RetryState {
    fn load(path: &Path, package: &str) -> Self {
        std::fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Self>(&bytes).ok())
            .filter(|state| state.package == package)
            .unwrap_or_else(|| Self {
                package: package.into(),
                ..Self::default()
            })
    }

    fn failed(&mut self, now: u64) -> Duration {
        self.failures = self.failures.saturating_add(1);
        let delay = retry_delay(self.failures);
        self.next_attempt = now.saturating_add(delay.as_secs());
        delay
    }

    fn remaining(&self, now: u64) -> Option<Duration> {
        // A deadline beyond the maximum back-off can only come from a clock that
        // moved backwards. Clamp it so a failed install is never blocked for good.
        (self.next_attempt > now).then(|| {
            Duration::from_secs((self.next_attempt - now).min(MAX_RETRY_INTERVAL.as_secs()))
        })
    }
}
/// Another window's or a crashed run's lock is ignored after this long.
/// A coordinator job that has not changed for this long is not running.
const STALE_JOB: Duration = Duration::from_secs(30 * 60);
const SCRIPT_TIMEOUT: Duration = Duration::from_secs(5 * 60);

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BundledHostStatus {
    /// checking | installing | installed | upgraded | current | deferred | failed | unavailable
    pub state: String,
    /// Display text only; never branch on it. Older renderers ignore `reason`.
    pub message: Option<String>,
    /// Why a `deferred` state waits: `waiting-for-sessions` while running sessions
    /// finish. Absent for every other state and deferral.
    pub reason: Option<String>,
    pub bundled: Option<String>,
    pub installed: Option<String>,
}

static STATUS: Mutex<Option<BundledHostStatus>> = Mutex::new(None);

#[derive(Debug, PartialEq, Eq)]
enum Plan {
    Install,
    Upgrade,
    Repair,
    Current,
    Deferred(&'static str),
}

/// What to do with this computer's host. Never downgrades, and never
/// interrupts running work: a failed activity read means wait, not idle.
/// `starting` is a live owner inside its boot grace that does not answer yet:
/// it is neither unhealthy nor replaceable, whoever asks.
fn plan(
    installed: Option<&str>,
    bundled: &str,
    busy: Result<bool, ()>,
    job_pending: bool,
    healthy: bool,
    starting: bool,
) -> Plan {
    if job_pending {
        return Plan::Deferred(OTHER_INSTALL);
    }
    if starting {
        return Plan::Deferred(HOST_STARTING);
    }
    let Some(installed) = installed else {
        // Missing or damaged version metadata does not prove that no host is
        // running. Keep the same activity gate as an ordinary upgrade.
        return match busy {
            Ok(false) => Plan::Install,
            Ok(true) => Plan::Deferred(WAITING_FOR_SESSIONS),
            Err(()) => Plan::Deferred("Could not check whether the host is busy."),
        };
    };
    if !is_newer(bundled, installed) && healthy {
        return Plan::Current;
    }
    match busy {
        Ok(false) => {
            if is_newer(bundled, installed) {
                Plan::Upgrade
            } else {
                Plan::Repair
            }
        }
        Ok(true) => Plan::Deferred(WAITING_FOR_SESSIONS),
        Err(()) => Plan::Deferred("Could not check whether the host is busy."),
    }
}

/// A stopped, already-current service Host usually only needs its OS service
/// started (for example when the desktop opens right after OS boot before the
/// login task has fired). Try starting the existing service before running a
/// full reinstall/repair pass.
fn should_try_service_start_before_repair(
    decision: &Plan,
    app_mode: bool,
    owner: OwnerState,
    installed: Option<&str>,
    bundled: &str,
    has_runtime: bool,
    smoke_active: bool,
) -> bool {
    *decision == Plan::Repair
        && !app_mode
        && owner == OwnerState::Stopped
        && installed == Some(bundled)
        && has_runtime
        && !smoke_active
}

/// The recorded host state and its private lifecycle status response, when the
/// host recorded in `running.json` answers on loopback.
pub(crate) fn lifecycle_status(base: &Path) -> Option<(serde_json::Value, serde_json::Value)> {
    probe_lifecycle_status(base).ok()
}

/// A failed health check is not necessarily a stopped host: its event loop may
/// be busy, or the running record may be in the middle of being replaced.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum LifecycleProbeError {
    Stopped,
    Unconfirmed,
}

// Dirty-source build identities include their complete path inventory. Retain
// that identity while bounding both allocation and input consumption.
const MAX_LIFECYCLE_RESPONSE_BYTES: usize = 1024 * 1024;

fn read_lifecycle_response(
    reader: impl std::io::Read,
) -> Result<serde_json::Value, LifecycleProbeError> {
    use std::io::Read;
    let mut bytes = Vec::new();
    reader
        .take((MAX_LIFECYCLE_RESPONSE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| LifecycleProbeError::Unconfirmed)?;
    if bytes.len() > MAX_LIFECYCLE_RESPONSE_BYTES {
        return Err(LifecycleProbeError::Unconfirmed);
    }
    serde_json::from_slice(&bytes).map_err(|_| LifecycleProbeError::Unconfirmed)
}

/// What the kernel owner lease proves about the Host of a data directory.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum OwnerState {
    /// The lease was free and the sentinel cannot name a live legacy owner.
    Stopped,
    /// Another process holds the lease. `started_at` is the boot time in Unix
    /// milliseconds that its sentinel records, when it records one.
    Live { started_at: Option<u64> },
    /// Neither a stop nor a live owner could be proven.
    Unknown,
}

impl OwnerState {
    /// Whether a live owner is still inside its boot grace at `now_ms`. A boot
    /// time ahead of the clock is a clock change, never a fresh start.
    fn starting_at(self, now_ms: u64) -> bool {
        let grace = u64::try_from(HOST_BOOT_GRACE.as_millis()).unwrap_or(u64::MAX);
        matches!(
            self,
            OwnerState::Live { started_at: Some(started) }
                if started <= now_ms && now_ms - started < grace
        )
    }

    /// Callers ask only after the lifecycle endpoint failed to answer.
    pub(crate) fn starting(self) -> bool {
        self.starting_at(unix_now_ms())
    }
}

/// The boot time recorded by the lease holder that wrote the sentinel.
fn sentinel_started_at(base: &Path) -> Option<u64> {
    let text = std::fs::read_to_string(base.join("owner.lock")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    if value.get("version")?.as_u64()? != 2 {
        return None;
    }
    value.get("startedAt")?.as_u64()
}

/// The Node owner keeps this SQLite transaction open for its entire lifetime,
/// from before its database open. A legacy PID, corrupt record, or unavailable
/// witness cannot prove a stop.
pub(crate) fn owner_state(base: &Path) -> OwnerState {
    let database = base.join("owner.db");
    let has_database = match std::fs::metadata(&database) {
        Ok(info) if info.is_file() => true,
        Ok(_) => return OwnerState::Unknown,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(_) => return OwnerState::Unknown,
    };
    let connection = if has_database {
        let Ok(connection) = rusqlite::Connection::open_with_flags(
            &database,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        ) else {
            return OwnerState::Unknown;
        };
        if connection.busy_timeout(Duration::ZERO).is_err() {
            return OwnerState::Unknown;
        }
        match connection.execute_batch("BEGIN EXCLUSIVE") {
            Ok(()) => {}
            // Only lock contention proves a holder; any other failure proves nothing.
            Err(rusqlite::Error::SqliteFailure(error, _))
                if matches!(
                    error.code,
                    rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
                ) =>
            {
                return OwnerState::Live {
                    started_at: sentinel_started_at(base),
                };
            }
            Err(_) => return OwnerState::Unknown,
        }
        Some(connection)
    } else {
        None
    };
    let stopped = match std::fs::read_to_string(base.join("owner.lock")) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
        Err(_) => false,
        Ok(text) => serde_json::from_str::<serde_json::Value>(&text)
            .ok()
            .is_some_and(|value| {
                has_database
                    && value.get("version").and_then(serde_json::Value::as_u64) == Some(2)
                    && value
                        .get("pid")
                        .and_then(serde_json::Value::as_u64)
                        .is_some_and(|pid| pid > 0)
            }),
    };
    drop(connection);
    if stopped {
        OwnerState::Stopped
    } else {
        OwnerState::Unknown
    }
}

fn owner_verified_stopped(base: &Path) -> bool {
    owner_state(base) == OwnerState::Stopped
}

pub(crate) fn probe_lifecycle_status(
    base: &Path,
) -> Result<(serde_json::Value, serde_json::Value), LifecycleProbeError> {
    use LifecycleProbeError::{Stopped, Unconfirmed};
    let record = std::fs::read_to_string(base.join("running.json")).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound && owner_verified_stopped(base) {
            Stopped
        } else {
            Unconfirmed
        }
    })?;
    let state: serde_json::Value = serde_json::from_str(&record).map_err(|_| Unconfirmed)?;
    let port = state
        .get("port")
        .and_then(serde_json::Value::as_u64)
        .ok_or(Unconfirmed)?;
    if !(1..=65535).contains(&port) {
        return Err(Unconfirmed);
    }
    let secret = state
        .get("secret")
        .and_then(serde_json::Value::as_str)
        .ok_or(Unconfirmed)?;
    let response = ureq::post(&format!("http://127.0.0.1:{port}/lifecycle"))
        .timeout(Duration::from_secs(5))
        .set("Authorization", &format!("Bearer {secret}"))
        .set("Content-Type", "application/json")
        .send_string(r#"{"action":"status"}"#)
        .map_err(|error| {
            use std::error::Error;
            let mut source: Option<&(dyn Error + 'static)> = Some(&error);
            while let Some(cause) = source {
                if cause
                    .downcast_ref::<std::io::Error>()
                    .is_some_and(|io| io.kind() == std::io::ErrorKind::ConnectionRefused)
                {
                    return if owner_verified_stopped(base) {
                        Stopped
                    } else {
                        Unconfirmed
                    };
                }
                source = cause.source();
            }
            Unconfirmed
        })?;
    let response = read_lifecycle_response(response.into_reader())?;
    Ok((state, response))
}

// A pointer records installed files, not the executable serving requests. Verify
// the private lifecycle endpoint and the actual entry point before saying current.
fn host_healthy_with_retries(base: &Path, unconfirmed_retries: usize) -> bool {
    let probe = || -> Option<bool> {
        let runtime = std::fs::read_to_string(base.join("runtime-path")).ok()?;
        let version = installed_version(base)?;
        // A busy host can miss a probe; repairing (restarting) a healthy but slow
        // host would interrupt the owner's work, so retry before calling it unhealthy.
        let mut probe = probe_lifecycle_status(base);
        for _ in 0..unconfirmed_retries {
            if probe != Err(LifecycleProbeError::Unconfirmed) {
                break;
            }
            std::thread::sleep(Duration::from_secs(1));
            probe = probe_lifecycle_status(base);
        }
        let (state, response) = probe.ok()?;
        Some(
            response.get("pid")?.as_u64()? == state.get("pid")?.as_u64()?
                && Path::new(response.get("runtime")?.as_str()?)
                    == PathBuf::from(runtime.trim()).join("host.mjs")
                && response.get("version")?.as_str()? == version,
        )
    };
    probe().unwrap_or(false)
}

fn host_healthy(base: &Path) -> bool {
    host_healthy_with_retries(base, 2)
}

/// The service may still be starting when the installer returns.
pub(crate) fn host_healthy_within(base: &Path, limit: Duration) -> bool {
    let deadline = std::time::Instant::now() + limit;
    loop {
        if host_healthy_with_retries(base, 0) {
            return true;
        }
        if std::time::Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

fn version_parts(version: &str) -> Option<Vec<u64>> {
    let core = version.trim().split(['-', '+']).next()?;
    core.split('.').map(|part| part.parse().ok()).collect()
}

/// Whether `candidate` is a strictly newer x.y.z release than `current`.
fn is_newer(candidate: &str, current: &str) -> bool {
    match (version_parts(candidate), version_parts(current)) {
        (Some(a), Some(b)) => a > b,
        _ => false,
    }
}

/// A successful installer exit is only an acknowledgement. The launcher must
/// point at a release at least as new as this app and that exact runtime must
/// answer the private lifecycle probe before installation is reported complete.
fn installation_confirmed(installed: Option<&str>, bundled: &str, healthy: bool) -> bool {
    match (installed.and_then(version_parts), version_parts(bundled)) {
        (Some(installed), Some(bundled)) => installed >= bundled && healthy,
        _ => false,
    }
}

pub(crate) fn data_dir() -> Option<PathBuf> {
    if crate::debug_profile::profile_id().is_some() {
        return crate::debug_profile::host_data_dir();
    }
    #[cfg(windows)]
    let home = std::env::var("USERPROFILE").ok()?;
    #[cfg(not(windows))]
    let home = std::env::var("HOME").ok()?;
    Some(PathBuf::from(home).join(".bycoda-host"))
}

/// Reuse the exact native Host selection, including isolated development data.
/// Returning None never falls back from a missing debug profile to personal data.
pub(crate) fn native_authority_profile() -> Option<PathBuf> {
    data_dir()
}

/// The version of the runtime the installed launcher points at.
fn installed_version(base: &Path) -> Option<String> {
    let runtime = std::fs::read_to_string(base.join("runtime-path")).ok()?;
    let runtime = PathBuf::from(runtime.trim());
    let file = std::fs::read_to_string(runtime.join("version.json")).ok();
    if let Some(version) = file
        .as_deref()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(text).ok())
        .and_then(|value| value.get("version")?.as_str().map(str::to_string))
    {
        return Some(version);
    }
    // Runtime folders are named `<version>-<target>-<id>`.
    let name = runtime.file_name()?.to_str()?;
    let version = name.split('-').next()?;
    version_parts(version).map(|_| version.to_string())
}

/// Whether the host has running sessions or shells. An unreadable database
/// is an error, never zero.
fn host_busy(base: &Path) -> Result<bool, ()> {
    let database = base.join("host.db");
    if !database.exists() {
        // Only a genuinely fresh install has no database. A missing database
        // beside an existing host is a recovery condition, never evidence of idle.
        if ["runtime-path", "running.json", "service.ps1"]
            .iter()
            .any(|name| base.join(name).exists())
        {
            return Err(());
        }
        return Ok(false);
    }
    let connection = rusqlite::Connection::open_with_flags(
        &database,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| ())?;
    let _ = connection.busy_timeout(Duration::from_secs(5));
    connection
        .query_row(
            "select count(*) from sessions where status='running' or shell_running=1",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map(|count| count > 0)
        .map_err(|_| ())
}

pub(crate) fn host_activity(base: &Path) -> Result<crate::host_lifecycle::Activity, ()> {
    let connection = rusqlite::Connection::open_with_flags(
        base.join("host.db"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| ())?;
    connection
        .busy_timeout(Duration::from_millis(250))
        .map_err(|_| ())?;
    connection
        .query_row(
            "SELECT
          (SELECT count(*) FROM sessions WHERE status='running'),
          (SELECT count(*) FROM sessions WHERE shell_running=1),
          (SELECT count(*) FROM automation_runs WHERE json_extract(value, '$.status')='running')",
            [],
            |row| {
                Ok(crate::host_lifecycle::Activity {
                    sessions: row.get(0)?,
                    shells: row.get(1)?,
                    automations: row.get(2)?,
                    unknown: false,
                    running_sessions: Vec::new(),
                })
            },
        )
        .map_err(|_| ())
}

// Automatic maintenance may replace an existing install only when no owner
// holds the profile and no session or shell is running. The owner's exclusive
// transaction and the host activity read are the gates; the installed files,
// the lock and the retry state are not evidence of activity themselves.
fn automatic_activity(base: &Path) -> Result<bool, ()> {
    if !owner_verified_stopped(base) {
        return Err(());
    }
    host_busy(base)
}

/// The owner confirmed in Settings that running sessions and shells may be
/// interrupted, so activity no longer defers the update. The installer still
/// stops the old service through its own lifecycle and fails closed.
fn admitted_activity(base: &Path, owner_approved: bool) -> Result<bool, ()> {
    if owner_approved {
        return Ok(false);
    }
    automatic_activity(base)
}

/// The release whose installation the owner confirmed with the app update.
const APPROVED_RELEASE_FILE: &str = "approved-release";

/// The owner's "Install and restart" also covers this computer's Host, so the new app replaces
/// a Host that still runs work without asking a second time. It covers only that release.
fn release_approved(base: &Path, installed: Option<&str>, bundled: &str) -> bool {
    installed.is_some_and(|installed| is_newer(bundled, installed))
        && std::fs::read_to_string(base.join(APPROVED_RELEASE_FILE))
            .is_ok_and(|approved| approved.trim() == bundled)
}

/// Records that approval before the app restarts into `version`.
#[tauri::command]
pub fn local_host_approve_release(app: AppHandle, version: String) -> Result<(), String> {
    if app.config().identifier != RELEASE_IDENTIFIER {
        return Ok(());
    }
    semver::Version::parse(&version).map_err(|error| error.to_string())?;
    let Some(base) = data_dir().filter(|base| base.is_dir()) else {
        // No Host is installed yet, so the new app has nothing to interrupt.
        return Ok(());
    };
    crate::diagnostics::write_atomic(&base.join(APPROVED_RELEASE_FILE), version.as_bytes())
        .map_err(|error| error.to_string())
}

/// A local update coordinator job for the host that is still in progress.
pub(crate) fn job_pending(base: &Path) -> bool {
    pending_job(base, false)
}

pub(crate) fn job_blocks_app_start(base: &Path) -> bool {
    pending_job(base, true)
}

fn pending_job(base: &Path, allow_verification: bool) -> bool {
    let job = base.join("update-jobs").join("host.json");
    let Ok(text) = std::fs::read_to_string(&job) else {
        return false;
    };
    let state = serde_json::from_str::<serde_json::Value>(&text)
        .ok()
        .and_then(|value| value.get("state")?.as_str().map(str::to_string))
        .unwrap_or_default();
    let fresh = std::fs::metadata(&job)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| SystemTime::now().duration_since(time).ok())
        .is_some_and(|age| age < STALE_JOB);
    fresh
        && !(allow_verification && state == "verifying-app-host")
        && !matches!(
            state.as_str(),
            "installed" | "failed" | "error" | "cancelled" | ""
        )
}

/// The port of the host that is running now, so an upgrade keeps it.
pub(crate) fn running_port(base: &Path) -> Option<u16> {
    let text = std::fs::read_to_string(base.join("running.json")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    u16::try_from(value.get("port")?.as_u64()?)
        .ok()
        .filter(|port| *port > 0)
}

fn archive_name() -> Option<&'static str> {
    if cfg!(all(windows, target_arch = "x86_64")) {
        Some("bycoda-host-win32-x64.zip")
    } else if cfg!(all(windows, target_arch = "aarch64")) {
        Some("bycoda-host-win32-arm64.zip")
    } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        Some("bycoda-host-darwin-arm64.tar.gz")
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        Some("bycoda-host-darwin-x64.tar.gz")
    } else {
        None
    }
}

pub(crate) struct InstallLock(PathBuf);

/// A lock older than this was left by a crashed or killed app. The installer
/// itself is bounded by `SCRIPT_TIMEOUT`, plus its tree-kill attempt.
const STALE_INSTALL_LOCK: Duration = Duration::from_secs(30 * 60);

#[cfg(unix)]
fn process_alive(pid: u32) -> bool {
    let Ok(pid) = i32::try_from(pid) else {
        return false;
    };
    if pid <= 0 {
        return false;
    }
    // Signal 0 only probes. EPERM means the process exists under another user.
    if unsafe { libc::kill(pid, 0) } == 0 {
        return true;
    }
    std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
}

#[cfg(not(unix))]
fn process_alive(_pid: u32) -> bool {
    // No portable liveness probe here; the age limit decides for these locks.
    true
}

/// Whether an installer lock on disk still belongs to a running installer.
/// A lock is stale when it is older than `STALE_INSTALL_LOCK` or its recorded
/// owner process is gone. Unknown states count as held, never as reclaimable.
pub(crate) fn install_lock_held(path: &Path) -> bool {
    let modified = match std::fs::metadata(path) {
        Ok(meta) => meta.modified().ok(),
        Err(error) => return error.kind() != std::io::ErrorKind::NotFound,
    };
    let fresh = modified.is_none_or(|time| match SystemTime::now().duration_since(time) {
        Ok(age) => age < STALE_INSTALL_LOCK,
        Err(_) => true,
    });
    if !fresh {
        return false;
    }
    match std::fs::read_to_string(path)
        .ok()
        .and_then(|text| text.trim().parse::<u32>().ok())
    {
        Some(pid) => process_alive(pid),
        // Empty or legacy locks carry no owner; only their age can clear them.
        None => true,
    }
}

/// Whether this app's own host installer holds its lock right now.
pub(crate) fn install_running(base: &Path) -> bool {
    install_lock_held(&base.join("app-install.lock"))
}

/// Whether an installer this app did not start is changing this computer's Host: another
/// computer updating it over SSH. The Windows script keeps `install.lock` open without
/// sharing for as long as it runs. Unix SSH upgrades share app-install.lock.
#[cfg(windows)]
pub(crate) fn remote_install_running(base: &Path) -> bool {
    const ERROR_SHARING_VIOLATION: i32 = 32;
    std::fs::File::open(base.join("install.lock"))
        .is_err_and(|error| error.raw_os_error() == Some(ERROR_SHARING_VIOLATION))
}

#[cfg(not(windows))]
pub(crate) fn remote_install_running(_base: &Path) -> bool {
    false
}

impl InstallLock {
    pub(crate) fn acquire(base: &Path) -> Option<Self> {
        std::fs::create_dir_all(base).ok()?;
        let path = base.join("app-install.lock");
        // One reclaim of a stale lock; a lock that is still held fails closed.
        for _ in 0..2 {
            match std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(mut file) => {
                    use std::io::Write;
                    let _ = write!(file, "{}", std::process::id());
                    return Some(Self(path));
                }
                Err(error)
                    if error.kind() == std::io::ErrorKind::AlreadyExists
                        && !install_lock_held(&path) =>
                {
                    std::fs::remove_file(&path).ok()?;
                }
                Err(_) => return None,
            }
        }
        None
    }
}

impl Drop for InstallLock {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

enum InstallerPass {
    Stage,
    Switch { replace: bool, repair: bool },
}

#[derive(Debug, Default, PartialEq, Eq)]
struct InstallerTiming {
    verify_ms: Option<u64>,
    uninstall_ms: Option<u64>,
    install_ms: Option<u64>,
    service_switch_ms: Option<u64>,
    listen_ms: Option<u64>,
    connect_ms: Option<u64>,
}

const TIMING_PREFIX: &str = "BYCODA_TIMING ";
const SERVICE_TIMING_PREFIX: &str = "BYCODA_SERVICE_TIMING ";

fn parse_installer_timing(stderr: &str) -> InstallerTiming {
    let mut timing = InstallerTiming::default();
    for line in stderr.lines().map(str::trim) {
        if let Some(json) = line.strip_prefix(TIMING_PREFIX) {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(json) {
                timing.verify_ms = value.get("verifyMs").and_then(serde_json::Value::as_u64);
                // A one-step replacement stops the Host itself and reports that in `stopMs`.
                timing.uninstall_ms = value
                    .get("uninstallMs")
                    .and_then(serde_json::Value::as_u64)
                    .or(timing.uninstall_ms);
                timing.install_ms = value.get("installMs").and_then(serde_json::Value::as_u64);
                timing.connect_ms = value.get("connectMs").and_then(serde_json::Value::as_u64);
            }
        } else if let Some(json) = line.strip_prefix(SERVICE_TIMING_PREFIX) {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(json) {
                timing.uninstall_ms = value
                    .get("stopMs")
                    .and_then(serde_json::Value::as_u64)
                    .or(timing.uninstall_ms);
                timing.service_switch_ms = value
                    .get("serviceSwitchMs")
                    .and_then(serde_json::Value::as_u64);
                timing.listen_ms = value.get("listenMs").and_then(serde_json::Value::as_u64);
            }
        }
    }
    timing
}

/// Runs the bootstrap script against the bundled archive.
fn run_installer(
    base: &Path,
    archive: &Path,
    pass: InstallerPass,
    app_mode: bool,
    port: Option<u16>,
    lock: std::sync::Arc<InstallLock>,
) -> Result<InstallerTiming, String> {
    let windows = cfg!(windows);
    let platform = if windows {
        HostPlatform::Windows
    } else {
        HostPlatform::Unix
    };
    let script = base.join(if windows {
        "app-install.ps1"
    } else {
        "app-install.sh"
    });
    // Windows PowerShell 5.1 reads a BOM-less file in the ANSI code page.
    let body = if windows {
        format!("\u{feff}{}", bootstrap_script(platform))
    } else {
        bootstrap_script(platform)
    };
    std::fs::write(&script, body)
        .map_err(|error| format!("Could not prepare the host installer: {error}"))?;
    let mut command = installer_command(&script);
    let (stage, replace, repair) = match pass {
        InstallerPass::Stage => (true, false, false),
        InstallerPass::Switch { replace, repair } => (false, replace, repair),
    };
    command
        .env("BYCODA_HOST_ARCHIVE", archive)
        .env("BYCODA_HOST_STAGE_ONLY", if stage { "1" } else { "0" })
        .env("BYCODA_HOST_FORCE_UPGRADE", if replace { "1" } else { "0" })
        .env("BYCODA_HOST_REPAIR", if repair { "1" } else { "0" })
        .env("BYCODA_HOST_NO_SERVICE", if app_mode { "1" } else { "0" })
        // Keep verified package bytes across failed retries and app restarts.
        // Explicit SSH upgrades retain their fresh-extraction semantics.
        .env("BYCODA_HOST_REUSE_PACKAGE", "1")
        .env("BYCODA_HOST_REPORT_TIMING", "1")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped());
    if let Some(port) = port {
        command.env("BYCODA_HOST_PORT", port.to_string());
    }
    run_with_timeout(command, SCRIPT_TIMEOUT, lock, script)
}

#[cfg(windows)]
fn installer_command(script: &Path) -> Command {
    use std::os::windows::process::CommandExt;
    let mut command = Command::new("powershell.exe");
    command
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            // An uncaught error record wraps its message at the console width,
            // so the reported last line was a fragment ("...ogram. Check the
            // spelling..."). Write the message on one line instead.
            "try { & $env:BYCODA_HOST_INSTALLER; exit 0 } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }",
        ])
        .env("BYCODA_HOST_INSTALLER", script)
        // A desktop started from PowerShell 7 can pass incompatible module
        // paths to Windows PowerShell 5.1.
        .env_remove("PSModulePath")
        .creation_flags(0x08000000);
    command
}

#[cfg(not(windows))]
fn installer_command(script: &Path) -> Command {
    let mut command = Command::new("/bin/sh");
    command.arg(script);
    command
}

/// The installer's own message from its stderr. An uncaught PowerShell error
/// ends in a record (`At <script>:<line> char:<n>`, `+ CategoryInfo ...`,
/// `+ FullyQualifiedErrorId ...`); the message is the line before it.
fn installer_error(stderr: &str) -> Option<&str> {
    let is_record = |line: &str| {
        line.starts_with('+')
            || line.starts_with('~')
            || line.starts_with(TIMING_PREFIX)
            || line.starts_with(SERVICE_TIMING_PREFIX)
            || (line.starts_with("At ") && line.contains(" char:"))
    };
    stderr
        .lines()
        .map(str::trim)
        .rev()
        .find(|line| !line.is_empty() && !is_record(line))
}

fn run_with_timeout(
    mut command: Command,
    timeout: Duration,
    lock: std::sync::Arc<InstallLock>,
    script: std::path::PathBuf,
) -> Result<InstallerTiming, String> {
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            let _ = std::fs::remove_file(&script);
            return Err(format!("Could not start the host installer: {error}"));
        }
    };
    let mut stderr = child.stderr.take();
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(stderr) = stderr.as_mut() {
            let _ = std::io::Read::read_to_string(stderr, &mut text);
        }
        text
    });
    let started = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let errors = reader.join().unwrap_or_default();
                let _ = std::fs::remove_file(&script);
                if status.success() {
                    return Ok(parse_installer_timing(&errors));
                }
                return Err(installer_error(&errors)
                    .unwrap_or("The host installer failed.")
                    .to_string());
            }
            Ok(None) if started.elapsed() > timeout => {
                std::thread::spawn(move || {
                    let _lock = lock;
                    crate::harness::terminate_all(&[child.id()]);
                    let _ = child.kill();
                    // A reaped child releases the lock normally. If its exit cannot be
                    // confirmed, keep the lock until its owner process is gone or it ages out.
                    match child.wait() {
                        Ok(_) => {
                            let _ = std::fs::remove_file(&script);
                            drop(_lock);
                            let _ = reader.join();
                        }
                        Err(_) => std::mem::forget(_lock),
                    }
                });
                return Err("The host installer did not finish in time.".into());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(200)),
            Err(error) => {
                std::thread::spawn(move || {
                    let _lock = lock;
                    crate::harness::terminate_all(&[child.id()]);
                    let _ = child.kill();
                    match child.wait() {
                        Ok(_) => {
                            let _ = std::fs::remove_file(&script);
                            drop(_lock);
                            let _ = reader.join();
                        }
                        Err(_) => std::mem::forget(_lock),
                    }
                });
                return Err(error.to_string());
            }
        }
    }
}

/// The last maintenance decision written to the log. A decision repeats every
/// retry interval while nothing changes, so only a change is logged again.
static LAST_DECISION: Mutex<Option<String>> = Mutex::new(None);

/// The boot time changes with every start, so the log names only the state.
fn owner_label(owner: OwnerState, starting: bool) -> &'static str {
    match owner {
        OwnerState::Stopped => "stopped",
        OwnerState::Unknown => "unknown",
        OwnerState::Live { .. } if starting => "starting",
        OwnerState::Live { .. } => "live",
    }
}

fn log_decision(line: &str) {
    let Ok(mut last) = LAST_DECISION.lock() else {
        return;
    };
    if line.starts_with("decision=Current ") {
        // A healthy, current host is the quiet state; the next change is logged.
        *last = None;
        return;
    }
    if last.as_deref() != Some(line) {
        log::info!("bundled host: {line}");
        *last = Some(line.to_string());
    }
}

fn record(status: BundledHostStatus) {
    if let Ok(mut slot) = STATUS.lock() {
        *slot = Some(status);
    }
}

fn status_is_checking() -> bool {
    STATUS
        .lock()
        .ok()
        .and_then(|slot| slot.as_ref().map(|status| status.state == "checking"))
        .unwrap_or(false)
}

fn initial_upgrade_status(base: &Path, bundled: &str) -> Option<BundledHostStatus> {
    let installed = installed_version(base)?;
    if !is_newer(bundled, &installed) {
        return None;
    }
    Some(BundledHostStatus {
        state: "checking".into(),
        message: None,
        reason: None,
        bundled: Some(bundled.to_string()),
        installed: Some(installed),
    })
}

/// One attempt; returns the delay before another useful probe. `owner_approved`
/// is the owner's explicit confirmation to interrupt running work.
fn ensure_once(app: &AppHandle, owner_approved: bool) -> Option<Duration> {
    if crate::debug_profile::profile_id().is_some() {
        // The dev supervisor owns its child Host. Never install a system service.
        record(BundledHostStatus {
            state: "unavailable".into(),
            ..Default::default()
        });
        return None;
    }
    let bundled = app.package_info().version.to_string();
    let name = archive_name()?;
    let archive = match app.path().resource_dir() {
        Ok(dir) => dir.join("host").join(name),
        Err(_) => return None,
    };
    let (Some(base), true) = (data_dir(), archive.exists()) else {
        record(BundledHostStatus {
            state: "unavailable".into(),
            bundled: Some(bundled),
            ..Default::default()
        });
        return None;
    };
    let Some(lock) = InstallLock::acquire(&base) else {
        if owner_approved || status_is_checking() {
            record(BundledHostStatus {
                state: "deferred".into(),
                message: Some(OTHER_INSTALL.into()),
                reason: None,
                bundled: Some(bundled),
                installed: installed_version(&base),
            });
        }
        return Some(deferred_retry(OTHER_INSTALL));
    };
    let lock = std::sync::Arc::new(lock);
    let app_mode = match crate::host_lifecycle::mode(&base) {
        Ok(mode) => mode == crate::host_lifecycle::Mode::App,
        Err(error) => {
            record(BundledHostStatus {
                state: "failed".into(),
                message: Some(error),
                ..Default::default()
            });
            return Some(RETRY_INTERVAL);
        }
    };
    let installed = installed_version(&base);
    let healthy = host_healthy(&base);
    // Unlike the owner's request in Settings, this approval keeps the back-off after a failure.
    let interrupt_approved =
        owner_approved || release_approved(&base, installed.as_deref(), &bundled);
    let owner = owner_state(&base);
    let starting = !healthy && owner.starting();
    // A live Host that reports no running work is upgraded without asking, in app and
    // service mode alike; the installer below stops it only if it is still idle then.
    let activity = if !interrupt_approved && owner != OwnerState::Stopped {
        let activity = crate::host_lifecycle::activity(&base);
        if activity.unknown {
            Err(())
        } else {
            Ok(activity.count() != 0)
        }
    } else {
        admitted_activity(&base, interrupt_approved)
    };
    // Starting or repairing the service now would run into the other installer's switch.
    let job = job_pending(&base) || remote_install_running(&base);
    let decision = plan(
        installed.as_deref(),
        &bundled,
        activity,
        job,
        healthy || (app_mode && base.join("runtime-path").is_file()),
        starting,
    );
    log_decision(&format!(
        "decision={decision:?} installed={installed:?} bundled={bundled} healthy={healthy} owner={} activity={activity:?} job_pending={job} owner_approved={interrupt_approved}",
        owner_label(owner, starting),
    ));
    let status = |state: &str, message: Option<String>| BundledHostStatus {
        state: state.into(),
        reason: (state == "deferred")
            .then(|| message.as_deref().and_then(deferred_reason))
            .flatten(),
        message,
        bundled: Some(bundled.clone()),
        installed: installed.clone(),
    };
    match decision {
        Plan::Current => {
            let _ = std::fs::remove_file(base.join("bundled-host-retry.json"));
            let _ = std::fs::remove_file(base.join(APPROVED_RELEASE_FILE));
            record(status("current", None));
            // Services may be restarted or replaced while the desktop stays
            // open. Keep reconciling instead of permanently ending this worker.
            Some(RETRY_INTERVAL)
        }
        Plan::Deferred(reason) => {
            record(status("deferred", Some(reason.into())));
            Some(deferred_retry(reason))
        }
        Plan::Install | Plan::Upgrade | Plan::Repair => {
            let retry_path = base.join("bundled-host-retry.json");
            let package = match package_identity(&archive) {
                Ok(package) => package,
                Err(error) => {
                    record(status(
                        "failed",
                        Some(format!("Could not read the bundled host package: {error}")),
                    ));
                    return Some(MAX_RETRY_INTERVAL);
                }
            };
            let mut retry = RetryState::load(&retry_path, &package);
            // The back-off paces unattended retries; an explicit request runs now.
            if let Some(delay) = retry.remaining(unix_now()).filter(|_| !owner_approved) {
                record(status(
                    "deferred",
                    Some(format!(
                        "The failed host installation will retry in {} seconds.",
                        delay.as_secs()
                    )),
                ));
                return Some(delay);
            }
            let upgrade = decision == Plan::Upgrade;
            let repair = decision == Plan::Repair;
            let fast_service_start = should_try_service_start_before_repair(
                &decision,
                app_mode,
                owner,
                installed.as_deref(),
                &bundled,
                base.join("runtime-path").is_file(),
                crate::package_smoke::active(),
            );
            // An interrupted same-version install may contain the old CLI.
            // Select the verified bundled package for repair, without
            // downgrading a newer installed release. Bootstrap reuses intact
            // extracted bytes on later attempts.
            let replace = upgrade
                || (repair && installed.as_deref() == Some(bundled.as_str()))
                || (app_mode && installed.is_none() && base.join("runtime-path").is_file());
            let port = running_port(&base);
            record(status("installing", None));
            let result = (|| -> Result<Option<&str>, String> {
                if fast_service_start {
                    log::info!(
                        "bundled host: attempting service start before repair installed={installed:?} bundled={bundled}"
                    );
                    if crate::local_host::start_service()
                        && host_healthy_within(&base, Duration::from_secs(15))
                    {
                        log::info!("bundled host: started stopped service without reinstall");
                        return Ok(None);
                    }
                    log::info!(
                        "bundled host: service start did not restore a healthy host; falling back to repair"
                    );
                }
                log::info!(
                    "bundled host: installer start action={decision:?} replace={replace} repair={repair} installed={installed:?} bundled={bundled}"
                );
                let mut stage_ms: Option<u64> = None;
                let mut stage_verify_ms: Option<u64> = None;
                if owner != OwnerState::Stopped && (upgrade || repair) {
                    // Keep the install lock across both passes. The existing
                    // Host continues to serve requests during staging.
                    let stage_started = std::time::Instant::now();
                    let stage_timing = run_installer(
                        &base,
                        &archive,
                        InstallerPass::Stage,
                        app_mode,
                        port,
                        lock.clone(),
                    )?;
                    stage_ms = Some(
                        u64::try_from(stage_started.elapsed().as_millis()).unwrap_or(u64::MAX),
                    );
                    stage_verify_ms = stage_timing.verify_ms;
                }
                let downtime_started = (owner != OwnerState::Stopped).then(std::time::Instant::now);
                let stop_started = std::time::Instant::now();
                // The Host checks for new work atomically with stop admission.
                // Only a version upgrade replaces a live service Host unasked.
                if !app_mode && !interrupt_approved && owner != OwnerState::Stopped {
                    match upgrade.then(|| stop_host_if_idle(&base)) {
                        Some(IdleStop::Stopped) => {}
                        Some(IdleStop::Busy) => return Ok(Some(WAITING_FOR_SESSIONS)),
                        Some(IdleStop::Unconfirmed) | None => {
                            return Ok(Some("Could not check whether the host is busy."));
                        }
                    }
                }
                if app_mode {
                    if let Err(error) =
                        crate::host_lifecycle::stop_owned(&base, !interrupt_approved)
                    {
                        if !interrupt_approved && error.contains("still running work") {
                            return Ok(Some(WAITING_FOR_SESSIONS));
                        }
                        return Err(error);
                    }
                    if !owner_verified_stopped(&base) {
                        return Err(
                            "A Host outside this desktop still owns the data directory.".into()
                        );
                    }
                }
                let stop_ms = u64::try_from(stop_started.elapsed().as_millis()).unwrap_or(u64::MAX);
                let switch_started = std::time::Instant::now();
                let switch_timing = run_installer(
                    &base,
                    &archive,
                    InstallerPass::Switch { replace, repair },
                    app_mode,
                    port,
                    lock.clone(),
                )?;
                let switch_ms =
                    u64::try_from(switch_started.elapsed().as_millis()).unwrap_or(u64::MAX);
                if app_mode {
                    crate::host_lifecycle::ensure_child(&base, true, true)?;
                }
                let healthy_started = std::time::Instant::now();
                let healthy_after = host_healthy_within(
                    &base,
                    if app_mode {
                        HOST_BOOT_GRACE
                    } else {
                        Duration::from_secs(30)
                    },
                );
                let healthy_ms =
                    u64::try_from(healthy_started.elapsed().as_millis()).unwrap_or(u64::MAX);
                let downtime_ms = downtime_started.map(|started| {
                    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
                });
                log::info!(
                    "bundled host: installer timing action={decision:?} stage_ms={stage_ms:?} stage_verify_ms={stage_verify_ms:?} stop_ms={stop_ms} switch_ms={switch_ms} verify_ms={:?} uninstall_ms={:?} install_ms={:?} service_switch_ms={:?} listen_ms={:?} connect_ms={:?} healthy_ms={healthy_ms} downtime_ms={downtime_ms:?}",
                    switch_timing.verify_ms,
                    switch_timing.uninstall_ms,
                    switch_timing.install_ms,
                    switch_timing.service_switch_ms,
                    switch_timing.listen_ms,
                    switch_timing.connect_ms,
                );
                if installation_confirmed(
                    installed_version(&base).as_deref(),
                    &bundled,
                    healthy_after,
                ) {
                    Ok(None)
                } else {
                    Err("The host installer finished, but the expected host runtime is not running. Installation will retry.".into())
                }
            })()
            .or_else(other_install_defers);
            match &result {
                Ok(Some(reason)) => {
                    log::info!("bundled host: installation deferred: {reason}");
                    record(status("deferred", Some((*reason).into())));
                    return Some(deferred_retry(reason));
                }
                Ok(None) => log::info!(
                    "bundled host: installer result=ok action={decision:?} installed={:?}",
                    installed_version(&base)
                ),
                Err(error) => log::warn!(
                    "bundled host: installer result=failed action={decision:?} failures={} error={error}",
                    retry.failures.saturating_add(1)
                ),
            }
            match result {
                Ok(_) => {
                    let _ = std::fs::remove_file(&retry_path);
                    let _ = std::fs::remove_file(base.join(APPROVED_RELEASE_FILE));
                    record(BundledHostStatus {
                        state: if upgrade { "upgraded" } else { "installed" }.into(),
                        message: None,
                        reason: None,
                        bundled: Some(bundled.clone()),
                        installed: installed_version(&base),
                    });
                    let _ = crate::local_host::local_host_connect_blocking(app.clone());
                    Some(RETRY_INTERVAL)
                }
                Err(error) => {
                    let delay = retry.failed(unix_now());
                    if let Ok(bytes) = serde_json::to_vec(&retry) {
                        let _ = std::fs::write(&retry_path, bytes);
                    }
                    record(status("failed", Some(error)));
                    Some(delay)
                }
            }
        }
    }
}

/// Starts keeping this computer's host current in the background.
pub fn start(app: &AppHandle) {
    if app.config().identifier != RELEASE_IDENTIFIER {
        return;
    }
    if crate::debug_profile::profile_id().is_none() {
        let bundled = app.package_info().version.to_string();
        if let (Some(base), Some(name), Ok(dir)) =
            (data_dir(), archive_name(), app.path().resource_dir())
        {
            if dir.join("host").join(name).exists() {
                if let Some(checking) = initial_upgrade_status(&base, &bundled) {
                    record(checking);
                }
            }
        }
    }
    let app = app.clone();
    std::thread::spawn(move || {
        while let Some(delay) = ensure_once(&app, false) {
            std::thread::sleep(delay);
        }
    });
}

/// The latest result, for Settings → Machines.
#[tauri::command]
pub fn local_host_bundle_status() -> Option<BundledHostStatus> {
    STATUS.lock().ok().and_then(|slot| slot.clone())
}

/// Running sessions for the update confirmation. The Host's own answer comes first; when
/// it cannot give one (slow, refused, or no usable `activity`), its database still names
/// the running work. The update dialog showed "could not be checked" for an idle Host.
fn update_session_count(base: &Path) -> Option<u32> {
    let reason = match probe_lifecycle_status(base) {
        Err(LifecycleProbeError::Stopped) => return Some(0),
        Err(LifecycleProbeError::Unconfirmed) => "lifecycle probe unconfirmed",
        Ok((_, response)) => match response
            .get("activity")
            .map(|value| serde_json::from_value::<crate::host_lifecycle::Activity>(value.clone()))
        {
            Some(Ok(activity)) if !activity.unknown => return Some(activity.sessions),
            Some(Ok(_)) => "host reported unknown activity",
            Some(Err(_)) => "host activity unreadable",
            None => "host sent no activity",
        },
    };
    match host_activity(base) {
        Ok(activity) => {
            log::info!("update activity: {reason}; read the host database instead");
            Some(activity.sessions)
        }
        Err(()) => {
            log::warn!("update activity unknown: {reason}; host database unreadable");
            None
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum IdleStop {
    Stopped,
    Busy,
    Unconfirmed,
}

/// Longest wait for an idle Host to finish its graceful stop before the installer runs.
const IDLE_STOP_WAIT: Duration = Duration::from_secs(30);

/// Asks the live Host to stop only if it runs no session, shell or automation. The Host
/// checks and stops in one step, so nothing started after an earlier read is cut off.
/// Its lifecycle stop exits 0, which no service supervisor restarts.
fn stop_host_if_idle(base: &Path) -> IdleStop {
    let Some(state) = std::fs::read_to_string(base.join("running.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
    else {
        return IdleStop::Unconfirmed;
    };
    let (Some(port), Some(secret)) = (
        state["port"]
            .as_u64()
            .filter(|port| (1..=65535).contains(port)),
        state["secret"].as_str(),
    ) else {
        return IdleStop::Unconfirmed;
    };
    match ureq::post(&format!("http://127.0.0.1:{port}/lifecycle"))
        .timeout(Duration::from_secs(5))
        .set("Authorization", &format!("Bearer {secret}"))
        .set("Content-Type", "application/json")
        .send_string(r#"{"action":"stop","ifIdle":true}"#)
    {
        Ok(_) => {}
        Err(ureq::Error::Status(409, _)) => return IdleStop::Busy,
        Err(error) => {
            log::warn!("bundled host: idle stop unconfirmed: {error}");
            return IdleStop::Unconfirmed;
        }
    }
    let deadline = std::time::Instant::now() + IDLE_STOP_WAIT;
    while !owner_verified_stopped(base) && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    // The Host accepted the stop; the installer's own service stop finishes a slow drain.
    IdleStop::Stopped
}

/// A single authenticated local lifecycle read, including when the old Host is not paired.
#[tauri::command]
pub async fn local_host_update_activity() -> Result<Option<u32>, String> {
    crate::harness::run_blocking("local_host_update_activity", || {
        Ok(crate::local_host::host_data_dir()
            .as_deref()
            .and_then(update_session_count))
    })
    .await
}

/// Updates this computer's host now, from Settings → Machines. The caller
/// has shown the owner that running sessions and shells are interrupted.
#[tauri::command]
pub async fn local_host_bundle_update(app: AppHandle) -> Result<Option<BundledHostStatus>, String> {
    crate::harness::run_blocking("local_host_bundle_update", move || {
        if app.config().identifier != RELEASE_IDENTIFIER {
            return Err("Only the installed app can update this computer's host.".into());
        }
        ensure_once(&app, true);
        Ok(local_host_bundle_status())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installer_error_shows_the_message_not_the_powershell_record() {
        // The update dialog showed "+ FullyQualifiedErrorId : Could not stop ...".
        let stderr = "The old host did not finish shutting down; service paths were preserved.\r\n\
            Could not stop the old host service.\r\n\
            At C:\\Users\\me\\AppData\\Local\\Temp\\bootstrap.ps1:138 char:36\r\n\
            +     if ($LASTEXITCODE -ne 0) { throw 'Could not stop the old host service.' }\r\n\
            +                                ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n    \
            + CategoryInfo          : OperationStopped: (Could not stop the old host service.:String) [], RuntimeException\r\n    \
            + FullyQualifiedErrorId : Could not stop the old host service.\r\n\r\n";
        assert_eq!(
            installer_error(stderr),
            Some("Could not stop the old host service.")
        );
        assert_eq!(installer_error("plain failure\n"), Some("plain failure"));
        assert_eq!(installer_error("  \n"), None);
    }

    #[test]
    fn live_replacement_stages_before_either_stop_and_switches_after_both() {
        let source = include_str!("bundled_host.rs");
        let (_, ensure) = source.split_once("fn ensure_once(").unwrap();
        let (ensure, _) = ensure.split_once("pub fn start(").unwrap();
        let stage = ensure.find("InstallerPass::Stage").unwrap();
        let switch = ensure.find("InstallerPass::Switch").unwrap();
        for stop in ["stop_host_if_idle(&base)", "stop_owned(&base,"] {
            let stop = ensure.find(stop).unwrap();
            assert!(stage < stop && stop < switch);
        }
        assert!(ensure[stage..switch].contains("WAITING_FOR_SESSIONS"));
    }

    #[cfg(windows)]
    #[test]
    fn installer_runs_without_inherited_module_paths_and_reports_whole_errors() {
        // A desktop started from PowerShell 7 failed every upgrade with
        // "ogram. Check the spelling of the name...": Get-FileHash was not
        // recognized, and the wrapped message lost its first line.
        let script =
            std::env::temp_dir().join(format!("bycoda-installer-{}.ps1", uuid::Uuid::new_v4()));
        std::fs::write(
            &script,
            "$ErrorActionPreference = 'Stop'\r\nGet-FileHash -LiteralPath $PSCommandPath | Out-Null\r\nGet-BycodaMissingCommand\r\n",
        )
        .unwrap();
        let mut command = installer_command(&script);
        assert!(command
            .get_envs()
            .any(|(key, value)| key == "PSModulePath" && value.is_none()));
        let output = crate::fs::output_with_timeout(&mut command, Duration::from_secs(120));
        let _ = std::fs::remove_file(&script);
        let output = output.unwrap();
        assert!(!output.status.success());
        let stderr = String::from_utf8_lossy(&output.stderr);
        let error = installer_error(&stderr).unwrap();
        // The wrapped record's last line never named the command.
        assert!(error.contains("'Get-BycodaMissingCommand'"), "{error}");
    }

    #[test]
    fn a_one_step_replacement_reports_its_stop_as_the_uninstall_phase() {
        let timing = parse_installer_timing(
            "BYCODA_SERVICE_TIMING {\"stopMs\":700,\"serviceSwitchMs\":420,\"listenMs\":910}\n\
             BYCODA_TIMING {\"verifyMs\":310,\"installMs\":2100,\"connectMs\":40}\n",
        );
        assert_eq!(timing.uninstall_ms, Some(700));
        assert_eq!(timing.install_ms, Some(2100));
    }

    #[test]
    fn losing_the_install_lock_to_another_computer_is_a_wait_not_a_failure() {
        // The 0.7.98 update reported this as a failed update although the Host was updated.
        let script = include_str!("remote_bootstrap.ps1");
        assert!(script.contains(SCRIPT_LOCK_BUSY));
        assert_eq!(
            other_install_defers(format!("{SCRIPT_LOCK_BUSY}. Try again shortly.")),
            Ok(Some(OTHER_INSTALL))
        );
        assert_eq!(
            other_install_defers("Disk full".into()),
            Err("Disk full".into())
        );
    }

    #[cfg(windows)]
    #[test]
    fn sees_another_installer_only_while_it_holds_the_script_lock() {
        use std::os::windows::fs::OpenOptionsExt;
        let base = scratch("remote-install-lock");
        std::fs::create_dir_all(&base).unwrap();
        assert!(!remote_install_running(&base));
        let lock = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .share_mode(0)
            .open(base.join("install.lock"))
            .unwrap();
        assert!(remote_install_running(&base));
        drop(lock);
        // The script leaves the file behind; only an open handle means a running installer.
        assert!(!remote_install_running(&base));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn another_install_is_rechecked_soon_so_its_notice_clears() {
        // The notice stayed up to an hour after the other installer had finished.
        assert_eq!(deferred_retry(OTHER_INSTALL), OTHER_INSTALL_POLL);
        assert!(OTHER_INSTALL_POLL < RETRY_INTERVAL);
        assert_eq!(deferred_retry(HOST_STARTING), HOST_BOOT_GRACE);
        assert_eq!(deferred_retry(WAITING_FOR_SESSIONS), RETRY_INTERVAL);
        assert_eq!(
            deferred_reason(WAITING_FOR_SESSIONS).as_deref(),
            Some("waiting-for-sessions")
        );
        assert_eq!(deferred_reason(OTHER_INSTALL), None);
        assert_eq!(deferred_reason(HOST_STARTING), None);
        assert!(matches!(
            plan(Some("0.7.8"), "0.7.9", Ok(false), true, true, false),
            Plan::Deferred(OTHER_INSTALL)
        ));
    }

    #[test]
    fn installer_completion_requires_the_expected_live_release() {
        assert!(installation_confirmed(Some("0.6.75"), "0.6.75", true));
        assert!(installation_confirmed(Some("0.6.76"), "0.6.75", true));
        assert!(!installation_confirmed(Some("0.6.71"), "0.6.75", true));
        assert!(!installation_confirmed(Some("0.6.75"), "0.6.75", false));
        assert!(!installation_confirmed(None, "0.6.75", true));
        assert!(!installation_confirmed(Some("unknown"), "0.6.75", true));
        assert!(!installation_confirmed(Some("0.6.75"), "unknown", true));
    }

    #[test]
    fn missing_version_metadata_does_not_bypass_the_activity_gate() {
        assert_eq!(
            plan(None, "0.6.75", Ok(true), false, false, false),
            Plan::Deferred(WAITING_FOR_SESSIONS)
        );
        assert_eq!(
            plan(None, "0.6.75", Err(()), false, false, false),
            Plan::Deferred("Could not check whether the host is busy.")
        );
    }

    #[test]
    fn failed_installs_back_off_and_cap_at_one_hour() {
        let mut retry = RetryState::default();
        let delays: Vec<u64> = (0..8).map(|_| retry.failed(1_000).as_secs()).collect();
        assert_eq!(delays, vec![300, 600, 1200, 2400, 3600, 3600, 3600, 3600]);
        assert_eq!(retry_delay(u32::MAX), MAX_RETRY_INTERVAL);
    }

    #[test]
    fn retry_deadline_survives_restarts_but_a_new_package_resets_it() {
        let base = scratch("retry-state");
        let path = base.join("retry.json");
        let mut retry = RetryState::load(&path, "package-a");
        retry.failed(1_000);
        retry.failed(1_300);
        std::fs::write(&path, serde_json::to_vec(&retry).unwrap()).unwrap();
        let resumed = RetryState::load(&path, "package-a");
        assert_eq!(resumed.remaining(1_400), Some(Duration::from_secs(500)));
        assert_eq!(resumed.remaining(1_900), None);
        assert_eq!(resumed.failures, 2);
        let changed = RetryState::load(&path, "package-b");
        assert_eq!(changed.remaining(1_400), None);
        assert_eq!(changed.failures, 0);
        std::fs::write(&path, "interrupted write").unwrap();
        assert_eq!(RetryState::load(&path, "package-a").failures, 0);
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn package_identity_changes_even_for_a_same_version_rebuild() {
        let base = scratch("retry-package");
        let archive = base.join("host.zip");
        std::fs::write(&archive, "first build").unwrap();
        let first = package_identity(&archive).unwrap();
        assert_eq!(first, package_identity(&archive).unwrap());
        std::fs::write(&archive, "second build").unwrap();
        assert_ne!(first, package_identity(&archive).unwrap());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn lifecycle_response_preserves_large_dirty_source_identity() {
        let identity = serde_json::json!({
            "pid": 77,
            "buildIdentity": {
                "buildId": "isolated-dirty-source",
                "sourceFingerprint": "source-fingerprint",
                "dirtyPaths": (0..750).map(|i| serde_json::json!({
                    "path": format!("src/features/verification/changed-surface-{i}.tsx"),
                    "status": "M "
                })).collect::<Vec<_>>()
            }
        });
        let body = serde_json::to_vec(&identity).unwrap();
        assert!(body.len() > 4096);
        assert_eq!(read_lifecycle_response(body.as_slice()).unwrap(), identity);
    }

    #[test]
    fn lifecycle_response_rejects_oversized_truncated_and_failed_reads() {
        struct FailedRead;
        impl std::io::Read for FailedRead {
            fn read(&mut self, _buffer: &mut [u8]) -> std::io::Result<usize> {
                Err(std::io::Error::other("isolated read failure"))
            }
        }
        for result in [
            read_lifecycle_response(std::io::repeat(b' ')),
            read_lifecycle_response(
                br#"{"pid":77,"buildIdentity":{"buildId":"truncated""#.as_slice(),
            ),
            read_lifecycle_response(FailedRead),
        ] {
            assert_eq!(result, Err(LifecycleProbeError::Unconfirmed));
        }
        let mut boundary = b"{}".to_vec();
        boundary.resize(MAX_LIFECYCLE_RESPONSE_BYTES, b' ');
        assert_eq!(
            read_lifecycle_response(boundary.as_slice()).unwrap(),
            serde_json::json!({})
        );
        boundary.push(b' ');
        assert_eq!(
            read_lifecycle_response(boundary.as_slice()),
            Err(LifecycleProbeError::Unconfirmed)
        );
    }

    #[test]
    fn lifecycle_probe_distinguishes_missing_and_unreadable_records() {
        let base = std::env::temp_dir().join(format!("bycoda-probe-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&base).unwrap();
        assert_eq!(
            probe_lifecycle_status(&base),
            Err(LifecycleProbeError::Stopped)
        );
        assert_eq!(update_session_count(&base), Some(0));
        std::fs::write(base.join("running.json"), "{").unwrap();
        assert_eq!(
            probe_lifecycle_status(&base),
            Err(LifecycleProbeError::Unconfirmed)
        );
        assert_eq!(update_session_count(&base), None);
        // The update dialog said "could not be checked" while the Host was only slow.
        let connection = rusqlite::Connection::open(base.join("host.db")).unwrap();
        connection
            .execute_batch(
                "create table sessions (status text, shell_running integer);
                 create table automation_runs (value text);
                 insert into sessions values ('running', 0), ('idle', 1);",
            )
            .unwrap();
        assert_eq!(update_session_count(&base), Some(1));
        drop(connection);
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn missing_or_refused_lifecycle_never_overrides_live_or_unknown_owner() {
        let base = scratch("owner-probe");
        let db = rusqlite::Connection::open(base.join("owner.db")).unwrap();
        db.execute_batch("BEGIN EXCLUSIVE").unwrap();
        std::fs::write(base.join("owner.lock"), r#"{"version":2,"pid":123}"#).unwrap();
        assert_eq!(
            probe_lifecycle_status(&base),
            Err(LifecycleProbeError::Unconfirmed)
        );
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        std::fs::write(
            base.join("running.json"),
            format!(r#"{{"port":{port},"secret":"test"}}"#),
        )
        .unwrap();
        assert_eq!(
            probe_lifecycle_status(&base),
            Err(LifecycleProbeError::Unconfirmed)
        );
        drop(db);
        assert_eq!(
            probe_lifecycle_status(&base),
            Err(LifecycleProbeError::Stopped)
        );
        std::fs::write(base.join("owner.lock"), "not valid").unwrap();
        assert_eq!(
            probe_lifecycle_status(&base),
            Err(LifecycleProbeError::Unconfirmed)
        );
        std::fs::write(base.join("owner.lock"), "123").unwrap();
        assert_eq!(
            probe_lifecycle_status(&base),
            Err(LifecycleProbeError::Unconfirmed)
        );
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn automatic_updates_admit_fresh_only_and_preserve_installed_stop_intent() {
        let base = scratch("automatic-authority");
        assert_eq!(automatic_activity(&base), Ok(false));
        assert_eq!(
            plan(
                None,
                "0.6.75",
                automatic_activity(&base),
                false,
                false,
                false
            ),
            Plan::Install
        );
        std::fs::write(base.join("runtime-path"), "stopped-runtime").unwrap();
        for installed in [None, Some("0.6.74"), Some("0.6.75")] {
            assert!(matches!(
                plan(
                    installed,
                    "0.6.75",
                    automatic_activity(&base),
                    false,
                    false,
                    false
                ),
                Plan::Deferred(_)
            ));
        }
        // The owner's confirmation admits the same profile that automation defers.
        for (installed, expected) in [
            (Some("0.6.74"), Plan::Upgrade),
            (Some("0.6.75"), Plan::Repair),
        ] {
            assert_eq!(
                plan(
                    installed,
                    "0.6.75",
                    admitted_activity(&base, true),
                    false,
                    false,
                    false
                ),
                expected
            );
        }
        assert_eq!(admitted_activity(&base, false), automatic_activity(&base));
        // Owner-directed repair/upgrade retains the existing verified-idle plan.
        assert_eq!(
            plan(Some("0.6.75"), "0.6.75", Ok(false), false, false, false),
            Plan::Repair
        );
        assert_eq!(
            plan(Some("0.6.74"), "0.6.75", Ok(false), false, false, false),
            Plan::Upgrade
        );
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn idle_stop_keeps_a_busy_host_and_stops_only_an_idle_one() {
        use std::io::{Read, Write};
        // An idle Host asked for a second confirmation after "Install and restart".
        let base = scratch("idle-stop");
        assert_eq!(stop_host_if_idle(&base), IdleStop::Unconfirmed);
        for (status, expected) in [
            ("409 Conflict", IdleStop::Busy),
            ("200 OK", IdleStop::Stopped),
        ] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            std::fs::write(
                base.join("running.json"),
                format!(r#"{{"port":{port},"secret":"test"}}"#),
            )
            .unwrap();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut request = Vec::new();
                let mut buffer = [0; 512];
                while !request.ends_with(br#"{"action":"stop","ifIdle":true}"#) {
                    let count = stream.read(&mut buffer).unwrap();
                    assert!(count > 0);
                    request.extend_from_slice(&buffer[..count]);
                }
                write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
                .unwrap();
            });
            assert_eq!(stop_host_if_idle(&base), expected);
            server.join().unwrap();
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn update_activity_reads_the_database_when_the_host_answers_without_activity() {
        use std::io::{Read, Write};
        // An idle Host answered the probe, yet the update dialog said "could not be checked".
        let base = scratch("update-activity");
        let connection = rusqlite::Connection::open(base.join("host.db")).unwrap();
        connection
            .execute_batch(
                "create table sessions (status text, shell_running integer);
                 create table automation_runs (value text);
                 insert into sessions values ('running', 0), ('running', 0), ('idle', 0);",
            )
            .unwrap();
        for body in [r#"{"pid":1}"#, r#"{"pid":1,"activity":null}"#] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            std::fs::write(
                base.join("running.json"),
                format!(r#"{{"port":{port},"secret":"test"}}"#),
            )
            .unwrap();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut request = Vec::new();
                let mut buffer = [0; 512];
                while !request.ends_with(br#"{"action":"status"}"#) {
                    let count = stream.read(&mut buffer).unwrap();
                    assert!(count > 0);
                    request.extend_from_slice(&buffer[..count]);
                }
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                )
                .unwrap();
            });
            assert_eq!(update_session_count(&base), Some(2));
            server.join().unwrap();
        }
        drop(connection);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn lifecycle_probe_does_not_report_a_slow_host_as_stopped() {
        use std::net::TcpListener;
        let base = std::env::temp_dir().join(format!("bycoda-probe-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&base).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::fs::write(
            base.join("running.json"),
            format!(r#"{{"port":{port},"secret":"test"}}"#),
        )
        .unwrap();
        let server = std::thread::spawn(move || {
            let (_stream, _) = listener.accept().unwrap();
            std::thread::sleep(Duration::from_secs(3));
        });
        assert_eq!(
            probe_lifecycle_status(&base),
            Err(LifecycleProbeError::Unconfirmed)
        );
        server.join().unwrap();
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn health_requires_the_serving_version_to_match_selected_runtime_metadata() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let base = scratch("live-version");
        let runtime = base.join("runtime").join("0.6.75-win32-x64-local");
        std::fs::create_dir_all(&runtime).unwrap();
        std::fs::write(base.join("runtime-path"), runtime.to_str().unwrap()).unwrap();
        std::fs::write(runtime.join("version.json"), r#"{"version":"0.6.75"}"#).unwrap();
        for actual_version in [Some("0.6.71"), Some("0.6.75"), None] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            std::fs::write(
                base.join("running.json"),
                format!(r#"{{"port":{port},"pid":77,"secret":"test"}}"#),
            )
            .unwrap();
            let mut response = serde_json::json!({
                "pid": 77,
                "runtime": runtime.join("host.mjs"),
            });
            if let Some(version) = actual_version {
                response["version"] = version.into();
            }
            let body = response.to_string();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut request = Vec::new();
                let mut buffer = [0; 512];
                while !request.ends_with(br#"{"action":"status"}"#) {
                    let count = stream.read(&mut buffer).unwrap();
                    assert!(count > 0);
                    request.extend_from_slice(&buffer[..count]);
                }
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                )
                .unwrap();
                stream.flush().unwrap();
            });
            let healthy = host_healthy(&base);
            server.join().unwrap();
            assert_eq!(healthy, actual_version == Some("0.6.75"));
        }
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn installs_a_missing_host_and_upgrades_only_an_idle_older_one() {
        assert_eq!(
            plan(None, "0.5.54", Ok(false), false, false, false),
            Plan::Install
        );
        assert_eq!(
            plan(Some("0.5.53"), "0.5.54", Ok(false), false, true, false),
            Plan::Upgrade
        );
        assert!(matches!(
            plan(Some("0.5.53"), "0.5.54", Ok(true), false, true, false),
            Plan::Deferred(_)
        ));
    }

    #[test]
    fn a_confirmed_update_covers_only_its_own_release() {
        let base = scratch("approved-release");
        std::fs::write(base.join(APPROVED_RELEASE_FILE), "0.5.54").unwrap();
        // The confirmed release replaces a busy older Host, and nothing else does.
        assert!(release_approved(&base, Some("0.5.53"), "0.5.54"));
        assert!(!release_approved(&base, Some("0.5.53"), "0.5.55"));
        assert!(!release_approved(&base, Some("0.5.54"), "0.5.54"));
        assert!(!release_approved(&base, None, "0.5.54"));
        assert!(!release_approved(
            &scratch("unapproved"),
            Some("0.5.53"),
            "0.5.54"
        ));
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn never_downgrades_or_reinstalls_the_same_version() {
        assert_eq!(
            plan(Some("0.5.54"), "0.5.54", Ok(false), false, true, false),
            Plan::Current
        );
        assert_eq!(
            plan(Some("0.6.0"), "0.5.54", Ok(false), false, true, false),
            Plan::Current
        );
        assert_eq!(
            plan(Some("0.5.100"), "0.5.54", Ok(false), false, true, false),
            Plan::Current
        );
    }

    #[test]
    fn waits_when_activity_is_unreadable_or_another_update_runs() {
        assert!(matches!(
            plan(Some("0.5.53"), "0.5.54", Err(()), false, false, false),
            Plan::Deferred(_)
        ));
        assert!(matches!(
            plan(None, "0.5.54", Ok(false), true, false, false),
            Plan::Deferred(_)
        ));
        // Same version stays current even when the database cannot be read.
        assert_eq!(
            plan(Some("0.5.54"), "0.5.54", Err(()), false, true, false),
            Plan::Current
        );
    }

    #[test]
    fn repairs_an_unhealthy_current_host_only_after_activity_is_known_idle() {
        assert_eq!(
            plan(Some("0.5.54"), "0.5.54", Ok(false), false, false, false),
            Plan::Repair
        );
        assert_eq!(
            plan(Some("0.6.0"), "0.5.54", Ok(false), false, false, false),
            Plan::Repair
        );
        assert!(matches!(
            plan(Some("0.5.54"), "0.5.54", Err(()), false, false, false),
            Plan::Deferred(_)
        ));
        assert!(matches!(
            plan(Some("0.5.54"), "0.5.54", Ok(true), false, false, false),
            Plan::Deferred(_)
        ));
        assert!(matches!(
            plan(Some("0.5.54"), "0.5.54", Ok(false), true, false, false),
            Plan::Deferred(_)
        ));
    }

    #[cfg(windows)]
    #[test]
    fn windows_same_runtime_repair_restores_prior_registration_and_reports_recovery_failures() {
        let base = scratch("repair-rollback");
        let runtime = base.join("runtime").join("0.9.0-win32-x64-fixture");
        let bin = base.join("bin");
        std::fs::create_dir_all(&runtime).unwrap();
        std::fs::create_dir_all(&bin).unwrap();

        // Locate node.exe on PATH and copy into the isolated temp runtime so the
        // script executes only inside the temp folder and never touches the real Host.
        let where_out = crate::fs::output_with_timeout(
            Command::new("where.exe").arg("node.exe"),
            Duration::from_secs(60),
        )
        .unwrap();
        assert!(where_out.status.success(), "node.exe required on PATH");
        let node_src = String::from_utf8_lossy(&where_out.stdout)
            .lines()
            .next()
            .unwrap()
            .trim()
            .to_string();
        std::fs::copy(&node_src, runtime.join("node.exe")).unwrap();

        let state_file = base.join("registered.txt");
        let calls_file = base.join("calls.log");
        let fail_once_flag = base.join("fail-install-once");
        let fail_second_install_flag = base.join("fail-second-install");
        let fake_host = r#"
import fs from 'node:fs';
const args = process.argv.slice(2);
const stateFile = process.env.BYCODA_TEST_STATE;
const callsFile = process.env.BYCODA_TEST_CALLS;
const failOnce = process.env.BYCODA_TEST_FAIL_ONCE;
const failUninstall = process.env.BYCODA_TEST_FAIL_UNINSTALL === '1';
const keepStateOnUninstall = process.env.BYCODA_TEST_KEEP_STATE_ON_UNINSTALL === '1';
const failSecondInstall = process.env.BYCODA_TEST_FAIL_SECOND_INSTALL;
const failInstall = process.env.BYCODA_TEST_FAIL_INSTALL === '1';
const failConn = process.env.BYCODA_TEST_FAIL_CONN === '1';
if (callsFile) fs.appendFileSync(callsFile, `${args.join(' ')}\n`, 'utf8');
if (args[0] === 'service' && args[1] === 'uninstall') {
  if (!keepStateOnUninstall) {
    try { fs.unlinkSync(stateFile); } catch {}
  }
  if (failUninstall) process.exit(1);
  process.exit(0);
}
if (args[0] === 'service' && args[1] === 'install') {
  if (failInstall) process.exit(1);
  if (failOnce && fs.existsSync(failOnce)) {
    fs.unlinkSync(failOnce);
    process.exit(1);
  }
  if (failSecondInstall && fs.existsSync(failSecondInstall)) {
    const count = Number(fs.readFileSync(failSecondInstall, 'utf8').trim() || '0') + 1;
    fs.writeFileSync(failSecondInstall, String(count), 'utf8');
    if (count >= 2) process.exit(1);
  }
  const portIndex = args.indexOf('--port');
  const port = portIndex >= 0 ? args[portIndex + 1] : '3776';
  fs.writeFileSync(stateFile, `${process.argv[1]}|${port}`, 'utf8');
  console.log(JSON.stringify({ port: Number(port) }));
  process.exit(0);
}
if (args[0] === 'connection-info') {
  if (failConn) process.exit(1);
  console.log(JSON.stringify({ port: 41234 }));
  process.exit(0);
}
"#;
        let host_mjs = runtime.join("host.mjs");
        std::fs::write(&host_mjs, fake_host).unwrap();
        std::fs::write(
            base.join("runtime-path"),
            runtime.to_string_lossy().as_bytes(),
        )
        .unwrap();
        std::fs::write(&state_file, format!("{}|41234", host_mjs.to_string_lossy())).unwrap();

        let raw_script = bootstrap_script(HostPlatform::Windows);
        let target_needle =
            "$base = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.bycoda-host'";
        assert!(raw_script.contains(target_needle));
        let isolated_script = raw_script.replace(
            target_needle,
            &format!("$base = '{}'", base.to_string_lossy().replace('\'', "''")),
        );
        assert!(!isolated_script.contains("GetFolderPath('UserProfile')"));
        let script_path = base.join("isolated-bootstrap.ps1");
        std::fs::write(&script_path, format!("\u{feff}{isolated_script}")).unwrap();

        // 1. Fail service install once on same-runtime repair -> old registration and port restored.
        std::fs::write(&fail_once_flag, "1").unwrap();
        let mut cmd = installer_command(&script_path);
        cmd.env("BYCODA_HOST_ARCHIVE", "bundled-fixture")
            .env("BYCODA_HOST_FORCE_UPGRADE", "0")
            .env("BYCODA_HOST_REPAIR", "1")
            .env("BYCODA_HOST_PORT", "41234")
            .env("BYCODA_TEST_STATE", &state_file)
            .env("BYCODA_TEST_FAIL_ONCE", &fail_once_flag);
        let output = crate::fs::output_with_timeout(&mut cmd, Duration::from_secs(60)).unwrap();
        assert!(!output.status.success());
        assert_eq!(
            std::fs::read_to_string(&state_file).unwrap(),
            format!("{}|41234", host_mjs.to_string_lossy())
        );

        // 2. Same-runtime install succeeds then connection-info fails while a second install would fail ->
        // keep the working registration instead of tearing it down and reinstalling.
        std::fs::write(&calls_file, "").unwrap();
        std::fs::write(&fail_second_install_flag, "0").unwrap();
        let mut cmd = installer_command(&script_path);
        cmd.env("BYCODA_HOST_ARCHIVE", "bundled-fixture")
            .env("BYCODA_HOST_FORCE_UPGRADE", "0")
            .env("BYCODA_HOST_REPAIR", "1")
            .env("BYCODA_HOST_PORT", "41234")
            .env("BYCODA_TEST_STATE", &state_file)
            .env("BYCODA_TEST_CALLS", &calls_file)
            .env("BYCODA_TEST_FAIL_SECOND_INSTALL", &fail_second_install_flag)
            .env("BYCODA_TEST_FAIL_CONN", "1");
        let output = crate::fs::output_with_timeout(&mut cmd, Duration::from_secs(60)).unwrap();
        assert!(!output.status.success());
        assert_eq!(
            std::fs::read_to_string(&state_file).unwrap(),
            format!("{}|41234", host_mjs.to_string_lossy())
        );
        assert_eq!(
            std::fs::read_to_string(&fail_second_install_flag)
                .unwrap()
                .trim(),
            "1",
            "working same-runtime registration must not be uninstalled and reinstalled"
        );
        let calls = std::fs::read_to_string(&calls_file).unwrap();
        assert_eq!(calls.matches("service uninstall").count(), 1, "{calls}");
        assert_eq!(calls.matches("service install").count(), 1, "{calls}");

        // 3. Uninstall fails halfway every time (real exit 1, old host stopped) ->
        // rollback installs the previous service directly without being blocked by a second uninstall.
        std::fs::write(&calls_file, "").unwrap();
        let mut cmd = installer_command(&script_path);
        cmd.env("BYCODA_HOST_ARCHIVE", "bundled-fixture")
            .env("BYCODA_HOST_FORCE_UPGRADE", "0")
            .env("BYCODA_HOST_REPAIR", "1")
            .env("BYCODA_HOST_PORT", "41234")
            .env("BYCODA_TEST_STATE", &state_file)
            .env("BYCODA_TEST_CALLS", &calls_file)
            .env("BYCODA_TEST_FAIL_UNINSTALL", "1")
            .env("BYCODA_TEST_FAIL_CONN", "1");
        let output = crate::fs::output_with_timeout(&mut cmd, Duration::from_secs(60)).unwrap();
        assert!(!output.status.success());
        assert_eq!(
            std::fs::read_to_string(&state_file).unwrap(),
            format!("{}|41234", host_mjs.to_string_lossy())
        );

        // 4. Uninstall fails with real exit 1 while the old host may still be running
        // (live PID in running.json or connection-info answers) -> skip reinstall so two Hosts never run.
        let running_json = base.join("running.json");
        std::fs::write(
            &running_json,
            format!(r#"{{"pid":{}}}"#, std::process::id()),
        )
        .unwrap();
        std::fs::write(&calls_file, "").unwrap();
        let mut cmd = installer_command(&script_path);
        cmd.env("BYCODA_HOST_ARCHIVE", "bundled-fixture")
            .env("BYCODA_HOST_FORCE_UPGRADE", "0")
            .env("BYCODA_HOST_REPAIR", "1")
            .env("BYCODA_HOST_PORT", "41234")
            .env("BYCODA_TEST_STATE", &state_file)
            .env("BYCODA_TEST_CALLS", &calls_file)
            .env("BYCODA_TEST_FAIL_UNINSTALL", "1")
            .env("BYCODA_TEST_KEEP_STATE_ON_UNINSTALL", "1")
            .env("BYCODA_TEST_FAIL_CONN", "1");
        let output = crate::fs::output_with_timeout(&mut cmd, Duration::from_secs(60)).unwrap();
        assert!(!output.status.success());
        let calls = std::fs::read_to_string(&calls_file).unwrap();
        assert_eq!(calls.matches("service uninstall").count(), 1, "{calls}");
        assert_eq!(calls.matches("service install").count(), 0, "{calls}");
        std::fs::remove_file(&running_json).unwrap();

        // 4b. Uninstall fails with real exit 1 while connection-info still answers -> skip reinstall.
        std::fs::write(&calls_file, "").unwrap();
        let mut cmd = installer_command(&script_path);
        cmd.env("BYCODA_HOST_ARCHIVE", "bundled-fixture")
            .env("BYCODA_HOST_FORCE_UPGRADE", "0")
            .env("BYCODA_HOST_REPAIR", "1")
            .env("BYCODA_HOST_PORT", "41234")
            .env("BYCODA_TEST_STATE", &state_file)
            .env("BYCODA_TEST_CALLS", &calls_file)
            .env("BYCODA_TEST_FAIL_UNINSTALL", "1")
            .env("BYCODA_TEST_KEEP_STATE_ON_UNINSTALL", "1");
        let output = crate::fs::output_with_timeout(&mut cmd, Duration::from_secs(60)).unwrap();
        assert!(!output.status.success());
        let calls = std::fs::read_to_string(&calls_file).unwrap();
        assert_eq!(calls.matches("service uninstall").count(), 1, "{calls}");
        assert_eq!(calls.matches("service install").count(), 0, "{calls}");

        // 5. Recovery failure itself is reported instead of silently swallowed.
        let mut cmd = installer_command(&script_path);
        cmd.env("BYCODA_HOST_ARCHIVE", "bundled-fixture")
            .env("BYCODA_HOST_FORCE_UPGRADE", "0")
            .env("BYCODA_HOST_REPAIR", "1")
            .env("BYCODA_HOST_PORT", "41234")
            .env("BYCODA_TEST_STATE", &state_file)
            .env("BYCODA_TEST_FAIL_INSTALL", "1")
            .env("BYCODA_TEST_FAIL_CONN", "1");
        let output = crate::fs::output_with_timeout(&mut cmd, Duration::from_secs(60)).unwrap();
        assert!(!output.status.success());
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(stderr.contains("Host recovery failed:"), "{stderr}");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn compares_release_versions_numerically() {
        assert!(is_newer("0.5.10", "0.5.9"));
        assert!(!is_newer("0.5.9", "0.5.10"));
        assert!(is_newer("1.0.0", "0.99.99"));
        assert!(!is_newer("garbage", "0.5.1"));
    }

    fn scratch(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "bycoda-bundled-host-{label}-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// An installed, idle profile whose Host is not answering.
    fn installed_idle_profile(label: &str) -> PathBuf {
        let base = scratch(label);
        std::fs::write(base.join("runtime-path"), "installed-runtime").unwrap();
        rusqlite::Connection::open(base.join("host.db"))
            .unwrap()
            .execute_batch("create table sessions (status text, shell_running integer);")
            .unwrap();
        base
    }

    fn write_sentinel(base: &Path, started_at: u64) {
        std::fs::write(
            base.join("owner.lock"),
            format!(r#"{{"version":2,"pid":123,"nonce":"n","startedAt":{started_at}}}"#),
        )
        .unwrap();
    }

    #[test]
    fn a_booting_host_is_starting_and_is_never_repaired() {
        let base = installed_idle_profile("booting");
        // A booting Host holds the lease and has written no lifecycle state yet.
        let lease = rusqlite::Connection::open(base.join("owner.db")).unwrap();
        lease.execute_batch("BEGIN EXCLUSIVE").unwrap();
        let now = unix_now_ms();
        write_sentinel(&base, now);
        let owner = owner_state(&base);
        assert_eq!(
            owner,
            OwnerState::Live {
                started_at: Some(now)
            }
        );
        assert!(owner.starting());
        assert_eq!(
            probe_lifecycle_status(&base),
            Err(LifecycleProbeError::Unconfirmed)
        );
        assert!(!host_healthy(&base));
        for installed in ["0.6.74", "0.6.75"] {
            // Neither automatic maintenance nor the owner's approval replaces it.
            for activity in [automatic_activity(&base), admitted_activity(&base, true)] {
                assert_eq!(
                    plan(
                        Some(installed),
                        "0.6.75",
                        activity,
                        false,
                        false,
                        owner.starting()
                    ),
                    Plan::Deferred(HOST_STARTING)
                );
            }
        }

        // Past the grace it is unhealthy, but a live owner still cannot be read as idle.
        let grace = u64::try_from(HOST_BOOT_GRACE.as_millis()).unwrap();
        write_sentinel(&base, now - grace - 1_000);
        let overdue = owner_state(&base);
        assert!(matches!(overdue, OwnerState::Live { .. }));
        assert!(!overdue.starting());
        assert_eq!(automatic_activity(&base), Err(()));
        assert_eq!(
            plan(
                Some("0.6.75"),
                "0.6.75",
                automatic_activity(&base),
                false,
                false,
                overdue.starting()
            ),
            Plan::Deferred("Could not check whether the host is busy.")
        );

        // Only a released lease makes the same silent profile repairable.
        drop(lease);
        let stopped = owner_state(&base);
        assert_eq!(stopped, OwnerState::Stopped);
        assert_eq!(
            plan(
                Some("0.6.75"),
                "0.6.75",
                automatic_activity(&base),
                false,
                false,
                stopped.starting()
            ),
            Plan::Repair
        );
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn boot_grace_is_measured_from_the_recorded_boot_time() {
        let grace = u64::try_from(HOST_BOOT_GRACE.as_millis()).unwrap();
        let started = 1_000_000;
        let live = OwnerState::Live {
            started_at: Some(started),
        };
        assert!(live.starting_at(started));
        assert!(live.starting_at(started + grace - 1));
        assert!(!live.starting_at(started + grace));
        // A boot time ahead of the clock cannot extend the grace.
        assert!(!live.starting_at(started - 1));
        for other in [
            OwnerState::Live { started_at: None },
            OwnerState::Stopped,
            OwnerState::Unknown,
        ] {
            assert!(!other.starting_at(started));
        }
    }

    #[test]
    fn a_live_owner_without_a_boot_time_is_never_starting() {
        let base = scratch("owner-no-boot-time");
        let lease = rusqlite::Connection::open(base.join("owner.db")).unwrap();
        lease.execute_batch("BEGIN EXCLUSIVE").unwrap();
        for sentinel in [r#"{"version":2,"pid":123}"#, "123", "not valid"] {
            std::fs::write(base.join("owner.lock"), sentinel).unwrap();
            assert_eq!(owner_state(&base), OwnerState::Live { started_at: None });
        }
        std::fs::remove_file(base.join("owner.lock")).unwrap();
        assert_eq!(owner_state(&base), OwnerState::Live { started_at: None });
        drop(lease);
        assert_eq!(owner_state(&base), OwnerState::Stopped);
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn reads_the_installed_version_from_its_runtime() {
        let base = scratch("version");
        assert_eq!(installed_version(&base), None);
        let runtime = base.join("runtime").join("0.5.53-win32-x64-abc-local");
        std::fs::create_dir_all(&runtime).unwrap();
        std::fs::write(
            base.join("runtime-path"),
            format!("{}\n", runtime.display()),
        )
        .unwrap();
        assert_eq!(installed_version(&base).as_deref(), Some("0.5.53"));
        std::fs::write(runtime.join("version.json"), r#"{"version":"0.5.54"}"#).unwrap();
        assert_eq!(installed_version(&base).as_deref(), Some("0.5.54"));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn health_requires_a_live_endpoint_with_the_expected_pid_and_runtime() {
        use std::io::{Read, Write};
        let base = scratch("health");
        let runtime = base.join("runtime").join("0.5.70-win32-x64-test");
        std::fs::write(
            base.join("runtime-path"),
            runtime.to_string_lossy().as_bytes(),
        )
        .unwrap();
        assert!(!host_healthy(&base));
        for (pid, entry, expected) in [
            (42, runtime.join("host.mjs"), true),
            (43, runtime.join("host.mjs"), false),
            (42, base.join("old-runtime").join("host.mjs"), false),
        ] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            std::fs::write(
                base.join("running.json"),
                serde_json::json!({"port":port,"pid":42,"secret":"test-secret"}).to_string(),
            )
            .unwrap();
            let server = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut request = Vec::new();
                let mut buffer = [0; 512];
                while !request.ends_with(br#"{"action":"status"}"#) {
                    let count = socket.read(&mut buffer).unwrap();
                    assert!(count > 0);
                    request.extend_from_slice(&buffer[..count]);
                }
                assert!(String::from_utf8_lossy(&request).contains("Bearer test-secret"));
                let body =
                    serde_json::json!({"pid":pid,"runtime":entry,"version":"0.5.70"}).to_string();
                write!(
                    socket,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                )
                .unwrap();
            });
            assert_eq!(host_healthy(&base), expected);
            server.join().unwrap();
        }
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn treats_an_unreadable_host_database_as_busy_not_idle() {
        let base = scratch("busy");
        assert_eq!(host_busy(&base), Ok(false));
        std::fs::write(base.join("runtime-path"), "existing-runtime").unwrap();
        assert_eq!(host_busy(&base), Err(()));
        std::fs::remove_file(base.join("runtime-path")).unwrap();
        std::fs::write(base.join("host.db"), b"not a database").unwrap();
        assert_eq!(host_busy(&base), Err(()));
        std::fs::remove_file(base.join("host.db")).unwrap();
        let connection = rusqlite::Connection::open(base.join("host.db")).unwrap();
        connection
            .execute_batch(
                "create table sessions (status text, shell_running integer);
                 insert into sessions values ('idle', 0);",
            )
            .unwrap();
        assert_eq!(host_busy(&base), Ok(false));
        connection
            .execute("insert into sessions values ('running', 0)", [])
            .unwrap();
        assert_eq!(host_busy(&base), Ok(true));
        drop(connection);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn honours_only_a_fresh_unfinished_coordinator_job() {
        let base = scratch("jobs");
        assert!(!job_pending(&base));
        std::fs::create_dir_all(base.join("update-jobs")).unwrap();
        let job = base.join("update-jobs").join("host.json");
        std::fs::write(&job, r#"{"state":"waiting"}"#).unwrap();
        assert!(job_pending(&base));
        std::fs::write(&job, r#"{"state":"installed"}"#).unwrap();
        assert!(!job_pending(&base));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn one_installer_runs_at_a_time() {
        let base = scratch("lock");
        let first = InstallLock::acquire(&base).unwrap();
        assert!(InstallLock::acquire(&base).is_none());
        drop(first);
        assert!(InstallLock::acquire(&base).is_some());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn tries_fast_service_start_only_for_stopped_same_version_service_repair() {
        assert!(should_try_service_start_before_repair(
            &Plan::Repair,
            false,
            OwnerState::Stopped,
            Some("0.7.55"),
            "0.7.55",
            true,
            false,
        ));
        assert!(!should_try_service_start_before_repair(
            &Plan::Upgrade,
            false,
            OwnerState::Stopped,
            Some("0.7.54"),
            "0.7.55",
            true,
            false,
        ));
        assert!(!should_try_service_start_before_repair(
            &Plan::Repair,
            true,
            OwnerState::Stopped,
            Some("0.7.55"),
            "0.7.55",
            true,
            false,
        ));
        assert!(!should_try_service_start_before_repair(
            &Plan::Repair,
            false,
            OwnerState::Unknown,
            Some("0.7.55"),
            "0.7.55",
            true,
            false,
        ));
        assert!(!should_try_service_start_before_repair(
            &Plan::Repair,
            false,
            OwnerState::Stopped,
            Some("0.7.55"),
            "0.7.55",
            false,
            false,
        ));
        assert!(!should_try_service_start_before_repair(
            &Plan::Repair,
            false,
            OwnerState::Stopped,
            Some("0.7.55"),
            "0.7.55",
            true,
            true,
        ));
    }

    #[test]
    fn installer_timing_parses_phases_without_masking_installer_errors() {
        let stderr = "BYCODA_SERVICE_TIMING {\"serviceSwitchMs\":420,\"listenMs\":910}\r\n\
            Host service setup failed.\r\n\
            BYCODA_TIMING {\"verifyMs\":310,\"uninstallMs\":450,\"installMs\":1350,\"connectMs\":40}\r\n";
        assert_eq!(installer_error(stderr), Some("Host service setup failed."));
        assert_eq!(
            parse_installer_timing(stderr),
            InstallerTiming {
                verify_ms: Some(310),
                uninstall_ms: Some(450),
                install_ms: Some(1350),
                service_switch_ms: Some(420),
                listen_ms: Some(910),
                connect_ms: Some(40),
            }
        );
    }

    #[test]
    fn initial_upgrade_status_marks_checking_only_for_strictly_older_installed_host() {
        let base = scratch("initial-upgrade-status");
        assert!(initial_upgrade_status(&base, "0.7.78").is_none());
        let runtime = base.join("runtime").join("0.7.76-win32-x64-test");
        std::fs::create_dir_all(&runtime).unwrap();
        std::fs::write(
            base.join("runtime-path"),
            runtime.to_string_lossy().as_bytes(),
        )
        .unwrap();
        std::fs::write(runtime.join("version.json"), r#"{"version":"0.7.76"}"#).unwrap();
        let checking = initial_upgrade_status(&base, "0.7.78").expect("upgrade checking");
        assert_eq!(checking.state, "checking");
        assert_eq!(checking.installed.as_deref(), Some("0.7.76"));
        assert_eq!(checking.bundled.as_deref(), Some("0.7.78"));
        assert!(initial_upgrade_status(&base, "0.7.76").is_none());
        assert!(initial_upgrade_status(&base, "0.7.75").is_none());
        let _ = std::fs::remove_dir_all(&base);
    }
}
