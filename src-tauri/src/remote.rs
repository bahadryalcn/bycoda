//! Remote host connections. The renderer receives machine metadata, never the
//! saved bearer credential. Workspace requests never fall back to local calls.
use crate::host_ws::{HostWsBroker, NativeRoute, RequestOptions, WsFailure, WsReply};
use crate::remote_routes::{port_may_have_moved, reported_port};
use crate::remote_ssh::{self, Job, JobView, SshTarget, Tunnel, Tunnels};
use account_routes::native_ws_route;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};

pub(crate) mod account_pairing;
pub(crate) mod account_routes;
pub(crate) mod browser_frames;
pub(crate) mod device_media;
// Only the Windows page offers a Host connection.
mod credential_store;
pub(crate) mod device_proof;
pub(crate) mod direct_routes;
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) mod embedded_browser;
pub(crate) mod nearby;
pub(crate) mod network_watch;
pub(crate) mod own_networks;
mod proof_binding;
mod public_routes;
pub(crate) use proof_binding::PairingKey;
pub(crate) mod host_proof;
pub(crate) mod pinned_tls;
pub(crate) mod pooled_agent;
pub(crate) mod protocol;
pub(crate) mod response_limit;
mod window_requests;

#[path = "remote_changes.rs"]
mod changes;

#[path = "assistant/assistant_native_signer.rs"]
pub(crate) mod assistant_native_signer;
#[path = "assistant/assistant_room_delegation.rs"]
pub(crate) mod assistant_room_delegation;
#[path = "remote_native_service.rs"]
mod native_service;
pub(crate) use native_service::{NativeServiceChannel, NativeServiceReply};

mod port_tunnel;

#[path = "remote_native_devices.rs"]
mod native_devices;
pub(crate) use native_devices::NativeDeviceReply;

#[path = "dev_server_access.rs"]
pub mod dev_access;

#[path = "remote_folder_access.rs"]
pub mod folder_access;

/// Sent to every window when a machine's SSH process ends on its own.
const TUNNEL_EXIT_EVENT: &str = "remote://tunnel-exit";
/// The credential of a machine was saved again. See `remoteReconnect.ts`.
const MACHINE_PAIRED_EVENT: &str = "remote-machine-paired";
const HOST_CONNECTION_EVENT: &str = "host-connection-event";

struct WsCapability {
    fingerprint: String,
    enabled: bool,
}

#[derive(Default)]
pub struct RemoteConnections {
    browser_frames: browser_frames::Streams,
    device_media: device_media::Streams,
    changes: changes::Changes,
    reads: changes::Reads,
    pub(crate) store: Arc<Mutex<()>>,
    pub(crate) tunnels: Tunnels,
    jobs: Mutex<HashMap<String, Arc<Job>>>,
    ws: HostWsBroker,
    window_requests: window_requests::WindowRequests,
    native_service_ws: crate::host_ws::native_profile::NativeProfileBroker,
    native_service_channel: Mutex<Option<Arc<NativeServiceChannel>>>,
    dev_listeners: dev_access::Listeners,
    native_device_ws: crate::host_ws::native_profile::NativeProfileBroker,
    ws_capabilities: Mutex<HashMap<String, WsCapability>>,
}

impl RemoteConnections {
    /// Has the renderer told when a machine's SSH tunnel drops.
    pub fn emit_tunnel_exits(&self, app: AppHandle) {
        self.tunnels.set_exit_sink(Arc::new(move |exit| {
            if let Some(state) = app.try_state::<RemoteConnections>() {
                state.connection_lost(&app, exit);
            }
        }));
    }
    /// A machine's connection ended by itself: retires what ran over it and tells
    /// every window.
    fn connection_lost(&self, app: &AppHandle, exit: remote_ssh::TunnelExit) {
        folder_access::stop_environment(&exit.environment_id);
        self.device_media.stop_environment(&exit.environment_id);
        self.ws.invalidate_environment(&exit.environment_id);
        self.native_service_ws
            .invalidate_environment(&exit.environment_id);
        self.dev_listeners.stop_environment(&exit.environment_id);
        self.native_device_ws
            .invalidate_environment(&exit.environment_id);
        let _ = app.emit(TUNNEL_EXIT_EVENT, exit);
    }
    pub fn shutdown(&self) {
        self.device_media.shutdown();
        self.ws.shutdown();
        self.native_service_ws.shutdown();
        self.dev_listeners.shutdown();
        self.native_device_ws.shutdown();
        folder_access::shutdown();
        if let Ok(jobs) = self.jobs.lock() {
            for job in jobs.values() {
                job.cancel();
            }
        }
        self.tunnels.clear();
    }
    pub fn detach_window(&self, label: &str) {
        self.browser_frames.detach(label);
        self.device_media.detach(label);
        self.ws.detach(label);
        self.ws.detach(&window_requests::owner(label));
    }

    /// Ends the sockets of a machine whose route changed. The Host is still the
    /// same one, so what it supports stays known.
    fn retire_sockets(&self, machine_id: &str) {
        self.device_media.stop_machine(machine_id);
        self.ws.invalidate_machine(machine_id);
        self.native_service_ws.invalidate_machine(machine_id);
        self.dev_listeners.stop_machine(machine_id);
        self.native_device_ws.invalidate_machine(machine_id);
    }

    pub(crate) fn invalidate_ws(&self, machine_id: &str) {
        self.retire_sockets(machine_id);
        self.ws_capabilities
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(machine_id);
    }

    fn ws_enabled(&self, machine: &StoredMachine) -> bool {
        let mut capabilities = self
            .ws_capabilities
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let fingerprint = ws_fingerprint(machine);
        let changed = capabilities
            .get(&machine.id)
            .is_some_and(|entry| entry.fingerprint != fingerprint);
        if changed {
            capabilities.remove(&machine.id);
            drop(capabilities);
            self.ws.invalidate_machine(&machine.id);
            self.native_service_ws.invalidate_machine(&machine.id);
            self.dev_listeners.stop_machine(&machine.id);
            self.native_device_ws.invalidate_machine(&machine.id);
            return false;
        }
        capabilities
            .get(&machine.id)
            .is_some_and(|entry| entry.enabled)
    }

    fn observe_ws_capability(&self, machine: &StoredMachine, descriptor: &Value) {
        if descriptor["environmentId"].as_str() != Some(machine.environment_id.as_str()) {
            return;
        }
        let enabled = descriptor["capabilities"].as_array().is_some_and(|values| {
            values
                .iter()
                .filter_map(Value::as_str)
                .any(HostWsBroker::supports_ws_capability)
        });
        self.ws_capabilities
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(
                machine.id.clone(),
                WsCapability {
                    fingerprint: ws_fingerprint(machine),
                    enabled,
                },
            );
        if !enabled {
            self.ws.invalidate_machine(&machine.id);
            self.native_service_ws.invalidate_machine(&machine.id);
            self.dev_listeners.stop_machine(&machine.id);
            self.native_device_ws.invalidate_machine(&machine.id);
        }
    }

    fn ws_request_compatible(&self, machine: &StoredMachine, method: &str, params: &Value) -> bool {
        self.ws_enabled(machine) && HostWsBroker::supports_params(method, params)
    }
    fn job(&self, id: &str) -> Result<Arc<Job>, String> {
        self.jobs
            .lock()
            .map_err(|_| "Connection setup is unavailable")?
            .get(id)
            .cloned()
            .ok_or_else(|| "Connection setup has expired".into())
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredMachine {
    id: String,
    name: String,
    endpoint: String,
    environment_id: String,
    token: String,
    #[serde(default)]
    ssh: Option<SshTarget>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    local_host: bool,
    /// Base64url seed of the Ed25519 key this credential is bound to. Sealed in the store
    /// beside `token` and replaced or removed with it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    proof_seed: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tls_ca_pin: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Machine {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) endpoint: String,
    pub(crate) environment_id: String,
    pub(crate) ssh: Option<SshTarget>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(crate) local_host: bool,
}

impl StoredMachine {
    fn route_pin(&self, endpoint: &str) -> Option<&str> {
        self.tls_ca_pin
            .as_deref()
            .filter(|_| crate::remote_routes::route_uses_pin(endpoint))
    }

    fn seed(&self) -> Option<device_proof::Seed> {
        self.proof_seed
            .as_deref()
            .and_then(device_proof::decode_seed)
    }

    fn public(&self) -> Machine {
        Machine {
            id: self.id.clone(),
            name: self.name.clone(),
            endpoint: self.endpoint.clone(),
            environment_id: self.environment_id.clone(),
            ssh: self.ssh.clone(),
            local_host: self.local_host,
        }
    }
}

/// A response belongs to the exact saved route and credential it started with.
/// Renaming a machine is harmless; replacing/removing its route is not. An SSH
/// machine that only just learned its Host's certificate pin gained a second way
/// in; the request that ran meanwhile did not use it.
fn same_request_route(started: &StoredMachine, current: &StoredMachine) -> bool {
    let learned_pin = started.ssh.is_some() && started.tls_ca_pin.is_none();
    started.id == current.id
        && started.environment_id == current.environment_id
        && started.endpoint == current.endpoint
        && started.token == current.token
        && (learned_pin || started.tls_ca_pin == current.tls_ca_pin)
        && serde_json::to_value(&started.ssh).ok() == serde_json::to_value(&current.ssh).ok()
}

fn ws_fingerprint(machine: &StoredMachine) -> String {
    // Credential/SSH context is native-only and is never emitted to the renderer.
    let bytes = serde_json::to_vec(&json!([
        machine.id,
        machine.environment_id,
        machine.endpoint,
        machine.token,
        machine.ssh,
        // Learned over the SSH route, so learning it does not end that route.
        machine
            .tls_ca_pin
            .as_ref()
            .filter(|_| machine.ssh.is_none())
    ]))
    .expect("serializable native route");
    format!("{:x}", Sha256::digest(bytes))
}

pub(crate) fn public_inventory_machine(record: &Value) -> Result<Machine, String> {
    serde_json::from_value::<StoredMachine>(record.clone())
        .map(|machine| machine.public())
        .map_err(|_| "Remote connection store is invalid".into())
}

pub(crate) fn endpoint(value: &str) -> Result<String, String> {
    let url = url::Url::parse(value.trim()).map_err(|_| "Enter a valid host URL")?;
    let host = url.host_str().ok_or("Host URL has no hostname")?;
    let loopback = host == "localhost"
        || host
            .trim_matches(['[', ']'])
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    if !(url.scheme() == "https" || (url.scheme() == "http" && loopback)) {
        return Err("Use HTTPS, or an HTTP loopback address forwarded through SSH".into());
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
        || url.port() == Some(0)
    {
        return Err("Host URL must contain only the scheme, hostname, and port".into());
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}

pub(crate) fn validate_route_pin(origin: &str, ca_pin: Option<&str>) -> Result<(), String> {
    if crate::remote_routes::route_uses_pin(origin) && ca_pin.is_none() {
        return Err("Private network Host routes require a CA pin".into());
    }
    if let Some(pin) = ca_pin {
        if !(origin.starts_with("https://") || origin.starts_with("wss://")) {
            return Err("A Host CA pin requires TLS".into());
        }
        pinned_tls::parse_ca_pin(pin)?;
    }
    Ok(())
}

struct CachedMachines {
    path: PathBuf,
    modified: std::time::SystemTime,
    length: u64,
    machines: Arc<Vec<StoredMachine>>,
}

static MACHINE_CACHE: Mutex<Option<CachedMachines>> = Mutex::new(None);

fn read(path: &Path) -> Result<Vec<StoredMachine>, String> {
    Ok(read_shared(path)?.as_ref().clone())
}

/// The cached store without copying it: per-request paths look up one machine.
fn read_shared(path: &Path) -> Result<Arc<Vec<StoredMachine>>, String> {
    let mut cache = MACHINE_CACHE
        .lock()
        .map_err(|_| "Connection cache is locked")?;
    let metadata = match std::fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            *cache = None;
            return Ok(Arc::new(Vec::new()));
        }
        Err(error) => return Err(error.to_string()),
    };
    let modified = metadata.modified().ok();
    if let Some(hit) = cache.as_ref() {
        if hit.path == path && Some(hit.modified) == modified && hit.length == metadata.len() {
            return Ok(Arc::clone(&hit.machines));
        }
    }
    let (machines, status) = read_uncached_with_status(path)?;
    let machines = Arc::new(machines);
    *cache = if status == credential_store::OpenStatus::Opened {
        modified.map(|modified| CachedMachines {
            path: path.to_path_buf(),
            modified,
            length: metadata.len(),
            machines: Arc::clone(&machines),
        })
    } else {
        None
    };
    Ok(machines)
}

pub(crate) fn read_store_values(path: &Path) -> Result<Vec<Value>, String> {
    match std::fs::read(path) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|_| "Remote connection store is invalid".into())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error.to_string()),
    }
}

/// Makes the saved machines' keys available to every request signed with their token.
fn register_proofs(machines: &[StoredMachine]) {
    device_proof::replace_saved(machines.iter().filter_map(|machine| {
        if machine.token.is_empty() {
            return None;
        }
        machine
            .seed()
            .map(|seed| (machine.token.clone(), machine.environment_id.clone(), seed))
    }));
}

fn read_uncached(path: &Path) -> Result<Vec<StoredMachine>, String> {
    Ok(read_uncached_with_status(path)?.0)
}

fn read_uncached_with_status(
    path: &Path,
) -> Result<(Vec<StoredMachine>, credential_store::OpenStatus), String> {
    let mut records = read_store_values(path)?;
    let status = credential_store::open(path, &mut records)?;
    let machines: Vec<StoredMachine> = records
        .into_iter()
        .filter(|record| record.get("kind").and_then(Value::as_str) != Some("ssh"))
        .map(|record| {
            serde_json::from_value(record).map_err(|_| "Remote connection store is invalid".into())
        })
        .collect::<Result<_, String>>()?;
    register_proofs(&machines);
    // A direct loopback machine is the Host on this computer. An SSH machine's
    // forward listens on loopback too and is never one.
    crate::host_ws::local_endpoints::replace(
        machines
            .iter()
            .filter(|machine| machine.ssh.is_none())
            .map(|machine| machine.endpoint.as_str()),
    );
    Ok((machines, status))
}

fn write(path: &Path, machines: &[StoredMachine]) -> Result<(), String> {
    let existing = read_store_values(path)?;
    let mut records: Vec<Value> = existing
        .iter()
        .filter(|record| record.get("kind").and_then(Value::as_str) == Some("ssh"))
        .cloned()
        .collect();
    for machine in machines {
        let mut record = serde_json::to_value(machine).map_err(|e| e.to_string())?;
        if let Some(metadata) = existing
            .iter()
            .find(|old| old.get("id").and_then(Value::as_str) == Some(machine.id.as_str()))
            .and_then(|old| old.get("metadata"))
        {
            record["metadata"] = metadata.clone();
        }
        records.push(record);
    }
    write_store_values(path, &records)?;
    register_proofs(machines);
    Ok(())
}

pub(crate) fn write_store_values(path: &Path, records: &[Value]) -> Result<(), String> {
    write_protected_store(path, Some(records))
}

fn write_protected_store(path: &Path, records: Option<&[Value]>) -> Result<(), String> {
    let parent = path.parent().ok_or("Missing connection directory")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let lock = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(parent.join("remote-machines.lock"))
        .map_err(|e| e.to_string())?;
    lock.lock().map_err(|e| e.to_string())?;
    let before = read_store_values(path)?;
    if records.is_none() && !credential_store::has_legacy_tokens(&before) {
        return Ok(());
    }
    let mut protected = records.unwrap_or(&before).to_vec();
    credential_store::seal(path, &mut protected)?;
    write_store_values_inner(path, protected.as_slice())
}

fn write_store_values_inner(path: &Path, records: &[Value]) -> Result<(), String> {
    let parent = path.parent().ok_or("Missing connection directory")?;
    let temporary = parent.join(format!("remote-machines-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| -> Result<(), String> {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary).map_err(|e| e.to_string())?;
        file.write_all(&serde_json::to_vec(records).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        std::fs::rename(&temporary, path).map_err(|e| e.to_string())?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(temporary);
    }
    // Writes include edits, disconnects and credential replacements. Do not
    // rely on timestamp precision when this process changes the store.
    if let Ok(mut cache) = MACHINE_CACHE.lock() {
        *cache = None;
    }
    result
}

use response_limit::MAX_RESPONSE_BYTES;
static RPC_AGENT: pooled_agent::PooledAgent = pooled_agent::PooledAgent::new(|| {
    ureq::AgentBuilder::new()
        .redirects(0)
        .max_idle_connections(32)
        .max_idle_connections_per_host(4)
        .timeout_connect(std::time::Duration::from_secs(5))
        .timeout(DEFAULT_RPC_TIMEOUT)
        .build()
});

pub(crate) fn rpc_agent() -> ureq::Agent {
    RPC_AGENT.get()
}

pub(crate) fn rpc_agent_for(ca_pin: Option<&str>) -> Result<ureq::Agent, String> {
    ca_pin.map_or_else(|| Ok(rpc_agent()), pooled_agent::pinned_agent)
}

const DEFAULT_RPC_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
/// The renderer abandons a run-lease acquire after 4 s (`RUN_LEASE_ACQUIRE_TIMEOUT_MS`).
const INTERACTIVE_LEASE_RPC_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(4);
/// A writer-retirement acquire may wait 20 s on the Host. The renderer gives up
/// at 25 s (`RUN_LEASE_RETIREMENT_ACQUIRE_TIMEOUT_MS`); the wire must outlast it
/// so a late grant or refusal still reaches the abandoned request.
const RETIREMENT_LEASE_RPC_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
const INTERACTIVE_READ_RPC_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);
/// Workspace and policy reads resolve the repository identity with git, which
/// takes seconds on a large repository or a cold disk.
const WORKSPACE_READ_RPC_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);
/// An idle desktop take is held up to 25 s on the Host (`DESKTOP_TAKE_WAIT_MS`); outlast it.
const DESKTOP_TAKE_RPC_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(40);
const INTERACTIVE_ACTION_RPC_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);
const GIT_STATUS_READ_RPC_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);
const ATTACHMENT_CHUNK_RPC_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);
const CONNECTION_REFUSED: &str =
    "Machine is unreachable. Check the host and SSH tunnel, then reconnect.";

/// Git mutations may wait up to 120 s for the repository lease, then run a
/// 120 s command (or pull + push for sync), plus bounded safety reads. The
/// client must outlast that work so a successful write is not reported as failed.
/// Ordinary reads retain their short deadline.
fn rpc_timeout(method: &str, params: &Value) -> std::time::Duration {
    const GIT_MUTATION: std::time::Duration = std::time::Duration::from_secs(450);
    match method {
        "mcp.config.call" => std::time::Duration::from_secs(45),
        // `update.run` resolves the binary (15 s), then runs the provider updater with 300 s per
        // attempt; an OpenCode V1 to V2 migration runs up to six (`provider-updates.ts`).
        "harness.command"
            if params.get("command").and_then(Value::as_str) == Some("update.run") =>
        {
            std::time::Duration::from_secs(1830)
        }
        // Binary lookup (15 s) then `--version` (10 s); lookup (15 s) then a CLI sign-out (30 s).
        // `provider.poll` holds a reply up to 15 s and keeps the default.
        "harness.command"
            if matches!(
                params.get("command").and_then(Value::as_str),
                Some("binary.inspect" | "account.credentials.remove")
            ) =>
        {
            std::time::Duration::from_secs(60)
        }
        // Registry read (15 s), then `npm install` (300 s), then saving the configuration.
        "generic_acp_install" => std::time::Duration::from_secs(345),
        // Going live or stopping waits on every Social account; the contract allows 120 s.
        "liveStream.live.start" | "liveStream.live.stop" => std::time::Duration::from_secs(125),
        "liveStream.obsSetup" => std::time::Duration::from_secs(65),
        // Connecting or testing an account waits on the owner's mail, calendar or home server;
        // the contract allows 60 s.
        "personal.accounts" | "smartHome.status" | "smartHome.save" | "smartHome.test"
        | "smartHome.remove" | "smartHome.everyday" | "webResearch.status" => {
            std::time::Duration::from_secs(65)
        }
        // A reviewed page can publish 500 files, including Windows permission-preserving replacements.
        "workspace.run"
            if params.get("command").and_then(Value::as_str) == Some("replace_project") =>
        {
            std::time::Duration::from_secs(1800)
        }
        // One reply carries up to 10 MB of base64 (about 13.4 MB); a 1 Mbit/s link needs ~110 s.
        "workspace.run"
            if params.get("command").and_then(Value::as_str) == Some("read_binary_file") =>
        {
            std::time::Duration::from_secs(150)
        }
        // A thread send waits for the assistant's reply, which can wait up to 240 s for the
        // owner's approval. Keep the durable request identity past that deadline.
        "assistant.request" if params.get("op").and_then(Value::as_str) == Some("threads.send") => {
            std::time::Duration::from_secs(250)
        }
        // Synchronous commands such as `regenerateTitle` wait for a 45 s provider reply plus
        // startup/commit; outlast the 90 s contract deadline over HTTP fallback too.
        "commands.dispatch" => std::time::Duration::from_secs(95),
        // Interactive HTTP-only methods that a send, the composer or an open
        // pane awaits. A hung Host must not hold a native worker (and the user's
        // send) for the 30 s default; these reply in milliseconds when healthy.
        "sessions.runLease" if params.get("action").and_then(Value::as_str) == Some("acquire") => {
            RETIREMENT_LEASE_RPC_TIMEOUT
        }
        "sessions.runLease" => INTERACTIVE_LEASE_RPC_TIMEOUT,
        "sessions.desktopLive"
        | "sessions.adopted"
        | "attachments.claim"
        | "attachments.claims"
        | "attachments.release"
        | "attachments.status"
        | "host.settings.get"
        | "shell.profiles" => INTERACTIVE_READ_RPC_TIMEOUT,
        "conversation.desktop.take" => DESKTOP_TAKE_RPC_TIMEOUT,
        "workspaces.get"
        | "workspaces.list"
        | "workspaces.prepare.status"
        | "workspaces.prepare.cancel"
        | "projects.workspacePolicy.get" => WORKSPACE_READ_RPC_TIMEOUT,
        // One 512 KiB chunk per call; allow slow SSH links.
        "attachments.upload" | "attachments.read" => ATTACHMENT_CHUNK_RPC_TIMEOUT,
        "sessions.update"
        | "sessions.pin.state"
        | "sessions.pin.apply"
        | "sessions.pin.receipt"
        | "browser.status"
        | "browser.claim"
        | "browser.frame"
        | "browser.input" => INTERACTIVE_ACTION_RPC_TIMEOUT,
        "browser.resize" => INTERACTIVE_ACTION_RPC_TIMEOUT,
        // Cheap status reads for the Git panel. History, blame, PR status and
        // file diffs keep the default: the Host allows its git reads 30 s.
        "workspace.run"
            if params
                .get("command")
                .and_then(Value::as_str)
                .is_some_and(|command| {
                    matches!(
                        command,
                        "git_diff_index"
                            | "git_diff_files"
                            | "git_diff_stats"
                            | "git_head_message"
                            | "git_branches"
                            | "git_worktrees"
                            | "git_submodules"
                            | "git_operation_state"
                            | "git_operation_status"
                            | "git_conflicts"
                            | "git_stash_list"
                            | "git_tags"
                            | "git_remotes"
                    )
                }) =>
        {
            GIT_STATUS_READ_RPC_TIMEOUT
        }
        // GitHub pull request calls: outlast their contract deadlines (45, 60 and 75 s) so a
        // slow GitHub answer the Host still completes is not reported as a timeout.
        "pullRequests.checkLog" | "pullRequests.diff" => std::time::Duration::from_secs(85),
        "pullRequests.action"
        | "pullRequests.checksRerun"
        | "pullRequests.comment"
        | "pullRequests.labels"
        | "pullRequests.reaction"
        | "pullRequests.resolveThread"
        | "pullRequests.review.submit"
        | "pullRequests.reviewers"
        | "pullRequests.setFilesViewed" => std::time::Duration::from_secs(70),
        "pullRequests.activity"
        | "pullRequests.detail"
        | "pullRequests.filesViewed"
        | "pullRequests.forBranch"
        | "pullRequests.guide.settings.set"
        | "pullRequests.guide.write"
        | "pullRequests.snapshot"
        | "pullRequests.threadComments" => std::time::Duration::from_secs(55),
        "browser.setup" | "devices.setup" => std::time::Duration::from_secs(1230),
        // Pi/OMP discovery can use 45 seconds, plus binary resolution and teardown.
        "models.list" => std::time::Duration::from_secs(60),
        // Model calls, offline discovery and device start can exceed ordinary RPC reads.
        // The gradient suggestion allows 100 s (`responseTimeoutMs`). Over HTTP the desktop must
        // outlast it, or it reports failure for work the Host still completes. Every other
        // appearance generation is a Host job, so its calls keep the default.
        "appearance.backgroundSuggestions" => std::time::Duration::from_secs(110),
        // Decision-model setup: contract 95 s (local start, source test) and 45 s (manual verify).
        "decisionModels.local.start" | "decisionModels.sources.test" => {
            std::time::Duration::from_secs(105)
        }
        "decisionModels.manual.verify" => std::time::Duration::from_secs(55),
        // Decision assist contract allows 30 s (up to two 12 s remote HTTPS rounds); add HTTP headroom.
        "decision.assist" => std::time::Duration::from_secs(35),
        // Decision gateway accepts caller timeoutMs up to 60 s; outlast it over HTTP.
        "decisionModels.decide" => {
            let requested_ms = params
                .get("timeoutMs")
                .and_then(Value::as_u64)
                .unwrap_or(20_000)
                .clamp(100, 60_000);
            std::time::Duration::from_millis(requested_ms + 10_000).max(DEFAULT_RPC_TIMEOUT)
        }
        // Starting a local Ollama server waits up to its 45 s contract for the API to answer.
        "ollama.start" => std::time::Duration::from_secs(55),
        // Must outlast the Host contract deadlines (interview 100 s, avatar 240 s).
        "assistant.builder.interview" => std::time::Duration::from_secs(110),
        "assistant.builder.avatarGenerate" => std::time::Duration::from_secs(250),
        "voice.local.inspect" | "devices.start" => std::time::Duration::from_secs(60),
        "voice.local.start" => std::time::Duration::from_secs(180),
        // Contract deadline 60 s.
        "voice.local.transcribe" | "voice.cloud.transcribe" => std::time::Duration::from_secs(70),
        "voice.dictation.process" => std::time::Duration::from_secs(110),
        "git.generateText" => std::time::Duration::from_secs(130),
        "sessions.sideQuestion" => std::time::Duration::from_secs(160),
        "projects.clone" => std::time::Duration::from_secs(630),
        // Verified bykit archive download (120 s) + extraction (60 s) + release metadata (20 s).
        "bykit.update.install" => std::time::Duration::from_secs(210),
        // Tool calls may await an existing native owner approval dialog.
        "voice.tools.call" => std::time::Duration::from_secs(250),
        "devices.boot" => std::time::Duration::from_secs(240),
        "devices.action" => std::time::Duration::from_secs(180),
        "devices.touch" => std::time::Duration::from_secs(35),
        // Contract deadlines 120 s (start) and 150 s (stop finalizes and pulls the video).
        "devices.recording.start" => std::time::Duration::from_secs(130),
        "devices.recording.stop" => std::time::Duration::from_secs(160),
        // Contract deadline 180 s for a device screenshot.
        "devices.capture" => std::time::Duration::from_secs(190),
        // Contract deadline 600 s: sync may queue, pull and push on top of the 120 s limits.
        "git.action" => std::time::Duration::from_secs(610),
        "git.switch" | "git.createBranch" | "git.worktreeCreate" => GIT_MUTATION,
        // Worktree removal fingerprints and inventories the checkout (Host workers allow 120 s
        // each), waits for the repository lease and deletes it; close and finish queue behind
        // the same Host work. The desktop runs these in the background, so outlast the Host.
        "workspaces.close"
        | "workspaces.finish"
        | "workspaces.prepare"
        | "workspaces.renameBranch"
        | "workspaces.cleanup.plan"
        | "workspaces.cleanup.status"
        | "workspaces.cleanup.apply" => GIT_MUTATION,
        "git.worktreeRemovalReview" | "git.worktreeRemove" => GIT_MUTATION,
        "workspace.run"
            if params
                .get("command")
                .and_then(Value::as_str)
                .is_some_and(|command| {
                    command.starts_with("git_")
                        && !matches!(
                            command,
                            "git_diff_index"
                                | "git_diff_files"
                                | "git_diff_stats"
                                | "git_file_diff"
                                | "git_staged_context"
                                | "git_head_message"
                                | "git_range_context"
                                | "git_history"
                                | "git_commit_files"
                                | "git_commit_file_diff"
                                | "git_branches"
                                | "git_worktrees"
                                | "git_submodules"
                                | "git_pr_status"
                                | "git_operation_state"
                                | "git_operation_status"
                                | "git_conflicts"
                                | "git_conflict_stages"
                                | "git_stash_list"
                                | "git_tags"
                                | "git_remotes"
                                | "git_file_history"
                                | "git_blame"
                                | "git_commit_message"
                        )
                }) =>
        {
            GIT_MUTATION
        }
        _ => DEFAULT_RPC_TIMEOUT,
    }
}

pub(crate) enum HostStreamError {
    Status(u16),
    Unavailable,
}

/// Opens an authenticated binary HTTP GET stream to a paired Host (for example `/transcript-image/<grant>`).
/// Preserves account-route checks, tunnel identity verification, Bearer auth and DPoP proof.
pub(crate) fn stream_authenticated_get(
    endpoint: &str,
    ca_pin: Option<&str>,
    token: &str,
    environment_id: Option<&str>,
    path: &str,
    timeout: std::time::Duration,
) -> Result<ureq::Response, HostStreamError> {
    if !path.starts_with('/')
        || path.starts_with("//")
        || path.contains(['?', '#', '\r', '\n', ' '])
        || path.len() > 256
    {
        return Err(HostStreamError::Unavailable);
    }
    if token.is_empty() {
        return Err(HostStreamError::Status(401));
    }
    self::endpoint(endpoint)
        .and_then(|origin| validate_route_pin(&origin, ca_pin))
        .map_err(|_| HostStreamError::Unavailable)?;
    let started = std::time::Instant::now();
    let mut verified = None;
    if let Some(environment_id) = environment_id {
        account_routes::require_environment_enabled(environment_id)
            .map_err(|_| HostStreamError::Unavailable)?;
        if crate::remote_routes::account_route_requires_proof(environment_id, endpoint) {
            crate::remote_routes::verify_account_endpoint_with_pin(
                endpoint,
                environment_id,
                token,
                timeout,
                ca_pin,
            )
            .map_err(|_| HostStreamError::Unavailable)?;
            verified = Some(environment_id);
        }
    }
    let remaining = timeout
        .checked_sub(started.elapsed())
        .filter(|left| !left.is_zero())
        .ok_or(HostStreamError::Unavailable)?;
    let mut request = rpc_agent_for(ca_pin)
        .map_err(|_| HostStreamError::Unavailable)?
        .get(&format!("{endpoint}{path}"))
        .timeout(remaining)
        .set("Authorization", &format!("Bearer {token}"))
        .set("Accept-Encoding", "identity");
    if let Some(proof) = device_proof::header_for(token, "GET", path) {
        request = request.set(device_proof::HEADER, &proof);
    }
    match request.call() {
        Ok(response) => Ok(response),
        Err(ureq::Error::Status(status, _)) => Err(HostStreamError::Status(status)),
        Err(ureq::Error::Transport(_)) => {
            if let Some(environment_id) = verified {
                crate::remote_routes::forget_account_identity(environment_id, endpoint);
            }
            Err(HostStreamError::Unavailable)
        }
    }
}

fn rpc(
    endpoint: &str,
    token: &str,
    environment_id: Option<&str>,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    rpc_with_pin(endpoint, None, token, environment_id, method, params)
}

fn rpc_with_pin(
    endpoint: &str,
    ca_pin: Option<&str>,
    token: &str,
    environment_id: Option<&str>,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let timeout = rpc_timeout(method, &params);
    rpc_timed(
        endpoint,
        ca_pin,
        token,
        environment_id,
        method,
        params,
        timeout,
    )
}

fn rpc_until(
    endpoint: &str,
    ca_pin: Option<&str>,
    token: &str,
    environment_id: Option<&str>,
    method: &str,
    params: Value,
    deadline: std::time::Instant,
) -> Result<Value, String> {
    let remaining = deadline
        .checked_duration_since(std::time::Instant::now())
        .filter(|t| !t.is_zero())
        .ok_or("Host operation deadline elapsed before compatibility dispatch")?;
    let timeout = remaining.min(rpc_timeout(method, &params));
    rpc_timed(
        endpoint,
        ca_pin,
        token,
        environment_id,
        method,
        params,
        timeout,
    )
}

fn rpc_timed(
    endpoint: &str,
    ca_pin: Option<&str>,
    token: &str,
    environment_id: Option<&str>,
    method: &str,
    params: Value,
    timeout: std::time::Duration,
) -> Result<Value, String> {
    use account_routes::UNVERIFIED;
    let origin = self::endpoint(endpoint)?;
    validate_route_pin(&origin, ca_pin)?;
    let started = std::time::Instant::now();
    let mut verified = None;
    if let Some(environment_id) = environment_id {
        account_routes::require_environment_enabled(environment_id)?;
    }
    if token.is_empty() {
        return Err(authorization_failure(method, 401, None));
    }
    if let Some(environment_id) = environment_id {
        if crate::remote_routes::account_route_requires_proof(environment_id, &origin) {
            // The proof counts against this call's deadline, and a fresh one for the
            // same route, machine and credential is reused instead of repeated.
            crate::remote_routes::verify_account_endpoint_with_pin(
                &origin,
                environment_id,
                token,
                timeout,
                ca_pin,
            )
            .map_err(|_| UNVERIFIED)?;
            verified = Some(environment_id);
        }
    }
    let timeout = timeout
        .checked_sub(started.elapsed())
        .filter(|left| !left.is_zero())
        .ok_or(UNVERIFIED)?;
    let result = rpc_exchange(
        &origin,
        ca_pin,
        token,
        environment_id,
        method,
        params,
        timeout,
    );
    if let (Some(environment_id), Err(error)) = (verified, &result) {
        // Only an answer from the Host itself keeps the proof; any other failure
        // makes the next call prove the route again.
        if !error.starts_with("Host rejected request:") {
            crate::remote_routes::forget_account_identity(environment_id, endpoint);
        }
    }
    result
}

fn rpc_exchange(
    endpoint: &str,
    ca_pin: Option<&str>,
    token: &str,
    environment_id: Option<&str>,
    method: &str,
    params: Value,
    timeout: std::time::Duration,
) -> Result<Value, String> {
    if let Some(environment_id) = environment_id {
        account_routes::require_environment_enabled(environment_id)?;
    }
    let pinned_agent = ca_pin.map(pooled_agent::pinned_agent).transpose()?;
    let payload = json!({ "version": 1, "environmentId": environment_id, "method": method, "params": params }).to_string();
    let exchange = transport_health::Exchange::new(endpoint, environment_id, method, timeout)
        .with_restart_wait(transport_health::should_wait_for_restart(method, &params));
    let response = exchange.send(|timeout| {
        // Per attempt: waiting for a restarting Host can outlast a client's pool age.
        let mut request = pinned_agent
            .clone()
            .unwrap_or_else(rpc_agent)
            .post(&format!("{endpoint}/rpc"))
            .timeout(timeout)
            .set("Authorization", &format!("Bearer {token}"))
            .set("Content-Type", "application/json");
        // A fresh proof per attempt: the Host refuses a repeated identifier.
        if let Some(proof) = device_proof::header_for(token, "POST", "/rpc") {
            request = request.set(device_proof::HEADER, &proof);
        }
        request.send_string(&payload).map_err(Box::new)
    });
    let response = match response {
        Ok(response) => response,
        Err(error) if connection_refused(&error) => return Err(exchange.refused_message().into()),
        Err(error) => {
            return Err(rpc_transport_failure(
                &error,
                &rpc_operation(method, &params),
            ))
        }
    };
    let status = response.status();
    let proof_stage = status == 401 && response.header(device_proof::STAGE_HEADER) == Some("proof");
    let device_effect = device_http_effect(method);
    let denied = status == 401 || status == 403;
    // The Host names why it refused in the body. Read it (bounded, best effort) so a
    // revoked pairing and a rejected proxy route are not reported as the same thing.
    let mut bytes = Vec::new();
    let mut read_failure = None;
    if let Err(error) = response
        .into_reader()
        .take(MAX_RESPONSE_BYTES + 1)
        .read_to_end(&mut bytes)
    {
        read_failure = Some(error);
    }
    let proof_reason = proof_stage.then(|| {
        serde_json::from_slice::<Value>(&bytes)
            .ok()
            .and_then(|value| value["reason"].as_str().map(str::to_owned))
            .unwrap_or_default()
    });
    let rejection = |error: Option<&str>| match &proof_reason {
        Some(reason) => proof_failure(method, reason),
        None => authorization_failure(method, status, error),
    };
    if denied && !device_effect {
        let error = serde_json::from_slice::<Value>(&bytes)
            .ok()
            .and_then(|value| {
                value
                    .get("error")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            });
        return Err(rejection(error.as_deref()));
    }
    if let Some(error) = read_failure {
        let ureq::Error::Transport(error) = ureq::Error::from(error) else {
            unreachable!("An I/O error becomes a transport error")
        };
        exchange.failed(&error);
        return Err(if device_effect {
            device_http_unknown(method)
        } else {
            rpc_transport_failure(&error, &rpc_operation(method, &params))
        });
    }
    if bytes.len() as u64 > MAX_RESPONSE_BYTES {
        // An older Host sends the oversized body anyway. The handler ran, so an effect's
        // outcome is unknown and only its command receipt can settle it.
        return Err(if device_effect {
            device_http_unknown(method)
        } else if HostWsBroker::method_has_effect(method) {
            response_limit::result_too_large_unknown(method)
        } else {
            "Host response is too large".into()
        });
    }
    let invalid_response = || {
        if device_effect {
            device_http_unknown(method)
        } else {
            "Invalid host response".to_owned()
        }
    };
    let mut value: Value = serde_json::from_slice(&bytes).map_err(|_| invalid_response())?;
    if let Some(error) = value.get("error").and_then(Value::as_str) {
        if device_effect
            && value.get("code").and_then(Value::as_str)
                == Some("HOST_DEVICE_OPERATION_UNCONFIRMED")
            && value.get("delivery").and_then(Value::as_str) == Some("unknown")
        {
            return Err(device_http_unknown(method));
        }
        // Typed oversize answer: a query was refused harmlessly; an effect already ran and
        // its undelivered outcome must not read as a definitive "Host rejected request".
        if value.get("code").and_then(Value::as_str) == Some(response_limit::RESULT_TOO_LARGE_CODE)
            && (device_effect || value.get("delivery").and_then(Value::as_str) == Some("unknown"))
        {
            return Err(response_limit::result_too_large_unknown(method));
        }
        if denied {
            return Err(rejection(Some(error)));
        }
        // Desktop voice still classifies definitive refusals at the string IPC boundary.
        if method == "voice.tools.call" && value.get("delivery").is_none() {
            if let Some(
                code @ ("VOICE_TOOL_UNKNOWN"
                | "VOICE_TOOL_INVALID_PARAMS"
                | "DESKTOP_RELAY_TIMEOUT"
                | "DESKTOP_RELAY_BUSY"
                | "EPIC_MISSING"
                | "INTENT_REFUSED"),
            ) = value.get("code").and_then(Value::as_str)
            {
                return Err(format!("Host rejected request: [{code}] {error}"));
            }
        }
        if let Some(
            code @ ("HOST_STOPPING"
            | "HOST_RPC_DEADLINE"
            | "HOST_DB_CLOSING"
            | "REQUEST_CANCELLED"
            | "PROVIDER_BINARY_UNAVAILABLE"),
        ) = value.get("code").and_then(Value::as_str)
        {
            return Err(format!("Host rejected request: [{code}] {error}"));
        }
        return Err(format!("Host rejected request: {error}"));
    }
    if status == 401 || status == 403 {
        // A damaged/missing rejection envelope cannot prove a device effect
        // was refused before admission. Valid predispatch denials above can.
        return Err(device_http_unknown(method));
    }
    if status != 200 {
        return Err(if device_effect {
            device_http_unknown(method)
        } else {
            format!("Host returned HTTP {status}")
        });
    }
    value
        .as_object_mut()
        .and_then(|object| object.remove("result"))
        .ok_or_else(invalid_response)
}

/// Host body of the 403 that rejects the origin or route before any credential check.
const ROUTE_REJECTED_BODY: &str = "Unsupported request origin or route";

/// The Host refused the device proof (`X-Bycoda-Auth-Stage: proof`), not the pairing itself. A
/// credential without a key is only accepted on a private connection, so the owner has to pair
/// again there; any other reason is a proof the Host could not verify.
fn proof_failure(method: &str, reason: &str) -> String {
    if reason == "proof-required" {
        format!("Host rejected request [RPC_AUTHORIZATION] [RPC_PROOF_REQUIRED] ({method}). Re-pair this computer over a private connection (SSH, the local network or Tailscale): this machine does not accept an unbound computer over a public tunnel.")
    } else {
        format!("Host rejected request [RPC_PROOF_INVALID] ({method}). This computer's device proof was not accepted. Check this computer's clock; if it stays this way, pair it again.")
    }
}

/// A 401 means the device row is gone on the remote (at the gate or mid-dispatch), so
/// retrying with this token cannot succeed. A 403 with the route body means a proxy or
/// origin header was rejected, not the pairing.
fn authorization_failure(method: &str, status: u16, error: Option<&str>) -> String {
    if status == 403 && error == Some(ROUTE_REJECTED_BODY) {
        format!("Host rejected request [RPC_ROUTE_REJECTED] ({method}). A proxy or origin header in front of the machine was refused; check the route to it.")
    } else {
        format!("Host rejected request [RPC_AUTHORIZATION] ({method}). This machine no longer accepts this computer's pairing; pair it again.")
    }
}

// Error classification only; this does not grant the narrower NativeDevice
// caller any lifecycle/mobile methods. Canonical effect metadata is authoritative.
fn device_http_effect(method: &str) -> bool {
    matches!(
        method,
        "devices.setup"
            | "devices.stop"
            | "devices.start"
            | "devices.boot"
            | "devices.capture"
            | "devices.control.claim"
            | "devices.control.release"
            | "devices.control.renew"
            | "devices.action"
            | "devices.touch"
            | "devices.preview"
            | "devices.preview.mobile.start"
    ) && HostWsBroker::method_has_effect(method)
}

fn device_http_unknown(method: &str) -> String {
    format!("The device operation may have completed [RPC_DEVICE_OUTCOME_UNKNOWN] ({method}). Its outcome is unknown. Do not repeat the request; inspect its original device or preview status and reconnect the selected machine if access changed.")
}

// Only a refused connection proves the local forwarding listener is gone.
// A slow request or an interrupted response says nothing about SSH health.
fn connection_refused(error: &ureq::Transport) -> bool {
    let mut source: Option<&(dyn std::error::Error + 'static)> = Some(error);
    while let Some(error) = source {
        if error
            .downcast_ref::<std::io::Error>()
            .is_some_and(|e| e.kind() == std::io::ErrorKind::ConnectionRefused)
        {
            return true;
        }
        source = error.source();
    }
    false
}

/// Only action identifiers from the host workspace contract may enter diagnostics.
fn rpc_operation(method: &str, params: &Value) -> String {
    if method == "workspace.run" {
        if let Some(action) = params.get("command").and_then(Value::as_str) {
            if matches!(
                action,
                "browse_dir"
                    | "copy_path"
                    | "create_path"
                    | "delete_path"
                    | "find_ignored_file"
                    | "format_text_file"
                    | "git_blame"
                    | "git_branches"
                    | "git_checkout"
                    | "git_checkout_commit"
                    | "git_cherry_pick"
                    | "git_commit"
                    | "git_commit_file_diff"
                    | "git_commit_files"
                    | "git_commit_message"
                    | "git_conflict_stages"
                    | "git_conflicts"
                    | "git_create_branch"
                    | "git_create_branch_at"
                    | "git_create_branch_from"
                    | "git_create_tag"
                    | "git_delete_branch"
                    | "git_delete_remote_branch"
                    | "git_delete_tag"
                    | "git_diff_files"
                    | "git_diff_index"
                    | "git_diff_stats"
                    | "git_discard_all"
                    | "git_discard_file"
                    | "git_fetch"
                    | "git_file_diff"
                    | "git_file_history"
                    | "git_head_message"
                    | "git_history"
                    | "git_init"
                    | "git_merge"
                    | "git_operation_abort"
                    | "git_operation_continue"
                    | "git_operation_state"
                    | "git_operation_status"
                    | "git_pr_create"
                    | "git_pr_status"
                    | "git_pull"
                    | "git_push"
                    | "git_range_context"
                    | "git_rebase"
                    | "git_remote_add"
                    | "git_remote_remove"
                    | "git_remotes"
                    | "git_rename_branch"
                    | "git_reset"
                    | "git_resolve_conflict"
                    | "git_revert"
                    | "git_stage_all"
                    | "git_stage_contents"
                    | "git_stage_file"
                    | "git_stage_files"
                    | "git_discard_files"
                    | "git_unstage_files"
                    | "git_staged_context"
                    | "git_stash"
                    | "git_stash_action"
                    | "git_stash_clear"
                    | "git_stash_list"
                    | "git_submodules"
                    | "git_sync"
                    | "git_tags"
                    | "git_trust_repository"
                    | "git_undo_last_commit"
                    | "git_unstage_all"
                    | "git_unstage_file"
                    | "git_worktrees"
                    | "list_claude_commands"
                    | "list_dir"
                    | "replace_project"
                    | "list_project_files"
                    | "list_skills"
                    | "move_path"
                    | "read_binary_file"
                    | "read_file_chunk"
                    | "read_file_info"
                    | "read_file_preview"
                    | "read_folder_entry"
                    | "read_text_file_slice"
                    | "read_text_file"
                    | "rename_path"
                    | "search_project"
                    | "session_checkpoint_file_diff"
                    | "session_checkpoint_keep"
                    | "session_checkpoint_status"
                    | "session_checkpoint_undo"
                    | "skill_delete"
                    | "skill_export"
                    | "skill_import"
                    | "skill_policy_get"
                    | "skill_policy_set"
                    | "stat_files"
                    | "write_file_abort"
                    | "write_file_begin"
                    | "write_file_chunk"
                    | "write_file_commit"
                    | "write_text_file"
            ) {
                return format!("{method}:{action}");
            }
        }
    }
    method.to_owned()
}

fn rpc_transport_failure(error: &ureq::Transport, method: &str) -> String {
    let mut source: Option<&(dyn std::error::Error + 'static)> = Some(error);
    let mut timeout = false;
    let mut unavailable = false;
    while let Some(cause) = source {
        timeout |= cause.downcast_ref::<std::io::Error>().is_some_and(|io| {
            matches!(
                io.kind(),
                std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
            )
        });
        unavailable |= cause.downcast_ref::<std::io::Error>().is_some_and(|io| {
            matches!(
                io.kind(),
                std::io::ErrorKind::ConnectionRefused
                    | std::io::ErrorKind::ConnectionReset
                    | std::io::ErrorKind::ConnectionAborted
                    | std::io::ErrorKind::UnexpectedEof
            )
        });
        source = cause.source();
    }
    let (code, remedy) = if timeout {
        ("RPC_TIMEOUT", "The host exceeded the request deadline. Check its status before retrying an action; its outcome is unknown.")
    } else if unavailable {
        ("RPC_HOST_UNAVAILABLE", "The host connection closed or refused the request. The host may be restarting or the SSH tunnel may be down. Reconnect before retrying an action; its outcome is unknown.")
    } else {
        match error.kind() {
            ureq::ErrorKind::Dns => ("RPC_DNS", "The machine address could not be resolved. Check the saved connection address."),
            ureq::ErrorKind::ProxyConnect | ureq::ErrorKind::ProxyUnauthorized | ureq::ErrorKind::InvalidProxyUrl =>
                ("RPC_PROXY", "The network proxy could not connect. Check the proxy and machine connection."),
            ureq::ErrorKind::BadHeader | ureq::ErrorKind::BadStatus =>
                ("RPC_PROTOCOL", "The endpoint did not return a valid host response. Check the host address and version."),
            _ => ("RPC_CONNECTION_INTERRUPTED", "The connection was interrupted. Check the host and SSH tunnel before retrying an action; its outcome is unknown."),
        }
    };
    // Never include ureq's raw diagnostic: it can contain endpoints and credentials.
    format!("The host request did not complete [{code}] ({method}). {remedy}")
}

/// A request through a live ssh whose path to the server went silent (a network or
/// VPN switch) times out or is cut instead of being refused; the tunnel probe decides.
fn tunnel_may_be_silent(error: &str) -> bool {
    error.starts_with("The host request did not complete")
        && [
            "[RPC_TIMEOUT]",
            "[RPC_HOST_UNAVAILABLE]",
            "[RPC_CONNECTION_INTERRUPTED]",
        ]
        .iter()
        .any(|code| error.contains(code))
}

/// Only a failed address lookup or proxy connection proves the request body was never
/// sent. A reset, EOF, timeout or unreadable response can follow a delivered command.
fn transport_failure_proves_unsent(error: &str) -> bool {
    error.contains("[RPC_DNS]") || error.contains("[RPC_PROXY]")
}

/// The tunnel reports that nothing listens on the machine. That does not make an earlier
/// ambiguous failure of the same request "not sent": its outcome stays unknown, so the
/// caller checks the command receipt instead of sending the command again.
fn host_not_running_failure(error: &str) -> String {
    const MESSAGE: &str =
        "Host is not running on the machine. Start bycoda Host there, then reconnect.";
    if transport_failure_proves_unsent(error) {
        MESSAGE.to_owned()
    } else {
        format!(
            "{MESSAGE} The request may have reached it before it stopped; its outcome is unknown."
        )
    }
}

/// A refused TCP connection never delivered the request body. Once its lease
/// has been invalidated, the same operation can safely try a new tunnel once.
/// Resets, EOFs and timeouts may have delivered a command and must not retry.
fn with_refused_tunnel_retry<T>(
    allow_reconnect: bool,
    mut send: impl FnMut() -> Result<T, String>,
) -> Result<T, String> {
    match send() {
        Err(error) if allow_reconnect && error == CONNECTION_REFUSED => send(),
        result => result,
    }
}

fn machine_rpc(
    state: &RemoteConnections,
    machine: &StoredMachine,
    method: &str,
    params: Value,
    allow_connect: bool,
) -> Result<Value, String> {
    machine_rpc_for_consumer(state, machine, method, params, allow_connect, None, None)
}

fn machine_rpc_for_consumer(
    state: &RemoteConnections,
    machine: &StoredMachine,
    method: &str,
    params: Value,
    allow_connect: bool,
    consumer: Option<(&AppHandle, &str)>,
    retained: Option<&Mutex<Option<crate::host_ws::ReplyGuard>>>,
) -> Result<Value, String> {
    account_routes::require_machine_enabled(machine)?;
    if machine.token.is_empty() {
        return Err(authorization_failure(method, 401, None));
    }
    let mut pending_order = direct_routes::select_for_request(
        state,
        machine,
        allow_connect,
        method == "environment.describe",
    );
    let direct = direct_routes::in_use(machine);
    // Sockets of a direct route that failed would otherwise wait for their own timeout. They end
    // before the next route is asked, so the answer that one gives keeps its own.
    let retired = std::cell::Cell::new(false);
    let retire_lost_route = || {
        if direct.is_some() && !retired.get() && direct_routes::in_use(machine) != direct {
            retired.set(true);
            state.retire_sockets(&machine.id);
        }
    };
    let response = account_routes::with_routes(machine, method, |account_endpoint| {
        retire_lost_route();
        with_refused_tunnel_retry(
            allow_connect && machine.ssh.is_some() && account_endpoint.is_none(),
            || {
                let lease = machine
                    .ssh
                    .as_ref()
                    .filter(|_| account_endpoint.is_none())
                    .map(|target| {
                        state.tunnels.endpoint_prepared(
                            &machine.id,
                            &machine.environment_id,
                            target,
                            allow_connect,
                            pending_order.take(),
                        )
                    })
                    .transpose()?;
                let endpoint = lease
                    .as_ref()
                    .map(|lease| lease.endpoint.as_str())
                    .unwrap_or_else(|| account_endpoint.unwrap_or(&machine.endpoint));
                let pin = machine.route_pin(endpoint);
                let response = if let Some((app, consumer)) =
                    consumer.filter(|_| state.ws_request_compatible(machine, method, &params))
                {
                    let route = account_routes::native_route(machine, endpoint)
                        .map_err(|error| error.to_string())?;
                    let deadline = std::time::Instant::now() + rpc_timeout(method, &params);
                    let ws_reply = |ws_deadline: Option<std::time::Instant>| {
                        with_current_ws_machine(app, state, machine, || {
                            state.ws.begin_request(
                                &route,
                                consumer,
                                method,
                                params.clone(),
                                RequestOptions {
                                    absolute_deadline: ws_deadline,
                                    ..RequestOptions::default()
                                },
                            )
                        })
                        .and_then(|pending| pending.wait())
                    };
                    let accept = |reply: WsReply| -> Result<Value, String> {
                        let (value, guard) = reply.into_guarded_result();
                        if let Some(retained) = retained {
                            *retained
                                .lock()
                                .map_err(|_| "Native reply disclosure is unavailable")? =
                                Some(guard);
                        } else {
                            guard.check().map_err(native_ws_failure)?;
                        }
                        Ok(value)
                    };
                    // Compatibility fallbacks reuse the same params, so a durable commandId is unchanged.
                    let http = |http_deadline: std::time::Instant| {
                        rpc_until(
                            endpoint,
                            pin,
                            &machine.token,
                            Some(&machine.environment_id),
                            method,
                            params.clone(),
                            http_deadline,
                        )
                    };
                    dispatch_ws_or_http(
                        state.ws.route_retrying(&route),
                        deadline,
                        ws_reply,
                        accept,
                        http,
                    )
                } else {
                    rpc_with_pin(
                        endpoint,
                        pin,
                        &machine.token,
                        Some(&machine.environment_id),
                        method,
                        params.clone(),
                    )
                };
                if method == "environment.describe" {
                    if let Ok(descriptor) = &response {
                        state.observe_ws_capability(machine, descriptor);
                        if let Some(target) = &machine.ssh {
                            crate::remote_routes::observe(
                                target,
                                &machine.environment_id,
                                descriptor,
                            );
                        }
                    }
                }
                let response = match response {
                    Err(error)
                        if error.starts_with("The host request did not complete")
                            && state.tunnels.take_host_refusal(&machine.id) =>
                    {
                        Err(host_not_running_failure(&error))
                    }
                    other => other,
                };
                if let (Some(lease), Some(error)) = (&lease, response.as_ref().err()) {
                    if error.starts_with("Machine is unreachable") {
                        // Probe first: a failed request on a live tunnel (a sleep gap, a
                        // slow Host) must not rebuild it.
                        state.tunnels.invalidate_unless_healthy(&machine.id, lease);
                        // Pooled WS links of this machine are retired even when the tunnel
                        // survives, so a half-open socket does not linger.
                        state.invalidate_ws(&machine.id);
                    } else if tunnel_may_be_silent(error)
                        && state.tunnels.invalidate_unless_healthy(&machine.id, lease)
                    {
                        // ssh still accepts on its listener after a network switch, so
                        // the request timed out or was cut instead of being refused.
                        state.invalidate_ws(&machine.id);
                    }
                }
                response
            },
        )
    });
    retire_lost_route();
    response
}

/// Only a failure that proves the request never reached the Host may be sent again
/// over HTTP. `uncertain` is set for a mutating request that may have been sent, so
/// a clear flag on a mutating request means it was never dispatched. A read that
/// was sent and then timed out is also clear here; re-running a read is harmless.
/// `unsupported` is the separate pre-dispatch case that the WS path already reports.
/// A socket lost mid-request is retried the same way when nothing is uncertain: a
/// half-open WS on a live tunnel then answers over HTTP at once, and a dead tunnel
/// fails fast into the unreachable path that probes it.
fn ws_failure_allows_http_fallback(error: &WsFailure) -> bool {
    error.unsupported
        || (!error.uncertain
            && matches!(
                error.code.as_str(),
                "RPC_WS_DEADLINE" | "RPC_WS_UNAVAILABLE" | "RPC_WS_BLOCKED" | "RPC_WS_INTERRUPTED"
            ))
}

/// An HTTP failure that proves the Host never ran the request: the connection was refused
/// (the Host is down or restarting), or the method has no HTTP owner route (WS-only).
fn http_never_reached_owner(error: &str) -> bool {
    [
        CONNECTION_REFUSED,
        transport_health::LOCAL_HOST_REFUSED,
        transport_health::LOCAL_HOST_UPDATING,
        "Host rejected request: Unsupported host method",
    ]
    .contains(&error)
}

/// When HTTP went first because the WS lane is already in `retry-wait`, local Host
/// restart refusals have already waited out their budget over HTTP and must not stack
/// another retrying WS admission wait. WS-only methods and non-local refusals still
/// fall back while time remains on the shared deadline.
fn http_fallback_to_retrying_ws(error: &str) -> bool {
    http_never_reached_owner(error)
        && !matches!(
            error,
            transport_health::LOCAL_HOST_REFUSED | transport_health::LOCAL_HOST_UPDATING
        )
}

fn dispatch_ws_or_http(
    route_retrying: bool,
    deadline: std::time::Instant,
    ws_reply: impl FnOnce(Option<std::time::Instant>) -> Result<WsReply, WsFailure>,
    accept: impl FnOnce(WsReply) -> Result<Value, String>,
    http: impl FnOnce(std::time::Instant) -> Result<Value, String>,
) -> Result<Value, String> {
    if route_retrying {
        match http(deadline) {
            Err(error) if http_fallback_to_retrying_ws(&error) => {
                if std::time::Instant::now() < deadline {
                    // Bound WS admission on a refused fallback so it cannot overrun the
                    // shared deadline; WS-only methods keep normal bulk download extension.
                    let ws_deadline = (error == CONNECTION_REFUSED).then_some(deadline);
                    match ws_reply(ws_deadline) {
                        Ok(reply) => accept(reply),
                        Err(ws_error) if ws_failure_allows_http_fallback(&ws_error) => Err(error),
                        Err(ws_error) => Err(native_ws_failure(ws_error)),
                    }
                } else {
                    Err(error)
                }
            }
            other => other,
        }
    } else {
        match ws_reply(None) {
            Ok(reply) => accept(reply),
            Err(error) if ws_failure_allows_http_fallback(&error) => {
                if std::time::Instant::now() < deadline {
                    http(deadline)
                } else {
                    Err(native_ws_failure(error))
                }
            }
            Err(error) => Err(native_ws_failure(error)),
        }
    }
}

/// Formats a WS failure the way the HTTP path reports a Host refusal, so the
/// caller can settle a definitive rejection instead of treating it as unknown.
fn native_ws_failure(error: WsFailure) -> String {
    if error.uncertain {
        return format!(
            "{}{}",
            error.to_string().trim_end_matches('.'),
            error.uncertain_suffix()
        );
    }
    if error.code == "RPC_WS_REMOTE" {
        if error.retryable {
            return format!(
                "Host rejected request: [RPC_WS_RETRYABLE] {}",
                error.message
            );
        }
        return format!("Host rejected request: {}", error.message);
    }
    error.to_string()
}

/// A held reply proves dispatch already succeeded. Losing disclosure authority
/// afterward cannot reclassify an effect as an operation that was never sent.
fn check_remote_reply(guard: &crate::host_ws::ReplyGuard, method: &str) -> Result<(), String> {
    guard.check().map_err(|mut error| {
        error.uncertain |= HostWsBroker::method_has_effect(method);
        error.unsupported = false;
        native_ws_failure(error)
    })
}

/// This adapter has already received an accepted Host reply. A final saved-route
/// check can still fail before IPC disclosure, but it cannot make an effect safe
/// to repeat or erase the original envelope identity.
fn disclose_public_reply(
    reply: WsReply,
    method: &str,
    request_id: Option<String>,
    command_id: Option<String>,
    disclose: impl FnOnce(WsReply) -> Result<WsReply, WsFailure>,
) -> Result<WsReply, WsFailure> {
    let generation = reply.generation;
    disclose(reply).map_err(|mut error| {
        error.generation = error.generation.or(Some(generation));
        error.request_id = error.request_id.or(request_id);
        error.command_id = error.command_id.or(command_id);
        error.uncertain |= HostWsBroker::method_has_effect(method);
        error.unsupported = false;
        error
    })
}

pub(crate) fn store_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("remote-machines.json"))
}

#[tauri::command(async)]
pub fn remote_machines(
    app: AppHandle,
    state: State<'_, RemoteConnections>,
) -> Result<Vec<Machine>, String> {
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let path = store_path(&app)?;
    let records = read_store_values(&path)?;
    if credential_store::has_legacy_tokens(&records) {
        write_protected_store(&path, None)?;
    }
    Ok(read_shared(&path)?
        .iter()
        .map(StoredMachine::public)
        .collect())
}

#[tauri::command]
pub async fn remote_connect(
    app: AppHandle,
    name: String,
    url: String,
    token: String,
) -> Result<Machine, String> {
    crate::harness::run_blocking("remote_connect", move || {
        let state = app.state::<RemoteConnections>();
        connect_host(
            app.clone(),
            state,
            name,
            crate::remote_routes::PairedEndpoint {
                endpoint: url,
                ca_pin: None,
            },
            token,
            ConnectMode::Existing,
            None,
        )
    })
    .await
}

/// Called only after pairing through the launcher installed on this computer.
pub(crate) fn local_host_pair(
    app: AppHandle,
    state: State<'_, RemoteConnections>,
    name: String,
    url: String,
    token: String,
    key: PairingKey,
) -> Result<Machine, String> {
    connect_host(
        app,
        state,
        name,
        crate::remote_routes::PairedEndpoint {
            endpoint: url,
            ca_pin: None,
        },
        token,
        ConnectMode::Local,
        Some(key),
    )
}

fn normalize_device_token(token: &str) -> Result<String, String> {
    let token = token.trim().to_string();
    if token.len() != 43
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("Enter the device token issued by bycoda-host pair".into());
    }
    Ok(token)
}

/// Verifies a fresh pairing with the Host and returns its descriptor and identity.
fn describe_for_pairing(
    endpoint: &str,
    token: &str,
    ca_pin: Option<&str>,
) -> Result<(Value, String), String> {
    let descriptor = rpc_with_pin(
        endpoint,
        ca_pin,
        token,
        None,
        "environment.describe",
        json!({}),
    )?;
    if let Some(message) = protocol::protocol_mismatch(&descriptor) {
        return Err(message.into());
    }
    let environment_id = descriptor
        .get("environmentId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or("Host identity is missing")?
        .to_string();
    Ok((descriptor, environment_id))
}

#[derive(Clone, PartialEq)]
enum ConnectMode {
    Existing,
    Local,
    Direct(Option<String>),
}

fn connect_host(
    app: AppHandle,
    state: State<'_, RemoteConnections>,
    name: String,
    route: crate::remote_routes::PairedEndpoint,
    token: String,
    mode: ConnectMode,
    key: Option<PairingKey>,
) -> Result<Machine, String> {
    let endpoint = endpoint(&route.endpoint)?;
    let local_host = mode == ConnectMode::Local;
    let token = normalize_device_token(&token)?;
    // The credential was issued bound to this key: sign the verification and everything after.
    let _signing = key.as_ref().map(|key| key.sign_for(&token));
    let (descriptor, environment_id) =
        describe_for_pairing(&endpoint, &token, route.ca_pin.as_deref())?;
    if key
        .as_ref()
        .is_some_and(|key| key.environment_id != environment_id)
    {
        return Err("Host identity changed".into());
    }
    let name = if name.trim().is_empty() {
        descriptor
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("Machine")
            .to_string()
    } else {
        name.trim().chars().take(100).collect()
    };
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let path = store_path(&app)?;
    let mut machines = read(&path)?;
    let existing = machines.iter().find(|m| m.environment_id == environment_id);
    let id = existing
        .map(|m| m.id.clone())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let mut machine = StoredMachine {
        id: id.clone(),
        name,
        local_host: local_host
            || existing.is_some_and(|m| m.local_host && m.ssh.is_none() && m.endpoint == endpoint),
        endpoint,
        environment_id,
        token,
        ssh: if mode == ConnectMode::Existing {
            existing.and_then(|m| m.ssh.clone())
        } else {
            None
        },
        proof_seed: key.map(|key| key.encoded_seed()),
        tls_ca_pin: match &mode {
            ConnectMode::Direct(pin) => pin.clone(),
            _ => route.ca_pin,
        },
    };
    let kept = existing
        .filter(|_| !local_host)
        .map(|old| merge_paired_host(&mut machine, old, matches!(mode, ConnectMode::Direct(_))));
    machines.retain(|m| m.id != id);
    machines.push(machine.clone());
    write(&path, &machines)?;
    if let Some(kept) = kept {
        kept.keep(&machine);
    }
    state.invalidate_ws(&machine.id);
    state.observe_ws_capability(&machine, &descriptor);
    drop(_guard);
    announce_paired(&app, &machine.environment_id);
    Ok(machine.public())
}

/// Tells every window that a machine's credential was saved again: one that had marked
/// it refused, for the old credential, has no other way to learn that it may ask again.
fn announce_paired(app: &AppHandle, environment_id: &str) {
    // ast-grep-ignore: rust-emit-broadcast -- every window keeps its own connection state, so each must hear it
    let _ = app.emit(
        MACHINE_PAIRED_EVENT,
        json!({ "environmentId": environment_id }),
    );
}

/// The ways to a known machine that its new saved record has no field for. They
/// stay known as learned routes.
#[derive(Debug, Default, PartialEq)]
struct KeptRoutes {
    /// SSH addresses, each with its port.
    addresses: Vec<(String, Option<u16>)>,
    /// The saved address of a machine that had no SSH.
    endpoint: Option<String>,
    /// The Host now uses another certificate authority than the one pinned.
    new_authority: bool,
}

impl KeptRoutes {
    fn keep(self, machine: &StoredMachine) {
        if let Some(target) = &machine.ssh {
            for (address, port) in &self.addresses {
                crate::remote_routes::keep_address(target, address, *port);
            }
        }
        let environment_id = &machine.environment_id;
        let (tunnel, endpoint) = match self.endpoint {
            Some(endpoint) if crate::remote_routes::account_tunnel(&endpoint).is_some() => {
                (Some(endpoint), None)
            }
            endpoint => (None, endpoint),
        };
        if let Some(tunnel) = tunnel {
            // The account's own hint is newer than an address saved at pairing.
            if !crate::remote_routes::account_endpoints(environment_id)
                .iter()
                .any(|known| crate::remote_routes::account_tunnel(known).is_some())
            {
                crate::remote_routes::learn_account_endpoint(environment_id, tunnel);
            }
        }
        let found: Vec<_> = endpoint
            .into_iter()
            .map(|endpoint| crate::remote_routes::FoundEndpoint {
                endpoint,
                proven: true,
            })
            .collect();
        crate::remote_routes::merge_paired_endpoints(environment_id, &found, self.new_authority);
    }
}

/// A saved address that another record can keep using: its own, over TLS, and not
/// pinned to a certificate the Host replaced.
fn reusable_endpoint(old: &StoredMachine, new_authority: bool) -> Option<String> {
    (old.ssh.is_none()
        && old.endpoint.starts_with("https://")
        && !(new_authority && crate::remote_routes::route_uses_pin(&old.endpoint)))
    .then(|| old.endpoint.clone())
}

/// A known machine paired again without SSH: a direct pairing of an SSH machine
/// adds a way in and never takes SSH away, and what the new pairing does not
/// supply stays as it was.
fn merge_paired_host(machine: &mut StoredMachine, old: &StoredMachine, direct: bool) -> KeptRoutes {
    let new_authority = machine
        .tls_ca_pin
        .as_ref()
        .zip(old.tls_ca_pin.as_ref())
        .is_some_and(|(new, known)| new != known);
    if machine.tls_ca_pin.is_none() {
        machine.tls_ca_pin = old.tls_ca_pin.clone();
    }
    if direct && old.ssh.is_some() {
        machine.ssh = old.ssh.clone();
        machine.endpoint = old.endpoint.clone();
    }
    KeptRoutes {
        addresses: Vec::new(),
        endpoint: reusable_endpoint(old, new_authority)
            .filter(|endpoint| *endpoint != machine.endpoint),
        new_authority,
    }
}

/// Forgets what was learned about machines and addresses that are no longer saved.
fn forget_unsaved_routes(machines: &[StoredMachine]) {
    let saved: Vec<_> = machines
        .iter()
        .map(|machine| (machine.ssh.clone(), machine.environment_id.clone()))
        .collect();
    crate::remote_routes::forget_unsaved(&saved);
}

/// The environment a saved machine belongs to.
pub(crate) fn saved_environment(app: &AppHandle, machine_id: &str) -> Option<String> {
    let state = app.state::<RemoteConnections>();
    let _guard = state.store.lock().ok()?;
    read_shared(&store_path(app).ok()?)
        .ok()?
        .iter()
        .find(|machine| machine.id == machine_id)
        .map(|machine| machine.environment_id.clone())
}

/// What an edit changes in a saved SSH machine: its label and where to dial.
/// The machine's id, environment id and credential are never part of it.
fn apply_edit(
    machines: &mut [StoredMachine],
    machine_id: &str,
    name: &str,
    target: String,
    port: Option<u16>,
    alternate: Option<String>,
    remote_port: Option<u16>,
) -> Result<StoredMachine, String> {
    if remote_port == Some(0) {
        return Err("The Host port must be a number from 1 to 65535.".into());
    }
    let machine = machines
        .iter_mut()
        .find(|m| m.id == machine_id)
        .ok_or("Machine is no longer connected")?;
    let old = machine
        .ssh
        .as_ref()
        .ok_or("This connection does not use SSH")?;
    // Older callers omit the host port and keep setup's saved value.
    let ssh = SshTarget {
        target,
        port,
        remote_port: remote_port.unwrap_or(old.remote_port),
        alternate,
        host_key_alias: None,
        identity_file: old.identity_file.clone(),
    };
    machine.endpoint = format!("ssh://{}", ssh.target);
    machine.ssh = Some(ssh);
    let name: String = name.trim().chars().take(100).collect();
    if !name.is_empty() {
        machine.name = name;
    }
    Ok(machine.clone())
}

/// Saves a new name or address for a machine and keeps everything that
/// projects and the host know it by. Where the way in changed, the tunnel to
/// the old address is closed here (on purpose, so nothing reports it as
/// dropped) and its cached failure goes with it; the caller then reconnects
/// through `remote_ssh_reconnect`, which can ask the user about a new host key.
#[tauri::command(async)]
pub fn remote_machine_update(
    app: AppHandle,
    state: State<'_, RemoteConnections>,
    machine_id: String,
    name: String,
    target: String,
    port: Option<u16>,
    alternate: Option<String>,
    remote_port: Option<u16>,
) -> Result<Machine, String> {
    let target = remote_ssh::validate_target(&target, port)?;
    let alternate = remote_ssh::validate_alternate(alternate.as_deref(), port)?
        .filter(|alternate| *alternate != target);
    // A running setup would write its older copy of the machine back over this.
    if state
        .jobs
        .lock()
        .map_err(|_| "Connection setup is unavailable")?
        .values()
        .any(|job| !job.view().done)
    {
        return Err("Another SSH connection is being set up. Finish or cancel it first.".into());
    }
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let path = store_path(&app)?;
    let mut machines = read(&path)?;
    let before = machines
        .iter()
        .find(|m| m.id == machine_id)
        .and_then(|m| m.ssh.clone());
    let machine = apply_edit(
        &mut machines,
        &machine_id,
        &name,
        target,
        port,
        alternate,
        remote_port,
    )?;
    write(&path, &machines)?;
    forget_unsaved_routes(&machines);
    // Only the old tunnel leaves the registry under the store lock. Ending its
    // ssh can wait seconds, so that happens after the lock is released.
    let retired = (before != machine.ssh).then(|| {
        state.invalidate_ws(&machine_id);
        state.tunnels.detach(&machine_id)
    });
    drop(_guard);
    drop(retired);
    Ok(machine.public())
}

/// Whether a saved machine is a desktop's automatic link to a host on this computer.
fn is_local_sync(machine: &StoredMachine, local_name: &str) -> bool {
    machine.ssh.is_none()
        && (machine.local_host || machine.name == local_name)
        && (machine.endpoint.starts_with("http://127.0.0.1:")
            || machine.endpoint.starts_with("http://localhost:"))
}

/// Persists ownership after reusing a connection to the launcher's current port.
/// SSH forwarding listeners are never eligible, even when their URL is loopback.
pub(crate) fn mark_local_host(
    app: &AppHandle,
    state: &RemoteConnections,
    machine_id: &str,
    current_endpoint: &str,
) -> Result<Machine, String> {
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let path = store_path(app)?;
    let mut machines = read(&path)?;
    let machine = machines
        .iter_mut()
        .find(|m| m.id == machine_id)
        .ok_or("Machine is no longer connected")?;
    mark_local_host_record(machine, current_endpoint)?;
    let public = machine.public();
    write(&path, &machines)?;
    Ok(public)
}

fn mark_local_host_record(
    machine: &mut StoredMachine,
    current_endpoint: &str,
) -> Result<(), String> {
    if machine.ssh.is_some()
        || machine.endpoint != current_endpoint
        || !(current_endpoint.starts_with("http://127.0.0.1:")
            || current_endpoint.starts_with("http://localhost:"))
    {
        return Err("This connection is not the local host".into());
    }
    machine.local_host = true;
    Ok(())
}

/// Forgets automatic local links to hosts other than the one now running on
/// this computer. An earlier product version ran its host on another port; a
/// stale link would otherwise win the lookup and report missing features.
pub(crate) fn prune_stale_local_sync(
    app: &AppHandle,
    state: &RemoteConnections,
    local_name: &str,
    current_endpoint: &str,
) -> Result<(), String> {
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let path = store_path(app)?;
    let machines = read(&path)?;
    let (stale, kept): (Vec<_>, Vec<_>) = machines.into_iter().partition(|machine| {
        is_local_sync(machine, local_name) && machine.endpoint != current_endpoint
    });
    if stale.is_empty() {
        return Ok(());
    }
    write(&path, &kept)?;
    for machine in stale {
        state.invalidate_ws(&machine.id);
        state.tunnels.remove(&machine.id);
    }
    Ok(())
}

/// The saved automatic link to this computer's Host, or `None` for any other
/// machine (an SSH link, a remote address, a missing record).
pub(crate) fn local_link(
    app: &AppHandle,
    state: &RemoteConnections,
    machine_id: &str,
) -> Option<Machine> {
    let _guard = state.store.lock().ok()?;
    let machines = read_shared(&store_path(app).ok()?).ok()?;
    let local_name = crate::local_host::local_device_name();
    machines
        .iter()
        .find(|m| m.id == machine_id && is_local_sync(m, &local_name))
        .map(StoredMachine::public)
}

/// Cheap authenticated call with the saved local link's own token, for the
/// once-per-launch revocation check. `Err` carries the RPC error text; refuses
/// any machine that is not the automatic loopback link.
pub(crate) fn probe_local_link_token(
    app: &AppHandle,
    state: &RemoteConnections,
    machine_id: &str,
) -> Result<(), String> {
    let local_name = crate::local_host::local_device_name();
    let (endpoint, token) = {
        let _guard = state
            .store
            .lock()
            .map_err(|_| "Connection store is locked")?;
        let machines = read_shared(&store_path(app)?)?;
        let machine = machines
            .iter()
            .find(|m| m.id == machine_id && is_local_sync(m, &local_name))
            .ok_or("This connection is not the local host")?;
        (machine.endpoint.clone(), machine.token.clone())
    };
    let descriptor = rpc(&endpoint, &token, None, "environment.describe", json!({}))?;
    // A credential that is not this computer's own, or has no key, is replaced once per launch.
    if proof_binding::needs_local_repair(&descriptor) {
        return Err("[RPC_AUTHORIZATION] Local desktop pairing needs to be renewed".into());
    }
    let supports_management = descriptor["capabilities"]
        .as_array()
        .is_some_and(|items| items.iter().any(|item| item == "devices.setManagement"));
    if supports_management {
        let paired = rpc(&endpoint, &token, None, "devices.paired", json!({}))?;
        let local = paired["devices"].as_array().is_some_and(|devices| {
            devices
                .iter()
                .any(|device| device["isCurrent"] == true && device["isLocalDesktop"] == true)
        });
        if !local {
            return Err("[RPC_AUTHORIZATION] Local desktop pairing needs to be renewed".into());
        }
    }
    Ok(())
}

/// Swaps in a fresh token for the saved local link, in place: the machine id
/// frontend state is keyed by survives. A pairing that reaches a different Host
/// replaces the record the way `connect_host` would (that Host's own record when
/// saved, else a new id). Only the automatic loopback link is ever touched.
fn apply_local_repair(
    machines: &mut Vec<StoredMachine>,
    machine_id: &str,
    environment_id: &str,
    token: &str,
    proof_seed: Option<String>,
    local_name: &str,
) -> Result<StoredMachine, String> {
    let index = machines
        .iter()
        .position(|m| m.id == machine_id && is_local_sync(m, local_name))
        .ok_or("This connection is not the local host")?;
    if machines[index].environment_id == environment_id {
        let machine = &mut machines[index];
        machine.token = token.to_string();
        machine.proof_seed = proof_seed;
        machine.local_host = true;
        return Ok(machine.clone());
    }
    let old = machines.remove(index);
    let id = machines
        .iter()
        .find(|m| m.environment_id == environment_id)
        .map(|m| m.id.clone())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    machines.retain(|m| m.id != id);
    let machine = StoredMachine {
        id,
        name: old.name,
        endpoint: old.endpoint,
        environment_id: environment_id.to_string(),
        token: token.to_string(),
        ssh: None,
        local_host: true,
        proof_seed,
        tls_ca_pin: None,
    };
    machines.push(machine.clone());
    Ok(machine)
}

/// Stores a token freshly issued by this computer's launcher on the saved
/// local link, after the Host confirmed it.
pub(crate) fn replace_local_pairing(
    app: &AppHandle,
    state: &RemoteConnections,
    machine_id: &str,
    token: &str,
    key: PairingKey,
) -> Result<Machine, String> {
    let token = normalize_device_token(token)?;
    let local_name = crate::local_host::local_device_name();
    let endpoint = {
        let _guard = state
            .store
            .lock()
            .map_err(|_| "Connection store is locked")?;
        read_shared(&store_path(app)?)?
            .iter()
            .find(|m| m.id == machine_id && is_local_sync(m, &local_name))
            .ok_or("This connection is not the local host")?
            .endpoint
            .clone()
    };
    let _signing = key.sign_for(&token);
    let (descriptor, environment_id) = describe_for_pairing(&endpoint, &token, None)?;
    if key.environment_id != environment_id {
        return Err("Host identity changed".into());
    }
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let path = store_path(app)?;
    let mut machines = read(&path)?;
    let previous = machines
        .iter()
        .find(|machine| {
            machine.id == machine_id
                && machine.environment_id == environment_id
                && is_local_sync(machine, &local_name)
                && !machine.token.is_empty()
                && machine.token != token
        })
        .map(|machine| (machine.token.clone(), machine.seed()));
    let machine = apply_local_repair(
        &mut machines,
        machine_id,
        &environment_id,
        &token,
        Some(key.encoded_seed()),
        &local_name,
    )?;
    write(&path, &machines)?;
    state.invalidate_ws(machine_id);
    state.invalidate_ws(&machine.id);
    state.observe_ws_capability(&machine, &descriptor);
    drop(_guard);
    announce_paired(app, &environment_id);
    if let Some((previous_token, previous_seed)) = previous {
        // The replaced credential may be bound too; its key left the store with it.
        let _previous_signing = previous_seed
            .map(|seed| device_proof::PendingProof::new(&previous_token, &environment_id, seed));
        let _ = rpc(
            &endpoint,
            &previous_token,
            Some(&environment_id),
            "devices.revokeSelf",
            json!({}),
        );
    }
    Ok(machine.public())
}

#[tauri::command]
pub async fn remote_disconnect(app: AppHandle, machine_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<RemoteConnections>();
        let _guard = state
            .store
            .lock()
            .map_err(|_| "Connection store is locked")?;
        let path = store_path(&app)?;
        disconnect_saved_machine(&state, &path, &machine_id)?;
        forget_unsaved_routes(&read_shared(&path)?);
        // Only the old tunnel leaves the registry under the store lock. Ending its
        // ssh can wait seconds, so that happens after the lock is released.
        let retired = state.tunnels.detach(&machine_id);
        folder_access::stop_machine(&machine_id);
        drop(_guard);
        drop(retired);
        Ok(())
    })
    .await
    .map_err(|e| format!("Remote disconnect task failed: {e}"))?
}

/// The owner turned a machine off: close its SSH tunnel and Host WebSocket now. The saved
/// machine, its credential and learned routes stay, so turning it on dials again.
#[tauri::command(async)]
pub fn remote_close_connection(state: State<'_, RemoteConnections>, machine_id: String) {
    state.invalidate_ws(&machine_id);
    state.tunnels.remove(&machine_id);
    folder_access::stop_machine(&machine_id);
}

/// Caller holds the canonical connection-store lock through write + retirement.
fn disconnect_saved_machine(
    state: &RemoteConnections,
    path: &Path,
    machine_id: &str,
) -> Result<(), String> {
    let mut machines = read(path)?;
    machines.retain(|m| m.id != machine_id);
    write(path, &machines)?;
    state.invalidate_ws(machine_id);
    Ok(())
}

/// HTTP calls and SSH tunnel starts block for seconds when a Host hangs. Run
/// them on the blocking pool so they cannot occupy every async worker and
/// stall true async commands.
#[tauri::command]
// Preserve the existing IPC/process-launch argument contract.
pub async fn remote_request(
    app: AppHandle,
    window: tauri::Window,
    machine_id: String,
    method: String,
    params: Value,
    fresh: Option<bool>,
    allow_connect: Option<bool>,
    expected_environment_id: Option<String>,
    // The renderer may still send the sync cycle id; the Host owns sync now.
    sync_cycle_id: Option<String>,
) -> Result<Value, String> {
    let _ = sync_cycle_id;
    tauri::async_runtime::spawn_blocking(move || {
        let state: State<'_, RemoteConnections> = app.state();
        remote_request_blocking(
            &app,
            &window,
            &state,
            machine_id,
            method,
            params,
            fresh,
            allow_connect,
            expected_environment_id,
        )
    })
    .await
    .map_err(|e| format!("Remote request task failed: {e}"))?
}

fn remote_request_blocking(
    app: &AppHandle,
    window: &tauri::Window,
    state: &RemoteConnections,
    machine_id: String,
    method: String,
    params: Value,
    fresh: Option<bool>,
    allow_connect: Option<bool>,
    expected_environment_id: Option<String>,
) -> Result<Value, String> {
    if !supported_remote_method(&method)
        || !method_catalog::allows_integration_discovery(
            &method,
            &params,
            expected_environment_id.as_deref(),
        )
    {
        return Err("Unsupported remote operation".into());
    }
    if method == "machine.changes" && changes::is_empty_subscription(&params) {
        // Releasing a renderer registration is local. Never start an SSH tunnel
        // or read credentials merely because a disconnected pane closes.
        return state
            .changes
            .request(&machine_id, window.label(), params, |_| {
                Err("Empty subscriptions do not need a host request".into())
            });
    }
    let machine = machine_for_request(
        state,
        &store_path(app)?,
        &machine_id,
        expected_environment_id.as_deref(),
    )?;
    if !decision_model_key_allowed(
        &method,
        params.get("apiKey").is_some(),
        machine.local_host && is_local_sync(&machine, ""),
    ) {
        return Err("Decision model keys are available only on this computer.".into());
    }
    if !live_stream_method_allowed(&method, machine.local_host && is_local_sync(&machine, "")) {
        return Err("This Live streaming action is only available on this computer.".into());
    }
    if !local_host_method_allowed(&method, machine.local_host && is_local_sync(&machine, "")) {
        return Err("This action is only available on this computer.".into());
    }
    if fresh == Some(true) && machine.ssh.is_some() {
        state.tunnels.forget_failure(&machine.id);
        direct_routes::forget_failures(|id| id == machine.environment_id);
    }
    // Background polling must respect the owner's automatic reconnect setting.
    let allow = fresh == Some(true) || allow_connect != Some(false);
    let disclosure = Mutex::new(None);
    let window_request = HostWsBroker::supports_method(&method).then(|| {
        state
            .window_requests
            .begin(&state.ws, &machine.id, window.label())
    });
    let consumer = window_request
        .as_ref()
        .map_or(window.label(), |request| request.owner.as_str());
    let send = |params| {
        machine_rpc_for_consumer(
            state,
            &machine,
            &method,
            params,
            allow,
            Some((app, consumer)),
            Some(&disclosure),
        )
    };
    let response = if method == "machine.changes" {
        state
            .changes
            .request(&machine.id, window.label(), params, send)
    } else if shareable_remote_read(&method, &params)
        && !(state.ws_enabled(&machine) && HostWsBroker::supports_params(&method, &params))
    {
        let key = serde_json::to_string(&json!([
            machine.id,
            machine.environment_id,
            machine.token,
            machine.endpoint,
            machine.ssh,
            method,
            params
        ]))
        .map_err(|_| "Invalid remote read")?;
        state.reads.request(
            key,
            rpc_timeout(&method, &params) + std::time::Duration::from_secs(5),
            || send(params),
        )
    } else {
        send(params)
    };
    {
        let _guard = state
            .store
            .lock()
            .map_err(|_| "Connection store is locked")?;
        let current = read_uncached(&store_path(app)?)?;
        if !current
            .iter()
            .any(|saved| same_request_route(&machine, saved))
        {
            state.invalidate_ws(&machine.id);
            return Err("Connection changed while the request was running. Its outcome is unknown; refresh before retrying an action.".into());
        }
        if let Some(guard) = disclosure
            .lock()
            .map_err(|_| "Native reply disclosure is unavailable")?
            .as_ref()
        {
            check_remote_reply(guard, &method)?;
        }
        // A reconnect probes over HTTP. Without retiring the blocked lane, a
        // successful probe leaves every subsequent WebSocket read blocked.
        // Only the explicit, successful probe for this saved identity can do
        // this; ordinary polling, failed auth and another Host cannot reopen it.
        if fresh == Some(true)
            && method == "environment.describe"
            && response.as_ref().is_ok_and(|descriptor| {
                descriptor.get("environmentId").and_then(Value::as_str)
                    == Some(machine.environment_id.as_str())
            })
        {
            state.ws.retry_blocked_machine(&machine.id);
        }
    }
    let result = response?;
    if method == "environment.describe"
        && result.get("environmentId").and_then(Value::as_str)
            != Some(machine.environment_id.as_str())
    {
        return Err("Host identity changed. Add this machine again before continuing.".into());
    }
    if method == "environment.describe" {
        proof_binding::upgrade(app, state, &machine, &result);
        direct_routes::learn(app, &machine, &result);
        public_routes::learn(app, &machine, &result);
    }
    Ok(result)
}

fn saved_ws_machine(
    app: &AppHandle,
    state: &RemoteConnections,
    machine_id: &str,
) -> Result<StoredMachine, WsFailure> {
    let _guard = state
        .store
        .lock()
        .map_err(|_| WsFailure::local("RPC_WS_STORE", "Native connection store is unavailable"))?;
    read_uncached(
        &store_path(app).map_err(|_| {
            WsFailure::local("RPC_WS_STORE", "Native connection store is unavailable")
        })?,
    )
    .map_err(|_| WsFailure::local("RPC_WS_STORE", "Native connection store is unavailable"))?
    .iter()
    .find(|machine| machine.id == machine_id)
    .cloned()
    .ok_or_else(|| WsFailure::local("RPC_WS_DETACHED", "Machine is no longer connected"))
}

fn with_current_ws_machine<T>(
    app: &AppHandle,
    state: &RemoteConnections,
    machine: &StoredMachine,
    admit: impl FnOnce() -> Result<T, WsFailure>,
) -> Result<T, WsFailure> {
    let _guard = state
        .store
        .lock()
        .map_err(|_| WsFailure::local("RPC_WS_STORE", "Native connection store is unavailable"))?;
    let path = store_path(app)
        .map_err(|_| WsFailure::local("RPC_WS_STORE", "Native connection store is unavailable"))?;
    let machines = read_uncached(&path)
        .map_err(|_| WsFailure::local("RPC_WS_STORE", "Native connection store is unavailable"))?;
    if !machines
        .iter()
        .any(|current| same_request_route(machine, current))
    {
        state.invalidate_ws(&machine.id);
        return Err(WsFailure::local(
            "RPC_WS_ROUTE_CHANGED",
            "Native connection changed before admission",
        ));
    }
    admit()
}

/// Blocking Host-connection work off Tauri's async workers: a hung Host must
/// not occupy the threads that stop and write commands need.
async fn run_ws_blocking<T: Send + 'static>(
    label: &'static str,
    work: impl FnOnce() -> Result<T, WsFailure> + Send + 'static,
) -> Result<T, WsFailure> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| {
            WsFailure::local("RPC_WS_TASK", &format!("{label} task failed: {error}"))
        })?
}

/// Maps an `environment.describe` discovery error to an allowlisted `WsFailure` without ever
/// copying raw native error text (which may contain credentials, command lines or paths).
fn classify_discovery_failure(error: &str) -> WsFailure {
    let lower = error.to_ascii_lowercase();
    if error.contains("[RPC_PROOF_REQUIRED]") {
        return WsFailure::local(
            "RPC_WS_IDENTITY",
            "[RPC_PROOF_REQUIRED] Re-pair this computer over a private connection",
        );
    }
    if error.contains("[RPC_AUTHORIZATION]") {
        return WsFailure::local(
            "RPC_WS_IDENTITY",
            "[RPC_AUTHORIZATION] Machine refused pairing",
        );
    }
    if lower.contains("host identity changed") {
        return WsFailure::local("RPC_WS_IDENTITY", "Saved Host identity changed");
    }
    if error.contains("[RPC_ROUTE_REJECTED]") {
        return WsFailure::local(
            "RPC_WS_BLOCKED",
            "[RPC_ROUTE_REJECTED] Route header or proxy was refused",
        );
    }
    if lower.contains("machine connection is disabled") {
        return WsFailure::local("RPC_WS_DISABLED", "Machine connection is disabled");
    }
    if lower.contains("host is not running on the machine") {
        return WsFailure::local("RPC_WS_UNAVAILABLE", "Host is not running on the machine");
    }
    if lower.contains("bycoda host on this computer is being updated") {
        return WsFailure::local(
            "RPC_WS_UNAVAILABLE",
            "Machine is unreachable. bycoda Host on this computer is being updated; it answers again in about a minute.",
        );
    }
    if lower.contains("connection attempt is in progress") {
        return WsFailure::local(
            "RPC_WS_UNAVAILABLE",
            "Machine is unreachable right now: a connection attempt is in progress.",
        );
    }
    if lower.contains("no active ssh tunnel") {
        return WsFailure::local(
            "RPC_WS_SSH",
            "Machine is unreachable. No active SSH tunnel.",
        );
    }
    if error.contains("[RPC_DNS]") {
        return WsFailure::local(
            "RPC_WS_UNAVAILABLE",
            "[RPC_DNS] Machine address could not be resolved",
        );
    }
    if error.contains("[RPC_PROXY]") {
        return WsFailure::local(
            "RPC_WS_UNAVAILABLE",
            "[RPC_PROXY] Network proxy could not connect",
        );
    }
    if error.contains("[RPC_TIMEOUT]") {
        return WsFailure::local("RPC_WS_DEADLINE", "[RPC_TIMEOUT] Host discovery timed out");
    }
    if lower.contains("ssh connection failed")
        || lower.contains("ssh timed out")
        || lower.contains("could not start openssh")
    {
        if lower.contains("remote host identification has changed")
            || lower.contains("host key verification failed")
            || lower.contains("no matching host key type")
        {
            return WsFailure::local(
                "RPC_WS_SSH",
                "SSH connection failed: Host key verification failed.",
            );
        }
        if lower.contains("permission denied")
            || lower.contains("authentication failed")
            || lower.contains("too many authentication failures")
            || lower.contains("passphrase")
            || lower.contains("no mutual signature algorithm")
        {
            return WsFailure::local("RPC_WS_SSH", "SSH connection failed: Permission denied.");
        }
        if lower.contains("ssh timed out") {
            return WsFailure::local("RPC_WS_SSH", "SSH timed out connecting to the machine.");
        }
        return WsFailure::local("RPC_WS_SSH", "SSH connection failed.");
    }
    if lower.contains("machine is unreachable") {
        return WsFailure::local("RPC_WS_UNAVAILABLE", "Machine is unreachable.");
    }
    WsFailure::local("RPC_WS_DISCOVERY", "Authenticated Host discovery failed")
}

/// Desktop adapters attach with a saved machine ID. Tokens and SSH credentials
/// remain in this process; the sink is scoped to the invoking Tauri window.
#[tauri::command]
pub async fn host_connection_attach(
    app: AppHandle,
    window: tauri::Window,
    machine_id: String,
    allow_connect: Option<bool>,
) -> Result<bool, WsFailure> {
    run_ws_blocking("host_connection_attach", move || {
        let state = app.state::<RemoteConnections>();
        let machine = saved_ws_machine(&app, &state, &machine_id)?;
        // Negotiate using authenticated compatibility discovery before opening WS.
        let descriptor = machine_rpc(
            &state,
            &machine,
            "environment.describe",
            json!({}),
            allow_connect != Some(false),
        )
        .map_err(|error| classify_discovery_failure(&error))?;
        if descriptor["environmentId"].as_str() != Some(machine.environment_id.as_str()) {
            state.invalidate_ws(&machine.id);
            return Err(WsFailure::local(
                "RPC_WS_IDENTITY",
                "Saved Host identity changed",
            ));
        }
        if !state.ws_enabled(&machine) {
            return Ok(false);
        }
        let route = native_ws_route(&state, &machine, allow_connect != Some(false))?;
        let label = window.label().to_owned();
        let consumer = label.clone();
        let event_app = app.clone();
        with_current_ws_machine(&app, &state, &machine, || {
            state.ws.attach(
                &route,
                &consumer,
                // One ordered array per batch window and window label: a busy remote
                // stream costs one webview eval per tick, not one per frame.
                crate::host_ws::event_batch::batched_sink(Arc::new(move |events| {
                    let _ = event_app.emit_to(
                        &label,
                        HOST_CONNECTION_EVENT,
                        crate::host_ws::event_batch::envelope_batch(&machine_id, events),
                    );
                })),
            )
        })?;
        Ok(true)
    })
    .await
}

#[tauri::command]
pub fn host_connection_detach(
    window: tauri::Window,
    state: State<'_, RemoteConnections>,
    machine_id: String,
) {
    state
        .window_requests
        .detach_stream(&state.ws, &machine_id, window.label());
}

#[tauri::command]
pub async fn host_connection_request(
    app: AppHandle,
    window: tauri::WebviewWindow,
    machine_id: String,
    method: String,
    params: Value,
    request_id: Option<String>,
    command_id: Option<String>,
    response_timeout_ms: Option<u64>,
    allow_connect: Option<bool>,
) -> Result<WsReply, WsFailure> {
    let issuer = crate::control::receipts::capture(&window)
        .map_err(|_| WsFailure::local("RPC_WS_DETACHED", "Native window is unavailable"))?;
    run_ws_blocking("host_connection_request", move || {
        let state = app.state::<RemoteConnections>();
        if !HostWsBroker::supports_method(&method) {
            return Err(WsFailure::unsupported());
        }
        let machine = saved_ws_machine(&app, &state, &machine_id)?;
        if !state.ws_enabled(&machine) {
            return Err(WsFailure::unsupported());
        }
        let route = native_ws_route(&state, &machine, allow_connect != Some(false))?;
        let command_id = command_id.or_else(|| params["commandId"].as_str().map(str::to_owned));
        let pending = with_current_ws_machine(&app, &state, &machine, || {
            state.ws.begin_request(
                &route,
                window.label(),
                &method,
                params,
                RequestOptions {
                    request_id: request_id.clone(),
                    command_id: command_id.clone(),
                    response_timeout: response_timeout_ms.map(std::time::Duration::from_millis),
                    absolute_deadline: None,
                    issuer: Some(issuer.clone()),
                },
            )
        });
        let reply = pending.and_then(|pending| pending.wait());
        let current = saved_ws_machine(&app, &state, &machine_id);
        if !current
            .as_ref()
            .is_ok_and(|current| same_request_route(&machine, current))
        {
            state.invalidate_ws(&machine.id);
            let mut error = WsFailure::local(
                "RPC_WS_ROUTE_CHANGED",
                "Native connection changed during the request",
            );
            error.generation = match &reply {
                Ok(reply) => Some(reply.generation),
                Err(error) => error.generation,
            };
            error.request_id = reply
                .as_ref()
                .err()
                .and_then(|error| error.request_id.clone())
                .or(request_id);
            error.command_id = reply
                .as_ref()
                .err()
                .and_then(|error| error.command_id.clone())
                .or(command_id);
            error.uncertain = match &reply {
                Ok(_) => HostWsBroker::method_has_effect(&method),
                Err(error) => error.uncertain,
            };
            return Err(error);
        }
        reply.and_then(|reply| {
            disclose_public_reply(reply, &method, request_id, command_id, |reply| {
                with_current_ws_machine(&app, &state, &machine, || reply.disclose())
            })
        })
    })
    .await
}

/// Off the main thread: resolving the route takes the machine's SSH tunnel
/// slot, which a reconnect holds for up to its 20 s start.
#[tauri::command]
pub async fn host_connection_cancel(
    app: AppHandle,
    window: tauri::Window,
    machine_id: String,
    request_id: String,
) -> Result<(), WsFailure> {
    run_ws_blocking("host_connection_cancel", move || {
        let state = app.state::<RemoteConnections>();
        let machine = saved_ws_machine(&app, &state, &machine_id)?;
        // Cancellation never creates an SSH tunnel or opens a replacement pipe.
        if let Ok(route) = native_ws_route(&state, &machine, false) {
            state.ws.cancel_request(&route, window.label(), &request_id);
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn host_connection_bulk(
    app: AppHandle,
    window: tauri::Window,
    machine_id: String,
    descriptor: Value,
    response_timeout_ms: Option<u64>,
) -> Result<Value, WsFailure> {
    run_ws_blocking("host_connection_bulk", move || {
        let state = app.state::<RemoteConnections>();
        let machine = saved_ws_machine(&app, &state, &machine_id)?;
        if !state.ws_enabled(&machine) {
            return Err(WsFailure::unsupported());
        }
        let route = native_ws_route(&state, &machine, false)?;
        let result = state.ws.fetch_bulk(
            &route,
            window.label(),
            &descriptor,
            response_timeout_ms.map(std::time::Duration::from_millis),
        );
        if !saved_ws_machine(&app, &state, &machine_id)
            .as_ref()
            .is_ok_and(|current| same_request_route(&machine, current))
        {
            state.invalidate_ws(&machine.id);
            return Err(WsFailure::local(
                "RPC_WS_ROUTE_CHANGED",
                "Native connection changed during bulk transfer",
            ));
        }
        result.and_then(|pending| {
            with_current_ws_machine(&app, &state, &machine, || pending.disclose())
        })
    })
    .await
}

fn shareable_remote_read(method: &str, params: &Value) -> bool {
    matches!(
        method,
        "sessions.sync"
            | "sessions.page"
            | "sessions.block"
            | "sessions.inlineVisual"
            | "sessions.syncChunk"
            | "sessions.list"
            | "environment.describe"
            | "models.list"
            | "tasks.preflight"
            | "git.diff"
            | "git.index"
            | "git.fileDiff"
            | "git.branches"
            | "git.worktrees"
    ) || (method == "workspace.run"
        && matches!(
            params.get("command").and_then(Value::as_str),
            Some(
                "git_diff_index"
                    | "git_file_diff"
                    | "git_diff_files"
                    | "git_diff_stats"
                    | "stat_files"
                    | "find_ignored_file"
                    | "list_dir"
                    | "list_project_files"
            )
        ))
}

/// `deadline` bounds the connect and the call for optional metadata reads.
pub(crate) fn local_social_rpc_until(
    app: &AppHandle,
    method: &str,
    params: Value,
    deadline: Option<std::time::Instant>,
) -> Result<Value, String> {
    if !matches!(method, "social.bridge.describe" | "social.access.issue") {
        return Err("Unsupported native social bridge operation".into());
    }
    let channel = NativeServiceChannel::connect_until(app, deadline)?;
    channel
        .request_until(method, params, deadline)?
        .project(|value| {
            let mut value = value.clone();
            if method == "social.access.issue" && value.get("endpoint").is_none() {
                value["endpoint"] = json!(channel.endpoint());
            }
            Ok(value)
        })
}

pub(crate) fn local_editor_format_rpc(app: &AppHandle, params: Value) -> Result<Value, String> {
    // An unpaired local editor preserves its existing formatter-unavailable result.
    let state: State<'_, RemoteConnections> = app.state();
    let paired = {
        let _guard = state
            .store
            .lock()
            .map_err(|_| "Connection store is locked")?;
        read_uncached(&store_path(app)?)?
            .iter()
            .any(|m| is_local_sync(m, "This computer (local sync)") && !m.token.is_empty())
    };
    if !paired {
        return Ok(Value::Null);
    }
    NativeServiceChannel::connect(app)?.project(
        "workspace.run",
        json!({"command":"format_text_file","args":params}),
        |value| Ok(value.clone()),
    )
}

fn require_machine_environment(
    machine: &StoredMachine,
    expected: Option<&str>,
) -> Result<(), String> {
    account_routes::require_machine_enabled(machine)?;
    if expected.is_some_and(|expected| expected != machine.environment_id) {
        return Err(
            "The owning Host environment changed; reconnect this conversation before sending"
                .into(),
        );
    }
    Ok(())
}
/// One owner request to this computer's Host over the desktop's automatic local link, for native
/// commands that need data only the Host holds (no window, no shared reads). It fails when the
/// link is missing or the Host does not answer, so callers can refuse instead of guessing.
pub(crate) fn local_host_call(
    app: &AppHandle,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let state: State<'_, RemoteConnections> = app.state();
    let machine = {
        let _guard = state
            .store
            .lock()
            .map_err(|_| "Connection store is locked")?;
        read_shared(&store_path(app)?)?
            .iter()
            .find(|machine| machine.local_host && is_local_sync(machine, ""))
            .cloned()
            .ok_or("This computer's Host is not connected.")?
    };
    machine_rpc(&state, &machine, method, params, true)
}

fn machine_for_request(
    state: &RemoteConnections,
    path: &Path,
    machine_id: &str,
    expected_environment: Option<&str>,
) -> Result<StoredMachine, String> {
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let machines = if expected_environment.is_some() {
        Arc::new(read_uncached(path)?)
    } else {
        read_shared(path)?
    };
    let machine = machines
        .iter()
        .find(|machine| machine.id == machine_id)
        .cloned()
        .ok_or("Machine is no longer connected")?;
    require_machine_environment(&machine, expected_environment)?;
    Ok(machine)
}

pub(crate) fn project_terminal_ssh_target(
    app: &AppHandle,
    machine_id: &str,
    environment_id: &str,
) -> Result<SshTarget, String> {
    account_routes::require_environment_enabled(environment_id)?;
    let state = app.state::<RemoteConnections>();
    let machine = machine_for_request(&state, &store_path(app)?, machine_id, Some(environment_id))?;
    let saved = machine
        .ssh
        .ok_or("This project's machine has no saved SSH connection")?;
    // Reuse the current Host tunnel's route, including the known-host alias for its alternate.
    Ok(state.tunnels.dialed(machine_id).unwrap_or(saved))
}

pub(crate) fn local_conversation_environment(app: &AppHandle) -> Result<String, String> {
    let state: State<'_, RemoteConnections> = app.state();
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    read(&store_path(app)?)?
        .into_iter()
        .find(|machine| is_local_sync(machine, "This computer (local sync)"))
        .map(|machine| machine.environment_id)
        .ok_or("Connect the local bycoda Host for history import".into())
}

pub(crate) fn conversation_machine_call(
    app: &AppHandle,
    action: &str,
    _input: &Value,
    _owner: &str,
    _expires_at: &Value,
) -> Result<Value, String> {
    if action != "machines.list" {
        return Err("Device operations require their original desktop issuer".into());
    }
    let state: State<'_, RemoteConnections> = app.state();
    let _guard = state
        .store
        .lock()
        .map_err(|_| "Connection store is locked")?;
    let machines = read_uncached(&store_path(app)?)?;
    Ok(
        json!({"machines": machines.iter().map(|machine| json!({"id":machine.id,"name":machine.name,
        "environmentId":machine.environment_id,"localHost":machine.local_host})).collect::<Vec<_>>() }),
    )
}

pub(crate) fn conversation_machine_call_pinned(
    app: &AppHandle,
    action: &str,
    input: &Value,
    owner: &str,
    expires_at: &Value,
    issuer: &Arc<NativeServiceChannel>,
    taken: &NativeServiceReply,
) -> Result<NativeDeviceReply, String> {
    if !matches!(
        action,
        "devices.status"
            | "devices.preflight"
            | "devices.preview"
            | "devices.preview.status"
            | "devices.list"
            | "devices.start"
            | "devices.boot"
            | "devices.capture"
            | "devices.control.status"
            | "devices.control.claim"
            | "devices.control.release"
            | "devices.control.renew"
            | "devices.inspect"
            | "devices.action"
            | "devices.touch"
    ) {
        return Err("Unsupported paired device operation".into());
    }
    taken.check()?;
    if !taken.is_issued_by(issuer) || !issuer.is_current() {
        return Err("The original desktop issuer changed".into());
    }
    let state: State<'_, RemoteConnections> = app.state();
    let id = input
        .get("machineId")
        .and_then(Value::as_str)
        .ok_or("Explicit machineId required")?;
    let mut params = input.clone();
    params
        .as_object_mut()
        .ok_or("Invalid machine input")?
        .remove("machineId");
    if action.starts_with("devices.preview") {
        params["previewOwner"] = json!(owner);
        params["previewExpiresAt"] = expires_at.clone();
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "Clock unavailable")?
        .as_millis();
    let remaining = expires_at
        .as_u64()
        .map(u128::from)
        .and_then(|expires| expires.checked_sub(now))
        .filter(|remaining| *remaining > 0)
        .ok_or("The original desktop device request expired before dispatch")?;
    let remaining = std::time::Duration::from_millis(
        u64::try_from(remaining).map_err(|_| "Invalid desktop request deadline")?,
    );
    let started = std::time::Instant::now();
    let grant_deadline = started
        .checked_add(remaining)
        .ok_or("Invalid desktop request deadline")?;
    let deadline = (started + rpc_timeout(action, &params)).min(grant_deadline);
    let environment = {
        let _guard = state
            .store
            .lock()
            .map_err(|_| "Connection store is locked")?;
        read_uncached(&store_path(app)?)?
            .into_iter()
            .find(|m| m.id == id)
            .ok_or("Selected machine is no longer connected")?
            .environment_id
    };
    let channel = native_devices::NativeDeviceChannel::connect(
        app,
        &state,
        id,
        &environment,
        taken,
        deadline,
        grant_deadline,
    )?;
    channel.request(action, params, taken, deadline)
}

#[tauri::command]
pub async fn social_authority_status(app: AppHandle) -> Result<Value, String> {
    crate::harness::run_blocking("social_authority_status", move || {
        let state = app.state::<RemoteConnections>();
        let source = NativeServiceChannel::connect(&app)?;
        let machines = {
            let _guard = state
                .store
                .lock()
                .map_err(|_| "Connection store is locked")?;
            read_uncached(&store_path(&app)?)?
        };
        source.project("social.native.status", json!({}), |value| {
            let mut value = value.clone();
            value["sourceMachineId"] = json!(source.machine_id());
            if let Some(id) = value["authority"]["environmentId"]
                .as_str()
                .map(str::to_owned)
            {
                value["authorityMachineId"] = machines
                    .iter()
                    .find(|m| m.environment_id == id)
                    .map(|m| json!(m.id))
                    .unwrap_or(Value::Null);
            }
            Ok(value)
        })
    })
    .await
}

#[tauri::command]
pub async fn social_authority_connect(
    app: AppHandle,
    machine_id: Option<String>,
    mapping: Value,
    source_endpoint: Option<String>,
) -> Result<Value, String> {
    crate::harness::run_blocking("social_authority_connect", move || {
        let state = app.state::<RemoteConnections>();
        let source = NativeServiceChannel::connect(&app)?;
        let Some(id) = machine_id else {
            return source.project("social.native.reset", json!({}), |value| Ok(value.clone()));
        };
        let target = {
            let _guard = state
                .store
                .lock()
                .map_err(|_| "Connection store is locked")?;
            read_uncached(&store_path(&app)?)?
                .into_iter()
                .find(|m| m.id == id && m.environment_id != source.environment_id())
                .ok_or("Choose a different paired host")?
        };
        let source_url = source_endpoint
            .ok_or("Enter this host's HTTPS endpoint reachable from the central authority")?;
        let source_url = social_peer_endpoint(&source_url)?;
        let authority_url = social_peer_endpoint(&target.endpoint)?;
        let peer = NativeServiceChannel::peer(&app, &target.id, &target.environment_id)?;
        let enrollment = source.request(
            "social.native.enroll",
            json!({"environmentId":target.environment_id}),
        )?;
        let token = enrollment.project(|value| {
            value["token"]
                .as_str()
                .map(str::to_owned)
                .ok_or("Social enrollment failed".into())
        })?;
        enrollment.check()?;
        // The dedicated enrollment token is forwarded only to its original paired
        // authority. It is never a device/session tool principal or renderer value.
        let registered = peer.request(
            "social.native.register",
            json!({"environmentId":source.environment_id(),
            "endpoint":source_url,"token":token,"mapping":mapping}),
        )?;
        registered.check()?;
        enrollment.check()?;
        let result = source.request(
            "social.native.authority",
            json!({"environmentId":target.environment_id,
            "endpoint":authority_url,"mapping":mapping}),
        )?;
        registered.check()?;
        result.project(|value| Ok(value.clone()))
    })
    .await
}

#[path = "remote/method_catalog.rs"]
mod method_catalog;
use method_catalog::{
    decision_model_key_allowed, live_stream_method_allowed, local_host_method_allowed,
    supported_remote_method,
};
#[path = "remote/social_endpoint.rs"]
mod social_endpoint;
use social_endpoint::social_peer_endpoint;
#[path = "remote/transport_health.rs"]
mod transport_health;
pub(crate) use transport_health::local_host_refusing;

/// A machine set up again: it keeps its id, so its projects and sessions stay
/// linked. Added anew from another address (its Tailscale one, say), it keeps
/// the address it had and takes the new one as its other address, rather
/// than losing the first; it keeps its name unless a new one was given. An
/// address there is no room for, and the way in of a machine that had no SSH
/// until now, are returned to be kept as learned routes.
fn merge_known_machine(
    machine: &mut StoredMachine,
    old: &StoredMachine,
    adding: bool,
    named: bool,
) -> KeptRoutes {
    machine.id = old.id.clone();
    // SSH reports no certificate; the one its direct routes are pinned to stays.
    if machine.tls_ca_pin.is_none() {
        machine.tls_ca_pin = old.tls_ca_pin.clone();
    }
    // The same credential keeps the key it was bound to while the job ran.
    if machine.token == old.token && machine.proof_seed.is_none() {
        machine.proof_seed = old.proof_seed.clone();
    }
    // Setup/reconnect may have started before a key was assigned. Keep the
    // latest saved binding instead of writing the job's older target over it.
    if let (Some(new), Some(previous)) = (machine.ssh.as_mut(), old.ssh.as_ref()) {
        new.identity_file = previous.identity_file.clone();
    }
    let mut kept = KeptRoutes::default();
    if !adding {
        return kept;
    }
    if !named {
        machine.name = old.name.clone();
    }
    let (Some(new), Some(previous)) = (machine.ssh.as_mut(), old.ssh.as_ref()) else {
        kept.endpoint = reusable_endpoint(old, false);
        return kept;
    };
    let mut others = Vec::new();
    if new.target != previous.target {
        let added = std::mem::replace(&mut new.target, previous.target.clone());
        // The saved other address keeps its place; a third one is learned.
        others.extend(
            previous
                .alternate
                .clone()
                .map(|other| (other, previous.port)),
        );
        others.push((added, new.port));
        others.extend(new.alternate.take().map(|other| (other, new.port)));
        new.port = previous.port.or(new.port);
        machine.endpoint = format!("ssh://{}", new.target);
    } else {
        others.extend(new.alternate.take().map(|other| (other, new.port)));
        others.extend(
            previous
                .alternate
                .clone()
                .map(|other| (other, previous.port)),
        );
    }
    let mut known = vec![new.target.clone()];
    others.retain(|(other, _)| {
        let first = !known.contains(other);
        known.push(other.clone());
        first
    });
    let mut others = others.into_iter();
    new.alternate = others.next().map(|(other, _)| other);
    kept.addresses = others.collect();
    kept
}

/// A saved SSH machine at the same address as `new` that now answers as
/// another environment, i.e. its host was reinstalled with new data.
fn replaced_machine<'a>(
    machines: &'a [StoredMachine],
    new: &StoredMachine,
) -> Option<&'a StoredMachine> {
    let new_ssh = new.ssh.as_ref()?;
    let addresses = |ssh: &SshTarget| {
        std::iter::once(ssh.target.to_ascii_lowercase())
            .chain(ssh.alternate.iter().map(|value| value.to_ascii_lowercase()))
            .collect::<Vec<_>>()
    };
    let wanted = addresses(new_ssh);
    machines.iter().find(|machine| {
        machine.environment_id != new.environment_id
            && machine.ssh.as_ref().is_some_and(|ssh| {
                ssh.port == new_ssh.port
                    && addresses(ssh)
                        .iter()
                        .any(|address| wanted.contains(address))
            })
    })
}

mod ssh_jobs;
use ssh_jobs::start_ssh_job;

#[tauri::command(async)]
pub fn remote_ssh_begin(
    app: AppHandle,
    target: String,
    name: String,
    port: Option<u16>,
    alternate: Option<String>,
    expected_environment_id: Option<String>,
) -> Result<String, String> {
    let target = remote_ssh::validate_target(&target, port)?;
    let alternate = remote_ssh::validate_alternate(alternate.as_deref(), port)?
        .filter(|alternate| *alternate != target);
    start_ssh_job(
        app,
        SshTarget {
            target,
            port,
            remote_port: 3776,
            alternate,
            host_key_alias: None,
            identity_file: None,
        },
        name.trim().chars().take(100).collect(),
        None,
        false,
        expected_environment_id.filter(|id| !id.is_empty()),
    )
}

#[tauri::command(async)]
pub fn remote_ssh_reconnect(
    app: AppHandle,
    state: State<'_, RemoteConnections>,
    machine_id: String,
    upgrade: Option<bool>,
) -> Result<String, String> {
    let machine = {
        let _guard = state
            .store
            .lock()
            .map_err(|_| "Connection store is locked")?;
        read_shared(&store_path(&app)?)?
            .iter()
            .find(|m| m.id == machine_id)
            .cloned()
            .ok_or("Machine is no longer connected")?
    };
    if machine.token.is_empty() {
        return Err(authorization_failure("environment.describe", 401, None));
    }
    let target = machine
        .ssh
        .clone()
        .ok_or("This connection does not use SSH")?;
    start_ssh_job(
        app,
        target,
        machine.name.clone(),
        Some(machine),
        upgrade.unwrap_or(false),
        None,
    )
}

#[tauri::command]
pub fn remote_ssh_poll(
    state: State<'_, RemoteConnections>,
    job_id: String,
) -> Result<JobView, String> {
    Ok(state.job(&job_id)?.view())
}

#[tauri::command]
pub fn remote_ssh_answer(
    state: State<'_, RemoteConnections>,
    job_id: String,
    prompt_id: String,
    answer: String,
) -> Result<(), String> {
    state.job(&job_id)?.answer(&prompt_id, answer)
}

#[tauri::command]
pub fn remote_ssh_cancel(
    state: State<'_, RemoteConnections>,
    job_id: String,
) -> Result<(), String> {
    state.job(&job_id)?.cancel();
    Ok(())
}

#[cfg(test)]
mod tests;
